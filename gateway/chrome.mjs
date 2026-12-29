// Signing in inside the owner's everyday Chrome (vault browser chrome), through Vault's own add-on there (addon/).
// Chrome's debugging port stays shut: the add-on connects out to the gateway on 127.0.0.1 over a paired, encrypted line
// (addon/link.mjs) and can only do the steps of a sign-in, and type a document's number into the box that has the cursor
// on a page the owner has open (vault fill). What it finds comes back in a few fixed words, never the page.
// Same rules as for any other browser (outside.mjs): the owner allows it once, and some logins never go there.
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PORT, lineKeys, newSide, open, pairKeys, random, seal } from '../addon/link.mjs';
import { newPairing } from './codes.mjs';
import { okScheme, otherAccounts, ownersWay, pasteable, sameAsLine } from './fill.mjs';
import { savedFor } from './share.mjs';
import { accept, frame, reader } from './ws.mjs';

export const ADDON_ID = 'fgmbpjabgmjmabcfakenmoklimolbgeh';   // from the "key" in addon/manifest.json
const ADDON_VERSION = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../addon/manifest.json'), 'utf8')).version;
const SECRET = ['chrome line', 'secret'];   // a sealed name no saved site can have
const PAIR_MS = 10 * 60e3, PAIR_TRIES = 5, STRANGERS = 32, TYPE_MS = 1500, QUIET_MS = 70e3, LIMITS = { max: 32 << 10, flood: 1 << 20 }, SETTLE_MS = 10e3;
const same = (a, b) => { const x = Buffer.from(String(a ?? '')), y = Buffer.from(String(b ?? '')); return x.length === y.length && timingSafeEqual(x, y); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

export class ChromeLine {
  constructor({ dir, store, log = () => {}, port = Number(process.env.VAULT_CHROME_PORT) || PORT }) {
    this.file = join(dir, 'chrome.json'); this.store = store; this.log = log; this.port = port;
    this.pending = null; this.live = null; this.server = null; this.strangers = new Set(); this.id = 0; this.waiting = new Map();
  }
  get paired() { try { return !!JSON.parse(readFileSync(this.file, 'utf8')).paired; } catch { return false; } }
  get up() { return !!this.live; }
  // Does the add-on on the line know items (any field, dropdowns, payment frames, the two-step frame)? It says so when it
  // answers the first hello ("fills"). One from before says nothing, and is given only a document's number the old way.
  get items() { return (this.live?.fills || 1) >= 2; }
  get ownClear() { return (this.live?.fills || 1) >= 3; }   // it can be asked to empty only the vault's very own box
  start() { if (this.paired) this.listen().catch(() => setTimeout(() => this.start(), 5000).unref()); }   // another program may hold the port for now

  // Owner only. The code goes from the owner's terminal into the add-on's page: once, for 10 minutes, five tries.
  async pair() {
    this.pending = { code: newPairing(), until: Date.now() + PAIR_MS, tries: 0 };
    try { await this.listen(); } catch { this.pending = null; return { error: `another program is using port ${this.port} on this Mac, so Chrome can't reach the vault` }; }
    return { pairing: this.pending.code };
  }
  async stop() {
    const was = this.paired; this.pending = this.key = null; rmSync(this.file, { force: true });
    try { await this.store.unsealDel(...SECRET); } catch {}
    this.live?.end(); for (const s of this.strangers) s.end(); this.server?.close(); this.server = null; return { stopped: was ? 1 : 0 };
  }
  cut() { this.live?.end(); }   // in the middle of a sign-in too: the add-on then empties what was typed, and calls again later
  close() { this.cut(); this.server?.close(); }

  listen() {
    if (this.server) return Promise.resolve(); if (this.opening) return this.opening;
    const srv = http.createServer((q, a) => { a.statusCode = 404; a.end(); });
    srv.on('upgrade', (q, sock) => this.arrive(q, sock)); srv.headersTimeout = 5000;
    return this.opening = new Promise((y, n) => { srv.once('error', n); srv.listen(this.port, '127.0.0.1', () => { srv.off('error', n); srv.on('error', () => {}); this.server = srv; y(); }); }).finally(() => { this.opening = null; });
  }

  arrive(q, sock) {
    sock.on('error', () => {});
    const key = q.headers['sec-websocket-key'];
    if (q.headers.origin !== `chrome-extension://${ADDON_ID}` || !key) return sock.destroy();
    if (this.strangers.size >= STRANGERS) [...this.strangers][0].end();   // the oldest makes room, so nobody can hold every place
    sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept(key) + '\r\n\r\n');
    let queue = Promise.resolve(), out = Promise.resolve();
    const c = { line: null, step: null, over: false, say: text => { if (!sock.destroyed) sock.write(frame(text)); }, end: () => { c.over = true; sock.destroy(); }, last: text => { c.over = true; c.say(text); sock.end(); } };
    c.tell = obj => out = out.then(async () => c.say(await seal(c.line, obj))).catch(() => c.end());   // in order: messages are counted
    this.strangers.add(c); const late = setTimeout(() => { if (this.live !== c) c.end(); }, SETTLE_MS);
    sock.on('end', c.end); sock.setTimeout(QUIET_MS, c.end);   // the add-on is heard every 20 s
    sock.on('close', () => { c.over = true; clearTimeout(late); this.strangers.delete(c); if (this.live === c) { this.live = null; for (const [, w] of this.waiting) w.no(new Error('Chrome went away')); this.waiting.clear(); } });
    sock.on('data', reader({ ...LIMITS, masked: true, end: c.end, hear: text => { queue = queue.then(() => this.hear(c, text)).catch(c.end); } }));
  }

  async hear(c, text) {
    if (c.over) return;
    if (c.line) {
      const m = await open(c.line, text);   // throws unless the add-on sealed it, in order
      if (c.over) return;
      if (this.live !== c) {   // its first sealed words prove it is the paired add-on; an older line gives way
        this.live?.end(); this.live = c; this.strangers.delete(c);
      }
      if (m.id === c.hi && m.ok && typeof m.ok === 'object') c.fills = Number(m.ok.fills) || 1;
      const w = this.waiting.get(m.id); if (w) { this.waiting.delete(m.id); m.failed ? w.no(new Error('Chrome could not do that step')) : w.yes(m.ok); }
      return;
    }
    const m = JSON.parse(text);
    if (typeof m.hello === 'string' && m.hello.length >= 20 && m.hello.length < 100) {
      if (!this.paired) return c.last('{"unpaired":true}');   // so the add-on asks for a new code
      this.key ??= this.store.unseal(...SECRET); this.key.catch(() => { this.key = null; });   // opened once: any program can say hello, often
      const mine = random(18); c.line = await lineKeys(await this.key, m.hello, mine, 'vault');
      c.say(JSON.stringify({ hello: mine })); c.tell({ id: c.hi = ++this.id, op: 'hi', version: ADDON_VERSION }); return;
    }
    const p = this.pending;
    if (m.pair && !c.step) {
      if (!p || p.until < Date.now() || p.tries >= PAIR_TRIES) return c.last('{"closed":true}');
      p.tries++; const side = await newSide(); c.step = { p, k: await pairKeys(side, m.pair, p.code, m.pair, side.pub) };
      c.say(JSON.stringify({ pub: side.pub, proof: c.step.k.vaultProof })); return;
    }
    if (c.step && m.proof) {
      const { p: asked, k } = c.step; c.step = {};
      if (!k || this.pending !== asked || !same(m.proof, k.addonProof)) { this.log({ caller: 'chrome add-on', cmd: 'pair', result: 'refused: wrong code' }); return c.last('{"wrong":true}'); }
      this.pending = null; await this.store.seal(...SECRET, k.secret); this.key = Promise.resolve(k.secret);
      writeFileSync(this.file + '.new', JSON.stringify({ paired: new Date().toISOString() }), { mode: 0o600 }); renameSync(this.file + '.new', this.file);
      this.live?.end(); this.log({ caller: 'chrome add-on', cmd: 'pair', result: 'paired' }); return c.last('{"paired":true}');
    }
    c.end();
  }

  // on: the line it began on. One that was cut (the owner's stop) and came back is another one, and nothing goes on there.
  ask(op, args = {}, on = this.live, ms = 15000) {
    return new Promise((yes, no) => {
      if (!this.live || this.live !== on) return no(new Error('Chrome went away'));
      const id = ++this.id, t = setTimeout(() => { this.waiting.delete(id); no(new Error('Chrome did not answer in time')); }, ms);
      this.waiting.set(id, { yes: v => { clearTimeout(t); yes(v); }, no: e => { clearTimeout(t); no(e); } });
      this.live.tell({ id, op, args });
    });
  }
}

// The sign-in, in the same steps and the same words as in the vault's own browser (fill.mjs). resume: a tab where the
// password went in moments ago and the site wanted to check it is them; then only the code is typed.
const LEFT = 'in the tab that is open in the owner\'s Chrome', AGAIN = 'run the same vault login within 3 minutes, and the vault types the code';
export async function chromeLogin(line, store, { url, account, resume, check, allowHttpLocal }) {
  const on = line.live;
  // The code goes in only on the page the sign-in was left on, or one click from it: further on, a code may be for something
  // else ("type it to turn off two-factor"). Otherwise it starts over.
  if (resume && !(await line.ask('still', { tab: resume.tab }, on))) { await line.ask('done', { tab: resume.tab, close: true }, on); resume = null; }
  const { tab, none } = resume || await line.ask('open', { url }, on, 40000);
  if (none) return { result: 'no_browser', why: 'the owner\'s Chrome has no window open: ask them to open one' };
  const ask = (op, args = {}) => line.ask(op, { tab, ...args }, on);
  // Typing has a deadline, which the page checks: a busy one is asked again, and is never left to type after a stop.
  const act = async (op, args) => { if (op !== 'type') return ask(op, args); for (let i = 0; i < 8; i++) { const r = await ask(op, { ...args, until: Date.now() + TYPE_MS }); if (r !== 'late') return r; } return false; };
  let r = null;
  try {
    const entry = resume && store.find(resume.origin, resume.account)[0];
    r = resume ? entry ? await after(act, store, entry, resume.origin) : { result: 'no_login', origin: resume.origin } : await steps(act, store, { account, check, allowHttpLocal });
    return { ...r, tab };
  } finally {   // whatever happened, nothing the vault typed stays; its own tab goes too, unless a step in it is left
    await act('done', { close: !['needs_code', 'needs_tap', 'bot_check'].includes(r?.result) }).catch(() => {});
  }
}
// A step can miss while the tab goes from one page to the next; Chrome going away (or the owner's stop) ends it.
const between = e => { if (/went away/.test(e.message)) throw e; return {}; };
const IN_ADDRESS = 'this form would put the password in the page address, so the vault stopped it';

async function steps(act, store, { account, check, allowHttpLocal }) {
  let at = await act('look'); const origin = at.origin;
  const said = okScheme(origin, allowHttpLocal) && store.how(origin), way = said && !said.by && ownersWay(said, origin); if (way) return way;   // the owner's own word on this site (vault how) comes first
  if (!at.user && !at.pw) return { result: 'not_found', why: 'no sign-in boxes on this page', origin };
  if (!okScheme(origin, allowHttpLocal)) return { result: 'refused', why: 'not a secure (https) page', origin };
  const entries = store.find(origin, account);
  if (!entries.length) { const sisters = savedFor(store, origin); return otherAccounts(store, origin, account) || { result: 'no_login', origin, ...(sisters.length ? { saved_for: sisters, reply: pasteable(origin) && pasteable(sisters[0]) ? sameAsLine(origin, sisters[0]) : undefined } : {}), why: 'no saved login for this exact site' + (sisters.length ? '. A login is saved for another address of the same site (saved_for): if that address has a sign-in page of its own, give that page as url=' : '') }; }
  if (entries.length > 1) return { result: 'which_account', origin, accounts: entries.map(e => e.username) };
  const entry = entries[0];
  const no = await check(entry); if (no) return { result: 'vault_only', origin, why: no };
  const human = { result: 'bot_check', origin, why: `the site wants "verify you are human": a person has to do it, ${LEFT}` };
  const passed = async () => { for (let i = 0; i < 16; i++) { if (!(await act('state')).check) return true; await sleep(500); } return false; };

  if (at.user && !(await act('type', { what: 'user', value: entry.username, origin }))) return { result: 'refused', why: 'the name box did not take the name, or its form sends to another site', origin };
  if (!at.pw) {   // the name first, then the password on the next screen
    if (!(await passed())) return human;
    await act('send', { what: 'user' });
    for (let i = 0; i < 25 && !at.pw; i++) { await sleep(400); at = await act('look').catch(between); }
    if (!at.pw) return { result: 'not_signed_in', why: 'no password box appeared after the name: the site may be asking for something else first, or waiting for the tab to be the one in front', origin };
    await sleep(900); at = await act('look');   // it may still be sliding in, or be drawn again
    if (at.origin !== origin || !at.pw) return { result: 'refused', why: 'the page moved on before the password was typed', origin };
  }
  if (at.sendsTo.some(o => o !== origin)) return { result: 'refused', why: 'this form would send the password to another site', origin };
  let secret = await store.secret(origin, entry.username);
  const late = await check(entry, secret); if (late) { secret = null; return { result: 'vault_only', origin, why: late }; }
  const typed = await act('type', { what: 'pw', value: secret, origin }); secret = null;
  if (!typed) return { result: 'refused', why: 'the password box did not take the password; nothing was left on the page', origin };
  if (!(await passed())) return human;
  const now = await act('state'); let code = false;   // both on one page
  if (now.codeBox && now.kind !== 'sent' && store.hasCode(origin, entry.username)) code = await act('type', { what: 'code', value: await fresh(store, entry), origin });
  if (!(await act('send', { what: 'pw' }))) return { result: 'refused', why: IN_ADDRESS, origin, account: entry.username };
  return after(act, store, entry, origin, code);
}

// Once the password is sent: where the site goes from there, with the code typed if it asks and the vault has the key.
async function after(act, store, entry, origin, typed = false) {
  const who = { origin, account: entry.username }, hasKey = store.hasCode(origin, entry.username);
  let now = {}, calm = 0, left = Date.now() + 14000;   // calm: since when nothing is asked. As at home (held, in fill.mjs), only a look that saw otherwise is a no
  for (;;) {
    await sleep(400); const at = Date.now(); try { now = await act('state'); } catch (e) { between(e); calm = 0; if (at > left + 10e3) break; continue; }
    if (now.blocked) return { result: 'refused', why: IN_ADDRESS, ...who };
    if (now.codeBox && !typed && !now.pw) {
      if (!['app', 'ask'].includes(now.kind) || !hasKey || now.origin !== origin) return { result: 'needs_code', ...who, authenticator: hasKey, why: `the password was accepted and the site wants a one-time code, ${LEFT}. Get the code (an email: from the inbox if you can read it; a text or an app: ask the owner) and type it there with your own browser tool` + (hasKey ? `. Or, if the page offers an authenticator app instead, pick it, then ${AGAIN}` : '') };
      if (!(await act('type', { what: 'code', value: await fresh(store, entry), origin }))) return { result: 'refused', why: 'the code box did not take the code', ...who };
      typed = true; await act('send', { what: 'code' }).catch(() => {}); calm = 0; left = Date.now() + 14000; continue;
    }
    if (now.check) return { result: 'bot_check', ...who, why: `the site wants "verify you are human": a person has to do it, ${LEFT}` };
    if (now.pw || !now.pwGone || now.codeBox) { calm = 0; if (at > left) break; continue; }
    calm ||= Date.now(); if (at - calm < 1200) continue;
    if (now.error) return { result: 'failed', ...who, why: 'after the password the site answered with an error page, so this may not have worked. Look at the site there, then try again' };
    if (now.tap) return { result: 'needs_tap', ...who, why: `the password was accepted, and the site waits for a tap on the owner's phone. Ask the owner to approve it there; the page is ${LEFT}` };
    if (now.kind && hasKey && !typed) return { result: 'needs_code', ...who, authenticator: true, why: `the password was accepted, but the page may still ask how to check it is you, ${LEFT}. Look at it. If it asks, pick the authenticator app, then ${AGAIN}. If it doesn't, the sign-in is done` };
    return { result: 'signed_in', ...who, ...(typed ? { two_step: 'authenticator code, typed by the vault' } : {}) };
  }
  return { result: 'not_signed_in', ...who, why: typed && now.codeBox ? 'the site did not take the authenticator code: the saved key may be wrong (the owner can save it again with vault 2fa)' : 'the password box is still there: wrong password, a code, or a bot check' };
}
async function fresh(store, { origin, username }) {   // a code about to run out may be stale when the site checks it
  const c = await store.code(origin, username); if (c.left >= 4) return c.code;
  await sleep(c.left * 1000 + 500); return (await store.code(origin, username)).code;
}

// A saved value (a document's number, a card's expiry, a line of an address) into the box that has the cursor, on the one
// tab of the owner's Chrome that is on that address (vault fill in=chrome). The add-on checks the site and the box and
// types in one step, and answers in one fixed word. how: what kind of value it is (gateway/items.mjs toType).
// As for a password, the typing has a deadline the page checks, and a busy page is asked again. clear: empty what it typed.
// look: only ask whether there is such a tab and such a box, so the value stays in the vault until there is.
// frames: the vault's list of payment companies' form frames. A box in one of those, directly below a page of the allowed
// site, is typed into as well (the add-on checks all of that inside the frame: addon/page.js framed).
// on: the add-on that was on the line when the look was made, so the look and the typing are of one add-on.
// ends: for a value that can pay, the moment the owner's yes runs out. No try, and no deadline given to the page, goes
// past it: the page types only before its deadline, so nothing is typed after that moment however late the add-on wakes.
export async function chromeFill(line, { url, origin, value, clear = false, look = false, how, frames, on = line.live, ends, own }) {
  for (let i = 0; i < 8; i++) {
    if (ends !== undefined && Date.now() >= ends) return 'expired';
    const r = await line.ask('fill', { url, origin, value, clear, look, how, frames, own, until: Math.min(Date.now() + TYPE_MS, ends ?? Infinity) }, on); if (r !== 'late') return String(r);
  }
  return ends !== undefined && Date.now() >= ends ? 'expired' : 'late';
}
