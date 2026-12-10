// Authenticator codes from another Mac you own, over Tailscale.
//
// The Mac that keeps the keys runs `vault codes serve`; the Mac your agents use runs `vault codes from <that Mac>`
// and types the pairing code the key Mac shows. After that, when a site asks the agents' Mac for a code and it has no
// key of its own for that login, its vault asks the key Mac, which makes the code from its own sealed key and sends
// back only the code. The key never leaves the key Mac. Only keys saved there while it keeps keys for other Macs
// (vault 2fa after vault codes serve) are shared.
//
// Pairing never sends the pairing code. The two vaults do an X25519 key exchange, and each proves it knows the code
// with a key derived from the exchange and the code; the secret they keep comes out of the same derivation. Someone in
// the middle (say, a fake `tailscale` that points at itself) learns nothing, and one who only pretends to be a side
// can't finish. Each pairing code works once, for 10 minutes, and 5 tries.
// After pairing, every request and answer is encrypted and authenticated with keys from that secret (AES-256-GCM),
// carries the time and a one-off number so it can't be replayed, and is answered only for the paired Mac's Tailscale
// address. An answer that isn't authenticated never reaches an agent as text. The key Mac logs every code it gives
// (never the code), gives at most LIMITS of them, and stops with `vault lock` or `vault codes stop` there.
// What this can't do: the key Mac can't see which page a code is for, so anyone who controls the agents' Mac can ask
// it for codes, up to the limits. The gain is that the keys are elsewhere, every code is logged there, and one command
// there cuts the agents' Mac off.
import net from 'node:net';
import { createCipheriv, createDecipheriv, createHmac, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const PORT = Number(process.env.VAULT_CODES_PORT) || 47465;
export const LIMITS = { perMacPerHour: 30, perSitePerHour: 10 };
const SKEW = 30e3, PAIR_MS = 10 * 60e3, PAIR_TRIES = 5, ASK_MS = 6000, TICK_MS = 30e3, SYNC_EVERY = 20, SYNC_GAP = 60e3, REFUSALS_LOGGED = 20;

// Tailscale gives every device an address in 100.64.0.0/10.
export const isTailnet = ip => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(String(ip || ''));
const plainIp = a => String(a || '').replace(/^::ffff:/, '');
const same = (a, b) => { const x = Buffer.from(String(a ?? '')), y = Buffer.from(String(b ?? '')); return x.length === y.length && timingSafeEqual(x, y); };
const clean = s => String(s ?? '').replace(/[^\p{L}\p{N} ._'-]/gu, '').slice(0, 60).trim();
const b64 = b => Buffer.from(b).toString('base64url');
// A pairing code: 12 letters and digits that can't be mixed up (no I, O, 0, 1), 60 bits, shown as XXXX-XXXX-XXXX.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const newPairing = () => [...randomBytes(12)].map(b => ALPHABET[b & 31]).join('').match(/.{4}/g).join('-');
export const normPairing = s => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const MAC_SECRET = 'codes mac', FROM_SECRET = 'codes from';   // sealed names; no saved site can have a space in its name

// ---------- Pairing: X25519, and proofs keyed by the exchange and the pairing code ----------
const SPKI = Buffer.from('302a300506032b656e032100', 'hex');
export const newSide = () => { const k = generateKeyPairSync('x25519'); return { priv: k.privateKey, pub: b64(k.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)) }; };
export function pairKeys(side, otherPub, code, a, b) {
  const raw = Buffer.from(String(otherPub ?? ''), 'base64url');
  if (raw.length !== 32) throw new Error('bad pairing message');
  const shared = diffieHellman({ privateKey: side.priv, publicKey: createPublicKey({ key: Buffer.concat([SPKI, raw]), format: 'der', type: 'spki' }) });
  const t = 'vault codes pair 2|' + a + '|' + b;
  const k = Buffer.from(hkdfSync('sha256', shared, normPairing(code), t, 96));
  return { keyMacProof: b64(createHmac('sha256', k.subarray(0, 32)).update('key mac|' + t).digest()),
    agentMacProof: b64(createHmac('sha256', k.subarray(32, 64)).update('agents mac|' + t).digest()), secret: b64(k.subarray(64)) };
}

// ---------- After pairing: sealed requests and answers ----------
const subkey = (secret, what) => Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'base64url'), '', 'vault codes ' + what, 32));
export function seal(secret, what, aad, obj) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', subkey(secret, what), iv); c.setAAD(Buffer.from(JSON.stringify(aad)));
  const box = Buffer.concat([c.update(JSON.stringify(obj)), c.final()]);
  return { iv: b64(iv), box: b64(box), tag: b64(c.getAuthTag()) };
}
export function open(secret, what, aad, m) {
  try {
    const d = createDecipheriv('aes-256-gcm', subkey(secret, what), Buffer.from(String(m.iv), 'base64url')); d.setAAD(Buffer.from(JSON.stringify(aad)));
    d.setAuthTag(Buffer.from(String(m.tag), 'base64url'));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(String(m.box), 'base64url')), d.final()]).toString('utf8'));
  } catch { return null; }
}
export const request = (secret, id, body, ts = Date.now(), nonce = randomBytes(18).toString('base64url')) => ({ v: 2, id, ts, nonce, ...seal(secret, 'requests', [2, id, ts, nonce], body) });

// Is this request from a paired Mac, sealed by it, fresh and not seen before? Returns { mac, secret, body } or { error }
// (the error is for the key Mac's log; the asker only hears that it was refused).
export async function checkAsk(req, { macs, ip, now = Date.now(), seen, secretOf }) {
  if (!req || req.v !== 2) return { error: 'bad request' };
  const m = (macs || []).find(x => x.id === req.id);
  if (!m) return { error: 'a Mac that is not paired here' };
  if (plainIp(ip) !== m.ip) return { error: 'another address than the paired Mac' };
  if (typeof req.ts !== 'number' || Math.abs(now - req.ts) > SKEW) return { error: 'a request too old (check both Macs set their clocks automatically)' };
  if (typeof req.nonce !== 'string' || req.nonce.length < 16 || seen.has(req.nonce)) return { error: 'a request seen before' };
  const secret = await secretOf(m.id);
  const body = open(secret, 'requests', [2, req.id, req.ts, req.nonce], req);
  if (!body || !['code', 'list'].includes(body.kind)) return { error: 'a request not sealed by the paired Mac' };
  seen.set(req.nonce, now + 2 * SKEW);
  return { mac: m, secret, body };
}

export class Codes {
  constructor({ dir, store, log = () => {}, allowLocal = false }) {
    this.file = join(dir, 'codes.json'); this.store = store; this.logTo = log; this.allowLocal = allowLocal;
    try { this.state = JSON.parse(readFileSync(this.file, 'utf8')); } catch { this.state = {}; }
    if (!this.state || typeof this.state !== 'object') this.state = {};
    this.state.macs ||= []; this.state.given ||= [];
    this.pending = null;   // { code, until, tries }: in memory only; a restart closes an open pairing
    this.seen = new Map(); this.server = null; this.listening = null; this.timer = null; this.ticks = 0; this.lastSync = 0;
    this.refusals = { hour: 0, n: 0 };
  }
  save() { const t = this.file + '.tmp'; writeFileSync(t, JSON.stringify(this.state, null, 1), { mode: 0o600 }); renameSync(t, this.file); }
  log(rec) { this.logTo(rec); }
  // Refusals come from anyone on the tailnet: log at most REFUSALS_LOGGED an hour, so they can't push real lines out.
  logRefusal(rec) {
    const h = Math.floor(Date.now() / 3600e3);
    if (this.refusals.hour !== h) this.refusals = { hour: h, n: 0 };
    if (++this.refusals.n <= REFUSALS_LOGGED) this.logTo(rec);
    else if (this.refusals.n === REFUSALS_LOGGED + 1) this.logTo({ caller: 'other mac', cmd: 'codes', result: 'more refusals this hour, not logged' });
  }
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
    if (this.server && this.server.host === host) return Promise.resolve();
    if (this.listening) return this.listening.then(() => this.listen(host));   // one at a time (the retry timer and serve)
    this.closeServer();
    this.listening = new Promise((resolve, reject) => {
      const srv = net.createServer(conn => this.onConn(conn));
      srv.host = host;
      srv.once('error', e => reject(new Error(`could not listen on ${host} port ${PORT} (${e.code || 'error'}): is Tailscale on?`)));
      srv.listen(PORT, host, () => { srv.on('error', () => {}); this.server = srv; resolve(); });
    }).finally(() => { this.listening = null; });
    return this.listening;
  }

  // Turns on keeping keys for other Macs, and opens a pairing for 10 minutes.
  async serve(host, name) {
    if (!this.okHost(host)) throw new Error("that is not this Mac's Tailscale address (100.x.y.z): is Tailscale on?");
    await this.listen(host);
    const code = newPairing();
    this.state.serve = { host, port: PORT, name: clean(name) || host };
    this.pending = { code, until: Date.now() + PAIR_MS, tries: 0 };
    this.save();
    return { pairing: code, host, port: PORT, keys: this.store.sharedKeys().length };
  }

  // One connection: one request and its answer, or the two steps of a pairing.
  onConn(conn) {
    const ip = plainIp(conn.remoteAddress);
    let buf = '', busy = false, step = 0, pair = null;
    conn.on('error', () => {});
    conn.setTimeout(10000, () => conn.destroy());
    if (!this.okHost(ip)) return conn.destroy();
    const reply = obj => { if (!conn.destroyed) conn.write(JSON.stringify(obj) + '\n'); };
    conn.on('data', async d => {
      buf += d;
      if (buf.length > 4096) { reply({ refused: true }); return conn.destroy(); }
      if (busy) return;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let msg; try { msg = JSON.parse(line); } catch { reply({ refused: true }); return conn.end(); }
        busy = true;
        try {
          if (step === 0 && msg && msg.v === 2 && msg.kind === 'pair') { const r = this.pairStart(msg, ip); pair = r.pair; reply(r.answer); step = 1; if (!pair) return conn.end(); }
          else if (step === 1 && pair) { reply(await this.pairFinish(pair, msg, ip)); return conn.end(); }
          else if (step === 0) { reply(await this.answer(msg, ip)); return conn.end(); }
          else { reply({ refused: true }); return conn.end(); }
        } catch { reply({ refused: true }); return conn.end(); }
        finally { busy = false; }
      }
    });
  }

  async answer(req, ip) {
    if (!this.state.serve) return { refused: true };
    const now = Date.now();
    for (const [n, t] of this.seen) if (t < now) this.seen.delete(n);
    const ok = await checkAsk(req, { macs: this.state.macs, ip, now, seen: this.seen, secretOf: id => this.store.unseal(MAC_SECRET, id) });
    if (ok.error) { this.logRefusal({ caller: 'other mac ' + ip, cmd: 'codes', result: 'refused: ' + ok.error }); return { refused: true }; }
    const { mac: m, secret, body } = ok;
    const answer = obj => seal(secret, 'answers', ['answer', req.nonce], obj);
    if (body.kind === 'list') return answer({ keys: this.store.sharedKeys() });
    const origin = String(body.origin ?? ''), username = String(body.username ?? '');
    const refuse = why => { this.log({ caller: 'mac ' + m.name, cmd: 'codes code', origin: origin.slice(0, 200), result: 'refused: ' + why }); return answer({ error: why }); };
    if (this.store.locked) return refuse('the vault on the Mac that keeps the keys is locked');
    if (!this.store.sharedHas(origin, username)) return refuse('no shared authenticator key for that login on the Mac that keeps the keys');
    this.state.given = this.state.given.filter(g => g.at > now - 86400e3);
    const hour = this.state.given.filter(g => g.at > now - 3600e3);
    if (hour.filter(g => g.mac === m.id).length >= LIMITS.perMacPerHour) return refuse(`at most ${LIMITS.perMacPerHour} codes an hour`);
    if (hour.filter(g => g.origin === origin).length >= LIMITS.perSitePerHour) return refuse(`at most ${LIMITS.perSitePerHour} codes an hour for one site`);
    const { code, left } = await this.store.localCode(origin, username);
    this.state.given.push({ at: now, mac: m.id, origin }); this.save();
    this.log({ caller: 'mac ' + m.name, cmd: 'codes code', origin, result: 'given' });
    return answer({ code, left });
  }

  pairStart(msg, ip) {
    const p = this.pending;
    if (!this.state.serve || !p || Date.now() > p.until) { this.logRefusal({ caller: 'other mac ' + ip, cmd: 'codes pair', result: 'refused: no pairing open' }); return { answer: { refused: true, pairing: 'closed' } }; }
    if (++p.tries > PAIR_TRIES) { this.pending = null; return { answer: { refused: true, pairing: 'closed' } }; }   // every try counts, finished or not
    const side = newSide();
    let keys; try { keys = pairKeys(side, msg.a, p.code, msg.a, side.pub); } catch { return { answer: { refused: true } }; }
    return { pair: { keys, name: clean(msg.name) }, answer: { b: side.pub, proof: keys.keyMacProof } };
  }
  async pairFinish(pair, msg, ip) {
    if (!this.pending || !same(msg?.proof, pair.keys.agentMacProof)) {
      if (this.pending && this.pending.tries >= PAIR_TRIES) this.pending = null;
      this.logRefusal({ caller: 'other mac ' + ip, cmd: 'codes pair', result: 'refused: wrong pairing code' });
      return { refused: true, pairing: 'wrong' };
    }
    this.pending = null;
    const id = randomBytes(9).toString('base64url');
    await this.store.seal(MAC_SECRET, id, pair.keys.secret);
    for (const old of this.state.macs.filter(x => x.ip === ip)) await this.store.unsealDel(MAC_SECRET, old.id).catch(() => {});   // pairing again replaces
    const name = pair.name || ip;
    this.state.macs = this.state.macs.filter(x => x.ip !== ip).concat({ id, name, ip, added: new Date().toISOString() });
    this.save(); this.log({ caller: 'mac ' + name, cmd: 'codes pair', result: 'paired' });
    return { id, name: this.state.serve.name };
  }

  // ---------- The Mac your agents use ----------
  // A conversation of one or two lines with the key Mac. Unauthenticated text from the network is never passed on.
  talk(host, first, next) {
    return new Promise((resolve, reject) => {
      const c = net.createConnection({ host, port: PORT });
      let buf = '', step = 0;
      const t = setTimeout(() => { c.destroy(); reject(new Error('the Mac that keeps the keys did not answer: is it on, with Tailscale running?')); }, ASK_MS);
      const done = (f, v) => { clearTimeout(t); c.destroy(); f(v); };
      c.on('connect', () => c.write(JSON.stringify(first) + '\n'));
      c.on('data', d => {
        buf += d; if (buf.length > 65536) return done(reject, new Error('the Mac that keeps the keys gave no proper answer'));
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          let m; try { m = JSON.parse(line); } catch { return done(reject, new Error('the Mac that keeps the keys gave no proper answer')); }
          if (step++ === 0 && next) { let n; try { n = next(m); } catch (e) { return done(reject, e); } if (n) { c.write(JSON.stringify(n.send) + '\n'); next = n.then; continue; } }
          return done(resolve, m);
        }
      });
      c.on('end', () => done(reject, new Error('the Mac that keeps the keys gave no proper answer')));
      c.on('error', e => done(reject, new Error(`could not reach the Mac that keeps the keys (${e.code || 'error'}): is it on, with Tailscale running?`)));
    });
  }

  async pairWith(host, code, name) {
    if (!this.okHost(host)) throw new Error('give the Tailscale name or address of the Mac that keeps the keys');
    if (normPairing(code).length !== 12) throw new Error('a pairing code has 12 letters and digits, like ABCD-EFGH-JKLM');
    const side = newSide(); let keys = null;
    const r = await this.talk(host, { v: 2, kind: 'pair', a: side.pub, name: clean(name) }, m => {
      if (m.pairing === 'closed') throw new Error('no pairing is open there: run vault codes serve on the Mac that keeps the keys for a new pairing code');
      keys = pairKeys(side, m.b, code, side.pub, m.b);
      if (!same(m.proof, keys.keyMacProof)) throw new Error('wrong pairing code, or that is not the Mac showing it. Nothing was paired');
      return { send: { proof: keys.agentMacProof } };
    });
    if (r.pairing === 'wrong') throw new Error('wrong pairing code. Nothing was paired');
    if (!keys || typeof r.id !== 'string' || r.id.length > 40) throw new Error('the Mac that keeps the keys gave no proper answer. Nothing was paired');
    if (this.state.from) await this.store.unsealDel(FROM_SECRET, this.state.from.id).catch(() => {});
    await this.store.seal(FROM_SECRET, r.id, keys.secret);
    this.state.from = { host, id: r.id, name: clean(r.name) || host, keys: [], added: new Date().toISOString() };
    this.save(); this.log({ caller: 'owner', cmd: 'codes from', result: 'paired' });
    await this.sync();
    return { paired: this.state.from.name, keys: this.state.from.keys.length, error: this.state.from.error };
  }

  async ask(body) {
    const f = this.state.from; if (!f) throw new Error('no Mac that keeps keys is paired');
    const secret = await this.store.unseal(FROM_SECRET, f.id);
    const req = request(secret, f.id, body);
    const r = await this.talk(f.host, req);
    if (r.refused) throw new Error('the Mac that keeps the keys refused this Mac (vault codes there shows why; pair again if needed)');
    const a = open(secret, 'answers', ['answer', req.nonce], r);
    if (!a) throw new Error('the Mac that keeps the keys gave no proper answer');
    if (typeof a.error === 'string') throw new Error(clean(a.error).slice(0, 120) || 'refused');   // from the paired vault, still kept short and plain
    return a;
  }

  // Which logins the other Mac keeps keys for (names only), so sign-in knows to ask it.
  async sync() {
    const f = this.state.from; if (!f) return;
    this.lastSync = Date.now();
    try {
      const r = await this.ask({ kind: 'list' });
      if (!Array.isArray(r.keys) || r.keys.length > 5000 || !r.keys.every(k => Array.isArray(k) && k.length === 2 && k.every(x => typeof x === 'string' && x.length < 600))) throw new Error('the Mac that keeps the keys gave no proper answer');
      f.keys = r.keys; f.synced = new Date().toISOString(); delete f.error;
    } catch (e) { f.error = e.message; }
    this.save();
  }
  // At a code step with no key known: check the other Mac's list again, at most once a minute.
  async syncSoon() { if (this.state.from && Date.now() - this.lastSync > SYNC_GAP) await this.sync(); }
  has(origin, username) { return !!this.state.from?.keys?.some(([o, u]) => o === origin && u === username); }
  async code(origin, username) {
    const t0 = Date.now();
    const r = await this.ask({ kind: 'code', origin, username });
    if (!/^\d{6,8}$/.test(String(r.code)) || !(r.left > 0 && r.left <= 120)) throw new Error('the Mac that keeps the keys gave no proper answer');
    return { code: String(r.code), left: r.left - Math.ceil((Date.now() - t0) / 1000) };   // the seconds the trip took are gone
  }

  // ---------- Both ----------
  status() {
    const now = Date.now(), s = this.state, p = this.pending;
    return {
      keeps: s.serve ? { name: s.serve.name, host: s.serve.host, listening: !!this.server, keys: this.store.sharedKeys().length,
        pairing_open_minutes: p && p.until > now && p.tries < PAIR_TRIES ? Math.ceil((p.until - now) / 60e3) : 0,
        macs: s.macs.map(m => ({ name: m.name, ip: m.ip, added: m.added, codes_today: s.given.filter(g => g.mac === m.id && g.at > now - 86400e3).length })) } : null,
      from: s.from ? { name: s.from.name, host: s.from.host, keys: s.from.keys.length, synced: s.from.synced, error: s.from.error } : null,
    };
  }
  // Stops both roles on this Mac: no more codes given, every paired Mac forgotten, and no more codes asked for.
  async stop() {
    const was = { kept_for: this.state.macs.map(m => m.name), served: !!this.state.serve, from: this.state.from?.name };
    for (const m of this.state.macs) await this.store.unsealDel(MAC_SECRET, m.id).catch(() => {});
    if (this.state.from) await this.store.unsealDel(FROM_SECRET, this.state.from.id).catch(() => {});
    this.state = { macs: [], given: [] }; this.pending = null; this.save(); this.closeServer();
    this.log({ caller: 'owner', cmd: 'codes stop', result: 'ok' });
    return { stopped: true, ...was };
  }
}
