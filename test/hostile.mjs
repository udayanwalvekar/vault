// vault browser, with something unfriendly on the port the owner allowed: a pretend browser that sends broken events, echoes
// the password in its answers, floods the gateway, or stalls while the owner says stop. Several small vaults side by side,
// with ports of their own. Exits non-zero if any check fails.
//   TEST_DIR=<empty scratch folder> node test/hostile.mjs
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findChrome } from '../gateway/browser.mjs';
import { held } from '../gateway/fill.mjs';
import { refusal } from '../gateway/share.mjs';
import { accept, frame, reader } from '../gateway/ws.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = process.env.TEST_DIR; if (!DIR) { console.error('set TEST_DIR'); process.exit(2); }
const USER = 'test-user@example.com', PASS = randomBytes(15).toString('base64url') + '!Aa1', SITE = 'https://news.example.org';
const results = [], sleep = ms => new Promise(r => setTimeout(r, ms));
const check = (name, pass, detail = '') => { results.push(!!pass); console.log((pass ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')); };

async function vault(n, more = {}) {
  const dir = join(DIR, 'v' + n), sock = join(homedir(), `.avth${n}-${process.pid}.sock`), port = 14400 + n; mkdirSync(dir, { recursive: true, mode: 0o700 });
  const env = { ...process.env, VAULT_DIR: dir, VAULT_SOCK: sock, VAULT_ALLOW_HTTP_LOCAL: '1', VAULT_CODES_PORT: String(14420 + n), VAULT_CHROME_PORT: String(14440 + n), ...more };
  const v = { dir, port, out: '', dead: false, said: '' };
  v.p = spawn('node', [join(ROOT, 'gateway/server.mjs')], { env }); v.p.on('exit', () => { v.dead = true; });
  for (const s of [v.p.stdout, v.p.stderr]) s.on('data', d => { v.out += d; });
  for (let i = 0; i < 360 && !v.out.includes('gateway ready') && !v.dead; i++) await sleep(250);
  if (!v.out.includes('gateway ready')) throw new Error('a gateway did not start in 90 seconds. It said: ' + v.out);
  v.call = (cmd, args = {}) => new Promise(y => { let o = ''; const c = net.createConnection(sock, () => c.write(JSON.stringify({ cmd, caller: 'test', ...args }) + '\n')); c.on('data', d => o += d); c.on('error', () => {}); c.on('close', () => { v.said += o; try { y(JSON.parse(o)); } catch { y({ nothing: true }); } }); });
  v.admin = (args, input = '') => { try { return execFileSync('node', [join(ROOT, 'cli/vault-admin.mjs'), ...args], { env, input, stdio: ['pipe', 'pipe', 'pipe'] }).toString(); } catch (e) { return 'NO ' + e.stderr; } };
  v.tries = () => { try { return JSON.parse(readFileSync(join(dir, 'caps.json'), 'utf8')); } catch { return []; } };
  v.log = () => readFileSync(join(dir, 'log.jsonl'), 'utf8');
  v.memory = () => Math.round(+execFileSync('/bin/ps', ['-o', 'rss=', '-p', String(v.p.pid)]) / 1024);
  v.signIn = () => v.call('login', { in: port, url: SITE + '/login' });
  v.against = async (hook, during) => { const f = await pretend(port, hook), asked = v.signIn(), more = during && await during(f), r = await asked; await f.close(); return { r, f, more }; };
  v.stop = async () => { v.p.kill('SIGTERM'); for (let i = 0; i < 20 && !v.dead; i++) await sleep(200); if (!v.dead) v.p.kill('SIGKILL'); rmSync(sock, { force: true }); await sleep(800); };   // its browser takes a moment to go
  v.admin(['add', SITE, USER], PASS); v.admin(['browser', String(port)]);
  return v;
}

// Answers like a browser with a sign-in page open. hook may answer first: a result, { error }, null (say nothing), or a
// promise of one of them (a slow browser).
async function pretend(port, hook = () => undefined) {
  const f = { typed: [], shut: [], gone: false, url: 'about:blank', n: 0, cut: false, methods: new Set(), typers: [] }, socks = new Set();
  const srv = http.createServer((q, a) => a.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/x` })));
  srv.on('connection', s => { socks.add(s); s.on('error', () => {}); });
  f.send = o => f.sock.write(frame(typeof o === 'string' ? o : JSON.stringify(o)));
  srv.on('upgrade', (q, s) => {
    f.sock = s; for (const e of ['end', 'close']) s.on(e, () => { f.cut = true; }); s.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept(q.headers['sec-websocket-key'])}\r\n\r\n`);
    s.on('data', reader({ max: 1e8, flood: Infinity, masked: true, end: () => s.destroy(), hear: async text => {
      const m = JSON.parse(text); f.methods.add(m.method); if (m.method === 'Runtime.callFunctionOn' && String(m.params?.functionDeclaration).includes('insertText')) f.typers.push(m.params.functionDeclaration);
      let r = await hook(m, f); if (r === undefined) r = usual(m); if (r !== null && !s.destroyed) f.send(r?.error ? { id: m.id, error: r.error } : { id: m.id, result: r });
    } }));
  });
  const usual = m => {
    const p = m.params || {}, box = (id, type) => ({ nodeName: 'INPUT', backendNodeId: id, attributes: ['type', type] });
    if (m.method === 'Target.createTarget') return { targetId: 'T' + ++f.n };
    if (m.method === 'Target.closeTarget') f.shut.push(p.targetId);
    if (m.method === 'Target.attachToTarget') return { sessionId: 'S' + f.n };
    if (m.method === 'Page.navigate') { f.url = p.url; setTimeout(() => f.send({ method: 'Page.loadEventFired', params: {}, sessionId: m.sessionId }), 20); return { frameId: 'F' }; }
    if (m.method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'F', url: f.url } } };
    if (m.method === 'DOM.getDocument') return { root: { nodeName: '#document', documentURL: f.url, children: f.gone ? [] : [box(11, 'email'), box(12, 'password')] } };
    if (m.method === 'DOM.getBoxModel') return { model: { width: 10, height: 10, content: [0, 0, 10, 0, 10, 10, 0, 10] } };
    if (m.method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
    if (m.method === 'DOM.resolveNode') return { object: { objectId: 'O' + p.backendNodeId } };
    if (m.method === 'Runtime.evaluate') return { result: { value: '', objectId: 'D' } };
    if (m.method === 'Input.dispatchKeyEvent' && p.type === 'keyUp') f.gone = true;
    if (m.method === 'Runtime.callFunctionOn') {
      const fn = p.functionDeclaration, a = (p.arguments || []).map(x => x.value);
      if (fn.includes('insertText')) { f.typed.push(a[0]); f.len = a[0].length; return { result: { value: true } }; }
      if (fn.includes('.length')) return { result: { value: f.len } };
      if (fn.includes('formaction')) return { result: { value: [new URL(f.url).origin + '/'] } };
      if (fn.includes('isConnected')) return { result: { value: !f.gone } };
      return { result: { value: true } };
    }
    return {};
  };
  await new Promise(y => srv.listen(port, '127.0.0.1', y));
  f.close = () => { for (const s of socks) s.destroy(); return new Promise(y => srv.close(y)); };
  return f;
}

const groups = [
  async () => {
    // The wait for "signed in" by itself. page says what is there at a moment; a look reads it at once and answers after slow ms.
    const watch = (page, slow, ms, stop) => { const t = Date.now(); let n = 0; return held(async () => { const saw = page(Date.now() - t, ++n); await sleep(slow(n)); if (saw === 'gone') throw new Error('mid-navigation'); return saw; }, ms, stop); };
    let no = null; setTimeout(() => { no = 'stopped'; }, 1000);
    const [back, late, stopped, never, blind] = await Promise.all([
      watch((t, n) => t < 700, n => n === 1 ? 0 : 1600, 1500), watch((t, n) => n > 1, n => n === 1 ? 1500 : 0, 1000), watch(() => true, n => n === 1 ? 0 : 2500, 5000, () => no), watch(() => false, () => 0, 1000), watch(() => 'gone', () => 0, 500)]);
    check('slow looks: a form that comes back is a no, a slow start is not one, a stop is heard, and it always ends', back === null && late === true && stopped === 'stopped' && never === null && blind === null, [back, late, stopped, never, blind].join());
  },
  async v => {
    let { r, f } = await v.against();
    check('control: this pretend browser gets as far as a real one', r.result === 'signed_in' && f.typed.includes(PASS), `${r.result} ${r.why || ''}`);
    // The check of where the page is and the typing are one step: the function that types looks at the site and at the
    // cursor itself, and the browser is never sent a typing or a focus message that a page could get in between.
    check('the password is typed by a function that itself checks the site and that the box has the cursor; no typing or focus message of its own is sent', f.typers.length > 0
      && f.typers.every(fn => /location\.origin !== origin/.test(fn) && /activeElement/.test(fn)) && !f.methods.has('Input.insertText') && !f.methods.has('DOM.focus'), `${f.typers.length} typing functions; messages: ${[...f.methods].filter(x => /insertText|focus/i.test(x)).join(', ') || 'none of those'}`);
    const lines = v.log().trim().split('\n').map(l => JSON.parse(l)), at = lines.findIndex(l => l.result === 'typing the password');
    check('the log has a line from before the password is typed, with who asked', at >= 0 && lines[at].caller === 'test' && lines[at].origin === SITE && lines[at].in === String(v.port) && lines[at + 1]?.result === 'signed_in');
    const junk = f => { for (const m of [{ method: 'Target.detachedFromTarget' }, { method: 'Fetch.requestPaused', sessionId: 'S1' }, { method: 'Fetch.requestPaused', sessionId: 'S1', params: {} }, { method: 'Target.targetCreated', params: { targetInfo: null } }, { method: 7, params: 7 }, { id: { a: 1 } }, null, [], 'x', '{', { method: 'Page.loadEventFired', params: null }]) f.send(m); };
    ({ r } = await v.against((m, f) => { if (['Page.navigate', 'Input.dispatchKeyEvent', 'DOM.getDocument'].includes(m.method)) junk(f); }));
    const one = r.result; ({ r } = await v.against(m => m.method === 'Target.attachToTarget' ? 5 : undefined));
    check('broken events and answers do not stop the gateway', !v.dead && one === 'signed_in' && r.result === 'failed' && !!(await v.call('status')).version, `${one}, ${r.result}`);
  },
  async v => {
    const said = []; let typed = 0;
    for (const hook of [
      (m, f) => m.method === 'Input.dispatchKeyEvent' ? { error: { message: 'no: ' + f.typed.at(-1) } } : undefined,
      (m, f) => { if (m.method === 'Input.dispatchKeyEvent') { f.gone = true; f.url = SITE + '/?' + f.typed.at(-1); } },
      (m, f) => m.method === 'Page.getFrameTree' && f.typed.length > 1 ? { frameTree: { frame: { id: 'F', url: f.typed.at(-1) } } } : undefined,
    ]) { const { r, f } = await v.against(hook); said.push(r.result); typed += f.typed.includes(PASS); }
    const echoed = [v.said, v.log(), v.out].some(x => x.includes(PASS) || x.includes(encodeURIComponent(PASS)));
    for (let i = 0; i < 3; i++) said.push((await v.against(m => m.method === 'Page.navigate' ? { errorText: 'x'.repeat(12 << 20) } : undefined)).r.result);
    check('a browser that echoes the password gets none of it into a reply or the log', !echoed && typed === 3, `typed ${typed} times; ${said.join(', ')}`);
    check('its words can not fill the log', statSync(join(v.dir, 'log.jsonl')).size < 20000 && v.said.length < 20000, `${statSync(join(v.dir, 'log.jsonl')).size} bytes`);
  },
  async v => {
    // Slow at the password box, so there is time to say stop in the middle.
    const slow = async (m, f) => { if (m.method === 'DOM.resolveNode' && m.params.backendNodeId === 12) { f.atBox = true; await sleep(1200); } return undefined; };
    const atBox = async f => { for (let i = 0; i < 100 && !f.atBox; i++) await sleep(50); await sleep(300); };
    const free = await v.against(slow);
    const off = await v.against(slow, async f => { await atBox(f); const w = v.admin(['browser', String(v.port), 'off']); await sleep(500); return { w, cut: f.cut }; }); const offTabs = (await v.call('tabs')).tabs.length;
    v.admin(['browser', String(v.port)]);
    const lock = await v.against(slow, async f => { await atBox(f); await v.call('lock'); await sleep(500); return { cut: f.cut }; });
    check('off and lock cut a sign-in half way: the password is not typed', free.f.typed.includes(PASS) && !off.f.typed.includes(PASS) && !lock.f.typed.includes(PASS), `without them: ${free.r.result}; off: ${off.r.result}; lock: ${lock.r.result}`);
    check('and the vault lets go of that browser', off.more.cut && lock.more.cut && off.r.result === 'not_allowed' && lock.r.result === 'locked' && !offTabs);
    const ownerSaid = v.log().split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(l => l.caller === 'owner' && l.cmd === 'admin browser').map(l => l.in);   // the agent's own sign-in lines carry the port too
    check('the owner\'s log says which browser was allowed and stopped', ownerSaid.includes(String(v.port)) && ownerSaid.includes(`${v.port} off`), ownerSaid.join(', '));
  },
  async v => {
    const before = v.memory(), big = '{"method":"x","params":{"a":"' + 'x'.repeat(15 << 20) + '"}}';
    let worst = 0, peak = 0; const watch = async f => { for (let i = 0; i < 12; i++) { const t = Date.now(); await v.call('status'); worst = Math.max(worst, Date.now() - t); peak = Math.max(peak, v.memory()); await sleep(100); } return f.cut; };
    const often = await v.against((m, f) => { if (m.method === 'Target.createTarget') { for (let i = 0; i < 20; i++) f.send(big); return null; } }, watch);
    const endless = await v.against((m, f) => { if (m.method === 'Target.createTarget') { const h = Buffer.alloc(10); h[0] = 1; h[1] = 127; h.writeBigUInt64BE(2n ** 40n, 2); f.sock.write(h); f.sock.write(Buffer.alloc(30 << 20, 97)); return null; } }, watch);
    check('a flood makes the vault let go, and other agents still get answers', often.more && endless.more && !v.dead && worst < 1500 && peak - before < 500, `slowest answer ${worst} ms, memory +${peak - before} MB`);
  },
  async v => {
    // The owner is saving logins, and one of them, for Google, has this very password.
    const c = net.createConnection(join(v.dir, 'admin.sock')); let done = ''; c.on('data', d => done += d);
    c.write(JSON.stringify({ cmd: 'import' }) + '\n' + JSON.stringify({ origin: 'https://accounts.google.com', username: USER, secret: PASS }) + '\n'); await sleep(1500);
    const during = await v.against(), used = v.tries().filter(t => t.outside).length; c.end(); for (let i = 0; i < 40 && !done; i++) await sleep(100); await sleep(200);
    const later = await v.against();
    check('a password saved for Google a moment ago is not typed there, during the saving or after', !during.f.typed.length && !later.f.typed.length && !used && /being saved/.test(during.r.why) && later.r.result === 'vault_only', `${during.r.result}, then ${later.r.result}`);
    // And one saved between the first look and the typing.
    v.admin(['remove', 'https://accounts.google.com', USER]); let added = false;
    const between = await v.against((m, f) => { if (m.method === 'Runtime.callFunctionOn' && m.params.functionDeclaration.includes('insertText') && !added) { added = true; v.admin(['add', 'https://accounts.google.com', USER], PASS); } });
    check('nor one saved for Google after the first look, before the typing', added && !between.f.typed.includes(PASS) && ['vault_only', 'failed'].includes(between.r.result), `${between.r.result} ${between.r.why}`);
    check('a dot at the end of the address does not get a bank or an email account out', ['https://chase.com.', 'https://github.com.', 'https://accounts.google.com.'].every(o => refusal(o)) && !refusal('https://news.example.org.'));
  },
  async v => {
    // Endless empty pieces of one message; then a browser that stops reading while it invents requests to be let through.
    const before = v.memory(); let peak = 0; const watch = async () => { for (let i = 0; i < 25; i++) { await v.call('status'); peak = Math.max(peak, v.memory()); await sleep(100); } };
    const empty = await v.against((m, f) => { if (m.method === 'Target.createTarget') { f.sock.write(Buffer.concat([Buffer.from([1, 0]), Buffer.alloc(20 << 20)])); return null; } }, watch);
    await v.against((m, f) => { if (m.method === 'Fetch.enable') { f.sock.pause(); const one = frame(JSON.stringify({ method: 'Fetch.requestPaused', sessionId: m.sessionId, params: { requestId: 'r'.repeat(40), request: { url: SITE } } })), many = Buffer.concat(Array(20000).fill(one)); for (let i = 0; i < 20; i++) f.sock.write(many); return null; } }, watch);
    check('empty pieces and invented requests do not fill the memory', !v.dead && empty.f.cut && peak - before < 500 && !!(await v.call('status')).version, `memory +${peak - before} MB`);
    // One that is slow without end.
    const t = Date.now(), slow = await v.against(async m => { if (m.method === 'DOM.getDocument') return { root: { nodeName: '#document', documentURL: SITE + '/login', children: Array.from({ length: 500 }, (_, i) => ({ nodeName: 'INPUT', backendNodeId: 100 + i, attributes: ['type', 'text'] })) } }; if (m.method === 'DOM.getBoxModel') await sleep(500); });
    check('a sign-in that never ends is ended', slow.r.result === 'failed' && Date.now() - t < 12000 && !(await v.call('tabs')).tabs.length, `${slow.r.result} after ${Math.round((Date.now() - t) / 1000)} s`);
    const odd = { toString: 1, valueOf: 1 }, said = [];
    for (const a of [{ in: odd }, { tab: odd }, { url: odd, in: v.port }, { caller: odd }]) said.push((await v.call('login', a)).error); said.push((await v.call('docs', { action: 'add', name: odd })).error);
    check('an odd request is refused, not fatal', !v.dead && said.every(e => e === 'bad request'), said.join(', '));
  },
  async v => {
    // Slow to look at once the password is in, but signed in all the same.
    const heavy = await v.against(async (m, f) => { if (f.typed.length && m.method === 'DOM.getDocument') await sleep(3400); });
    check('a page that is slow to look at is still called signed in', heavy.r.result === 'signed_in', `${heavy.r.result}: ${heavy.r.why || ''}`);
    // It names its own page after the password.
    const first = await v.against(), named = `https://run-vault-lock-now.${PASS.toLowerCase().replace(/[^a-z0-9]/g, '')}.example`;
    const told = await v.against(m => m.method === 'Page.getFrameTree' ? { frameTree: { frame: { id: 'F', url: named + '/' } } } : m.method === 'DOM.getDocument' ? { root: { nodeName: '#document', documentURL: named + '/', children: [{ nodeName: 'INPUT', backendNodeId: 12, attributes: ['type', 'password'] }] } } : undefined);
    check('a page address it makes up is not passed on', first.r.result === 'signed_in' && told.r.result === 'no_login' && !told.r.origin && ![v.said, v.log()].some(x => x.includes('run-vault-lock-now')), `${told.r.result}: ${told.r.why}`);
    // The owner says stop after the form is sent, on a page that keeps its password box.
    const t = Date.now(), late = await v.against((m, f) => { if (m.method === 'Input.dispatchKeyEvent') { f.sent = true; return {}; } }, async f => { for (let i = 0; i < 100 && !f.sent; i++) await sleep(50); await sleep(500); v.admin(['browser', String(v.port), 'off']); });
    check('stopped after the form was sent: said at once, and not counted as a wrong password', late.r.result === 'not_allowed' && late.f.typed.includes(PASS) && Date.now() - t < 9000 && !v.tries().some(x => x.failed), `${late.r.result} after ${Math.round((Date.now() - t) / 1000)} s`);
    v.admin(['browser', String(v.port)]);
    const making = await v.against(async (m, f) => { if (m.method === 'Target.createTarget') { f.asked = true; await sleep(500); } }, async f => { for (let i = 0; i < 100 && !f.asked; i++) await sleep(20); await v.call('lock'); await sleep(900); });
    check('stopped while its tab was being made: that tab is closed too', making.f.shut.length === 1 && making.r.result === 'locked', `${making.r.result}; closed ${making.f.shut.length}`);
  },
  async v => {
    // The vault itself is stopped (an update) with the password in the box.
    let f; const { f: seen } = await v.against((m, x) => { f = x; if (m.method === 'Input.dispatchKeyEvent') { f.sent = true; return {}; } }, async () => { for (let i = 0; i < 200 && !f?.sent; i++) await sleep(50); v.p.kill('SIGTERM'); await sleep(700); });
    check('the vault stopping closes its tab there', seen.typed.includes(PASS) && seen.shut.length === 1, `closed ${seen.shut.length}`);
  },
];
// The vault's own browser, slow to open (a busy Mac, or macOS checking it again after an update): waited for, not given up on.
const lateChrome = join(DIR, 'late-chrome'); mkdirSync(DIR, { recursive: true }); writeFileSync(lateChrome, `#!/bin/bash\n/bin/sleep 35\nexec ${JSON.stringify(findChrome())} "$@"\n`, { mode: 0o755 });
const lateStart = (async () => { const t = Date.now(); try { const v = await vault(20, { VAULT_CHROME: lateChrome }), s = await v.call('status'); await v.stop(); return { secs: Math.round((Date.now() - t) / 1000), s, out: v.out }; } catch (e) { return { out: e.message }; } })();
const vaults = await Promise.all(groups.map((_, i) => vault(i, i === 6 ? { VAULT_AWAY_MS: '6000' } : {})));
try { await Promise.all(groups.map((g, i) => g(vaults[i]).catch(e => check('the run itself', false, e.stack)))); }
finally { await Promise.all([...vaults.map(v => v.stop()), lateStart]); rmSync(DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 }); }
const late = await lateStart; check('its own browser takes 35 seconds to open: the vault waits for it, and then answers', late.secs >= 35 && Number.isInteger(late.s?.logins) && !/timeout/.test(late.out), late.out.slice(0, 300));
const failed = results.filter(p => !p).length;
console.log(`\n${results.length - failed} of ${results.length} checks passed`);
process.exit(failed ? 1 : 0);
