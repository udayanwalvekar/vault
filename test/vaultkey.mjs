// Checks for the vault's encryption: round trips, swapped and tampered records refused, re-sealing, no plain text.
//   TEST_DIR=<new folder> node test/vaultkey.mjs     (build first: swiftc -O gateway/vaultkey.swift -o gateway/vaultkey)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const bin = join(dirname(fileURLToPath(import.meta.url)), '../gateway/vaultkey');
const dir = process.env.TEST_DIR; if (!dir) { console.error('set TEST_DIR'); process.exit(2); }
const run = (a, input) => execFileSync(bin, a, { input: input ?? '', stdio: ['pipe', 'pipe', 'pipe'] });
const fails = a => { try { run(a); return false; } catch { return true; } };
const R = []; const ok = (n, c, d = '') => { R.push(c); console.log((c ? 'PASS ' : 'FAIL ') + n + (d ? '  ' + d : '')); };
const field = s => { const b = Buffer.from(s); const n = Buffer.alloc(4); n.writeUInt32BE(b.length); return Buffer.concat([n, b]); };
const rec = o => join(dir, 'rec-' + createHash('sha256').update(Buffer.concat([field(o), field('me@example.com')])).digest('hex'));
const get = o => run(['get', dir, o, 'me@example.com']).toString();
try {
  run(['init', dir]);
  const S = ['plain123', 'with space', 'q"uote', 'back\\slash', '你好 ü é', 'new\nline', 'x'.repeat(4096)];
  S.forEach((s, i) => run(['put', dir, `https://site${i}.example`, 'me@example.com'], s));
  ok('round trip, 7 tricky secrets', S.every((s, i) => get(`https://site${i}.example`) === s));
  run(['put', dir, 'https://site0.example', 'me@example.com'], 'changed'); ok('overwrite', get('https://site0.example') === 'changed');
  fs.copyFileSync(rec('https://site1.example'), rec('https://site2.example'));
  ok('swapped record refused', fails(['get', dir, 'https://site2.example', 'me@example.com']));
  const b = fs.readFileSync(rec('https://site3.example')); b[b.length - 5] ^= 1; fs.writeFileSync(rec('https://site3.example'), b);
  ok('tampered record refused', fails(['get', dir, 'https://site3.example', 'me@example.com']));
  const before = fs.readFileSync(join(dir, 'key.sealed')); run(['rewrap', dir]);
  ok('rewrap: new chip keys, secrets still open', !before.equals(fs.readFileSync(join(dir, 'key.sealed'))) && get('https://site4.example') === S[4]);
  let plain = 0; for (const f of fs.readdirSync(dir)) { const d = fs.readFileSync(join(dir, f)); for (const s of ['with space', '你好 ü é', 'changed']) if (d.includes(Buffer.from(s))) plain++; }
  ok('no secret readable in the files', plain === 0);
  ok('files are owner-only (600)', fs.readdirSync(dir).every(f => (fs.statSync(join(dir, f)).mode & 0o777) === 0o600));
  const kb = fs.readFileSync(join(dir, 'key.sealed')); const kb2 = Buffer.from(kb); kb2[kb2.length - 5] ^= 1; fs.writeFileSync(join(dir, 'key.sealed'), kb2);   // a byte of the sealed key itself: byte 60 was a length, which only the reader of the file refuses
  ok('a damaged sealed key is refused', fails(['get', dir, 'https://site4.example', 'me@example.com']));
  // A program in its place that quits before it is handed anything: an error for the asker, never the end of the gateway.
  const G = join(dir, 'g'), from = join(dirname(fileURLToPath(import.meta.url)), '../gateway'); fs.mkdirSync(G);
  for (const f of ['store.mjs', 'totp.mjs', 'categories.json', 'payment-frames.json']) fs.copyFileSync(join(from, f), join(G, f)); fs.writeFileSync(join(G, 'vaultkey'), '#!/bin/sh\necho gone >&2; exit 3\n', { mode: 0o755 });
  const { Store } = await import(join(G, 'store.mjs')); let said = ''; await new Store(dir).add({ origin: 'https://a.example', username: 'u', secret: 'x'.repeat(8e6) }).catch(e => { said = e.message; });
  ok('the helper stopping early is an error, not a crash', said === 'gone', said.slice(0, 80));
  // The disk fills up half way through saving the list of logins: the save fails, and the list is still the old one.
  const L = join(dir, 'l'); fs.mkdirSync(L); const list = join(L, 'index.json');
  const logins = n => Array.from({ length: n }, (_, i) => ({ origin: `https://site${i}.example`, username: 'me@example.com' }));
  const save = (n, limit) => { try { execFileSync('/bin/sh', ['-c', `trap '' XFSZ; ${limit} exec "$0" --input-type=module -e "$1"`, process.execPath,
    `import { Store } from ${JSON.stringify(join(G, 'store.mjs'))}; new Store(${JSON.stringify(L)}).saveIndex(${JSON.stringify(logins(n))});`], { stdio: 'pipe' }); return true; } catch { return false; } };
  const saved = save(3, ''), full = save(200, 'ulimit -f 4;'); let left = -1; try { left = JSON.parse(fs.readFileSync(list, 'utf8')).length; } catch {}
  ok('a save cut short keeps the old list of logins', saved && !full && left === 3, `${left} logins`);
  ok('the list is owner-only (600), and the next save works', save(4, '') && JSON.parse(fs.readFileSync(list, 'utf8')).length === 4 && (fs.statSync(list).mode & 0o777) === 0o600);
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
console.log(`${R.filter(Boolean).length} of ${R.length} passed`); process.exit(R.every(Boolean) ? 0 : 1);
