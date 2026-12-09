// vaultkey: the only program that seals or opens vault secrets.
//
// How a secret is protected (v1):
//   - Each secret is sealed with AES-256-GCM under one random 256-bit data key. The sealed record is bound to its
//     site and username (extra authenticated data), so records can't be swapped or edited without detection.
//   - The data key itself is sealed under a key-encryption key made from TWO key agreements done inside this Mac's
//     Secure Enclave: ML-KEM-768 (post-quantum, NIST FIPS 203) and P-256 (classic). An attacker must break both.
//     Both private keys are created inside the chip and can never leave it; the files hold only blobs this one
//     chip can use. A copied vault folder is useless on any other machine.
//   - Every file starts with a version label, so the algorithms can be swapped and everything re-sealed (rewrap)
//     without touching the secrets ("cryptographic agility").
//   - Only Apple CryptoKit is used. No home-made cryptography.
//
//   vaultkey init   <dir>                      create chip keys and the data key (once)
//   vaultkey put    <dir> <origin> <username>  secret on stdin
//   vaultkey get    <dir> <origin> <username>  secret on stdout, for the gateway's memory only
//   vaultkey del    <dir> <origin> <username>
//   vaultkey rewrap <dir>                      new chip keys, data key re-sealed; secrets untouched
//   vaultkey info   <dir>                      algorithm labels, no secrets
//
// Release signatures (so an installed vault only updates to a release its maker signed):
//   vaultkey release-keygen <dir> [test]           two signing keys made inside this Mac's chip (ML-DSA-65 + P-256),
//                                                  usable only with Touch ID, on this Mac (test: no prompt);
//                                                  prints the public keys file
//   vaultkey release-sign   <dir> <manifest>       prints the signature file (one Touch ID; the prompt names the
//                                                  version, commit and tarball, read from the manifest it signs)
//   vaultkey release-verify <keys> <manifest> <sig> exit 0 only if BOTH signatures check
import CryptoKit
import Foundation
import LocalAuthentication

let KEK_LABEL = "agent-vault kek v1 mlkem768+p256 hkdf-sha256 aes-256-gcm"
let REC_LABEL = "agent-vault rec v1 aes-256-gcm"

func die(_ m: String, _ c: Int32 = 1) -> Never { FileHandle.standardError.write((m + "\n").data(using: .utf8)!); exit(c) }
func url(_ dir: String, _ name: String) -> URL { URL(fileURLWithPath: dir).appendingPathComponent(name) }
func write(_ data: Data, _ u: URL) throws { try data.write(to: u, options: [.atomic]); try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: u.path) }

// Length-prefixed fields, so no separator can be confused with data.
func pack(_ parts: [Data]) -> Data { var d = Data(); for p in parts { var n = UInt32(p.count).bigEndian; d.append(Data(bytes: &n, count: 4)); d.append(p) }; return d }
func unpack(_ d: Data) throws -> [Data] {
    var out: [Data] = []; var i = d.startIndex
    while i < d.endIndex {
        guard d.endIndex - i >= 4 else { throw CocoaError(.fileReadCorruptFile) }
        let n = Int(d[i..<i+4].reduce(UInt32(0)) { $0 << 8 | UInt32($1) }); i += 4
        guard d.endIndex - i >= n else { throw CocoaError(.fileReadCorruptFile) }
        out.append(Data(d[i..<i+n])); i += n
    }
    return out
}

@available(macOS 26.0, *)
struct Vault {
    let dir: String

    func kek(mlkem: SecureEnclave.MLKEM768.PrivateKey, p256: SecureEnclave.P256.KeyAgreement.PrivateKey,
             encapsulated: Data, ephemeral: P256.KeyAgreement.PublicKey, salt: Data) throws -> SymmetricKey {
        let s1 = try mlkem.decapsulate(encapsulated)
        let s2 = try p256.sharedSecretFromKeyAgreement(with: ephemeral)
        var ikm = Data(); s1.withUnsafeBytes { ikm.append(contentsOf: $0) }; s2.withUnsafeBytes { ikm.append(contentsOf: $0) }
        return HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: ikm), salt: salt, info: Data(KEK_LABEL.utf8), outputByteCount: 32)
    }

    // Seal the data key to fresh chip keys and write everything.
    func seal(dataKey: SymmetricKey) throws {
        let mlkem = try SecureEnclave.MLKEM768.PrivateKey()
        let p256 = try SecureEnclave.P256.KeyAgreement.PrivateKey()
        let enc = try mlkem.publicKey.encapsulate()
        let eph = P256.KeyAgreement.PrivateKey()
        let s2 = try eph.sharedSecretFromKeyAgreement(with: p256.publicKey)
        var ikm = Data(); enc.sharedSecret.withUnsafeBytes { ikm.append(contentsOf: $0) }; s2.withUnsafeBytes { ikm.append(contentsOf: $0) }
        var salt = Data(count: 32); _ = salt.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }
        let kek = HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: ikm), salt: salt, info: Data(KEK_LABEL.utf8), outputByteCount: 32)
        let raw = dataKey.withUnsafeBytes { Data($0) }
        let box = try AES.GCM.seal(raw, using: kek, authenticating: Data(KEK_LABEL.utf8))
        try write(pack([Data(KEK_LABEL.utf8), mlkem.dataRepresentation, p256.dataRepresentation, enc.encapsulated,
                        eph.publicKey.x963Representation, salt, box.combined!]), url(dir, "key.sealed"))
    }

    func dataKey() throws -> SymmetricKey {
        let f = try unpack(Data(contentsOf: url(dir, "key.sealed")))
        guard f.count == 7, String(data: f[0], encoding: .utf8) == KEK_LABEL else { die("vault key file has an unknown version") }
        let mlkem = try SecureEnclave.MLKEM768.PrivateKey(dataRepresentation: f[1])
        let p256 = try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: f[2])
        let k = try kek(mlkem: mlkem, p256: p256, encapsulated: f[3], ephemeral: try P256.KeyAgreement.PublicKey(x963Representation: f[4]), salt: f[5])
        return SymmetricKey(data: try AES.GCM.open(try AES.GCM.SealedBox(combined: f[6]), using: k, authenticating: Data(KEK_LABEL.utf8)))
    }

    func recordName(_ origin: String, _ user: String) -> String {
        "rec-" + SHA256.hash(data: pack([Data(origin.utf8), Data(user.utf8)])).map { String(format: "%02x", $0) }.joined()
    }
    func aad(_ origin: String, _ user: String) -> Data { pack([Data(REC_LABEL.utf8), Data(origin.utf8), Data(user.utf8)]) }

    func put(_ origin: String, _ user: String, _ secret: Data) throws {
        let box = try AES.GCM.seal(secret, using: try dataKey(), authenticating: aad(origin, user))
        try write(pack([Data(REC_LABEL.utf8), box.combined!]), url(dir, recordName(origin, user)))
    }

    func get(_ origin: String, _ user: String) throws -> Data {
        let u = url(dir, recordName(origin, user))
        guard FileManager.default.fileExists(atPath: u.path) else { die("not found", 3) }
        let f = try unpack(Data(contentsOf: u))
        guard f.count == 2, String(data: f[0], encoding: .utf8) == REC_LABEL else { die("record has an unknown version") }
        return try AES.GCM.open(try AES.GCM.SealedBox(combined: f[1]), using: try dataKey(), authenticating: aad(origin, user))
    }
}

let KEYS_LABEL = "vault release keys v1 mldsa65+p256"
let SIG_LABEL = "vault release sig v1 mldsa65+p256"

// A text file: comment lines (#) and one base64 body.
func readB64(_ path: String) throws -> Data {
    let t = try String(contentsOfFile: path, encoding: .utf8)
    let body = t.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty && !$0.hasPrefix("#") }.joined()
    guard let d = Data(base64Encoded: body) else { throw CocoaError(.fileReadCorruptFile) }
    return d
}
func releaseMessage(_ manifest: Data) -> Data { pack([Data(SIG_LABEL.utf8), manifest]) }

@available(macOS 26.0, *)
func releaseKeygen(_ dir: String, test: Bool) throws {
    let fm = FileManager.default
    try fm.createDirectory(atPath: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    guard !fm.fileExists(atPath: url(dir, "mldsa.key").path) else { die("release keys already exist in \(dir)") }
    let ml: SecureEnclave.MLDSA65.PrivateKey; let ec: SecureEnclave.P256.Signing.PrivateKey
    if test {
        ml = try SecureEnclave.MLDSA65.PrivateKey(); ec = try SecureEnclave.P256.Signing.PrivateKey()
        try write(Data("test keys: no Touch ID".utf8), url(dir, "test"))
    } else {
        var err: Unmanaged<CFError>?
        guard let ac = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .biometryAny], &err) else { die("access control: \(String(describing: err))") }
        ml = try SecureEnclave.MLDSA65.PrivateKey(accessControl: ac); ec = try SecureEnclave.P256.Signing.PrivateKey(accessControl: ac)
    }
    try write(ml.dataRepresentation, url(dir, "mldsa.key")); try write(ec.dataRepresentation, url(dir, "p256.key"))
    print("# Vault release keys: ML-DSA-65 (post-quantum) + P-256. A release installs only if both signatures check.")
    print(pack([Data(KEYS_LABEL.utf8), ml.publicKey.rawRepresentation, ec.publicKey.rawRepresentation]).base64EncodedString())
}

@available(macOS 26.0, *)
func releaseSign(_ dir: String, _ manifestPath: String) throws {
    let manifest = try Data(contentsOf: URL(fileURLWithPath: manifestPath))
    let msg = releaseMessage(manifest)
    // The Touch ID prompt says what is being signed, read from the very bytes that get signed.
    let m = (try? JSONSerialization.jsonObject(with: manifest)) as? [String: Any] ?? [:]
    let field = { (k: String) in (m[k] as? String) ?? "?" }
    let what = "sign Vault \(field("version")), commit \(field("commit").prefix(7)), tarball \(field("sha256").prefix(12))"
    let mlBlob = try Data(contentsOf: url(dir, "mldsa.key")), ecBlob = try Data(contentsOf: url(dir, "p256.key"))
    let ml: SecureEnclave.MLDSA65.PrivateKey; let ec: SecureEnclave.P256.Signing.PrivateKey
    if FileManager.default.fileExists(atPath: url(dir, "test").path) {
        ml = try SecureEnclave.MLDSA65.PrivateKey(dataRepresentation: mlBlob); ec = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: ecBlob)
    } else {
        // One Touch ID for both keys. Touch ID only: a typed password could come from anything that has seen it.
        let ctx = LAContext(); ctx.localizedReason = what
        let done = DispatchSemaphore(value: 0); var ok = false; var why = ""
        ctx.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: what) { s, e in ok = s; why = e.map { "\($0)" } ?? ""; done.signal() }
        done.wait()
        guard ok else { die("not signed: \(why)") }
        ml = try SecureEnclave.MLDSA65.PrivateKey(dataRepresentation: mlBlob, authenticationContext: ctx)
        ec = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: ecBlob, authenticationContext: ctx)
    }
    let s1 = try ml.signature(for: msg), s2 = try ec.signature(for: msg).rawRepresentation
    print("# Vault release signature: ML-DSA-65 + P-256 over the manifest.")
    print(pack([Data(SIG_LABEL.utf8), s1, s2]).base64EncodedString())
}

@available(macOS 26.0, *)
func releaseVerify(_ keysPath: String, _ manifestPath: String, _ sigPath: String) -> Bool {
    guard let k = try? unpack(readB64(keysPath)), k.count == 3, String(data: k[0], encoding: .utf8) == KEYS_LABEL,
          let s = try? unpack(readB64(sigPath)), s.count == 3, String(data: s[0], encoding: .utf8) == SIG_LABEL,
          let manifest = try? Data(contentsOf: URL(fileURLWithPath: manifestPath)),
          let mlPub = try? MLDSA65.PublicKey(rawRepresentation: k[1]), let ecPub = try? P256.Signing.PublicKey(rawRepresentation: k[2]),
          let ecSig = try? P256.Signing.ECDSASignature(rawRepresentation: s[2]) else { return false }
    let msg = releaseMessage(manifest)
    return mlPub.isValidSignature(s[1], for: msg) && ecPub.isValidSignature(ecSig, for: msg)
}

guard #available(macOS 26.0, *) else { die("needs macOS 26 (post-quantum CryptoKit)") }
switch CommandLine.arguments.dropFirst().first ?? "" {
case "release-verify":
    let r = CommandLine.arguments; guard r.count == 5 else { die("usage: vaultkey release-verify <keys> <manifest> <sig>", 2) }
    if releaseVerify(r[2], r[3], r[4]) { print("ok"); exit(0) } else { die("bad signature") }
case "release-keygen":
    let r = CommandLine.arguments; guard r.count == 3 || (r.count == 4 && r[3] == "test") else { die("usage: vaultkey release-keygen <dir> [test]", 2) }
    do { try releaseKeygen(r[2], test: r.count == 4) } catch { die("failed: \(error)") }; exit(0)
case "release-sign":
    let r = CommandLine.arguments; guard r.count == 4 else { die("usage: vaultkey release-sign <dir> <manifest>", 2) }
    do { try releaseSign(r[2], r[3]) } catch { die("failed: \(error)") }; exit(0)
default: break
}
guard SecureEnclave.isAvailable else { die("this Mac has no Secure Enclave") }
let a = CommandLine.arguments
guard a.count >= 3 else { die("usage: vaultkey init|put|get|del|rewrap|info <dir> [origin username]", 2) }
let v = Vault(dir: a[2])
do {
    switch (a[1], a.count) {
    case ("init", 3):
        try FileManager.default.createDirectory(atPath: v.dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        guard !FileManager.default.fileExists(atPath: url(v.dir, "key.sealed").path) else { die("already set up") }
        try v.seal(dataKey: SymmetricKey(size: .bits256))
    case ("rewrap", 3):
        try v.seal(dataKey: try v.dataKey())
    case ("info", 3):
        print(KEK_LABEL); print(REC_LABEL)
    case ("put", 5):
        let s = FileHandle.standardInput.readDataToEndOfFile(); guard !s.isEmpty else { die("empty secret") }
        try v.put(a[3], a[4], s)
    case ("get", 5):
        FileHandle.standardOutput.write(try v.get(a[3], a[4]))
    case ("del", 5):
        try FileManager.default.removeItem(at: url(v.dir, v.recordName(a[3], a[4])))
    default:
        die("usage: vaultkey init|put|get|del|rewrap|info <dir> [origin username]", 2)
    }
} catch { die("failed: \(error)") }
