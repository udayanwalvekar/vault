// The vault gateway: the only door. Agents send one JSON request per connection over a private socket.
// Replies say what happened. They never carry a password.
import net from 'node:net';
import { appendFileSync, chmodSync, existsSync, rmSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Browser } from './browser.mjs';
import { Tab, TYPED } from './tab.mjs';
import { Store } from './store.mjs';
import { login, originOf } from './fill.mjs';

const DIR = process.env.VAULT_DIR || join(homedir(), '.agent-vault');
const ALLOW_HTTP_LOCAL = process.env.VAULT_ALLOW_HTTP_LOCAL === '1';   // tests only
const CAPS = { perHour: ALLOW_HTTP_LOCAL ? 100 : 15, perSitePerHour: 2 };   // so a confused agent can't lock an account (tests run more)
// The installed version, for status (the updater reads it to wait for a quiet moment).
const VERSION = (() => { try { return readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'VERSION'), 'utf8').trim(); } catch { return 'dev'; } })();
let lastUsed = Date.now();   // the last agent command, so an update never restarts the browser mid-task
const LOCKED = { result: 'locked', why: 'the vault is locked; only its owner can open it (vault unlock)' };
mkdirSync(DIR, { recursive: true, mode: 0o700 });
const LOG = join(DIR, 'log.jsonl');
const SOCK = process.env.VAULT_SOCK || join(DIR, 'gateway.sock');   // macOS socket paths must stay under 104 characters

// Nothing an agent gets back, and nothing in the log, may carry a password the vault typed: as typed, URL-encoded,
// form-encoded, JSON-escaped or HTML-escaped. A page can echo what was typed, or a form can put it in the address.
const hidden = '[hidden by vault]';
function variants(s) {
  const html = s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return [...new Set([s, encodeURIComponent(s), new URLSearchParams({ x: s }).toString().slice(2), JSON.stringify(s).slice(1, -1), html])]
    .filter(v => v.length >= 3).sort((a, b) => b.length - a.length);
}
function redact(v) {
  if (typeof v === 'string') { for (const s of TYPED) for (const f of variants(s)) if (v.includes(f)) v = v.split(f).join(hidden); return v; }
  if (Array.isArray(v)) return v.map(redact);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redact(x)]));
  return v;
}
const log = rec => { appendFileSync(LOG, JSON.stringify(redact({ ts: new Date().toISOString(), ...rec })) + '\n'); chmodSync(LOG, 0o600); };

const store = await new Store(join(DIR, 'store')).open();
await store.selfTest();
const browser = await new Browser({ profile: join(DIR, 'profile'), headless: process.env.VAULT_HEADED !== '1' }).start();
const tabs = new Map(); let nextTab = 1;
// { at, origin } for the caps, kept on disk so a restart doesn't reset them.
const CAPS_FILE = join(DIR, 'caps.json');
const fills = (() => { try { return JSON.parse(readFileSync(CAPS_FILE, 'utf8')); } catch { return []; } })();
const saveFills = () => writeFileSync(CAPS_FILE, JSON.stringify(fills), { mode: 0o600 });

// Total sign-ins count every try. The per-site limit counts only tries that may have been a wrong password,
// since those are what lock an account; a code step or a bot check is not a wrong password.
function capped(origin) {
  const hourAgo = Date.now() - 3600e3;
  while (fills.length && fills[0].at < hourAgo) fills.shift();
  if (fills.length >= CAPS.perHour) return 'at most ' + CAPS.perHour + ' sign-ins an hour';
  if (fills.filter(f => f.origin === origin && f.failed).length >= CAPS.perSitePerHour) return 'at most ' + CAPS.perSitePerHour + ' failed tries per site an hour, so the account does not lock';
  return null;
}

const tabOf = id => { const t = tabs.get(Number(id)); if (!t) throw new Error('no such tab: ' + id); if (t.busy) throw new Error('busy: the vault is signing in on this tab'); return t; };

const COMMANDS = {
  async open({ url }) {
    const t = await Tab.create(browser, nextTab++, ALLOW_HTTP_LOCAL);
    if (!t.allowed(url)) { await t.close(); throw new Error('only https:// pages can be opened'); }
    tabs.set(t.id, t); return { tab: t.id, url: await t.goto(url) };
  },
  async goto({ tab, url }) { return { url: await tabOf(tab).goto(url) }; },
  async see({ tab }) { return tabOf(tab).see(); },
  async click({ tab, ref }) { return { url: await tabOf(tab).click(Number(ref)) }; },
  async type({ tab, ref, text }) { await tabOf(tab).type(Number(ref), String(text)); return { ok: true }; },
  async press({ tab, key }) { await tabOf(tab).press(key); return { ok: true }; },
  async tick({ tab }) { return tabOf(tab).tick(); },
  async close({ tab }) { const t = tabOf(tab); await t.close(); tabs.delete(t.id); return { ok: true }; },
  async tabs() { return { tabs: await Promise.all([...tabs.values()].map(async t => ({ tab: t.id, url: await t.url().catch(() => '?') }))) }; },
  async status() { return { version: VERSION, locked: store.locked, logins: store.index().length, tabs: tabs.size, idle: Math.round((Date.now() - lastUsed) / 1000) }; },
  async lock() { await store.lock(); return { locked: true }; },
  // The log, for "what did agents sign in to?" It never holds a password.
  async log({ lines = 50 }) { let t = ''; try { t = readFileSync(LOG, 'utf8'); } catch {} return { log: t.trim().split('\n').slice(-Math.min(Number(lines) || 50, 500)) }; },
  async login({ tab, account }) {
    if (store.locked) return LOCKED;
    const t = tabOf(tab);
    const origin = originOf(await t.url());
    const cap = capped(origin); if (cap) return { result: 'capped', why: cap };
    const attempt = { at: Date.now(), origin }; fills.push(attempt); saveFills();
    t.busy = true;   // the agent is paused on this tab while the vault types
    try {
      let r = await login(t, store, { account, allowHttpLocal: ALLOW_HTTP_LOCAL });
      // A page that asks for a one-time code after the password is not "signed in" yet, whatever it looks like.
      if (r.result === 'signed_in' || r.result === 'not_signed_in') {
        const code = await t.codeBox().catch(() => null);
        if (code) r = { ...r, result: 'needs_code', ref: code, why: 'the password was accepted and the site sent a one-time code (email, text or app). Get the code, vault type it into this ref, then press Enter' };
        else if ((await t.challengeFrames().catch(() => [])).length && !(await t.tokenPresent().catch(() => false)))
          r = { ...r, result: 'bot_check', why: 'the site wants "verify you are human": run tick, then login again' };
      }
      if (r.result === 'not_signed_in') { attempt.failed = true; saveFills(); }
      return r;
    }
    finally { t.busy = false; }
  },
};

if (existsSync(SOCK)) rmSync(SOCK);
const server = net.createServer(conn => {
  let buf = ''; let handled = false;
  conn.on('error', () => {});                       // a caller that hangs up early must not stop the gateway
  conn.setTimeout(120000, () => conn.destroy());
  conn.on('data', async d => {
    if (handled) return;
    buf += d;
    if (buf.length > 65536) { handled = true; return conn.end(JSON.stringify({ error: 'request too large' }) + '\n'); }
    const i = buf.indexOf('\n'); if (i < 0) return;
    handled = true;                                  // one request per connection, run once
    let req; try { req = JSON.parse(buf.slice(0, i)); } catch { return conn.end(JSON.stringify({ error: 'bad request' }) + '\n'); }
    const { cmd, caller = 'unknown', ...args } = req;
    const fn = Object.hasOwn(COMMANDS, cmd) ? COMMANDS[cmd] : null;
    if (fn && !['status', 'log'].includes(cmd)) lastUsed = Date.now();
    let res;
    if (!fn) res = { error: 'unknown command: ' + cmd + '. Commands: ' + Object.keys(COMMANDS).join(', ') + '. There is no way to run code in a page.' };
    else { try { res = await fn(args); } catch (e) { res = { error: e.message }; } }
    if (!['see', 'tabs', 'status', 'log'].includes(cmd)) log({ caller: String(caller).slice(0, 80), cmd: String(cmd).slice(0, 40), tab: args.tab, url: args.url ? originOf(args.url) : undefined, result: res.result || (res.error ? 'error: ' + res.error : 'ok'), origin: res.origin });
    if (!conn.destroyed) conn.end(JSON.stringify(redact(res)) + '\n');
  });
});
// The owner's channel: add, import and unlock. It lives inside the vault folder, which only the vault account
// (and root) can enter, so agents can't reach it. All chip-key work happens in this one process, because a key the
// Secure Enclave made for the gateway can't be used by another program (found on the first real import).
const ADMIN_SOCK = join(DIR, 'admin.sock');
if (existsSync(ADMIN_SOCK)) rmSync(ADMIN_SOCK);
// allowHalfOpen: the owner's tool sends its request and closes its side; the answer still has to go back.
const admin = net.createServer({ allowHalfOpen: true }, conn => {
  conn.on('error', () => {});
  let head = null, buf = '', added = 0, skipped = 0; const sites = new Set(); let chain = Promise.resolve();
  const entry = line => chain = chain.then(async () => {
    let e; try { e = JSON.parse(line); } catch { skipped++; return; }
    let o; try { o = new URL(e.origin).origin; } catch { skipped++; return; }
    if (o !== e.origin || !(o.startsWith('https://') || ALLOW_HTTP_LOCAL) || !e.username || !e.secret) { skipped++; return; }
    const tag = typeof e.tag === 'string' && /^[a-z0-9][a-z0-9._-]{0,31}$/.test(e.tag) ? e.tag : undefined;   // an optional label, e.g. work
    await store.add({ origin: o, username: String(e.username), secret: String(e.secret), tag, madeByAgent: false });
    added++; sites.add(o);
  });
  conn.on('data', d => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!head) { try { head = JSON.parse(line); } catch { head = { cmd: 'bad' }; } continue; }
      if (line.trim() && head.cmd === 'import') entry(line);
    }
  });
  conn.on('end', async () => {
    if (buf.trim() && head && head.cmd === 'import') entry(buf);
    await chain;
    let res;
    try {
      if (!head) res = { error: 'empty request' };
      else if (head.cmd === 'import') res = { imported: added, sites: sites.size, skipped };
      else if (head.cmd === 'unlock') { await store.unlock(); res = { unlocked: true }; }
      else if (head.cmd === 'remove' && head.origin && head.username) res = { removed: await store.remove(head.origin, head.username) };
      else if (head.cmd === 'list') res = { logins: store.index().map(e => ({ site: e.origin, username: e.username, label: e.tag })) };
      else if (head.cmd === 'status') res = { version: VERSION, locked: store.locked, logins: store.index().length };
      else res = { error: 'admin commands: import, remove, list, unlock, status' };
    } catch (e) { res = { error: e.message }; }
    if (head && !['status', 'list'].includes(head.cmd)) log({ caller: 'owner', cmd: 'admin ' + (head && head.cmd), result: res.error ? 'error: ' + res.error : 'ok', added: res.imported });
    conn.end(JSON.stringify(res) + '\n');
  });
});
admin.listen(ADMIN_SOCK, () => chmodSync(ADMIN_SOCK, 0o600));

// Installed, the owner's group may connect to the socket; in tests only the owner.
server.listen(SOCK, () => { chmodSync(SOCK, process.env.VAULT_SOCK_GROUP === '1' ? 0o660 : 0o600); log({ event: 'started' }); console.log('gateway ready'); });

const stop = async () => { server.close(); admin.close(); await browser.stop(); process.exit(0); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
