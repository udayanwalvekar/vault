// A stand-in Mac for the parts of an install or update that need root, so the real setup scripts (setup/apply.sh and
// setup/vault-root.sh) and the real `vault update` can run from start to end inside one scratch folder, as you.
//
// What is real: both scripts, word for word except the three folders they write to (/Library, /Applications and
// /usr/local/bin become folders inside the scratch folder); releases built and signed by tools/release.sh with
// throwaway keys; the signature check (vaultkey), tar, plutil, shasum, curl reading those releases; the `vault`
// command and its screen.
// What is a stand-in: the commands that only root or a real Mac can answer (the hidden account, launchd, code
// signatures, file owners, Node.js from nodejs.org, Google Chrome, the gateway's answer), in stubs.sh, which bash
// loads by itself (BASH_ENV). sudo is a script that runs the root side as you with those stand-ins loaded.
//
// Nothing here can reach the real vault: the paths are inside the scratch folder, the real sudo is never called, and
// the stand-ins refuse to load anywhere but a folder this file made.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import net from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// The walls every run of the real command stays inside: the real sudo can't be started, so even a broken version
// can't make this Mac ask for a password or Touch ID.
export const NO_SUDO = '(version 1)(allow default)(deny process-exec (literal "/usr/bin/sudo"))';
export const NOTES = `Updates you can watch: vault update now shows each part as it happens, how long it took, and what is new at the end.

Documents with their numbers: Vault can type a saved ID number into a form, on the sites you allowed.

Also: clearer words when an update can't go ahead, and why.`;

// The folders the scripts write to, moved into the scratch folder. Everything else in them stays as it is.
export function moved(text, sb) {
  return text.split('/Library/').join(`${sb}/Library/`).split('/Applications/').join(`${sb}/Applications/`).split('/usr/local/bin').join(`${sb}/usr/local/bin`);
}

const stubs = sb => `# Stand-ins for what only root or a real Mac can answer. bash loads this by itself (BASH_ENV) in every script
# the scratch world runs. See test/screen-world.mjs. Real programs are called by their whole path, never through
# "command": in the Mac's bash 3.2 that word, inside a function run in the background, ends the function early.
SB=${sb}
[ -f "$SB/.scratch" ] || { echo "screen-world: $SB is not a scratch folder" >&2; exit 97; }
pace() { [ -z "\${FAKE_PACE:-}" ] || /bin/sleep "$1"; }   # waits like the real thing, when a person is to watch
sleep() { if [ -n "\${FAKE_SLEEP:-}" ]; then [ "$FAKE_SLEEP" = 0 ] || /bin/sleep "$FAKE_SLEEP"; else /bin/sleep "$@"; fi; }
id() { if [ "\${1:-}" = -u ]; then echo 0; else /usr/bin/id "$@"; fi; }
stat() { if [ "\${1:-}" = -f ] && [ "\${2:-}" = %u ]; then echo 0; else /usr/bin/stat "$@"; fi; }
chown() { :; }
mv() {   # the real mv. A test can make the swap wait at its most exposed moment (the old version moved aside, the
  # new one not yet in), and can make putting the old version back fail.
  local last=''; for last in "$@"; do :; done
  case "\${1:-}" in */old) if [ -n "\${FAKE_NO_PUT_BACK:-}" ]; then echo "mv: rename \$1 to \$last: Operation not permitted" >&2; return 1; fi ;; esac
  /bin/mv "$@" || return $?
  case "$last" in */old) if [ -n "\${FAKE_SWAP_WAIT:-}" ]; then : > "$SB/swapping"; /bin/sleep "$FAKE_SWAP_WAIT"; fi ;; esac
}
sudo() { :; }   # never the real one
find() { local a; for a in "$@"; do [ "$a" != -user ] || return 0; done; /usr/bin/find "$@"; }   # "owned by someone other than root?": no
dscl() {   # dscl . -read|-create|-search|-delete <path> [attribute] [value], kept as files
  local f="$SB/dscl\${3:-}"
  case "\${2:-}" in
    -read)   # printed the way the Mac prints it: its own settings carry a prefix, and a value with a space goes on a line of its own
      if [ -n "\${4:-}" ]; then [ -f "$f/$4" ] || return 1; local v pre=''; v=$(cat "$f/$4"); [ "$4" != IsHidden ] || pre=dsAttrTypeNative:
        case "$v" in *' '*) printf '%s%s:\\n %s\\n' "$pre" "$4" "$v" ;; *) printf '%s%s: %s\\n' "$pre" "$4" "$v" ;; esac
      else [ -d "$f" ]; fi ;;
    -search|-list) ;;
    -create) mkdir -p "$f"; [ -z "\${4:-}" ] || printf '%s' "\${5:-}" > "$f/$4"; echo "create \${3:-} \${4:-}" >> "$SB/account-writes" ;;
    -delete) rm -rf "$f"; echo "delete \${3:-}" >> "$SB/account-writes" ;;
    *) echo "\${2:-} \${3:-} \${4:-}" >> "$SB/account-writes" ;;   # any other way of changing an account counts as a write too
  esac
}
dsmemberutil() { if [ -f "$SB/dscl/member" ]; then echo "user is a member of the group"; else echo "user is not a member of the group"; fi; }
dseditgroup() { mkdir -p "$SB/dscl"; : > "$SB/dscl/member"; echo "member $*" >> "$SB/account-writes"; }
codesign() {   # everything carries the signature it should; checking Chrome takes a while on a real Mac
  local last=''; for last in "$@"; do :; done
  case "\${1:-}" in
    -dv) case "$last" in */node) echo "TeamIdentifier=HX7739G8FX" >&2 ;; *) echo "TeamIdentifier=EQHXZ8M8AV" >&2 ;; esac ;;
    --verify) case "$last" in *"Google Chrome.app") pace 2.5 ;; esac ;;
  esac
  return 0
}
launchctl() {   # a job is "loaded" while its file is there; the file holds when it started
  mkdir -p "$SB/launchd"
  case "\${1:-}" in
    print) [ -e "$SB/launchd/\${2#system/}" ] ;;
    bootout) rm -f "$SB/launchd/\${2#system/}"; pace 0.8 ;;
    bootstrap) date +%s > "$SB/launchd/$(basename "$3" .plist)" ;;
  esac
}
curl() {   # releases come from the scratch folder (the real curl reads them); Node.js is the stand-in below
  local url='' out='' a prev=''
  for a in "$@"; do [ "$prev" != -o ] || out=$a; prev=$a; url=$a; done
  echo "\${HOME:-unset}" >> "$SB/curl-homes"   # the home a download ran with: root's own, never the caller's
  if [ -f "$SB/offline" ]; then pace 2; echo "curl: (6) Could not resolve host: github.com" >&2; return 6; fi
  case "$url" in
    https://nodejs.org/*)
      [ -z "\${FAKE_SLOW_NODE:-}" ] || /bin/sleep "$FAKE_SLOW_NODE"   # a download that takes a while, when a test asks for one
      cp "$SB/nodes/$(basename "$url")" "$out" ;;
    *) pace 1.2; /usr/bin/curl "$@" ;;
  esac
}
`;

// The vault's own Node.js, as a stand-in: it answers --version with the pinned version and the gateway's status from
// the scratch world, and hands everything else to the Node.js that runs the tests.
const fakeNode = (sb, version, node) => `#!/bin/bash
SB=${sb}
here=$(cd "$(dirname "$0")" && pwd -P)
if [ "\${1:-}" = --version ]; then echo "${version}"; exit 0; fi
case "$*" in
  *"/cli/vault.mjs status")
    if [ -f "$SB/silent" ]; then exec "${node}" "$@"; fi   # a gateway that takes the call and never answers: the real command is asked of it
    up=$(cat "$SB/launchd/club.udayan.agent-vault.t" 2>/dev/null) || exit 2
    if grep -q 'broken on purpose' "$here/gateway/server.mjs" 2>/dev/null; then   # a release whose gateway can't start
      grep -q 'broken on purpose' "$SB/Library/AgentVault-t-data/gateway.err" 2>/dev/null || cat "$SB/gateway-says" >> "$SB/Library/AgentVault-t-data/gateway.err" 2>/dev/null
      exit 2
    fi
    if [ -f "$SB/slow-look" ]; then rm -f "$SB/slow-look"; exec /bin/sleep 14; fi   # one look on a busy Mac, slower than the ten seconds it gets
    [ $(( $(date +%s) - up )) -ge "\${FAKE_BOOT:-0}" ] || exit 2
    printf '{"version":"%s","locked":false,"logins":%s,"tabs":%s,"idle":%s}\\n' "$(cat "$here/VERSION")" "$(cat "$SB/logins")" "$(cat "$SB/tabs" 2>/dev/null || echo 0)" "$(cat "$SB/idle" 2>/dev/null || echo 4000)"
    exit 0 ;;
esac
exec "${node}" "$@"
`;

const chromePlist = v => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.google.Chrome</string>
  <key>CFBundleShortVersionString</key><string>${v}</string>
</dict></plist>
`;

// Google Chrome, as far as the scripts look at it: a version, a name, and Google's program inside.
function setChrome(where, v) {
  if (!existsSync(where)) { mkdirSync(join(where, 'Contents/MacOS'), { recursive: true }); mkdirSync(join(where, 'Contents/Frameworks/Google Chrome Framework.framework'), { recursive: true }); writeFileSync(join(where, 'Contents/MacOS/Google Chrome'), '#!/bin/sh\n', { mode: 0o755 }); }
  const f = join(where, 'Contents/Info.plist'), id = existsSync(f) ? execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', f], { encoding: 'utf8' }).trim() : 'com.google.Chrome';
  writeFileSync(f, chromePlist(v).replace('com.google.Chrome', id));
}

// A world that is already there: what the tests do with it.
function openWorld(dir) {
  const SB = realpathSync(dir);
  if (!existsSync(join(SB, '.scratch'))) throw new Error('screen-world: not a scratch world: ' + SB);
  const APP = join(SB, 'Library/AgentVault-t'), STATE = join(SB, 'Library/AgentVault-t-update'), DATA = join(SB, 'Library/AgentVault-t-data'), REL = join(SB, 'Library/AgentVault-testrel');
  let quiet = null;
  const world = {
    SB, APP, STATE, DATA, REL, sudo: join(SB, 'sudo'), vault: join(APP, 'bin/vault'), root: join(APP, 'bin/vault-root'),
    // What a run of the real command gets: a home of its own, the stand-in sudo, and the pace it should go at.
    env: (more = {}) => ({ PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: join(SB, 'home'), VAULT_SUDO_TEST: join(SB, 'sudo'), FAKE_SLEEP: '0', ...more }),
    // The release the updater finds as the newest. A fresh check: the once-a-day mark is cleared.
    serve(v) { rmSync(join(REL, 'latest/download'), { recursive: true, force: true }); mkdirSync(join(REL, 'latest/download'), { recursive: true }); for (const f of ['manifest.json', 'manifest.sig']) cpSync(join(REL, 'download', 'v' + v, f), join(REL, 'latest/download', f)); rmSync(join(STATE, 'checked'), { force: true }); },
    // The newest release, changed after it was signed.
    tamper(v) { world.serve(v); const f = join(REL, 'latest/download/manifest.json'); writeFileSync(f, readFileSync(f, 'utf8').replace(`"version":"${v}"`, '"version":"9.9.9"')); },
    version: () => { try { return readFileSync(join(APP, 'VERSION'), 'utf8').trim(); } catch { return ''; } },
    running: () => existsSync(join(SB, 'launchd/club.udayan.agent-vault.t')),
    // Stage folders an update left behind (there should be none), and the moment a paused swap has reached.
    stages: () => readdirSync(join(SB, 'Library')).filter(n => n.startsWith('.AgentVault-stage.')).map(n => join(SB, 'Library', n)),
    swapping: () => existsSync(join(SB, 'swapping')),
    // Every change made to the hidden account and its groups since this was last asked (each one, on a real Mac, can
    // bring up "would like to administer your computer").
    accountWrites: () => { const f = join(SB, 'account-writes'); try { return readFileSync(f, 'utf8').split('\n').filter(Boolean); } catch { return []; } finally { rmSync(f, { force: true }); } },
    // What the gateway answers right now: { version, logins }, or null if no Vault is in place and running.
    answers: () => { try { const s = JSON.parse(execFileSync(join(APP, 'node'), [join(APP, 'cli/vault.mjs'), 'status'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })); return { version: s.version, logins: s.logins }; } catch { return null; } },
    // A gateway that takes the call and never answers, where the real one listens, until it is switched off again.
    silent(on) {
      const sock = join(SB, 'Library/AgentVault-t-run/gateway.sock');
      if (!on) { rmSync(join(SB, 'silent'), { force: true }); if (quiet) { for (const c of quiet.held) c.destroy(); quiet.close(); quiet = null; rmSync(sock, { force: true }); } return Promise.resolve(); }
      if (quiet) return Promise.resolve();
      rmSync(sock, { force: true }); const held = []; quiet = net.createServer(c => { held.push(c); c.on('error', () => {}); }); quiet.held = held;
      return new Promise(done => quiet.listen(sock, () => { writeFileSync(join(SB, 'silent'), ''); done(); }));
    },
    offline(on) { if (on) writeFileSync(join(SB, 'offline'), ''); else rmSync(join(SB, 'offline'), { force: true }); },
    busy(on) { if (on) mkdirSync(join(STATE, 'lock'), { recursive: true }); else rmSync(join(STATE, 'lock'), { recursive: true, force: true }); },
    chrome(v) { setChrome(join(SB, 'Applications/Google Chrome.app'), v); setChrome(join(APP, 'chrome/Google Chrome.app'), v); },
    // Only the owner's Chrome in /Applications (it updated itself), and the version of the vault's own copy.
    systemChrome(v) { setChrome(join(SB, 'Applications/Google Chrome.app'), v); },
    vaultChrome: () => execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', join(APP, 'chrome/Google Chrome.app/Contents/Info.plist')], { encoding: 'utf8' }).trim(),
    // The updater that is on people's Macs today (0.9.0's), in place of this folder's: it knows nothing of the screen.
    oldUpdater() { writeFileSync(join(APP, 'bin/vault-root'), moved(readFileSync(join(ROOT, 'test/old/vault-root-0.9.0.sh'), 'utf8'), SB), { mode: 0o755 }); },
    // A Mac where Vault was never installed: only the test releases, Google Chrome and an empty home are there.
    blank() {
      world.reset(); for (const f of readdirSync(join(SB, 'Library'))) if (f !== 'AgentVault-testrel') rmSync(join(SB, 'Library', f), { recursive: true, force: true });
      for (const d of ['launchd', 'dscl', 'usr/local/bin', 'home']) { rmSync(join(SB, d), { recursive: true, force: true }); mkdirSync(join(SB, d), { recursive: true }); }
      mkdirSync(join(SB, 'Library/LaunchDaemons'), { recursive: true }); rmSync(join(SB, 'account-writes'), { force: true });
    },
    // Back to the moment after the first install.
    reset() {
      for (const d of ['Library', 'launchd', 'dscl', 'home', 'usr', 'Applications']) rmSync(join(SB, d), { recursive: true, force: true });
      for (const d of ['Library', 'launchd', 'dscl', 'home', 'usr', 'Applications']) if (existsSync(join(SB, 'snap', d))) execFileSync('/bin/cp', ['-Rc', join(SB, 'snap', d), join(SB, d)]);
      for (const f of ['offline', 'tabs', 'idle', 'swapping', 'silent', 'slow-look']) rmSync(join(SB, f), { force: true });
      writeFileSync(join(SB, 'launchd/club.udayan.agent-vault.t'), String(Math.floor(Date.now() / 1000)) + '\n'); world.serve('0.0.1');
    },
  };
  return world;
}

// Builds the world in an empty folder: four signed test releases (0.0.1; 0.0.2 with notes; 0.0.3 whose gateway can't
// start; 0.0.4 on a newer Node.js, which an update then has to download), then a first install of 0.0.1 by the real
// apply.sh.
export function makeWorld(dir) {
  const node = process.execPath, logins = 214, nodeMB = 0.2, chrome = '159.0.7632.5';   // the stand-in Node.js download is 0.2 MB
  mkdirSync(dir, { recursive: true });
  const SB = realpathSync(dir);
  if (!/^\/[A-Za-z0-9_.\/-]+$/.test(SB) || SB.split('/').length < 4) throw new Error('screen-world: give a whole path of a scratch folder with plain letters: ' + SB);
  if (existsSync(join(SB, 'Library'))) throw new Error('screen-world: the folder is not empty: ' + SB);
  const w = (f, text, mode = 0o644) => { mkdirSync(dirname(join(SB, f)), { recursive: true }); writeFileSync(join(SB, f), text, { mode }); };
  const env = { PATH: `${SB}/shim:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: join(SB, 'home'), TMPDIR: join(SB, 'tmp'), BASH_ENV: join(SB, 'stubs.sh'), FAKE_SLEEP: '0', SUDO_USER: process.env.USER || 'you' };
  const sh = (args, more = {}) => execFileSync('/bin/bash', args, { env: { ...env, ...more }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  w('.scratch', 'made by test/screen-world.mjs\n'); w('logins', String(logins)); w('stubs.sh', stubs(SB));
  for (const d of ['home', 'tmp', 'Library/LaunchDaemons', 'usr/local/bin', 'launchd']) mkdirSync(join(SB, d), { recursive: true });
  w('gateway-says', "Error: broken on purpose (test release)\n    at file:///Library/AgentVault/gateway/server.mjs:1\n");

  // The program as it is in this folder, with the two setup scripts' folders moved.
  for (const d of ['gateway', 'cli', 'setup', 'skill', 'addon', 'tools']) cpSync(join(ROOT, d), join(SB, 'src', d), { recursive: true });
  for (const f of ['LICENSE', 'release-keys.pub']) cpSync(join(ROOT, f), join(SB, 'src', f));
  for (const f of ['setup/apply.sh', 'setup/vault-root.sh']) writeFileSync(join(SB, 'src', f), moved(readFileSync(join(ROOT, f), 'utf8'), SB));

  // Node.js: a stand-in under the pinned version's name, with its own checksum and size in the releases built from here on.
  const pin = readFileSync(join(ROOT, 'tools/node.pin'), 'utf8');
  const pinNode = nv => {
    const nb = `node-${nv}-darwin-arm64`, tgz = join(SB, 'nodes', nb + '.tar.gz');
    w(`nodes/${nb}/bin/node`, fakeNode(SB, nv, node), 0o755); w(`nodes/${nb}/filler`, randomBytes(Math.round(nodeMB * 1048576)));
    execFileSync('/usr/bin/tar', ['-czf', tgz, '-C', join(SB, 'nodes'), nb]);
    const bytes = readFileSync(tgz);
    writeFileSync(join(SB, 'src/tools/node.pin'), pin.replace(/^NODE_VERSION=.*$/m, 'NODE_VERSION=' + nv).replace(/^NODE_SHA256=.*$/m, 'NODE_SHA256=' + createHash('sha256').update(bytes).digest('hex')).replace(/^NODE_SIZE=.*$/m, 'NODE_SIZE=' + bytes.length));
  };
  pinNode(/^NODE_VERSION=(\S+)$/m.exec(pin)[1]);

  setChrome(join(SB, 'Applications/Google Chrome.app'), chrome);

  // swiftc, for tools/release.sh: the two helpers this folder has already built (tools/test.sh builds them first).
  w('shim/swiftc', `#!/bin/bash\ncase "$2" in\n  */vaultkey.swift) [ -x "${ROOT}/gateway/vaultkey" ] && exec cp "${ROOT}/gateway/vaultkey" "$4" ;;\n  */chrome-setup.swift) [ -x "${ROOT}/cli/chrome-setup" ] && exec cp "${ROOT}/cli/chrome-setup" "$4" ;;\nesac\nexec /usr/bin/swiftc "$@"\n`, 0o755);

  // Three releases, where a test copy of Vault looks for them.
  const REL = join(SB, 'Library/AgentVault-testrel'), release = (v, ...more) => sh([join(SB, 'src/tools/release.sh'), v, '--test', join(SB, 'keys'), '--out', REL, ...more]);
  release('0.0.1'); release('0.0.2', '--notes', NOTES); release('0.0.3', '--broken');
  pinNode('v99.0.0'); release('0.0.4', '--notes', 'A newer Node.js inside.');
  cpSync(join(SB, 'keys.pub'), join(REL, 'keys.pub'));

  // sudo: runs the root side as you, with the stand-ins. FAKE_ASK makes it ask for a password first, the way sudo
  // does: on the terminal itself, not on its output.
  w('sudo', `#!/bin/bash
# A stand-in for sudo (test/screen-world.mjs): the root side runs as you, inside ${SB}.
if [ -n "\${FAKE_ASK:-}" ]; then printf 'Password:' > /dev/tty; IFS= read -rs _ < /dev/tty || true; printf '\\n' > /dev/tty; fi
exec /usr/bin/env -i PATH=/usr/bin:/bin SUDO_USER="$(/usr/bin/id -un)" BASH_ENV=${SB}/stubs.sh FAKE_PACE="\${FAKE_PACE:-}" FAKE_SLEEP="\${FAKE_SLEEP-0}" FAKE_BOOT="\${FAKE_BOOT:-}" FAKE_SWAP_WAIT="\${FAKE_SWAP_WAIT:-}" FAKE_NO_PUT_BACK="\${FAKE_NO_PUT_BACK:-}" FAKE_SLOW_NODE="\${FAKE_SLOW_NODE:-}" /bin/bash "$@"
`, 0o755);

  // The same, the way the Mac's own sudo starts a command: it hands on the home and the search path of whoever called it.
  w('sudo-as-the-mac-does', `#!/bin/bash
# A stand-in for sudo that, like the Mac's, keeps HOME and PATH (test/screen-world.mjs). Runs the command as you, inside ${SB}.
exec /usr/bin/env -i PATH="$PATH" HOME="$HOME" SUDO_USER="$(/usr/bin/id -un)" BASH_ENV=${SB}/stubs.sh FAKE_SLEEP=0 "$@"
`, 0o755);

  const world = openWorld(SB), APP = world.APP;

  // The first install: what install.sh does as root after its download, with the real apply.sh from the release.
  const D = join(SB, 'first'); mkdirSync(D);
  for (const f of ['manifest.json', 'manifest.sig', 'vault-0.0.1.tar.gz']) cpSync(join(REL, 'download/v0.0.1', f), join(D, f));
  cpSync(join(SB, 'keys.pub'), join(D, 'keys.pub'));
  execFileSync('/usr/bin/tar', ['-xzf', join(D, 'vault-0.0.1.tar.gz'), '-C', D, 'setup/apply.sh']);
  const first = spawnSync('/bin/bash', [join(D, 'setup/apply.sh'), '--release', D, '--keys', join(D, 'keys.pub'), '--instance', 't'], { env, encoding: 'utf8' });
  world.first = { status: first.status, stdout: first.stdout, stderr: first.stderr, writes: world.accountWrites() };
  if (first.status !== 0 || world.version() !== '0.0.1' || !APP) throw new Error(`screen-world: the first install failed (${first.status}):\n${first.stdout}${first.stderr}`);
  mkdirSync(join(SB, 'snap'));
  for (const d of ['Library', 'launchd', 'dscl', 'home', 'usr', 'Applications']) if (existsSync(join(SB, d))) execFileSync('/bin/cp', ['-Rc', join(SB, d), join(SB, 'snap', d)]);
  world.serve('0.0.1');
  return world;
}
