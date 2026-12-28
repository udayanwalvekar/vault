// Checks for release signatures: a signed manifest passes; a changed manifest, another key, a cut or swapped
// signature, and a damaged keys file all fail. Uses throwaway test keys (no Touch ID).
//   TEST_DIR=<new folder> node test/release.mjs     (build first: swiftc -O gateway/vaultkey.swift -o gateway/vaultkey)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const bin = join(dirname(fileURLToPath(import.meta.url)), '../gateway/vaultkey');
const dir = process.env.TEST_DIR; if (!dir) { console.error('set TEST_DIR'); process.exit(2); }
const run = a => execFileSync(bin, a, { stdio: ['pipe', 'pipe', 'pipe'] }).toString();
const passes = (k, m, s) => { try { return run(['release-verify', k, m, s]).trim() === 'ok'; } catch { return false; } };
const R = []; const ok = (n, c, d = '') => { R.push(c); console.log((c ? 'PASS ' : 'FAIL ') + n + (d ? '  ' + d : '')); };
const f = n => join(dir, n);
try {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(f('keys.pub'), run(['release-keygen', f('keys'), 'test']));
  fs.writeFileSync(f('other.pub'), run(['release-keygen', f('other'), 'test']));
  fs.writeFileSync(f('m.json'), JSON.stringify({ name: 'vault', version: '1.2.3', sha256: 'a'.repeat(64) }));
  fs.writeFileSync(f('m.sig'), run(['release-sign', f('keys'), f('m.json')]));
  ok('a signed manifest passes', passes(f('keys.pub'), f('m.json'), f('m.sig')));
  fs.writeFileSync(f('m2.json'), JSON.stringify({ name: 'vault', version: '1.2.4', sha256: 'a'.repeat(64) }));
  ok('a changed manifest fails', !passes(f('keys.pub'), f('m2.json'), f('m.sig')));
  ok('the same manifest signed by other keys fails', (() => { fs.writeFileSync(f('o.sig'), run(['release-sign', f('other'), f('m.json')])); return !passes(f('keys.pub'), f('m.json'), f('o.sig')); })());
  // One valid signature is not enough: the ML-DSA half from our keys with the P-256 half from other keys.
  const unpack = b => { const out = []; let i = 0; while (i < b.length) { const n = b.readUInt32BE(i); out.push(b.subarray(i + 4, i + 4 + n)); i += 4 + n; } return out; };
  const pack = parts => Buffer.concat(parts.flatMap(p => { const n = Buffer.alloc(4); n.writeUInt32BE(p.length); return [n, p]; }));
  const body = p => Buffer.from(fs.readFileSync(p, 'utf8').split('\n').filter(l => l && !l.startsWith('#')).join(''), 'base64');
  const [lab, ml, ec] = unpack(body(f('m.sig'))); const [, ml2, ec2] = unpack(body(f('o.sig')));
  fs.writeFileSync(f('mixed.sig'), pack([lab, ml, ec2]).toString('base64'));
  ok('half a signature (one key right, one wrong) fails', !passes(f('keys.pub'), f('m.json'), f('mixed.sig')));
  // And the other way round: every other bad case here has a wrong P-256 half, so this is the one that needs the ML-DSA half checked.
  fs.writeFileSync(f('mixed2.sig'), pack([lab, ml2, ec]).toString('base64'));
  ok('half a signature the other way (the post-quantum half wrong) fails', ml.length === ml2.length && !ml.equals(ml2) && !passes(f('keys.pub'), f('m.json'), f('mixed2.sig')));
  fs.writeFileSync(f('cut.sig'), fs.readFileSync(f('m.sig'), 'utf8').slice(0, 2000));
  ok('a cut signature fails', !passes(f('keys.pub'), f('m.json'), f('cut.sig')));
  const kb = body(f('keys.pub')); kb[kb.length - 10] ^= 1; fs.writeFileSync(f('bad.pub'), kb.toString('base64'));
  ok('a damaged keys file fails', !passes(f('bad.pub'), f('m.json'), f('m.sig')));
  ok('the release keys file in the repo is well formed', (() => { const k = unpack(body(join(dirname(fileURLToPath(import.meta.url)), '../release-keys.pub'))); return k.length === 3 && k[0].toString() === 'vault release keys v1 mldsa65+p256' && k[1].length === 1952 && k[2].length === 64; })());
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
console.log(`${R.filter(Boolean).length} of ${R.length} passed`); process.exit(R.every(Boolean) ? 0 : 1);
