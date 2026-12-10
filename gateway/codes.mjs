// Authenticator codes from another Mac you own, over Tailscale.
//
// The Mac that keeps the keys runs `vault codes serve`; the Mac your agents use runs `vault codes from <that Mac>
// <pairing code>`. After that, when a site asks the agents' Mac for a code and it has no key of its own for that
// login, its vault asks the key Mac, which makes the code from its own sealed key and sends back only the code.
// The key never leaves the key Mac.
//
// Every request is signed with a secret the two vaults made when they paired (sealed in each vault, never shown),
// carries the time and a one-off number so it can't be replayed, and is only answered for the paired Mac's
// Tailscale address. Answers are signed too. The key Mac logs every code it gives (never the code), gives at most
// LIMITS of them, and stops with `vault lock` or `vault codes stop` there.
// What this can't do: the key Mac can't see which page a code is for, so anyone who controls the agents' Mac can ask
// it for codes, up to the limits. The gain is that the keys are elsewhere, every code is logged there, and one command
// there cuts the agents' Mac off.
import net from 'node:net';
import { createHmac, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const PORT = Number(process.env.VAULT_CODES_PORT) || 47465;
export const LIMITS = { perMacPerHour: 30, perSitePerHour: 10 };
const SKEW = 30e3, PAIR_MS = 10 * 60e3, PAIR_TRIES = 5, ASK_MS = 6000, TICK_MS = 30e3, SYNC_EVERY = 20;   // sync every 10 minutes

// Tailscale gives every device an address in 100.64.0.0/10.
export const isTailnet = ip => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(String(ip || ''));
const plainIp = a => String(a || '').replace(/^::ffff:/, '');
export const sign = (secret, parts) => createHmac('sha256', secret).update(JSON.stringify(parts)).digest('base64url');
const same = (a, b) => { const x = Buffer.from(String(a ?? '')), y = Buffer.from(String(b ?? '')); return x.length === y.length && timingSafeEqual(x, y); };
const hashOf = s => createHash('sha256').update(s).digest('hex');
const clean = s => String(s ?? '').replace(/[^\p{L}\p{N} ._'-]/gu, '').slice(0, 60).trim();
// A pairing code: 12 letters and digits that can't be mixed up (no I, O, 0, 1), 60 bits, shown as XXXX-XXXX-XXXX.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const newPairing = () => [...randomBytes(12)].map(b => ALPHABET[b & 31]).join('').match(/.{4}/g).join('-');
const normPairing = s => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const MAC_SECRET = ['codes mac'], FROM_SECRET = ['codes from'];   // sealed names; no saved site can have a space in its name

// Is this request from a paired Mac, signed by it, fresh and not seen before? Returns { mac, secret } or { error }.
export async function checkAsk(req, { macs, ip, now = Date.now(), seen, secretOf }) {
  if (!req || req.v !== 1 || !['code', 'list'].includes(req.kind)) return { error: 'bad request' };
  const m = (macs || []).find(x => x.id === req.id);
  if (!m) return { error: 'that Mac is not paired here (pair it again: vault codes serve on this Mac)' };
  if (plainIp(ip) !== m.ip) return { error: 'the request came from another address than the paired Mac' };
  if (typeof req.ts !== 'number' || Math.abs(now - req.ts) > SKEW) return { error: "the request is too old: check that both Macs set their clocks automatically" };
  if (typeof req.nonce !== 'string' || req.nonce.length < 16 || seen.has(req.nonce)) return { error: 'the request was seen before' };
  const secret = await secretOf(m.id);
  if (!same(req.sig, sign(secret, [1, req.kind, req.id, req.origin ?? '', req.username ?? '', req.ts, req.nonce]))) return { error: 'the request is not signed by the paired Mac' };
  seen.set(req.nonce, now + 2 * SKEW);
  return { mac: m, secret };
}

export class Codes {
  constructor({ dir, store, log = () => {}, allowLocal = false }) {
    this.file = join(dir, 'codes.json'); this.store = store; this.log = log; this.allowLocal = allowLocal;
    try { this.state = JSON.parse(readFileSync(this.file, 'utf8')); } catch { this.state = {}; }
    this.state.macs ||= []; this.state.given ||= [];
    this.seen = new Map(); this.server = null; this.timer = null; this.ticks = 0;
  }
  save() { writeFileSync(this.file, JSON.stringify(this.state, null, 1), { mode: 0o600 }); }
  okHost(ip) { return isTailnet(ip) || (this.allowLocal && ip === '127.0.0.1'); }
  get serving() { return !!this.state.serve; }

  // At start: listen again if this Mac keeps keys (Tailscale may come up after the vault does), and keep the list of
  // keys the other Mac keeps fresh.
  start() {
    if (this.state.serve) this.listen(this.state.serve.host).catch(() => {});
    if (this.state.from) this.sync().catch(() => {});
    this.timer = setInterval(() => {
      this.ticks++;
      if (this.state.serve && !this.server) this.listen(this.state.serve.host).catch(() => {});
      if (this.state.from && this.ticks % SYNC_EVERY === 0) this.sync().catch(() => {});
    }, TICK_MS);
    this.timer.unref();
  }
  close() { clearInterval(this.timer); this.closeServer(); }
  closeServer() { if (this.server) { this.server.close(); this.server = null; } }

  // ---------- The Mac that keeps the keys ----------
  listen(host) {
    return new Promise((resolve, reject) => {
      if (this.server && this.server.host === host) return resolve();
      this.closeServer();
      const srv = net.createServer(conn => this.onConn(conn));
      srv.host = host;
      srv.once('error', e => reject(new Error(`could not listen on ${host} port ${PORT} (${e.code || e.message}): is Tailscale on?`)));
      srv.listen(PORT, host, () => { srv.on('error', () => {}); this.server = srv; resolve(); });
    });
  }

  // Turns on giving codes to one other Mac, and opens a pairing for 10 minutes.
  async serve(host, name) {
    if (!this.okHost(host)) throw new Error("that is not this Mac's Tailscale address (100.x.y.z): is Tailscale on?");
    await this.listen(host);
    const pairing = newPairing();
    this.state.serve = { host, port: PORT, name: clean(name) || host };
    this.state.pending = { hash: hashOf(normPairing(pairing)), until: Date.now() + PAIR_MS, tries: 0 };
    this.save();
    return { pairing, host, port: PORT, keys: this.store.localKeys().length };
  }

  onConn(conn) {
    const ip = plainIp(conn.remoteAddress);
    let buf = '', done = false;
    conn.on('error', () => {});
    conn.setTimeout(10000, () => conn.destroy());
    if (!this.okHost(ip)) return conn.destroy();
    conn.on('data', async d => {
      if (done) return;
      buf += d;
      if (buf.length > 4096) { done = true; return conn.end(JSON.stringify({ error: 'request too large' }) + '\n'); }
      const i = buf.indexOf('\n'); if (i < 0) return;
      done = true;
      let req, res; try { req = JSON.parse(buf.slice(0, i)); } catch { return conn.end(JSON.stringify({ error: 'bad request' }) + '\n'); }
      try { res = await this.answer(req, ip); } catch (e) { res = { error: e.message }; }
      if (!conn.destroyed) conn.end(JSON.stringify(res) + '\n');
    });
  }

  async answer(req, ip) {
    if (!this.state.serve) return { error: 'this Mac is not giving out codes (vault codes serve turns it on)' };
    if (req && req.v === 1 && req.kind === 'pair') return this.pair(req, ip);
    const now = Date.now();
    for (const [n, t] of this.seen) if (t < now) this.seen.delete(n);
    const ok = await checkAsk(req, { macs: this.state.macs, ip, now, seen: this.seen, secretOf: id => this.store.unseal(MAC_SECRET[0], id) });
    if (ok.error) { this.log({ caller: 'other mac ' + ip, cmd: 'codes ' + String(req?.kind ?? '?').slice(0, 8), result: 'refused: ' + ok.error }); return { error: ok.error }; }
    const m = ok.mac;
    if (req.kind === 'list') { const keys = this.store.localKeys(); return { keys, sig: sign(ok.secret, ['list', req.nonce, keys]) }; }
    const origin = String(req.origin ?? ''), username = String(req.username ?? '');
    const refuse = why => { this.log({ caller: 'mac ' + m.name, cmd: 'codes code', origin, result: 'refused: ' + why }); return { error: why }; };
    if (this.store.locked) return refuse('the vault on the Mac that keeps the keys is locked');
    if (!this.store.localHas(origin, username)) return refuse('no authenticator key for that login on the Mac that keeps the keys');
    this.state.given = this.state.given.filter(g => g.at > now - 86400e3);
    const hour = this.state.given.filter(g => g.at > now - 3600e3);
    if (hour.filter(g => g.mac === m.id).length >= LIMITS.perMacPerHour) return refuse(`at most ${LIMITS.perMacPerHour} codes an hour`);
    if (hour.filter(g => g.origin === origin).length >= LIMITS.perSitePerHour) return refuse(`at most ${LIMITS.perSitePerHour} codes an hour for one site`);
    const { code, left } = await this.store.localCode(origin, username);
    this.state.given.push({ at: now, mac: m.id, origin }); this.save();
    this.log({ caller: 'mac ' + m.name, cmd: 'codes code', origin, result: 'given' });
    return { code, left, sig: sign(ok.secret, ['code', req.nonce, code, left]) };
  }

  async pair(req, ip) {
    const p = this.state.pending;
    if (!p || Date.now() > p.until) return { error: 'no pairing is open: run vault codes serve on the Mac that keeps the keys for a new pairing code' };
    if (!same(hashOf(normPairing(req.code)), p.hash)) {
      if (++p.tries >= PAIR_TRIES) delete this.state.pending;
      this.save(); this.log({ caller: 'other mac ' + ip, cmd: 'codes pair', result: 'refused: wrong pairing code' });
      return { error: 'wrong pairing code' };
    }
    delete this.state.pending;
    const id = randomBytes(9).toString('base64url'), secret = randomBytes(32).toString('base64url');
    await this.store.seal(MAC_SECRET[0], id, secret);
    for (const old of this.state.macs.filter(x => x.ip === ip)) await this.store.unsealDel(MAC_SECRET[0], old.id).catch(() => {});   // pairing again replaces
    const name = clean(req.name) || ip;
    this.state.macs = this.state.macs.filter(x => x.ip !== ip).concat({ id, name, ip, added: new Date().toISOString() });
    this.save(); this.log({ caller: 'mac ' + name, cmd: 'codes pair', result: 'paired' });
    return { id, secret, name: this.state.serve.name };
  }

  // ---------- The Mac your agents use ----------
  send(host, obj) {
    return new Promise((resolve, reject) => {
      const c = net.createConnection({ host, port: PORT });
      let out = '';
      const t = setTimeout(() => { c.destroy(); reject(new Error('the Mac that keeps the keys did not answer: is it on, with Tailscale running?')); }, ASK_MS);
      c.on('connect', () => c.write(JSON.stringify(obj) + '\n'));
      c.on('data', d => { out += d; if (out.length > 65536) c.destroy(); });
      c.on('end', () => { clearTimeout(t); try { resolve(JSON.parse(out)); } catch { reject(new Error('no answer from the Mac that keeps the keys')); } });
      c.on('error', e => { clearTimeout(t); reject(new Error(`could not reach the Mac that keeps the keys (${e.code || e.message}): is it on, with Tailscale running?`)); });
    });
  }

  async pairWith(host, pairing, name) {
    if (!this.okHost(host)) throw new Error('give the Tailscale name or address of the Mac that keeps the keys');
    const r = await this.send(host, { v: 1, kind: 'pair', code: String(pairing ?? ''), name: clean(name) });
    if (r.error) throw new Error(r.error);
    if (typeof r.id !== 'string' || typeof r.secret !== 'string' || r.secret.length < 40) throw new Error('no proper answer from the Mac that keeps the keys');
    if (this.state.from) await this.store.unsealDel(FROM_SECRET[0], this.state.from.id).catch(() => {});
    await this.store.seal(FROM_SECRET[0], r.id, r.secret);
    this.state.from = { host, id: r.id, name: clean(r.name) || host, keys: [], added: new Date().toISOString() };
    this.save(); this.log({ caller: 'owner', cmd: 'codes from', result: 'paired with ' + this.state.from.name });
    await this.sync();
    return { paired: this.state.from.name, keys: this.state.from.keys.length, error: this.state.from.error };
  }

  async ask(kind, origin = '', username = '') {
    const f = this.state.from; if (!f) throw new Error('no Mac that keeps keys is paired');
    const secret = await this.store.unseal(FROM_SECRET[0], f.id);
    const ts = Date.now(), nonce = randomBytes(18).toString('base64url');
    const r = await this.send(f.host, { v: 1, kind, id: f.id, origin, username, ts, nonce, sig: sign(secret, [1, kind, f.id, origin, username, ts, nonce]) });
    if (r.error) throw new Error(r.error);
    const want = kind === 'code' ? sign(secret, ['code', nonce, r.code, r.left]) : sign(secret, ['list', nonce, r.keys]);
    if (!same(r.sig, want)) throw new Error('the answer was not signed by the Mac that keeps the keys');
    return r;
  }

  // Which logins the other Mac keeps keys for (names only), so sign-in knows to ask it.
  async sync() {
    const f = this.state.from; if (!f) return;
    try {
      const r = await this.ask('list');
      if (!Array.isArray(r.keys) || !r.keys.every(k => Array.isArray(k) && k.length === 2 && k.every(x => typeof x === 'string'))) throw new Error('bad list');
      f.keys = r.keys; f.synced = new Date().toISOString(); delete f.error;
    } catch (e) { f.error = e.message; }
    this.save();
  }
  has(origin, username) { return !!this.state.from?.keys?.some(([o, u]) => o === origin && u === username); }
  async code(origin, username) {
    const r = await this.ask('code', origin, username);
    if (!/^\d{6,8}$/.test(String(r.code)) || !(r.left > 0 && r.left <= 120)) throw new Error('a malformed code from the Mac that keeps the keys');
    return { code: String(r.code), left: r.left };
  }

  // ---------- Both ----------
  status() {
    const now = Date.now(), s = this.state, p = s.pending;
    return {
      keeps: s.serve ? { name: s.serve.name, host: s.serve.host, listening: !!this.server, keys: this.store.localKeys().length,
        pairing_open_minutes: p && p.until > now ? Math.ceil((p.until - now) / 60e3) : 0,
        macs: s.macs.map(m => ({ name: m.name, ip: m.ip, added: m.added, codes_today: s.given.filter(g => g.mac === m.id && g.at > now - 86400e3).length })) } : null,
      from: s.from ? { name: s.from.name, host: s.from.host, keys: s.from.keys.length, synced: s.from.synced, error: s.from.error } : null,
    };
  }
  // Stops both roles on this Mac: no more codes given, every paired Mac forgotten, and no more codes asked for.
  async stop() {
    const was = { kept_for: this.state.macs.map(m => m.name), served: !!this.state.serve, from: this.state.from?.name };
    for (const m of this.state.macs) await this.store.unsealDel(MAC_SECRET[0], m.id).catch(() => {});
    if (this.state.from) await this.store.unsealDel(FROM_SECRET[0], this.state.from.id).catch(() => {});
    this.state = { macs: [], given: [] }; this.save(); this.closeServer();
    this.log({ caller: 'owner', cmd: 'codes stop', result: 'ok' });
    return { stopped: true, ...was };
  }
}
