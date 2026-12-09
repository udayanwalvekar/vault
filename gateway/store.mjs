// The vault, as the gateway sees it. Secrets are sealed and opened only by the vaultkey program
// (AES-256-GCM under a data key sealed to two Secure Enclave keys: ML-KEM-768 + P-256), so a secret never
// appears on a command line or in a plain file. index.json holds names only (site origin, username, tag).
// Lock: a lock file in the vault folder, which belongs to the separate vault account, so agents can't remove it.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { totp } from './totp.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), 'vaultkey');
// An authenticator key is sealed under a name no saved site can have: a site is a URL origin, which has no spaces.
const KEYNAME = origin => 'totp ' + origin;

const exec = (args, input) => new Promise((resolve, reject) => {
  const p = execFile(BIN, args, { maxBuffer: 1 << 20, encoding: 'buffer' }, (err, stdout, stderr) =>
    err ? reject(new Error((stderr || '').toString().trim() || err.message)) : resolve(stdout));
  p.stdin.end(input === undefined ? '' : input);
});

export class Store {
  constructor(dir) { this.dir = dir; this.indexFile = join(dir, 'index.json'); this.lockFile = join(dir, 'LOCKED'); }

  async open() {
    if (!existsSync(join(this.dir, 'key.sealed'))) { await exec(['init', this.dir]); writeFileSync(this.indexFile, '[]', { mode: 0o600 }); }
    return this;
  }

  get locked() { return existsSync(this.lockFile); }
  async lock() { writeFileSync(this.lockFile, new Date().toISOString(), { mode: 0o600 }); }
  async unlock() { rmSync(this.lockFile, { force: true }); }   // owner only (vault unlock); never an agent command

  index() { return JSON.parse(readFileSync(this.indexFile, 'utf8')); }
  saveIndex(list) { writeFileSync(this.indexFile, JSON.stringify(list, null, 1)); chmodSync(this.indexFile, 0o600); }

  // Logins are keyed by exact origin (scheme + host + port) and username.
  // account= picks one of several: an exact username, a label, or an email domain (account=gmail.com).
  find(origin, account) {
    const all = this.index().filter(e => e.origin === origin);
    if (!account) return all;
    const a = String(account).toLowerCase();
    return all.filter(e => e.username === account || e.tag === account || e.username.toLowerCase().endsWith('@' + a));
  }

  async add({ origin, username, secret, tag, madeByAgent = false }) {
    await exec(['put', this.dir, origin, username], secret);
    const all = this.index(); const old = all.find(e => e.origin === origin && e.username === username);
    const list = all.filter(e => e !== old);
    list.push({ origin, username, tag, madeByAgent, added: new Date().toISOString(), ...(old && old.totp ? { totp: true } : {}) });   // a new password keeps its authenticator key
    this.saveIndex(list);
  }

  // Authenticator keys: one per saved login, put in and taken out by the owner only.
  hasCode(origin, username) { return this.index().some(e => e.origin === origin && e.username === username && e.totp); }
  async setCode(origin, username, key) {
    const list = this.index(); const e = list.find(x => x.origin === origin && x.username === username);
    if (!e) throw new Error('no saved login for that site and username: save it first with vault add');
    await exec(['put', this.dir, KEYNAME(origin), username], JSON.stringify(key));
    e.totp = true; this.saveIndex(list);
  }
  async dropCode(origin, username) {
    try { await exec(['del', this.dir, KEYNAME(origin), username]); } catch {}
    const list = this.index(); const e = list.find(x => x.origin === origin && x.username === username && x.totp);
    if (!e) return 0;
    delete e.totp; this.saveIndex(list); return 1;
  }
  // The code for now, into the gateway's memory only. Never logged, never sent to an agent.
  async code(origin, username, at = Date.now()) {
    if (this.locked) throw new Error('vault is locked');
    return totp(JSON.parse((await exec(['get', this.dir, KEYNAME(origin), username])).toString('utf8')), at);
  }

  // At every start: seal and open a throwaway secret, so a broken chip key or vault fails loudly, not at first sign-in.
  async selfTest() {
    const probe = 'self-test ' + Date.now() + ' ' + Math.random();
    await exec(['put', this.dir, 'vault-selftest', 'probe'], probe);
    const back = (await exec(['get', this.dir, 'vault-selftest', 'probe'])).toString('utf8');
    await exec(['del', this.dir, 'vault-selftest', 'probe']);
    if (back !== probe) throw new Error('vault self-test failed');
  }

  async remove(origin, username) {
    try { await exec(['del', this.dir, origin, username]); } catch {}
    try { await exec(['del', this.dir, KEYNAME(origin), username]); } catch {}
    const list = this.index(); const left = list.filter(e => !(e.origin === origin && e.username === username));
    this.saveIndex(left); return list.length - left.length;
  }

  // Returns the secret into the gateway's memory only. Callers never log it or send it to an agent.
  async secret(origin, username) {
    if (this.locked) throw new Error('vault is locked');
    return (await exec(['get', this.dir, origin, username])).toString('utf8');
  }
}
