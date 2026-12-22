// The private line between the vault and its Chrome add-on, used by both ends (the gateway imports this very file).
// They meet on this Mac only (127.0.0.1), where any program could listen or connect, so nothing rests on the line itself:
// pairing proves both sides know the code the owner carried over (never sent), and leaves both with one secret; after
// that every message is encrypted and authenticated with keys made afresh for each connection, and counted, so a
// message that is forged, replayed, dropped or out of order ends the connection.
const S = globalThis.crypto.subtle, text = s => new TextEncoder().encode(s);
export const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64 = s => Uint8Array.from(atob(String(s ?? '').replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
export const random = n => b64(globalThis.crypto.getRandomValues(new Uint8Array(n)));
export const PORT = 47466;

const hkdf = async (key, salt, info, bytes) => new Uint8Array(await S.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: text(info) }, await S.importKey('raw', key, 'HKDF', false, ['deriveBits']), bytes * 8));
const mac = async (key, what) => b64(await S.sign('HMAC', await S.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), text(what)));

// Pairing: an X25519 exchange, and proofs keyed by it and the code.
export async function newSide() {
  const k = await S.generateKey({ name: 'X25519' }, false, ['deriveBits']);
  return { priv: k.privateKey, pub: b64(await S.exportKey('raw', k.publicKey)) };
}
export async function pairKeys(side, otherPub, code, addonPub, vaultPub) {
  const other = await S.importKey('raw', unb64(otherPub), { name: 'X25519' }, false, []);
  const shared = await S.deriveBits({ name: 'X25519', public: other }, side.priv, 256);
  const t = `vault add-on pair 1|${addonPub}|${vaultPub}`;
  const k = await hkdf(shared, text(String(code).toUpperCase().replace(/[^A-Z0-9]/g, '')), t, 96);
  return { vaultProof: await mac(k.slice(0, 32), 'vault|' + t), addonProof: await mac(k.slice(32, 64), 'add-on|' + t), secret: b64(k.slice(64)) };
}

// One connection's keys, from the shared secret and a fresh number from each side. mine is what this end sends with.
export async function lineKeys(secret, addonNonce, vaultNonce, end) {
  const key = async what => S.importKey('raw', await hkdf(unb64(secret), text(addonNonce + '|' + vaultNonce), 'vault add-on line 1 ' + what, 32), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const toAddon = await key('to add-on'), toVault = await key('to vault');
  return { mine: end === 'vault' ? toAddon : toVault, theirs: end === 'vault' ? toVault : toAddon, sent: 0, got: 0 };
}
const iv = n => { const b = new Uint8Array(12); new DataView(b.buffer).setUint32(8, n); return b; };
export async function seal(line, obj) { const n = ++line.sent; return b64(await S.encrypt({ name: 'AES-GCM', iv: iv(n) }, line.mine, text(JSON.stringify(obj)))); }
export async function open(line, box) { return JSON.parse(new TextDecoder().decode(await S.decrypt({ name: 'AES-GCM', iv: iv(++line.got) }, line.theirs, unb64(box)))); }
