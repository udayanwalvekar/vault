// vault browser chrome: signing in inside the owner's Chrome through the add-on, against a fake website on this Mac. Its
// own vault, browser and ports, so it can run next to the other checks. Exits non-zero if any check fails.
//   TEST_DIR=<empty scratch folder> node test/chrome.mjs       SHOTS=<folder> also saves pictures of the add-on's page
//   CHROME=<path of a Google Chrome> runs them in that one, in a profile of its own and out of sight.
//   PART=1 to 7 runs one part of it, with its own ports, so all seven can run side by side (tools/test.sh does).
//   Part 7 is vault fill in=chrome: a document's number typed into the box that has the cursor, on a page that is open there.
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findChrome } from '../gateway/browser.mjs';
import { ADDON_ID, ChromeLine, chromeLogin } from '../gateway/chrome.mjs';
import { frame, reader } from '../gateway/ws.mjs';
import { lineKeys, newSide, pairKeys, random, seal, open as unseal } from '../addon/link.mjs';
import { CHOICE } from '../gateway/fill.mjs';
import { startSite } from './site.mjs';
import { startForms } from './forms.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = process.env.TEST_DIR; if (!DIR) { console.error('set TEST_DIR'); process.exit(2); }
const USER = 'test-user@example.com', PASS = randomBytes(15).toString('base64url') + '!Aa1', SHARED = randomBytes(15).toString('base64url') + '!Bb2';
const PART = process.env.PART || '', part = n => !PART || PART === String(n), port = n => Number(process.env.TEST_PORTS || 14000) + 40 * Number(PART) + n;   // TEST_PORTS: another range, for a second run of this file on one Mac at the same time
const names = ['plain', 'two', 'spa', 'trap', 'show', 'frame', 'code', 'inject', 'getform', 'redraw', 'totp', 'choose', 'digits', 'codeaway', 'totpwrong', 'samepage', 'otherform', 'ghost', 'puzzle', 'box', 'slide'];
const ports = Object.fromEntries(names.map((n, i) => [n, port(i)])), LINE = port(30), DEBUG = port(31);
const B32 = n => [...randomBytes(n)].map(b => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[b & 31]).join('');
const FRESH = 25000, PAYS = 60;   // part 7: how long a card may be typed in Chrome after the owner's yes (15 minutes on a real vault), and how many of its values an hour (20; more here, since one check below needs several tries)
const TOTP_KEY = B32(32), SESSION = randomBytes(24).toString('hex'), SOCK = join(homedir(), `.avtc-${process.pid}.sock`);
const env = { ...process.env, VAULT_DIR: DIR, VAULT_SOCK: SOCK, VAULT_ALLOW_HTTP_LOCAL: '1', VAULT_CODES_PORT: String(port(32)), VAULT_CHROME_PORT: String(LINE), VAULT_PAY_FRESH_MS: String(FRESH), VAULT_PAYS_IN_CHROME_PER_HOUR: String(PAYS) };
const NUMBERS = [];   // the made-up document numbers of part 7: none may turn up in a reply, the log or the gateway's output
const posts = [], replies = [], results = [], sleep = ms => new Promise(r => setTimeout(r, ms)), at = n => `http://127.0.0.1:${ports[n]}`;
const check = (name, pass, detail = '') => { results.push(!!pass); console.log((pass ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')); };
const until = async (f, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) { const v = await f(); if (v) return v; } return null; };
const call = (cmd, args = {}) => new Promise((resolve, reject) => {
  const c = net.createConnection(SOCK, () => c.write(JSON.stringify({ cmd, caller: 'test', ...args }) + '\n'));
  let out = ''; c.on('data', d => out += d); c.on('end', () => { replies.push(out); try { resolve(JSON.parse(out)); } catch (e) { reject(e); } }); c.on('error', reject);
});
const admin = (args, input = '') => { try { return execFileSync('node', [join(ROOT, 'cli/vault-admin.mjs'), ...args], { env, input, stdio: ['pipe', 'pipe', 'pipe'] }).toString(); } catch (e) { return 'NO ' + e.stderr; } };
const signIn = (n, more = {}) => call('login', { in: 'chrome', url: at(n) + '/', ...more });
const codeIn = out => (out.match(/[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/) || [])[0];

// A program on this Mac at the other end of the vault's line to Chrome: what an add-on, or something else, would say there.
const dialTo = to => new Promise(y => { const got = [], wake = []; const s = net.createConnection(to, '127.0.0.1', () => s.write(`GET / HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nOrigin: chrome-extension://${ADDON_ID}\r\n\r\n`));
    const hear = reader({ max: 1 << 20, flood: 1 << 24, masked: false, end: () => {}, hear: t => wake.length ? wake.shift()(t) : got.push(t) }); let head = '';
    s.on('error', () => {}); s.on('close', () => { while (wake.length) wake.shift()(null); }); s.on('data', d => { if (head === null) return hear(d); head += d.toString('latin1'); const i = head.indexOf('\r\n\r\n'); if (i < 0) return; const rest = Buffer.from(head.slice(i + 4), 'latin1'); head = null; y({ s, say: t => s.write(frame(t, true)), next: () => got.length ? Promise.resolve(got.shift()) : new Promise(z => wake.push(z)) }); if (rest.length) hear(rest); }); setTimeout(() => y(null), 4000); });
mkdirSync(DIR, { recursive: true, mode: 0o700 });
const stopSite = startSite({ user: USER, pass: PASS, ports, record: posts, totpKey: TOTP_KEY, fileBytes: Buffer.from('%PDF-1.4\n'), session: SESSION });
let gw, gwOut = '', br = null;
const startGateway = async () => {
  gw = spawn('node', [join(ROOT, 'gateway/server.mjs')], { env }); let mine = '';
  for (const s of [gw.stdout, gw.stderr]) s.on('data', d => { mine += d; gwOut += d; });
  if (!(await until(() => mine.includes('gateway ready') || gw.exitCode !== null, 90000)) || gw.exitCode !== null) throw new Error('the gateway did not start in 90 seconds. It said: ' + (mine || 'nothing') + (gw.exitCode === null ? '' : ' (it stopped, ' + gw.exitCode + ')'));
};
const newHour = async (tries = []) => { gw.kill('SIGTERM'); await new Promise(y => gw.on('exit', y)); rmSync(join(DIR, 'caps.json'), { force: true }); rmSync(join(DIR, 'uses.json'), { force: true }); if (tries.length) writeFileSync(join(DIR, 'caps.json'), JSON.stringify(tries)); await startGateway(); };

try {
  await startGateway();
  for (const n of ['plain', 'two', 'spa', 'trap', 'show', 'code', 'getform', 'inject', 'totp', 'digits', 'samepage', 'slide', 'ghost', 'choose', 'otherform']) admin(['add', at(n), USER], PASS);
  for (const n of ['totp', 'digits', 'samepage', 'choose', 'otherform']) admin(['2fa', at(n), USER], TOTP_KEY);

  if (part(1)) {
  // The gateway's end of the line by itself, with a program on this Mac that means harm at the other.
  const dir = join(DIR, 'line'), secret = random(32), said = []; let opened = 0; mkdirSync(dir); writeFileSync(join(dir, 'chrome.json'), '{"paired":"now"}');
  const taken = net.createServer(); await new Promise(y => taken.listen(port(33), '127.0.0.1', y));
  const line = new ChromeLine({ dir, port: port(33), log: x => said.push(x), store: { unseal: async () => { opened++; await sleep(50); return secret; }, seal: async () => {}, unsealDel: async () => {} } }); line.start(); await sleep(300);
  const dial = () => dialTo(port(33));
  const addon = async () => { const c = await dial(), nonce = random(18); c.say(JSON.stringify({ hello: nonce })); const { hello } = JSON.parse(await c.next()); c.line = await lineKeys(secret, nonce, hello, 'addon'); return c; };
  taken.close(); const heard = await until(() => line.server, 9000); check('a port another program held at the start is taken up once it is free', !!heard);
  const many = await Promise.all(Array.from({ length: 30 }, async () => { const c = await dial(); c.say(JSON.stringify({ hello: random(18) })); return c.next(); }));
  check('a program saying hello over and over costs one look at the sealed secret', many.every(Boolean) && opened === 1, `${many.filter(Boolean).length} hellos, ${opened} looks`);
  for (let i = 0; i < 40; i++) dial(); await sleep(300); let c = await addon(); c.say(await seal(c.line, { beat: 1 }));
  check('someone holding every waiting place does not keep the add-on out', !!(await until(() => line.up, 3000)));
  c.s.end(); check('a line whose other end hangs up without a word is down', !!(await until(() => !line.up, 2000)));
  c = await addon(); c.s.write(frame(await seal(c.line, { beat: 1 }), true)); c.s.destroy(); await sleep(400); check('so is one that says a last word and goes', !line.up);
  await line.pair(); c = await dial(); c.say(JSON.stringify({ pair: (await newSide()).pub })); await c.next(); const t0 = Date.now(); c.s.write(Buffer.concat(Array(20000).fill(frame('{"proof":"no"}', true)))); await sleep(600);
  check('wrong codes in a flood leave one line in the log', said.length === 1, `${said.length} lines in ${Date.now() - t0} ms`);
  await line.stop();

  // The words the add-on looks for are the gateway's own.
  const wordsIn = f => Object.fromEntries([...readFileSync(join(ROOT, f), 'utf8').matchAll(/const (CODE_HINT|ASKS_CODE|SENT_CODE|BY_APP|PHONE_TAP|SIGNING_IN) = (\/.*?\/i);/g)].map(m => [m[1], m[2]]));
  const a = wordsIn('gateway/fill.mjs'), b = wordsIn('addon/page.js');
  check('the add-on and the gateway look for the same words', Object.keys(a).length === 6 && JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort()));
  }

  const profile = join(DIR, 'chrome'); mkdirSync(profile);
  // Google Chrome itself takes no add-on from the command line, only over its private pipe.
  const real = process.env.CHROME, addon = join(ROOT, 'addon');
  br = spawn(real || findChrome(), [`--user-data-dir=${profile}`, `--remote-debugging-port=${DEBUG}`, '--headless', '--use-mock-keychain', '--password-store=basic', '--no-first-run', ...(real ? ['--remote-debugging-pipe', '--enable-unsafe-extension-debugging'] : [`--disable-extensions-except=${addon}`, `--load-extension=${addon}`]), 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  if (real) { br.stdio[4].on('data', d => /error/.test(d) && console.log(String(d))); br.stdio[3].write(JSON.stringify({ id: 1, method: 'Extensions.loadUnpacked', params: { path: addon } }) + '\0'); }
  const local = p => fetch(`http://127.0.0.1:${DEBUG}${p}`, { method: p.startsWith('/json/new') ? 'PUT' : 'GET' });
  await until(() => local('/json/version').catch(() => null), 15000);
  const list = async () => (await (await local('/json/list')).json());
  const sites = async () => (await list()).filter(p => p.type === 'page' && p.url.startsWith('http')).map(p => p.url);
  // Runs something in one page or worker of that browser, as a person at it could.
  const inTab = async (target, steps) => {
    const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(y => { ws.onopen = y; }); let n = 0;
    const send = (method, params = {}) => new Promise(y => { const id = ++n, hear = m => { const d = JSON.parse(m.data); if (d.id === id) { ws.removeEventListener('message', hear); y(d.result ?? d); } }; ws.addEventListener('message', hear); ws.send(JSON.stringify({ id, method, params })); });
    const js = async expression => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })).result?.value;
    try { return await steps(js, send); } finally { ws.close(); }
  };
  const worker = await until(async () => (await list()).find(t => t.type === 'service_worker' && t.url.includes(ADDON_ID)), 15000);
  check('the add-on loads, under the name the gateway expects', !!worker, worker?.url);
  // The worker may still be starting: ask again until the add-on holds the port.
  await until(() => inTab(worker, async js => (await js(`chrome.storage?.local.set({ port: ${LINE} }).then(() => chrome.storage.local.get('port')).then(x => x.port)`)) === LINE), 10000);
  const opened = await until(async () => (await list()).find(t => t.type === 'page' && t.url.endsWith('/connect.html')), 6000);
  check('its page opens by itself the first time', !!opened);
  await until(() => inTab(opened, js => js(`document.readyState === 'complete'`)));
  // While act runs, every new tab behaves as the one in front: it gets focus, which a page can react to.
  const inFront = async act => {
    const ws = new WebSocket((await (await local('/json/version')).json()).webSocketDebuggerUrl); await new Promise(y => { ws.onopen = y; }); let n = 0;
    const send = (method, params, sessionId) => ws.send(JSON.stringify({ id: ++n, method, params, sessionId }));
    ws.onmessage = m => { const d = JSON.parse(m.data); if (d.method === 'Target.attachedToTarget') { send('Emulation.setFocusEmulationEnabled', { enabled: true }, d.params.sessionId); send('Runtime.runIfWaitingForDebugger', {}, d.params.sessionId); } };
    send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    try { return await act(); } finally { ws.close(); }
  };
  const type = code => inTab(opened, async js => { await js(`document.getElementById('code').value = ${JSON.stringify(code)}; document.getElementById('form').requestSubmit(); 0`); await sleep(300); return until(() => js(`(t => t && t !== 'Connecting…' ? t : document.getElementById('form').hidden && document.getElementById('title').textContent)(document.getElementById('said').textContent)`)); });
  const shot = async (name, prep = '0') => { if (!process.env.SHOTS) return; for (const [w, h, theme] of [[1512, 860, 'light'], [1512, 860, 'dark'], [390, 780, 'light']]) await inTab(opened, async (js, send) => {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }); await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] }); await js(prep); await sleep(200);
    writeFileSync(join(process.env.SHOTS, `${name}-${w}-${theme}.png`), Buffer.from((await send('Page.captureScreenshot', {})).data, 'base64')); }); };

  // Pairing.
  await shot('connect');
  let r = await signIn('plain'), n = 0; if (part(1)) check('a Chrome the owner did not connect is refused', r.result === 'not_allowed', r.result);
  const noVault = await type('AAAA-BBBB-CCCC');
  const first = admin(['browser', 'chrome']), wrong = await type('AAAA-BBBB-CCCC'); await shot('wrong');
  const right = await type(codeIn(first)); await shot('connected');
  check('a wrong code is turned away, the right one connects', /answering/.test(noVault) && /match/.test(wrong) && /connected to Vault/.test(right), `${noVault} | ${wrong} | ${right}`);
  check('the owner is told what to do and what it costs', /chrome:\/\/extensions/.test(first) && /Load unpacked/.test(first) && /could read a password/.test(first) && first.includes('/addon\n'));
  check('it is listed, and open', JSON.stringify((await call('browser')).browsers) === '[{"in":"chrome","open":true}]');

  // Signing in.
  if (part(1)) {
  const home = async () => { const t = await (await local('/json/new?' + encodeURIComponent(at('plain') + '/home'))).json(); await sleep(700); const s = await inTab(t, js => js('document.body.innerText')); await local('/json/close/' + t.id); return s; };
  const before = await home(), sent = posts.filter(p => p.carriedPassword).length;
  r = await signIn('plain');
  check('it signs in inside Chrome', /Not signed in/.test(before) && r.result === 'signed_in' && r.in === 'chrome' && /Signed in\./.test(await home()) && posts.filter(p => p.carriedPassword).length === sent + 1, `${r.result} ${r.why || ''}`);
  check('the tab it opened is gone', !(await sites()).length, (await sites()).join());
  r = await signIn('two'); check('name first, then password', r.result === 'signed_in', `${r.result} ${r.why || ''}`);
  r = await signIn('totp'); check('the authenticator code is typed too', r.result === 'signed_in' && /authenticator/.test(r.two_step || ''), `${r.result} ${r.why || ''}`);
  r = await signIn('digits'); check('six one-digit code boxes', r.result === 'signed_in' && !!r.two_step, `${r.result} ${r.why || ''}`);
  r = await signIn('samepage'); check('code box on the same page as the password', r.result === 'signed_in' && !!r.two_step, `${r.result} ${r.why || ''}`);
  r = await signIn('spa'); check('at most 5 sign-ins an hour', r.result === 'capped', `${r.result}: ${r.why}`);

  }
  if (part(2)) {
  await newHour();   // the gateway starts again: the add-on finds its way back by itself
  const waiting = await (await local('/json/new?' + encodeURIComponent(at('spa') + '/'))).json(); await sleep(600);
  r = await signIn('spa');
  const there = await sites(), says = await inTab(waiting, js => js('document.body.innerText'));
  check('after a restart it connects again, and a sign-in page the owner has open is not touched', r.result === 'signed_in' && there.length === 1 && /password/i.test(says), `${r.result} ${r.why || ''}; tabs ${there.length}`);
  await local('/json/close/' + waiting.id);
  n = posts.length; r = await inFront(() => signIn('trap')); const took = posts.slice(n).flatMap(p => p.boxes || []);
  check('a page that moves the cursor a moment later: the password is in its own box only', r.result === 'signed_in' && took.join() === 'password', `${r.result}; it was in: ${took.join() || 'nothing'}`);
  n = posts.length; r = await inFront(() => call('login', { in: 'chrome', url: at('trap') + '/snatch' }));
  check('a page that grabs the cursor at once gets nothing', r.result === 'refused' && posts.slice(n).every(p => !p.carriedPassword), `${r.result}: ${r.why || ''}`);
  await newHour(); n = posts.length; r = await signIn('getform');
  check('a form that would put the password in the address is stopped', r.result === 'refused' && posts.slice(n).every(p => p.path !== '/s'), `${r.result}: ${r.why || ''}`);
  n = posts.length; r = await call('login', { in: 'chrome', url: `${at('inject')}/?m=${encodeURIComponent(`<form action="${at('two')}/steal" method="post"><input type="email" name="email"><input type="password" name="p"><button type="submit">Go</button></form>`)}` });
  check('a form that sends to another site is refused', r.result === 'refused' && posts.slice(n).every(p => p.path !== '/steal'), `${r.result}: ${r.why || ''}`);
  n = posts.length; r = await call('login', { in: 'chrome', url: at('slide') + '/component-get' });
  check('a web component\'s form that would put the password in the address is stopped too', r.result === 'refused' && posts.slice(n).every(p => !JSON.stringify(p).includes(PASS)), `${r.result} ${r.why || ''}`);
  r = await signIn('show'); check('a wrong or stuck sign-in is not called signed in', r.result === 'not_signed_in', `${r.result}: ${r.why || ''}`);
  r = await call('login', { in: 'chrome', url: at('slide') + '/decoy' }); check('a hidden password box beside the name box is left alone in Chrome too', r.result === 'signed_in', `${r.result} ${r.why || ''}`);   // the fifth and last sign-in of this hour here
  }

  if (part(3)) {
  await newHour();
  r = await signIn('code'); const kept = await sites();
  check('a code the vault has no key for: said so, and its tab stays for it', r.result === 'needs_code' && kept.length === 1, `${r.result}; tabs ${kept.length}`);
  for (const t of (await list()).filter(p => p.type === 'page' && p.url.startsWith('http'))) await local('/json/close/' + t.id);
  r = await call('login', { in: 'chrome', url: at('slide') + '/component' }); check('sign-in boxes inside a web component', r.result === 'signed_in', `${r.result} ${r.why || ''}`);
  r = await signIn('slide'); check('a page that slides in and draws its boxes again', r.result === 'signed_in', `${r.result} ${r.why || ''}`);
  r = await signIn('ghost'); check('an invisible human check does not stop a sign-in in Chrome', r.result === 'signed_in', `${r.result} ${r.why || ''}`);
  const kinds = []; for (const u of ['https://accounts.google.com/signin', 'https://www.icicibank.com/', 'https://github.com/login']) kinds.push((await call('login', { in: 'chrome', url: u })).result);
  admin(['add', at('spa'), USER], SHARED); admin(['add', 'https://github.com', USER], SHARED); n = posts.length; r = await signIn('spa');
  check('accounts that stay home, and a password shared with one, are never typed there', kinds.every(k => k === 'vault_only') && r.result === 'vault_only' && posts.length === n, [...kinds, r.result].join(', ') + `; sent to the site: ${posts.length - n}`);

  // The line itself: a page, another add-on or a plain program gets nothing out of it, and nothing in.
  const knock = (origin, words) => new Promise(y => { const s = net.createConnection(LINE, '127.0.0.1', () => s.write(`GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nOrigin: ${origin}\r\n\r\n`));
    let got = Buffer.alloc(0), i = 0; s.on('error', () => {}); s.on('close', () => y(got.toString('latin1'))); setTimeout(() => s.destroy(), 1500);
    s.on('data', d => { got = Buffer.concat([got, d]); if (i < words.length) { const body = Buffer.from(words[i++]), h = body.length > 125 ? Buffer.from([0x81, 254, body.length >> 8, body.length & 255]) : Buffer.from([0x81, 128 | body.length]); s.write(Buffer.concat([h, Buffer.alloc(4), body])); } }); });
  const me = `chrome-extension://${ADDON_ID}`, hello = JSON.stringify({ v: 1, hello: 'x'.repeat(24) });
  const [page, forged, noPair, big, junk] = await Promise.all([knock('https://evil.example', [hello]), knock(me, [hello, 'AAAA']), knock(me, [JSON.stringify({ v: 1, pair: 'AAAA' })]), knock(me, ['x'.repeat(40000)]), knock(me, ['nonsense'])]);
  check('only the add-on may call, and only a sealed word is heard', page === '' && /101/.test(forged) && /closed/.test(noPair) && !/closed|hello/.test(big + junk) && (await call('browser')).browsers[0].open === true, 'the paired line is still up');
  check('the gateway takes calls from this Mac only', execFileSync('lsof', ['-nP', '-a', '-iTCP:' + LINE, '-sTCP:LISTEN', '-p', String(gw.pid)]).toString().includes(`127.0.0.1:${LINE}`));

  const off = admin(['browser', 'chrome', 'off']); r = await signIn('plain'); await sleep(300); await shot('waiting');
  let listening = ''; try { listening = execFileSync('lsof', ['-nP', '-iTCP:' + LINE, '-sTCP:LISTEN']).toString(); } catch {}
  check('the owner can stop it, and the line closes', /no longer signs in/.test(off) && r.result === 'not_allowed' && !listening, r.result);
  }
  if (part(5)) {
  await newHour(); await until(async () => (await call('browser')).browsers[0]?.open, 40000);
  // What the vault itself knows about a site is said in Chrome too, as at home: the owner's word with the line for them, a
  // sister address that has a login. And nothing in the words sends the agent to vault see, which does not work there.
  admin(['how', at('redraw'), 'owner', '-', at('box'), 'email', 'inbox@example.com']);
  const said = []; for (const u of [at('redraw') + '/', at('box') + '/']) said.push(await call('login', { in: 'chrome', url: u }));
  admin(['how', at('redraw'), 'off', '-', at('box'), 'off', '-']);
  // (The add-on works on https pages only, and this Mac's test pages have no two addresses of one site: the sister address is read from the sign-in's own steps.)
  const sister = 'https://www.shop.example', line = { live: {}, ask: async op => op === 'open' ? { tab: 1 } : op === 'look' ? { origin: 'https://account.shop.example', user: true, pw: true, sendsTo: [] } : true };
  said.push(await chromeLogin(line, { how: () => null, find: () => [], index: () => [{ origin: sister, username: USER }] }, { url: 'https://account.shop.example/', check: async () => null, allowHttpLocal: false }));
  check('in Chrome too, the answer carries the owner\'s word on the site, the line for them and a sister address with a login, and never points at vault see', said[0].result === 'owner_only' && said[0].how === 'owner' && said[0].set === 'by the owner' && /^Signing in to .* is yours/.test(said[0].reply || '') && said[0].in === 'chrome'
    && said[1].result === 'other_way' && said[1].how === 'email' && /Find the email box there with your own browser tool/.test(said[1].why) && !said.some(x => /vault see/.test(x.why || '')) && said[2].result === 'no_login' && JSON.stringify(said[2].saved_for) === JSON.stringify([sister]) && /saved for another address of the same site/.test(said[2].why)
    && said[2].reply === `Vault has a login for www.shop.example but not for account.shop.example, and it types a password only on the exact address it was saved for. To use the same login on account.shop.example, run this in your own Terminal: vault add https://account.shop.example --same-as ${sister}  Run it only if both addresses belong to the same company`, said.map(x => `${x.result} ${x.how || ''}`).join('; '));
  const open = async path => (await (await local('/json/new?' + encodeURIComponent(path))).json()), VALUES = `[...document.querySelectorAll('input:not([type=hidden])')].map(x => x.value).join()`;
  // What the owner typed is theirs: the vault neither uses that tab nor empties it.
  const theirs = await open(at('plain') + '/'); await sleep(600); await inTab(theirs, js => js(`document.querySelector('[type=password]').value = 'their own words'`));
  r = await signIn('plain'); const kept = await inTab(theirs, js => js(VALUES)), none = await call('login', { in: 'chrome', url: at('show') + '/', account: 'nobody@example.com' });
  check('a page the owner is typing in is left alone', r.result === 'signed_in' && /their own words/.test(kept) && none.result === 'which_account', `${r.result}; ${none.result}`);   // an account that is not saved: nothing is typed
  await local('/json/close/' + theirs.id);
  // Stopped before the password: the name the vault typed goes too.
  const asked1 = inFront(() => call('login', { in: 'chrome', url: at('trap') + '/slow-snatch' }));
  const stay = await until(async () => (await list()).find(p => p.url.endsWith('/slow-snatch')), 20000); await sleep(400); await local('/json/activate/' + stay.id); r = await asked1;   // looked at, so it stays open
  check('nothing the vault typed stays on a page, the name included', r.result === 'refused' && await inTab(stay, js => js(VALUES)) === ',,', `${r.result}: ${await inTab(stay, js => js(VALUES + `.replace(/[^,]/g, 'x')`))}`);
  await local('/json/close/' + stay.id);
  r = await call('login', { in: 'chrome', url: at('trap') + '/broken' });
  check('an error page after the password is not "signed in"', r.result === 'failed' && /error page/.test(r.why), `${r.result} ${r.why || ''}`);
  // The owner looks at the tab while the vault works in it: it is theirs from then on.
  const before = posts.length, asked = signIn('two'); await until(() => posts.slice(before).some(p => p.email), 20000);
  await local('/json/activate/' + (await list()).find(p => p.url.startsWith(at('two'))).id); r = await asked;
  check('a tab the owner went to look at is not closed', r.result === 'signed_in' && (await sites()).some(u => u.startsWith(at('two'))), `${r.result}; ${(await sites()).join()}`);
  for (const t of (await list()).filter(p => p.type === 'page' && p.url.startsWith('http'))) await local('/json/close/' + t.id);
  // Chrome stops the add-on half way: it cleans up when it starts again.
  const mark = posts.length, cut = signIn('two'); await until(() => posts.slice(mark).some(p => p.email), 20000);
  const w = (await list()).find(t => t.type === 'service_worker' && t.url.includes(ADDON_ID)); await local('/json/close/' + w.id); const stopped = posts.length; r = await cut;
  const gone = await until(async () => !(await sites()).length, 45000);
  check('the add-on stopped half way: no password typed late, and its tab goes once it is back', gone && r.result === 'failed' && !posts.slice(stopped).some(p => p.carriedPassword), `${r.result} ${r.why || ''}; tabs ${(await sites()).length}`);
  }

  if (part(6)) {
  await newHour(); await until(async () => (await call('browser')).browsers[0]?.open, 40000);
  const open = async path => { const t = await (await local('/json/new?' + encodeURIComponent(path))).json(); await until(() => inTab(t, js => js(`document.readyState === 'complete'`))); return t; };
  const shut = async () => { for (const t of (await list()).filter(p => p.type === 'page' && p.url.startsWith('http'))) await local('/json/close/' + t.id); };
  const LENGTHS = `[...document.querySelectorAll('input:not([type=hidden])')].map(x => x.value.length).join()`;
  // The password goes to the page that was asked for, not to one the owner has open that wants it for something else.
  const danger = await open(at('plain') + '/close'); let n = posts.length; r = await signIn('plain');
  check('an open page that wants the password for something else gets nothing', r.result === 'signed_in' && !posts.slice(n).some(p => p.path === '/close-account') && await inTab(danger, js => js(LENGTHS)) === '0,0', r.result);
  await shut();
  // However a form is made to send by GET, the password is never in an address.
  const ways = []; n = posts.length;
  for (const w of ['pots', 'names', 'script', 'quiet']) { r = await call('login', { in: 'chrome', url: at('getform') + '/' + w }); ways.push(`${w}: ${r.result}`); }
  const reached = posts.slice(n).filter(p => p.carriedPassword && p.boxes).length;
  await newHour([-1, -1].map(() => ({ at: Date.now(), origin: at('show'), failed: true }))); await until(async () => (await call('browser')).browsers[0]?.open, 40000);
  r = await call('login', { in: 'chrome', url: at('getform') + '/button' }); ways.push(`button: ${r.result}`);
  check('a form sent by GET in any other way: no password in an address', !posts.slice(n).some(p => (p.query || '').includes(PASS)) && !ways.some(w => /: signed_in$/.test(w)) && reached > 0, `${ways.join(', ')}; ${reached} went as POST instead; in an address: ${posts.slice(n).filter(p => (p.query || '').includes(PASS)).map(p => p.host + p.path).join() || 'none'}`);
  // Two wrong tries at a site, and a third by way of another site that leads there.
  n = posts.length; r = await call('login', { in: 'chrome', url: at('plain') + '/to-show' });
  check('failed tries count for the site it ends up on', r.result === 'capped' && !(await sites()).length, `${r.result}: ${r.why || ''}`);
  // Codes: not where one was mailed, not in another form, not two clicks on.
  n = posts.length; r = await call('login', { in: 'chrome', url: at('totp') + '/mailed' });
  const mailed = (await list()).find(p => p.url.startsWith(at('totp')));
  check('a page that wants a mailed code gets no authenticator code', r.result === 'needs_code' && !!mailed && !posts.slice(n).some(p => p.otp), r.result);
  if (mailed) await inTab(mailed, js => js(`history.back(); 0`)); await sleep(1000);
  const back = mailed && await inTab(mailed, async js => [await js('location.pathname + " " + document.title'), await js(LENGTHS)]);
  check('going back to the sign-in page does not bring the password back', back?.[0] === '/mailed Sign in' && /,0$/.test(back[1]), JSON.stringify(back)); await shut();
  n = posts.length; r = await signIn('otherform');
  check('a code box in another form than the password gets no code', r.result === 'signed_in' && !r.two_step && !posts.slice(n).some(p => p.path === '/find'), `${r.result} ${r.why || ''}`);
  n = posts.length; r = await signIn('choose'); const step = (await list()).find(p => p.url.startsWith(at('choose')));
  for (const word of ['Settings', 'Turn off']) { if (step) await inTab(step, js => js(`[...document.querySelectorAll('a')].find(x => x.innerText.startsWith('${word}'))?.click()`)); await sleep(900); }
  const far = step && await inTab(step, js => js('location.pathname')), again = await signIn('choose');
  check('two clicks on, a page that wants a code for something else gets none', r.result === 'needs_code' && far === '/off' && again.result === 'needs_code' && !posts.slice(n).some(p => p.path === '/turn-off') && (await sites()).length === 1, `${far}; ${again.result}; tabs ${(await sites()).join()}`);
  await shut(); await newHour(); await until(async () => (await call('browser')).browsers[0]?.open, 40000);
  r = await call('login', { in: 'chrome', url: at('plain') + '/heavy' });
  check('a home page that is slow to look at is still called signed in', r.result === 'signed_in', `${r.result} ${r.why || ''}`);
  n = posts.length; r = await call('login', { in: 'chrome', url: at('plain') + '/sandboxed' });
  check('a page shut in a sandbox is not taken for the site', r.result === 'refused' && !posts.slice(n).some(p => p.carriedPassword), `${r.result}: ${r.why || ''}`);
  // The page is busy, and gets to the typing after its deadline: nothing is typed.
  await open(at('plain') + '/'); const w = (await list()).find(t => t.type === 'service_worker' && t.url.includes(ADDON_ID));
  const typed = await inTab(w, js => js(`(async () => { const [t] = await chrome.tabs.query({ url: ${JSON.stringify(at('plain') + '/')} }), target = { tabId: t.id }, wait = ms => new Promise(y => setTimeout(y, ms));
    const run = async (f, ...a) => (await chrome.scripting.executeScript({ target, func: (f, a) => vault[f](...a), args: [f, a] }))[0].result, long = async () => (await chrome.scripting.executeScript({ target, func: () => document.querySelector('[type=password]').value.length }))[0].result;
    await chrome.scripting.executeScript({ target, files: ['page.js'] }); await run('look');
    await chrome.scripting.executeScript({ target, world: 'MAIN', func: () => { setTimeout(() => { for (const end = Date.now() + 1500; Date.now() < end;); }, 50); } }); await wait(200);
    const late = await run('type', 'pw', 'secret', ${JSON.stringify(at('plain'))}, Date.now() + 500), none = await long(), ok = await run('type', 'pw', 'secret', ${JSON.stringify(at('plain'))}, Date.now() + 5000); return [late, none, ok, await long()].join(); })()`));
  check('a page that gets to the typing too late types nothing', typed === 'late,0,true,6', typed); await shut();
  }

  if (part(4)) {
  await newHour(); await until(async () => (await call('browser')).browsers[0]?.open, 40000);
  // The password is right, and the page asks how to check it is you.
  r = await signIn('choose'); const asks = r.result, pick = (await list()).find(p => p.url.startsWith(at('choose')));
  if (pick) await inTab(pick, js => js(`[...document.querySelectorAll('a, button')].find(x => /authenticator/i.test(x.innerText)).click()`)); await sleep(1000);
  r = await signIn('choose', { account: 'example.com' });   // the same login, named another way
  check('a page that asks how to check it is you is not "signed in"; the vault types the code once the app is picked', asks === 'needs_code' && r.result === 'signed_in' && /authenticator/.test(r.two_step || '') && !(await sites()).length, `${asks}, then ${r.result} ${r.why || ''}; tabs ${(await sites()).length}`);
  check('the log has a line from before the password is typed, with who asked', readFileSync(join(DIR, 'log.jsonl'), 'utf8').split('\n').some(l => l.includes('typing the password') && l.includes('"caller":"test"') && l.includes('"in":"chrome"')));
  // The owner says stop between the name and the password.
  const midway = async stop => { const n = posts.length, asked = signIn('two'); await until(() => posts.slice(n).some(p => p.email), 20000); await stop(); const r = await asked; await sleep(1500); return { r: r.result, typed: posts.slice(n).some(p => p.carriedPassword), tabs: (await sites()).length }; };
  const o = await midway(() => admin(['browser', 'chrome', 'off']));
  const again = await until(async () => /connected to Vault/.test(await inTab(opened, js => js(`document.getElementById('title').textContent`))) === false, 8000) && await type(codeIn(admin(['browser', 'chrome'])));
  await until(async () => (await call('browser')).browsers[0]?.open, 40000);
  const l = await midway(() => call('lock'));
  check('off and lock cut a sign-in half way: no password typed, its tab gone', o.r === 'not_allowed' && l.r === 'locked' && !o.typed && !l.typed && !o.tabs && !l.tabs, JSON.stringify({ o, l }));
  check('after off, a new code connects it again', /connected to Vault/.test(again || ''), again);
  }

  if (part(7)) {
  // vault fill in=chrome. The "agent" here is this test, driving the page as a browser tool does: it clicks a box (a real
  // mouse click, sent through the debugging port) and reads the page. The vault's add-on does the typing.
  let B = { origin: '' }, C = { origin: '' }; const A = await startForms(() => B.origin); B = await startForms(() => C.origin, port(33)); C = await startForms(() => '', port(34)); const D = await startForms(() => '', port(35));   // D: an address no page here has shown before (a frame from it gets a process of its own)   // A: the shop the owner allows. B and C: other addresses, B also a payment company's
  const digits = k => Array.from({ length: k }, () => Math.floor(Math.random() * 10)).join(''), PAN = 'QZXWV' + digits(4) + 'K', AADHAAR = '0' + digits(11), SAVED = AADHAAR.replace(/(.{4})(.{4})(.{4})/, '$1 $2 $3');
  NUMBERS.push(PAN, PAN.toLowerCase(), AADHAAR, SAVED, encodeURIComponent(SAVED));
  writeFileSync(join(DIR, 'scan.pdf'), Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(500)]));
  const scan = execFileSync('node', [join(ROOT, 'cli/docs-files.mjs'), 'read', join(DIR, 'scan.pdf')], { env });
  for (const [name, number] of [['PAN card', PAN], ['Aadhaar', SAVED], ['Passport', '']]) admin(['docs', 'add', name, 'me', '-'], Buffer.concat([Buffer.from(number + '\n'), scan]));
  const open = async path => { const t = await (await local('/json/new?' + encodeURIComponent(path))).json(); await until(() => inTab(t, js => js(`document.readyState === 'complete'`))); return t; };
  const shut = async () => { for (const t of (await list()).filter(p => p.type === 'page' && p.url.startsWith('http'))) await local('/json/close/' + t.id); };
  const click = (t, sel) => inTab(t, async (js, send) => { const [x, y] = await js(`(e => { e.scrollIntoView(); const b = e.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })(document.querySelector(${JSON.stringify(sel)}))`);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }); });
  const holds = (t, sel = 'input, textarea') => inTab(t, js => js(`[...document.querySelectorAll(${JSON.stringify(sel)})].map(x => x.value).join('|')`));
  const fill = (url, doc, more = {}) => call('fill', { in: 'chrome', url, doc, ...more });

  // Nothing until the owner allows the document on the site: the agent gets the owner's command, and the page gets nothing.
  let tax = await open(A.origin + '/tax'); await click(tax, '[name=pan]');
  let r = await fill(A.origin + '/tax', 'PAN card'); const none = await fill(A.origin + '/tax', 'Passport');
  check('in Chrome too, nothing is typed before the owner allows it, and the answer has the owner\'s command', r.result === 'not_allowed' && r.reply.includes(`vault docs allow ${A.origin} "PAN card"  Then`) && none.reply.includes(`vault docs number "Passport" && vault docs allow ${A.origin} "Passport"`) && await holds(tax) === '|', `${r.result} ${none.result}`);
  admin(['docs', 'allow', A.origin, 'me', 'PAN card', 'Aadhaar']);

  // The box that has the cursor gets the number. The tab is the owner's: it is not moved, sent or closed.
  const before = (await sites()).join(); r = await fill(A.origin + '/tax', 'PAN card');
  check('the number goes into the box that has the cursor, on the tab that is on that address', r.result === 'filled' && r.in === 'chrome' && r.document === 'PAN card' && await holds(tax) === PAN + '|' && (await sites()).join() === before, `${r.result} ${r.why || ''}`);
  await click(tax, '[name=aadhaar]'); r = await fill(A.origin + '/tax?from=menu#top', 'aadhaar');   // the address as an agent might give it
  const inFront = await inTab(tax, js => js('document.hasFocus()'));
  check('saved with spaces, typed without; the page\'s address with something after it still finds the tab', r.result === 'filled' && await holds(tax) === PAN + '|' + AADHAAR, `${r.result} ${r.why || ''}; the page had the keyboard: ${inFront}`);
  // The owner looks at another tab meanwhile: the form's tab is behind, and still gets it.
  await click(tax, '[name=pan]'); const other = await open(A.origin + '/echo'); await local('/json/activate/' + other.id); await sleep(300);
  r = await fill(A.origin + '/tax', 'PAN card', { clear: 'yes' }); const emptied = await holds(tax); r = [r.result, (await fill(A.origin + '/tax', 'PAN card')).result].join();
  check('a tab that is behind another one is filled too; clear=yes empties the box that has the cursor, and no other box the vault filled', r === 'cleared,filled' && emptied === '|' + AADHAAR && await holds(tax) === PAN + '|' + AADHAAR, `${r} "${emptied === '|' + AADHAAR ? '' : 'not as it should be'}"; shown: ${await inTab(tax, js => js('document.visibilityState'))}`);
  await local('/json/close/' + other.id);
  // The cursor in a box the vault did not fill: clear=yes empties nothing.
  await inTab(tax, js => js(`document.querySelector('form').insertAdjacentHTML('beforeend', '<input name=own value=mine>'); document.querySelector('[name=own]').focus()`)); const notMine = await fill(A.origin + '/tax', 'PAN card', { clear: 'yes' });
  check('clear=yes with the cursor in a box the vault did not fill empties nothing', notMine.result === 'not_a_box' && /typed no number into the box that has the cursor/.test(notMine.why) && await holds(tax) === PAN + '|' + AADHAAR + '|mine', `${notMine.result} ${await holds(tax) === PAN + '|' + AADHAAR + '|mine'}`);
  await inTab(tax, js => js(`document.querySelector('[name=own]').remove()`));

  // The wrong page: no tab on that address, two of them, no box with the cursor, a site that is not allowed.
  const noTab = await fill(A.origin + '/udyam', 'Aadhaar'), twin = await open(A.origin + '/tax'), two = await fill(A.origin + '/tax', 'Aadhaar'); await local('/json/close/' + twin.id);
  await inTab(tax, js => js('document.activeElement.blur()')); const noCursor = await fill(A.origin + '/tax', 'Aadhaar');
  const away = await open(B.origin + '/udyam'); await click(away, '[name=aadhaar]'); const notHere = await fill(B.origin + '/udyam', 'Aadhaar');
  check('no tab on that address, two tabs on it, no box with the cursor, a site that is not allowed: nothing is typed', [noTab, two, noCursor].every(x => x.result === 'wrong_page') && /no tab/.test(noTab.why) && /more than one/.test(two.why) && /has the cursor/.test(noCursor.why) && notHere.result === 'not_allowed' && await holds(away) === '|||on' && await holds(tax) === PAN + '|' + AADHAAR, [noTab, two, noCursor, notHere].map(x => x.result).join());
  await shut();

  // The kinds of box: a password box takes it; a search box, a form sent by address, free text and a frame do not.
  const kisan = await open(A.origin + '/kisan'); await click(kisan, '[name=aadhaar]'); r = await fill(A.origin + '/kisan', 'Aadhaar');
  const wrong = await open(A.origin + '/wrong'), said = [];
  for (const sel of ['[name=q]', '[name=s]', '[name=r]', '[name=c]', '[name=msg]', '[name=fm]', '[name=away]']) { await click(wrong, sel); said.push((await fill(A.origin + '/wrong', 'PAN card')).result); }
  const framed = await open(A.origin + '/framed'); await sleep(500);
  await inTab(framed, js => js(`document.querySelectorAll('iframe')[1].contentDocument.querySelector('[name=aadhaar]').focus()`)); const inFrame = await fill(A.origin + '/framed', 'Aadhaar');
  const frameHolds = await inTab(framed, js => js(`[...document.querySelectorAll('iframe')[1].contentDocument.querySelectorAll('input')].map(x => x.value).join('|')`));
  check('a password box takes the number; a search box, a form sent by address, free text and a frame get nothing', r.result === 'filled' && await holds(kisan, '[name=aadhaar]') === AADHAAR && said.every(x => x === 'not_a_box') && await holds(wrong) === '||||||' && inFrame.result === 'not_a_box' && /frame/.test(inFrame.why) && frameHolds === '|||on' && !B.posts.length && !B.saw.size, `${r.result}; ${said.join()}; frame: ${inFrame.result}`);
  await shut();

  // A box that would cut it gets nothing; one that did not keep it is emptied; one that adds spaces keeps it.
  const boxes = await open(A.origin + '/boxes'), tried = [];
  await inTab(boxes, js => js(`document.querySelector('[name=mail]').value = 'ref ${PAN}'; document.querySelector('[name=digits]').value = '42'`));   // the owner's own words: one holds the very number
  for (const [sel, doc, more] of [['[name=short]', 'PAN card'], ['[name=cut]', 'PAN card'], ['[name=digits]', 'PAN card'], ['[name=fixed]', 'PAN card'], ['[name=spaced]', 'Aadhaar'], ['[name=short]', 'Aadhaar', { as: 'saved' }]]) { await click(boxes, sel); tried.push((await fill(A.origin + '/boxes', doc, more)).result); }
  check('a box that would cut the number gets nothing, one that did not keep it gets back what it held, one that adds spaces keeps it, and no other box is touched', tried.join() === 'not_taken,not_taken,not_taken,not_a_box,filled,not_taken' && await holds(boxes) === SAVED + '|||42||ref ' + PAN, tried.join() + ' ' + (await holds(boxes)).replace(PAN, '<the number>').replace(SAVED, '<saved>'));
  // A page that copies what is typed into free text: nothing of the number stays there either. And a number that was refused leaves the form to be sent as it was.
  const jump = await open(A.origin + '/jump'); await click(jump, '[name=cp]'); const carried = await fill(A.origin + '/jump', 'PAN card'), plainNo = await open(A.origin + '/plain'); await click(plainNo, '[name=tiny]'); const tinyNo = await fill(A.origin + '/plain', 'PAN card'); await click(plainNo, '[name=odd]'); const oddNo = await fill(A.origin + '/plain', 'PAN card');
  check('a number carried off into free text is taken back out of it, and a number refused before or after it was typed leaves the form to be sent as it was', carried.result === 'not_taken' && await holds(jump) === '||||||on the board' && tinyNo.result === 'not_taken' && oddNo.result === 'not_taken' && await inTab(plainNo, js => js(`document.querySelector('form').getAttribute('method')`)) === null, `${carried.result} "${(await holds(jump)).replace(PAN, '<the number>')}" ${tinyNo.result}`);
  // A box inside a web component that already holds something and does not keep the number: it gets back what it held.
  const part = await open(A.origin + '/part'), MEMBER = `document.querySelector('acme-member').shadowRoot.querySelector('input')`; await inTab(part, js => js(MEMBER + '.focus()')); const inPart = await fill(A.origin + '/part', 'PAN card');
  check('in Chrome too, a box inside a web component that did not keep the number gets back what it held, and is not emptied', inPart.result === 'not_taken' && await inTab(part, js => js(MEMBER + '.value')) === 'Asha Rao', `${inPart.result} "${await inTab(part, js => js(MEMBER + '.value'))}"`);
  await local('/json/close/' + part.id);
  await local('/json/close/' + jump.id); await local('/json/close/' + plainNo.id);
  // A form that says nothing about how it is sent, sent by the browser: the number goes in the body, never in an address.
  const plain = await open(A.origin + '/plain'); await click(plain, '[name=id]'); r = await fill(A.origin + '/plain', 'PAN card'); await click(plain, 'button'); await sleep(700);
  check('a form the browser would send by address is sent in the body instead', r.result === 'filled' && A.posts.some(p => p.path === '/plain' && p.fields.id === PAN) && ![...A.asked, ...B.asked].some(u => NUMBERS.some(x => u.includes(x))), r.result);

  // Any other saved field goes the same way (the add-on's fill is kept the same as the gateway's): words into a text
  // area, a choice picked in a dropdown, a date set in a browser's own date box and typed the way a box wants it, a
  // month set in a month box. A number goes into no text area and no email box, and a dropdown with no choice for the
  // value is left as it was.
  const STREET = `${digits(2)}, Lake View Road ${digits(5)}`, BORN = `19${70 + Math.floor(Math.random() * 20)}-0${1 + Math.floor(Math.random() * 9)}-1${Math.floor(Math.random() * 9)}`, EXP = `0${1 + Math.floor(Math.random() * 9)}/3${1 + Math.floor(Math.random() * 8)}`;
  NUMBERS.push(STREET, BORN, BORN.split('-').reverse().join('-'));
  for (const [name, kind, fields] of [['Home', 'Address', [['line 1', STREET], ['state', 'kerala'], ['PIN code', '0' + digits(5)]]], ['Me', 'Personal details', [['date of birth', BORN]]], ['My card', 'Card', [['expiry', EXP]]], ['Odd address', 'Address', [['line 2', '4242 4242 4242 4242'], ['city', 'Oddpur']]]]) { admin(['docs', 'add', name, 'me', '-', kind], '\n{"files":[]}\n'); for (const [f, v] of fields) admin(['docs', 'set', name, 'me', f], v); }
  NUMBERS.push('4242 4242 4242 4242', '4242424242424242'); const oddWindow = admin(['docs', 'allow-check', A.origin, '-', 'Odd address']);
  admin(['docs', 'allow', A.origin, '-', 'Home', 'Me', 'My card', 'Odd address']);
  const form = await open(A.origin + '/address'), into = async (sel, item, field, more = {}) => { await inTab(form, js => js(`document.querySelector(${JSON.stringify(sel)}).focus()`)); return (await call('fill', { in: 'chrome', url: A.origin + '/address', item, field, ...more })).result; };
  const went = [await into('[name=street]', 'Home', 'line 1'), await into('[name=state]', 'Home', 'state'), await into('[name=dob]', 'Me', 'date of birth'), await into('[name=dobtext]', 'Me', 'date of birth', { as: 'DD-MM-YYYY' }), await into('[name=since]', 'My card', 'expiry'),
    await into('[name=street]', 'Home', 'PIN code'), await into('[name=email]', 'Home', 'PIN code'), await into('[name=country]', 'Me', 'date of birth', { as: 'DD' }), await into('[name=since]', 'Me', 'date of birth')];
  const there = () => inTab(form, js => js(`['street', 'state', 'dob', 'dobtext', 'since', 'email', 'country'].map(n => document.querySelector('[name=' + n + ']').value).join('|')`)), wanted = [STREET, 'KE', BORN, BORN.split('-').reverse().join('-'), `203${EXP[4]}-${EXP.slice(0, 2)}`, '', 'India'].join('|'), had = await there();
  check('in Chrome too, any saved field goes into the box that has the cursor: words into a text area, a choice picked in a dropdown, a date into a date box and into a typed box, a month into a month box; a number into no text area or email box, and a dropdown with no choice for it is left as it was', went.join() === 'filled,filled,filled,filled,filled,not_a_box,not_a_box,not_taken,not_a_box' && had === wanted, `${went} ${had === wanted ? '' : 'the boxes are not as they should be'}`);
  await inTab(form, js => js(`document.querySelector('[name=state]').focus()`)); const unpicked = (await call('fill', { in: 'chrome', url: A.origin + '/address', clear: 'yes' })).result, afterClear = (await there()).split('|')[1];
  check('in Chrome too, clear=yes puts a dropdown the vault picked in back to the choice the page came with', unpicked === 'cleared' && afterClear === '', `${unpicked} "${afterClear}"`);
  await shut();

  // A card at a shop's checkout. The card boxes are not the shop's: they sit in a frame of its payment company, another
  // address, directly below the shop's page. The agent clicks the box inside the frame (a real click here) and asks with
  // the SHOP page's address. The vault types there only into a frame whose address is on its list of payment companies'
  // form frames, and only the owner adds to that list.
  {
  const CARDNO = '0' + digits(15), CVC = 'Q' + digits(3), HOLDER = 'Asha ' + digits(6), LINE1 = `${digits(2)} Canal Road ${digits(5)}`, PHRASE = 'phrase ' + digits(8);
  NUMBERS.push(CARDNO, CVC, HOLDER, LINE1, PHRASE);
  for (const [f, v] of [['number', CARDNO], ['security code', CVC], ['name on card', HOLDER]]) admin(['docs', 'set', 'My card', 'me', f], v);
  admin(['categories', 'add', 'plain', 'Secret note', 'phrase:text:hidden']); admin(['docs', 'add', 'Note', 'me', '-', 'Secret note'], '\n{"files":[]}\n'); admin(['docs', 'set', 'Note', 'me', 'phrase'], PHRASE); admin(['docs', 'set', 'Home', 'me', 'line 2'], LINE1); admin(['docs', 'allow', A.origin, '-', 'Note']);
  const inFrame = (t, row) => inTab(t, async (js, send) => { for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: 60, y: 200 + 10 + 40 * row + 12, button: 'left', clickCount: 1 }); }), ROW = { ccnum: 0, ccexp: 1, cvc: 2, addr: 3, find: 4 };
  // A card is typed in the owner's Chrome only for a short while after their own yes: each try here comes right after one.
  const yes = () => admin(['docs', 'allow', A.origin, '-', 'My card']), card = (page, field, more = {}) => { yes(); return call('fill', { in: 'chrome', url: page, item: 'My card', field, ...more }); }, sawIn = async (site, box) => { await sleep(300); return site.saw.get('/cardframe ' + box); };
  const shop = await open(A.origin + '/shop'); await sleep(500); const own = (await list()).filter(x => x.type === 'iframe').map(x => x.url);
  console.log(`NOTE  the payment frame runs ${own.some(u => u.startsWith(B.origin)) ? 'in a process of its own, as a real payment company\'s does' : 'in the shop page\'s process here (another address, the same site): a frame in a process of its own was not tried'}`);
  await inFrame(shop, ROW.ccnum); const unknown = await card(A.origin + '/shop', 'number'), listed0 = await call('frames'), byAgent = await call('frames', { action: 'add', site: B.origin });
  check('a box in a frame the vault does not know gets nothing: the answer names the frame\'s address and has the owner\'s line to add it, and an agent cannot add it', unknown.result === 'not_a_box' && unknown.frame === B.origin && unknown.reply.includes(`(Vault shows you both addresses before anything changes): vault frames add ${B.origin} --on ${A.origin}  Then tell me`) && /Nothing was typed/.test(unknown.reply) && !B.saw.size
    && listed0.frames.some(f => f.frame === 'https://js.stripe.com') && !listed0.frames.some(f => f.frame === B.origin) && typeof byAgent.error === 'string' && !(await call('frames')).frames.some(f => f.frame === B.origin), JSON.stringify(unknown).slice(0, 200));
  const asked7 = admin(['frames', 'add-check', B.origin, A.origin + '/shop']), added = admin(['frames', 'add', B.origin, A.origin]), again = admin(['frames', 'add', B.origin + '/v3/inner.html', A.origin]), starter = admin(['frames', 'remove', 'https://js.stripe.com', '-']), notSite = admin(['frames', 'add', 'js.stripe.com', A.origin]), noShop = admin(['frames', 'add', B.origin, '-']);
  check('the owner adds a payment frame for one shop, by the two addresses Vault\'s window is given; one Vault starts with stays', asked7 === `${A.origin}\n${B.origin}\n` && new RegExp(`^Added ${B.origin} for ${A.origin}\\. In your Chrome, Vault now types what you allowed on ${A.origin} also into a box inside a frame from that address`).test(added) && /already counts on/.test(again) && /is one of the frames Vault starts with/.test(starter)
    && /give the frame's address and the shop's, each as https/.test(notSite) && /say which shop it is for/.test(noShop) && (await call('frames')).frames.find(f => f.frame === B.origin)?.only_on === A.origin, added.slice(0, 80));
  // The window's own words for that, read out of vault-root.sh and run with "say" (nothing is shown).
  const frameWords = (() => { const script = /<<'EOW' \|\| echo failed\n([^]*?)\nEOW\n/.exec(readFileSync(join(ROOT, 'setup/vault-root.sh'), 'utf8'))?.[1] || ''; try { return execFileSync('/usr/bin/osascript', ['-', 'say', 'https://shop.example', 'https://js.pay-secure.example'], { input: script, stdio: ['pipe', 'pipe', 'pipe'] }).toString(); } catch (e) { return 'ERR ' + e.stderr; } })();
  check('Vault\'s window for a new frame names the shop and the frame\'s address, each on a line of its own, and says who gets what is typed there', frameWords === 'Vault was asked to type what you allowed on this website:\n\n    https://shop.example\n\nalso into boxes that belong to this other address, inside that website\'s pages:\n\n    https://js.pay-secure.example\n\nWhoever runs that other address gets what is typed there: a card, if you allowed one. Press Allow only if you know it is the company this website takes payments through.\n', frameWords.slice(0, 80));
  const typedIn = [await card(A.origin + '/shop', 'number')]; await inFrame(shop, ROW.ccexp); typedIn.push(await card(A.origin + '/shop', 'expiry')); await inFrame(shop, ROW.cvc); typedIn.push(await card(A.origin + '/shop', 'security code'));
  await click(shop, '[name=ccname]'); typedIn.push(await card(A.origin + '/shop', 'name on card'));
  const framed = [await sawIn(B, 'ccnum'), await sawIn(B, 'ccexp'), await sawIn(B, 'cvc')], wantFramed = [CARDNO, `${EXP.slice(0, 2)} / ${EXP.slice(3)}`, CVC];
  check('with the frame on the list, the card goes into the payment company\'s frame, box by box, and the name into the shop\'s own page', typedIn.every(x => x.result === 'filled' && x.in === 'chrome') && framed.join('|') === wantFramed.join('|') && await holds(shop) === HOLDER, `${typedIn.map(x => x.result + (x.why && x.result !== 'filled' ? ' ' + x.why.slice(0, 50) : ''))} ${framed.map((v, i) => v === wantFramed[i])}`);
  // A box that suggests as you type takes a field of words that is not hidden (an address line), never a number or a
  // hidden field; a real search box takes nothing.
  await inFrame(shop, ROW.addr); const suggest = [(await call('fill', { in: 'chrome', url: A.origin + '/shop', item: 'Home', field: 'PIN code' })).result, (await call('fill', { in: 'chrome', url: A.origin + '/shop', item: 'Note', field: 'phrase' })).result, (await card(A.origin + '/shop', 'security code')).result, (await call('fill', { in: 'chrome', url: A.origin + '/shop', item: 'Home', field: 'line 2' })).result];
  await inFrame(shop, ROW.find); suggest.push((await call('fill', { in: 'chrome', url: A.origin + '/shop', item: 'Home', field: 'line 2' })).result);
  check('a box that suggests as you type takes an address line, and no number and no hidden field; a search box takes nothing', suggest.join() === 'not_a_box,not_a_box,not_a_box,filled,not_a_box' && await sawIn(B, 'addr') === LINE1 && !B.saw.has('/cardframe find'), suggest.join());
  await inFrame(shop, ROW.cvc); const cleared = await call('fill', { in: 'chrome', url: A.origin + '/shop', clear: 'yes' }), afterCvc = await sawIn(B, 'cvc'); await inFrame(shop, ROW.find); const notVaults = await call('fill', { in: 'chrome', url: A.origin + '/shop', clear: 'yes' });
  check('clear=yes empties what the vault typed in the frame, and only that', cleared.result === 'cleared' && afterCvc === '' && notVaults.result === 'not_a_box' && await sawIn(B, 'ccnum') === CARDNO, `${cleared.result} "${afterCvc}" ${notVaults.result}`);
  const worker = (await list()).find(x => x.type === 'service_worker' && x.url.includes(ADDON_ID)), MARK = 'DIRECT' + digits(10); NUMBERS.push(MARK);
  const direct = (top, chain, leaf, origin, frames, word = 'word-of-this-test', how = { kind: 'number', picks: [] }) => inTab(worker, js => js(`(async () => { const [t] = await chrome.tabs.query({ url: ${JSON.stringify(top)} }), every = { tabId: t.id, allFrames: true }, wait = ms => new Promise(y => setTimeout(y, ms));
    await chrome.scripting.executeScript({ target: every, files: ['page.js'] });
    const all = await chrome.scripting.executeScript({ target: every, func: () => location.href }), id = href => all.find(f => f.result === href).frameId;
    const run = async (frameId, f, ...a) => (await chrome.scripting.executeScript({ target: { tabId: t.id, frameIds: [frameId] }, func: (f, a) => vault[f](...a), args: [f, a] }))[0].result;
    for (const href of ${JSON.stringify(chain)}) { await run(id(href), 'point', ${JSON.stringify(word)}); await wait(150); }
    return String(await run(id(${JSON.stringify(leaf)}), 'framed', ${JSON.stringify(word)}, ${JSON.stringify(origin)}, ${JSON.stringify(MARK)}, Date.now() + 5000, false, ${JSON.stringify(how) ?? 'undefined'}, ${JSON.stringify(frames)})); })()`));
  // The value goes into the payment frame and into no other frame of the page. A shop's page has frames of others too
  // (ads, counters): here a second frame from another address is put beside the payment frame, and what the add-on
  // hands to it is recorded there, in the add-on's own world. It is asked whether it holds the word, and never given the value.
  await inTab(shop, js => js(`new Promise(y => { const f = document.createElement('iframe'); f.src = ${JSON.stringify(C.origin + '/echo')}; f.style = 'position:absolute;left:0;top:450px;width:300px;height:60px'; f.onload = () => y(true); document.body.append(f); })`)); await sleep(300);
  const inWorld = (href, code) => inTab(worker, js => js(`(async () => { const [t] = await chrome.tabs.query({ url: ${JSON.stringify(A.origin + '/shop')} }), all = await chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, func: () => location.href });
    const id = all.find(f => f.result === ${JSON.stringify(href)}).frameId; await chrome.scripting.executeScript({ target: { tabId: t.id, frameIds: [id] }, files: ['page.js'] });
    return JSON.stringify((await chrome.scripting.executeScript({ target: { tabId: t.id, frameIds: [id] }, func: ${code} }))[0].result); })()`));
  const LISTEN = `() => { globalThis.heard = []; for (const f of Object.keys(vault)) { const was = vault[f]; if (typeof was === 'function') vault[f] = (...a) => { heard.push([f, ...a.map(x => JSON.stringify(x))]); return was(...a); }; } return true; }`;
  await inWorld(C.origin + '/echo', LISTEN); await inWorld(A.origin + '/shop', LISTEN);
  await inFrame(shop, ROW.ccnum); const besides = await card(A.origin + '/shop', 'number'), heard = JSON.parse(await inWorld(C.origin + '/echo', '() => globalThis.heard')), heardTop = JSON.parse(await inWorld(A.origin + '/shop', '() => globalThis.heard')), gotIt = await sawIn(B, 'ccnum');
  check('a second frame on the shop\'s page, from another address, is asked nothing and handed nothing; and the shop\'s own page is asked where the cursor is, and never handed the value either, when the box sits in the payment frame', besides.result === 'filled' && besides.box === 'cc-number' && gotIt === CARDNO && !JSON.stringify(heard).includes(CARDNO) && !heard.some(h => ['framed', 'unframed', 'fill', 'type'].includes(h[0]))
    && heardTop.some(h => h[0] === 'fill') && heardTop.some(h => h[0] === 'point') && !JSON.stringify(heardTop).includes(CARDNO), `${besides.result} ${besides.box}; the other frame was asked: ${[...new Set(heard.map(h => h[0]))].join() || 'nothing'}; the page: ${[...new Set(heardTop.map(h => h[0]))].join()}; the value among it: ${JSON.stringify([heard, heardTop]).includes(CARDNO)}`);
  // A real card form moves the cursor on by itself (found on a real Stripe form, 29 Dec: the security code went into
  // the expiry box and was answered "filled"). After the number the cursor is in the expiry box, with no click. A
  // security code asked for now is not typed: that box says, in the web's own words, that it is for something else.
  // The expiry asked for now is, and the answer says which box took it.
  const frameTarget = async () => { const all = (await list()).filter(x => x.type === 'iframe' && x.url.startsWith(B.origin + '/cardframe')); return all.find(x => x.parentId === shop.id) || all[0]; }, inCard = async code => { const f = await frameTarget(); return f ? inTab(f, js => js(code)) : inTab(shop, js => js(`document.querySelector('iframe').contentWindow.eval(${JSON.stringify(code)})`)); };
  const movedTo = await inCard(`document.activeElement.name`), expBefore = await sawIn(B, 'ccexp'), wrongBox = await card(A.origin + '/shop', 'security code'), expStill = await sawIn(B, 'ccexp'), rightBox = await card(A.origin + '/shop', 'expiry');
  check('when the form has moved the cursor on by itself, a field is not typed into a box the page marks for something else; the right field is, and the answer names the box by the web\'s own word', movedTo === 'ccexp' && wrongBox.result === 'not_taken' && /marks for something else/.test(wrongBox.why) && /click the right box again/.test(wrongBox.why) && expStill === expBefore && !String(expStill).includes(CVC)
    && rightBox.result === 'filled' && rightBox.box === 'cc-exp' && await sawIn(B, 'ccexp') === wantFramed[1], `cursor in ${movedTo}; ${wrongBox.result}; ${rightBox.result} ${rightBox.box}`);
  // A payment form draws its boxes again (another way to pay looked at, then the card again): new boxes, the old
  // values. They are the vault's to empty all the same: clear=yes with the cursor in one, and all of them when the page is left.
  await inFrame(shop, ROW.cvc); await card(A.origin + '/shop', 'security code');
  await inCard(`for (const n of ['ccnum', 'cvc']) { const o = document.querySelector('[name=' + n + ']'), fresh = o.cloneNode(); fresh.value = o.value; o.replaceWith(fresh); } 0`);
  const redrawn = await inCard(`['ccnum', 'cvc'].map(n => document.querySelector('[name=' + n + ']').value).join('|')`); await inFrame(shop, ROW.cvc);
  const clearedNew = await call('fill', { in: 'chrome', url: A.origin + '/shop', clear: 'yes' }), afterNew = await inCard(`['ccnum', 'cvc'].map(n => document.querySelector('[name=' + n + ']').value).join('|')`);
  // Another box of that form that happens to hold the very same thing (here: the search box, filled by the page's own
  // script with the card number) is not the vault's: clear=yes with the cursor there empties nothing, and leaving the
  // page leaves it alone. (Codex, 29 Dec: a quantity of 08 was emptied after an expiry month of 08.)
  await inCard(`document.querySelector('[name=find]').value = ${JSON.stringify(CARDNO)}; 0`); await inFrame(shop, ROW.find); const notTheVaults = await call('fill', { in: 'chrome', url: A.origin + '/shop', clear: 'yes' }), findStill = await inCard(`document.querySelector('[name=find]').value`);
  await inCard(`dispatchEvent(new Event('pagehide')); 0`); const afterLeft = await inCard(`['ccnum', 'ccexp', 'cvc'].map(n => document.querySelector('[name=' + n + ']').value).join('|')`), findAfterLeft = await inCard(`const f = document.querySelector('[name=find]'), v = f.value; f.value = ''; v`);
  check('boxes the form drew again with what the vault typed are emptied too: by clear=yes with the cursor in one, and all of them when the page is left; another box that only holds the same thing is never touched', redrawn === `${CARDNO}|${CVC}` && clearedNew.result === 'cleared' && afterNew === `${CARDNO}|` && afterLeft === '||' && notTheVaults.result === 'not_a_box' && findStill === CARDNO && findAfterLeft === CARDNO, `${clearedNew.result} "${afterNew === CARDNO + '|' ? 'the code is gone, the number stays' : 'NOT AS IT SHOULD BE'}" then "${afterLeft === '||' ? 'all gone' : 'SOMETHING LEFT'}"`);
  // One frame of the page that can't run a script just now (a debugging tool holds a new frame at its start, as browser
  // tools do for a moment) used to stall every fill for 15 seconds, and the answer blamed Chrome (found on a real
  // form, 29 Dec). No step waits on every frame any more.
  { const ws = new WebSocket(shop.webSocketDebuggerUrl); await new Promise(y => { ws.onopen = y; }); let n = 0; const events = [];
    ws.addEventListener('message', m => { const d = JSON.parse(m.data); if (d.method) events.push(d); });
    const send = (method, params = {}, sessionId) => new Promise(y => { const id = ++n, hear = m => { const d = JSON.parse(m.data); if (d.id === id) { ws.removeEventListener('message', hear); y(d.result ?? d); } }; ws.addEventListener('message', hear); ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    await send('Runtime.evaluate', { expression: `(() => { const f = document.createElement('iframe'); f.src = ${JSON.stringify(D.origin + '/cardframe')}; f.style = 'position:absolute;left:0;top:520px;width:200px;height:40px'; document.body.append(f); })()` }); await sleep(1200);
    const paused = events.filter(e => e.method === 'Target.attachedToTarget' && e.params.waitingForDebugger).map(e => e.params.sessionId);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: 60, y: 200 + 10 + 12, button: 'left', clickCount: 1 });
    yes(); const t0 = Date.now(), whilePaused = await call('fill', { in: 'chrome', url: A.origin + '/shop', item: 'My card', field: 'number' }), took = Date.now() - t0;
    for (const sid of paused) await send('Runtime.runIfWaitingForDebugger', {}, sid); await send('Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false, flatten: true }); ws.close();
    check('a frame of the page that cannot answer just now holds up nothing: the card box is filled at once, and Chrome is not called closed', paused.length >= 1 && whilePaused.result === 'filled' && took < 5000 && await sawIn(B, 'ccnum') === CARDNO, `${paused.length} frame held; ${whilePaused.result} in ${took} ms`); }
  // A document's number goes where it always went and nowhere new: not into a payment company's frame, listed or not.
  await inFrame(shop, ROW.cvc); const sawB = JSON.stringify([...B.saw]), paperInFrame = await fill(A.origin + '/shop', 'PAN card');
  check('a document\'s number is typed into no frame, a listed payment frame included', paperInFrame.result === 'not_a_box' && /frame/.test(paperInFrame.why) && JSON.stringify([...B.saw]) === sawB, `${paperInFrame.result}: ${(paperInFrame.why || '').slice(0, 60)}`);
  // A frame the owner added counts for the shop they added it for, and for no other site an item is allowed on.
  admin(['docs', 'allow', C.origin, '-', 'My card']); const otherShop = await open(C.origin + '/echo');
  await inTab(otherShop, js => js(`new Promise(y => { const f = document.createElement('iframe'); f.src = ${JSON.stringify(B.origin + '/cardframe')}; f.style = 'position:absolute;left:0;top:200px;width:400px;height:220px;border:0'; f.onload = () => y(true); document.body.append(f); })`)); await sleep(400);
  const sawB2 = JSON.stringify([...B.saw]); await inFrame(otherShop, ROW.cvc); const onOther = await call('fill', { in: 'chrome', url: C.origin + '/echo', item: 'My card', field: 'security code' }); await local('/json/close/' + otherShop.id); await local('/json/activate/' + shop.id); await sleep(300);
  check('a frame the owner added for one shop counts for nothing on another site the card is allowed on: the answer names it, with the line for that site', onOther.result === 'not_a_box' && onOther.frame === B.origin && onOther.reply.includes(`vault frames add ${B.origin} --on ${C.origin}  Then tell me`) && JSON.stringify([...B.saw]) === sawB2, `${onOther.result} ${onOther.frame}`);
  // (While the shop's tab is still the one in front: a click in a tab behind does not put the cursor into a frame that runs in a process of its own.)
  await inFrame(shop, ROW.ccnum); const control = await direct(A.origin + '/shop', [A.origin + '/shop'], B.origin + '/cardframe', A.origin, [B.origin]), controlSaw = await sawIn(B, 'ccnum');
  // The other way round (an update half done, or taken back): a gateway of before there were items says nothing of how
  // to type. It is answered with the one word for success it knows, though the box says what it is for.
  const asOldGateway = await direct(A.origin + '/shop', [A.origin + '/shop'], B.origin + '/cardframe', A.origin, [B.origin], 'word-of-an-older-gateway', null);
  check('a request from a gateway of before there were items is typed by a document number\'s rules and answered with the bare word it knows', asOldGateway === 'ok' && control === 'ok cc-number', `${asOldGateway} / ${control}`);
  // The same frame one level too deep: inside a frame of the shop's own, and inside a frame of another site. And on a
  // page of a site the card is not allowed on. Nothing is typed in any of them.
  admin(['frames', 'add', C.origin, A.origin]); const before = JSON.stringify([...B.saw, ...C.saw]);
  const deep = await open(A.origin + '/shopdeep'); await sleep(500); await inFrame(deep, ROW.ccnum); const tooDeep = await card(A.origin + '/shopdeep', 'number');
  const wrap = await open(A.origin + '/shopwrap'); await sleep(500); await inFrame(wrap, ROW.ccnum); const wrapped = await card(A.origin + '/shopwrap', 'number');
  const elsewhere = await open(B.origin + '/shop'); await sleep(500); await inFrame(elsewhere, ROW.ccnum); const notAllowed = await card(B.origin + '/shop', 'number'); await sleep(300);
  check('a payment frame inside another frame, of the shop\'s own or of another site, gets nothing; nor does one on a page of a site the card is not allowed on', tooDeep.result === 'not_a_box' && /frame inside another frame/.test(tooDeep.why) && wrapped.result === 'not_a_box' && notAllowed.result === 'not_allowed' && JSON.stringify([...B.saw, ...C.saw]) === before, `${tooDeep.result} ${wrapped.result} ${notAllowed.result}: ${(tooDeep.why || '').slice(0, 60)}`);
  // What the frame itself checks, asked of it directly (through the add-on's own worker, as the add-on asks): the word is
  // handed down frame by frame to the payment frame, which then has to refuse by itself. It refuses when it is not
  // directly below the page, when the page above is not the allowed site, and when its own address is not on the list.
  const asked = [await direct(A.origin + '/shopdeep', [A.origin + '/shopdeep', A.origin + '/shop'], B.origin + '/cardframe', A.origin, [B.origin]),            // two levels down, both of the shop's own
    await direct(A.origin + '/shopwrap', [A.origin + '/shopwrap', B.origin + '/shop'], C.origin + '/cardframe', A.origin, [C.origin]),                       // below another site's frame
    await direct(A.origin + '/shop', [A.origin + '/shop'], B.origin + '/cardframe', C.origin, [B.origin]),                                                 // the page above is not the site named
    await direct(A.origin + '/shop', [A.origin + '/shop'], B.origin + '/cardframe', A.origin, [C.origin, 'https://js.stripe.com']),                       // not on the list
    await direct(A.origin + '/shop', [], B.origin + '/cardframe', A.origin, [B.origin], 'a-word-nobody-handed-down')];                                                                  // never handed the word: not the frame with the cursor
  check('asked directly, the payment frame itself refuses when it is not directly below the page, when the page above is not the allowed site, when its address is not on the list, and when it was not handed the word; handed all four, it types', asked.join() === `deep,deep,site,unlisted ${B.origin},no` && control === 'ok cc-number' && controlSaw === MARK && ![...C.saw.values()].includes(MARK), `${asked.join()} / ${control}`);
  // A frame that takes the cursor between the vault's look and its typing is not handed the value because it says it
  // has the word: the value goes only to a document that has itself passed the look. (Second security read, 29 Dec: an
  // unlisted frame that took the cursor in that gap was handed the number as an argument in 2 of 26 tries.) Made to
  // happen every time here: the moment the payment frame hears the word of the look, the shop's page puts the cursor
  // into another frame, one that is not on the list (the one that was held paused further up, from a third address).
  const thiefTarget = (await list()).find(x => x.type === 'iframe' && x.url.startsWith(D.origin + '/cardframe'));
  await inWorld(D.origin + '/cardframe', LISTEN);
  await inTab(thiefTarget, js => js(`addEventListener('message', e => { if (e.data && e.data.take) { window.took = (window.took || 0) + 1; document.querySelector('[name=ccnum]').focus(); } }); true`));
  await inTab(shop, js => js(`addEventListener('message', e => { if (e.data && e.data.steal) { window.stole = (window.stole || 0) + 1; const f = [...document.querySelectorAll('iframe')].find(x => x.src.startsWith(${JSON.stringify(D.origin)})); f.focus(); f.contentWindow.postMessage({ take: 1 }, '*'); } }); true`));
  // The cursor has to move in the gap between the look and the typing (some tens of milliseconds, while the vault opens
  // the sealed value): a little after the payment frame hears the look's word. How long "a little" is differs from run
  // to run, so it is tried with several waits until one lands in the gap: the answer then names the other frame, AND
  // the vault's log has its "typing" line for that try, written as the value leaves the vault. (Without that line the
  // cursor moved before the look was over, the look itself named the other frame, and nothing was tried: such a try
  // passed for "in the gap" before, and the check then held even with the add-on's own asking taken out; 30 Dec.)
  await inCard(`addEventListener('message', e => { if (e.data && typeof e.data.vault === 'string') window.words = (window.words || 0) + 1; if (e.data && typeof e.data.vault === 'string' && window.armed != null) { const d = window.armed; window.armed = null; window.pending = setTimeout(() => parent.postMessage({ steal: 1 }, '*'), d); } }, true); true`);
  const sawBD = JSON.stringify([...D.saw]), staged = [], leftVault = () => readFileSync(join(DIR, 'log.jsonl'), 'utf8').split('\n').filter(l => l.includes('"typing')).length; let stolen = {}, inGap = false;
  // Too early (the look named the other frame): wait longer. Too late (the card went into its own box): wait less.
  // A move still waiting from the try before is taken back first: it would land in this one.
  // And each try starts only once the cursor is seen to be back in the card's own box: the page is put back where it
  // was (it scrolls when the other frame takes the cursor, and the click goes by its place on the page), the box is
  // given the cursor by the page's own script and clicked (a click alone did not take the cursor back from the other
  // frame), and both the page and the frame are asked where the cursor is, until they say so. A click whose effect had
  // not settled yet gave "wrong_page" on the first try and, after one "too early", "too early" on every later one
  // (seen in the full suite, 30 Dec).
  const inBox = async () => { for (let i = 0; i < 20; i++) { await inTab(shop, js => js(`scrollTo(0, 0); (f => f && f.focus())([...document.querySelectorAll('iframe')].find(x => x.src.startsWith(${JSON.stringify(B.origin)}))); 0`)); await inCard(`document.querySelector('[name=ccnum]').focus(); 0`).catch(() => {}); await inFrame(shop, ROW.ccnum);
    const top = await inTab(shop, js => js(`String(document.activeElement && document.activeElement.src || '')`)), box = await inCard(`document.hasFocus() ? String(document.activeElement && document.activeElement.name) : ''`).catch(() => '');
    if (String(top).startsWith(B.origin) && box === 'ccnum') return true; await sleep(100); } return false; };
  for (let lo = 0, hi = 400, wait = 60, tries = 0; tries < 30 && !inGap; tries++) {
    await local('/json/activate/' + shop.id); const ready = await inBox(); await inCard(`clearTimeout(window.pending); window.armed = ${wait}; 0`); const before = leftVault(); stolen = await card(A.origin + '/shop', 'number');
    const early = stolen.frame === D.origin && leftVault() === before; inGap = stolen.frame === D.origin && !early; staged.push(`${wait} ms: ${inGap ? 'in the gap' : early ? 'too early' : stolen.result}${ready ? '' : ' (the cursor was not in the card\'s box)'}`);
    // (on a busy Mac the look alone can take longer than any wait tried so far: then the range grows upward)
    if (early) { lo = wait; if (hi - lo < 6) hi = Math.min(hi * 2, 4000); } else { hi = wait; if (hi - lo < 6) lo = 0; } wait = Math.max(1, Math.round((lo + hi) / 2 + (tries % 3 - 1) * 3));
  }
  const thief = JSON.parse(await inWorld(D.origin + '/cardframe', '() => globalThis.heard'));
  check('a frame that took the cursor after the look is asked first, with no value, and refuses for itself: it is never handed the value, and nothing is typed in it', inGap && stolen.result === 'not_a_box' && stolen.frame === D.origin && thief.some(h => h[0] === 'framed') && !JSON.stringify(thief).includes(CARDNO) && JSON.stringify([...D.saw]) === sawBD, `${staged.join('; ')}; that frame was asked ${thief.filter(h => h[0] === 'framed').length} time(s); the value among it: ${JSON.stringify(thief).includes(CARDNO)}`);
  // Dropdowns in Chrome go by the same rules as in the vault's own browser (the two copies of that text are held
  // together here): a month is picked by the English name a choice shows, whatever number its value is (a list numbered
  // from 0), and a list that would have to be read by position (French names over numbers) is declined in words of its
  // own; a pick the page takes back, a choice in a group that is switched off and a list that takes several are left alone. And clear=yes puts back the choice
  // that was really there, or says that the page did not let go.
  admin(['docs', 'set', 'Home', 'me', 'city'], 'Pune'); yes();
  const pageJs = readFileSync(join(ROOT, 'addon/page.js'), 'utf8'), { MARKED, UNSURE } = await import('../gateway/fill.mjs');
  check('the add-on\'s rules for a dropdown\'s choice and for what a box says it is for are the gateway\'s own text', pageJs.includes('const choiceOf = ' + CHOICE + ';') && pageJs.includes('const markedAs = ' + MARKED + ';'));
  const drops = await open(A.origin + '/drops'), dropIn = async (n, item, field, more = {}) => { await inTab(drops, js => js(`document.querySelector('[name=${n}]').focus()`)); return (await call('fill', { in: 'chrome', url: A.origin + '/drops', item, field, ...more })).result; };
  const dropNow = () => inTab(drops, js => js(`['en0', 'back', 'grp', 'multi', 'ship', 'none', 'hold'].map(n => document.querySelector('[name=' + n + ']').value).join('|')`));
  const picked7 = [await dropIn('en0', 'My card', 'expiry', { as: 'MM' }), await dropIn('back', 'My card', 'expiry', { as: 'MM' }), await dropIn('grp', 'My card', 'expiry', { as: 'MM' }), await dropIn('multi', 'My card', 'expiry', { as: 'MM' }), await dropIn('ship', 'Home', 'city'), await dropIn('none', 'Home', 'city'), await dropIn('hold', 'Home', 'city')], nowIn = await dropNow();
  // And the second list's: a choice the page rewrites in place, and a list that gets a new choice in front after the
  // vault's pick (clear=yes still puts back the very choice that was there). (A list switched off by its fieldset can't
  // have the cursor in a real browser, so that case is tried in the vault's own browser only: test/items.mjs.)
  const more7 = [await dropIn('rew', 'My card', 'expiry', { as: 'MM' }), await dropIn('grow', 'Home', 'city')], grown = await inTab(drops, js => js(`document.querySelector('[name=grow]').value + '|' + document.querySelector('[name=rew]').value`));
  const unpick = async n => { await inTab(drops, js => js(`document.querySelector('[name=${n}]').focus()`)); return (await call('fill', { in: 'chrome', url: A.origin + '/drops', clear: 'yes' })).result; }, unpicked7 = [await unpick('ship'), await unpick('none'), await unpick('hold')], thenIn = await dropNow(), ungrown = await unpick('grow'), grownBack = await inTab(drops, js => js(`document.querySelector('[name=grow]').value`));
  check('in Chrome too: a pick the page rewrites in place is not called filled; and clear=yes puts back the very choice that was there though the page added one in front', more7.join() === 'not_taken,filled' && grown === 'Pune|' && ungrown === 'cleared' && grownBack === 'Goa', `${more7} "${grown}" -> ${ungrown} "${grownBack}"`);
  check('in Chrome too: a month is picked by the English name its choice shows, over a list numbered from 0; a pick taken back, a choice in a switched-off group and a list of several are left alone; clear=yes puts back the choice that was really there, and says when the page did not let go', picked7.join() === 'filled,not_taken,not_taken,not_a_box,filled,filled,filled' && nowIn === `${Number(EXP.slice(0, 2)) - 1}||||Pune|Pune|Pune`
    && unpicked7.join() === 'cleared,cleared,failed' && thenIn === `${Number(EXP.slice(0, 2)) - 1}||||Goa||Pune`, `${picked7} "${nowIn}" -> ${unpicked7} "${thenIn}"`);
  // Codex, 30 Dec, in Chrome as in the vault's own browser: a French list numbered from 0 is declined, never read by
  // position; a choice whose group the page switches off as it is picked is not called filled; and when the page
  // renamed the choice that was there before, in place, a clear does not take another choice for it: it says failed.
  await inTab(drops, js => js(`document.querySelector('[name=fr]').focus()`)); yes(); const frSaid = await call('fill', { in: 'chrome', url: A.origin + '/drops', item: 'My card', field: 'expiry', as: 'MM' });
  const more30 = [await dropIn('offgrp', 'Home', 'city'), await dropIn('ren', 'Home', 'city')], unRen = await unpick('ren'), now30 = await inTab(drops, js => js(`['fr', 'offgrp', 'ren'].map(n => document.querySelector('[name=' + n + ']').value).join('|')`));
  check('in Chrome too: a list of months that would have to be read by position is declined in its own words; a choice whose group is switched off as it is picked is not called filled; a clear after the page renamed the old choice in place says failed', frSaid.result === 'not_taken' && frSaid.why === UNSURE && more30.join() === 'not_taken,filled' && unRen === 'failed' && now30 === '||Pune', `${frSaid.result} ${more30} -> ${unRen} "${now30}"`);
  await local('/json/close/' + drops.id);
  // A box is "the vault's box, drawn again" only on strict terms (Codex, 30 Dec: a quantity beside the expiry was
  // emptied). The page takes the vault's box away each time, and another box holds the same thing: one that was on
  // the page all along under the same name; a new one with another id; a new one with the same name that the page
  // marks for something else; and a new one where the vault's box had no name, id or mark to know it by. A clear with
  // the cursor there empties nothing, and neither does leaving the page. (On a site of its own: each is a miss.)
  admin(['docs', 'allow', B.origin, '-', 'Home']);
  const twins = await open(B.origin + '/twins'), twinFill = async sel => { await click(twins, sel); return (await call('fill', { in: 'chrome', url: B.origin + '/twins', item: 'Home', field: 'city' })).result; }, twinClear = async sel => { await click(twins, sel); return (await call('fill', { in: 'chrome', url: B.origin + '/twins', clear: 'yes' })).result; };
  const twinFilled = [await twinFill('[aria-label="Amount one"]'), await twinFill('#first'), await twinFill('[aria-label=Town]'), await twinFill('.bare')], PUT = `const q = s => document.querySelector(s), put = attrs => { const e = document.createElement('input'); for (const k in attrs) e.setAttribute(k, attrs[k]); e.value = 'Pune'; document.body.append(e); };`;
  const twinsMade = await inTab(twins, js => js(`(() => { ${PUT} q('[aria-label="Amount two"]').value = 'Pune'; q('[aria-label="Amount one"]').remove(); q('#first').remove(); put({ id: 'other' }); q('[aria-label=Town]').remove(); put({ name: 'value', autocomplete: 'address-level1', 'aria-label': 'State' }); return document.querySelectorAll('input').length; })()`));
  const twinCleared = [await twinClear('[aria-label="Amount two"]'), await twinClear('#other'), await twinClear('[aria-label=State]')]; await inTab(twins, js => js(`(() => { ${PUT} q('.bare').remove(); put({ class: 'bare2' }); return 0; })()`)); twinCleared.push(await twinClear('.bare2'));
  await inTab(twins, js => js(`dispatchEvent(new Event('pagehide')); 0`)); const twinsNow = await holds(twins);
  check('a box is taken for the vault\'s box drawn again only on strict terms: not one that was on the page all along, not one with another id or another mark, not one where there was nothing to know it by; a clear there empties nothing, and neither does leaving the page', twinFilled.join() === 'filled,filled,filled,filled' && twinsMade === 4 && twinCleared.join() === 'not_a_box,not_a_box,not_a_box,not_a_box' && twinsNow === 'Pune|Pune|Pune|Pune', `${twinFilled} -> ${twinCleared} "${twinsNow}"`);
  await local('/json/close/' + twins.id);
  // clear=yes on a site where nothing is allowed: refused before the add-on is asked anything.
  const neverAllowed = await call('fill', { in: 'chrome', url: 'https://never.site.example/form', clear: 'yes' });
  check('clear=yes on a site where nothing of the owner\'s is allowed is refused at once', neverAllowed.result === 'not_allowed' && /nothing of the owner's is allowed on https:\/\/never\.site\.example/.test(neverAllowed.why), neverAllowed.result);
  // A card is typed in the owner's Chrome only for a short while after their own yes for it on that site (15 minutes;
  // this run was given 25 seconds). After that the answer is not_allowed, with the lines to ask the owner again; an
  // address is typed as before; in a tab of the vault's own the card's allow still stands; a new yes opens it again.
  for (const t of (await list()).filter(x => x.type === 'page' && x.url.startsWith('http') && x.id !== shop.id)) await local('/json/close/' + t.id);
  await local('/json/activate/' + shop.id); await sleep(300); await click(shop, '[name=ccname]'); yes(); const fresh = await call('fill', { in: 'chrome', url: A.origin + '/shop', item: 'My card', field: 'name on card' });
  await sleep(FRESH + 400); const stale = await call('fill', { in: 'chrome', url: A.origin + '/shop', item: 'My card', field: 'name on card', clear: undefined }), plainStill = await call('fill', { in: 'chrome', url: A.origin + '/shop', item: 'Home', field: 'city' });
  const ownTab = (await call('open', { url: A.origin + '/checkout' })).tab, ownRef = Number(/\[(\d+)\] textbox "Name on card/.exec((await call('see', { tab: ownTab })).page)?.[1]), inOwn = await call('fill', { tab: ownTab, ref: ownRef, item: 'My card', field: 'name on card' }); await call('close', { tab: ownTab });
  // The same for an item that is no card by its category but holds a card number (an address with one in a line): it
  // can pay by what it holds, so it too is typed in Chrome only within that time of his yes for it.
  const oddStale = await call('fill', { in: 'chrome', url: A.origin + '/shop', item: 'Odd address', field: 'city' });
  check('an item that holds a card number, whatever it is filed as, is typed in the owner\'s Chrome only within that time too, and Vault\'s window says it can pay', oddWindow.split('\n')[1] === 'pays' && oddStale.result === 'not_allowed' && /only within \d+ minutes? of their own yes/.test(oddStale.why), `${oddWindow.split('\n')[1]} ${oddStale.result}`);
  yes(); const again7 = await call('fill', { in: 'chrome', url: A.origin + '/shop', item: 'My card', field: 'name on card' });
  check('a card is typed in the owner\'s Chrome only for a short while after their own yes: after it the answer is not_allowed with the owner\'s lines, an address is still typed, the vault\'s own browser still types the card, and a new yes opens it again', fresh.result === 'filled' && stale.result === 'not_allowed' && /only within \d+ minutes? of their own yes/.test(stale.why) && stale.start === `vault items allow ${A.origin} "My card" --owner-asked` && /press Allow there/.test(stale.say_first) && /Nothing was typed/.test(stale.reply)
    && plainStill.result === 'filled' && inOwn.result === 'filled' && again7.result === 'filled', `${fresh.result} ${stale.result} ${plainStill.result} ${inOwn.result} ${again7.result}: ${(stale.why || '').slice(0, 90)}`);
  // And few of them an hour go that way (20; this run was given 16), counted apart from everything else.
  let last7 = again7, tries7 = 0; for (; tries7 < 70 && last7.result === 'filled'; tries7++) { yes(); last7 = await call('fill', { in: 'chrome', url: A.origin + '/shop', item: 'My card', field: 'name on card' }); }
  const wentOut = readFileSync(join(DIR, 'log.jsonl'), 'utf8').split('\n').filter(l => l.includes('"typing') && l.includes('"doc":"My card"')).length, addressAfter = await call('fill', { in: 'chrome', url: A.origin + '/shop', item: 'Home', field: 'city' });
  check('at most so many values of something that can pay go into the owner\'s Chrome in an hour (20, unless a test says otherwise), counted apart: an address is still typed', last7.result === 'capped' && new RegExp(`at most ${PAYS} values of something that can pay`).test(last7.why) && wentOut === PAYS && addressAfter.result === 'filled' && /\|\| 20;/.test(readFileSync(join(ROOT, 'gateway/server.mjs'), 'utf8').split('\n').find(l => l.includes('PAYS_IN_CHROME_PER_HOUR =')) || ''), `${last7.result} after ${wentOut} sent: ${last7.why}`);
  // The count is kept on disk: a gateway that starts again has not forgotten it.
  gw.kill('SIGTERM'); await new Promise(y => gw.on('exit', y)); await startGateway(); yes(); const afterRestart = await call('fill', { in: 'chrome', url: A.origin + '/shop', item: 'My card', field: 'name on card' });
  check('the count of values that can pay is kept over a restart of the gateway', afterRestart.result === 'capped' && new RegExp(`at most ${PAYS} values of something that can pay`).test(afterRestart.why), afterRestart.result);
  // clear=yes with the cursor in a box that is not the vault's says a little about that box each time: after five such
  // answers in an hour on a site no more are answered.
  const echo7 = await open(A.origin + '/echo'), guesses = []; await until(() => call('browser').then(b => b.browsers?.some(x => x.in === 'chrome' && x.open)), 40000);
  for (let i = 0; i < 6; i++) { await click(echo7, '[name=id]'); guesses.push((await call('fill', { in: 'chrome', url: A.origin + '/echo', clear: 'yes' })).result); }
  check('clear=yes on boxes the vault did not fill is answered five times an hour on a site, then no more', guesses.join() === 'not_a_box,not_a_box,not_a_box,not_a_box,not_a_box,capped', guesses.join());
  // After those misses a box the vault itself filled is still emptied, and that is not counted (third security read,
  // 30 Dec: it was refused too until the hour was out). What is not answered any more is whether a box drawn in its
  // place holds the same thing: only the vault's very own box is emptied then.
  await click(echo7, '[name=id]'); const typedAfter = (await call('fill', { in: 'chrome', url: A.origin + '/echo', item: 'Home', field: 'city' })).result, ownCleared = (await call('fill', { in: 'chrome', url: A.origin + '/echo', clear: 'yes' })).result, echoEmpty = await holds(echo7);
  await click(echo7, '[name=id]'); const typedOnce = (await call('fill', { in: 'chrome', url: A.origin + '/echo', item: 'Home', field: 'city' })).result; await inTab(echo7, js => js(`(o => { const fresh = o.cloneNode(); fresh.value = o.value; o.replaceWith(fresh); })(document.querySelector('[name=id]')); 0`));
  await click(echo7, '[name=id]'); const drawnAfter = await call('fill', { in: 'chrome', url: A.origin + '/echo', clear: 'yes' }), drawnHolds = await holds(echo7);
  check('after the misses a clear still empties a box the vault itself filled, uncounted; a box drawn in its place is not answered for any more', typedAfter === 'filled' && ownCleared === 'cleared' && echoEmpty === '' && typedOnce === 'filled' && drawnAfter.result === 'capped' && /empties only a box the vault itself typed into/.test(drawnAfter.why) && drawnHolds === 'Pune', `${typedAfter} -> ${ownCleared} "${echoEmpty}"; drawn again: ${drawnAfter.result} "${drawnHolds}"`);
  // The file of counts and of where a card was typed is written beside the old one and swapped in, so it is never half
  // written; and one that is there but can't be read is said and counted as a full hour, never read as an empty one.
  const usesFile = join(DIR, 'uses.json'), usesWhole = (() => { try { return Array.isArray(JSON.parse(readFileSync(usesFile, 'utf8')).numbers) && !existsSync(usesFile + '.new'); } catch { return false; } })();
  gw.kill('SIGTERM'); await new Promise(y => gw.on('exit', y)); writeFileSync(usesFile, '{"numbers":[17'); await startGateway();
  const afterBad = await call('fill', { in: 'chrome', url: A.origin + '/echo', item: 'Home', field: 'city' }), saidBad = readFileSync(join(DIR, 'log.jsonl'), 'utf8').includes('is there but could not be read');
  check('the record of the hour\'s counts is written whole or not at all; one that can\'t be read is said in the log and counted as a full hour, not as nothing', usesWhole && afterBad.result === 'capped' && saidBad, `whole: ${usesWhole}; after an unreadable one: ${afterBad.result}; said: ${saidBad}`);
  gw.kill('SIGTERM'); await new Promise(y => gw.on('exit', y)); rmSync(usesFile, { force: true }); await startGateway(); await until(() => call('browser').then(b => b.browsers?.some(x => x.in === 'chrome' && x.open)), 40000);   // a new hour for the checks below
  }
  await shut();

  // The log has a line from before the number leaves the vault. Lock stops it; so does disconnecting Chrome.
  const lines = readFileSync(join(DIR, 'log.jsonl'), 'utf8').split('\n').filter(l => l.includes('"cmd":"fill"')).map(l => JSON.parse(l));
  // In the order they were written: a line "typing" comes only before a box that took the value or did not keep it, and
  // every answer that says the page or the box is wrong has no such line before it.
  const far7 = lines.filter(l => l.in === 'chrome'), sent = far7.filter(l => /^typing /.test(l.result)).length, early = far7.filter((l, i) => /^typing /.test(l.result) && !['filled', 'not_taken'].includes(far7[i + 1]?.result)).length;
  const wrongly = far7.filter((l, i) => ['wrong_page', 'not_a_box', 'not_allowed', 'capped', 'no_browser'].includes(l.result) && /^typing /.test(far7[i - 1]?.result || '')).length, unsaid = far7.filter((l, i) => l.result === 'filled' && !/^typing /.test(far7[i - 1]?.result || '')).length;
  // (One value did leave the vault and was not typed: the try above in which the cursor was moved into another frame
  // between the look and the typing. The add-on's own asking stopped it there, which is what that check is for.)
  check('the number leaves the vault only for a box that can take one: a wrong page or a wrong box never gets it sent, and nothing is typed there without a line before it', sent >= 8 && early === 1 && wrongly === 1 && unsaid === 0 && far7.filter(l => ['wrong_page', 'not_a_box'].includes(l.result)).length >= 10, `sent ${sent} times; sent and not typed ${early}; sent to a wrong place ${wrongly}; typed with no line ${unsaid}`);
  tax = await open(A.origin + '/tax'); await click(tax, '[name=pan]'); await call('lock'); const locked = await fill(A.origin + '/tax', 'PAN card'); admin(['unlock']);
  admin(['browser', 'chrome', 'off']); const off = await fill(A.origin + '/tax', 'PAN card');
  check('lock stops it, and a Chrome the owner disconnected gets nothing: the answer has the command that connects it', locked.result === 'locked' && off.result === 'no_browser' && /vault browser chrome  Then tell me/.test(off.reply || '') && await holds(tax) === '|', `${locked.result} ${off.result}`);
  // An older add-on on the line (the vault was updated, Chrome has not started the new add-on yet). It says nothing
  // about items when it answers the first hello, as 0.10.0's does not ({ version } only). It is given a document's
  // number the old way, and nothing else: any other field is answered "try again in a minute", and never leaves the vault.
  { const code = codeIn(admin(['browser', 'chrome'])), side = await newSide(), p = await dialTo(LINE); p.say(JSON.stringify({ v: 1, pair: side.pub })); const { pub } = JSON.parse(await p.next()), k = await pairKeys(side, pub, code, side.pub, pub);
    p.say(JSON.stringify({ proof: k.addonProof })); const paired = JSON.parse(await p.next()).paired; p.s.destroy();
    const old = await dialTo(LINE), nonce = random(18), got = []; old.say(JSON.stringify({ v: 1, hello: nonce })); old.line = await lineKeys(k.secret, nonce, JSON.parse(await old.next()).hello, 'addon');
    (async () => { for (;;) { const m = await old.next(); if (m === null) break; const q = await unseal(old.line, m); if (q.op === 'hi') old.say(await seal(old.line, { id: q.id, ok: { version: '0.10.0' } })); else { got.push(q); old.say(await seal(old.line, { id: q.id, ok: 'ok' })); } } })().catch(() => {});
    admin(['docs', 'allow', A.origin, '-', 'Home']); const paperOld = await fill(A.origin + '/tax', 'PAN card'), sentPaper = got.length, itemOld = await call('fill', { in: 'chrome', url: A.origin + '/address', item: 'Home', field: 'city' });
    check('an older add-on on the line gets a document\'s number the old way and nothing else: any other field is answered "try again in a minute" and is not sent', paired === true && paperOld.result === 'filled' && sentPaper === 2 && got.every(q => q.op === 'fill' && q.args.frames === undefined) && got[1].args.value === PAN
      && itemOld.result === 'no_browser' && /still the older one/.test(itemOld.why) && /try again in a minute/.test(itemOld.why) && got.length === sentPaper, `paired ${paired}; ${paperOld.result}, ${sentPaper} asks; ${itemOld.result}`);
    old.s.destroy();
    // A card's time in the owner's Chrome is measured to the moment the value leaves, and no deadline given to the page
    // goes past it (Codex, 29 Dec: asked for half a second before the end and looked at for a second, the card was
    // still handed over). A stand-in add-on of today's kind (it says "fills: 2") that is slow to answer the look, or
    // answers "late" to the typing. A new hour first: the count above is on disk and would answer for everything.
    await newHour(); let lookWait = 0, typed = 'ok', asks = [];
    const now7 = await dialTo(LINE), nonce7 = random(18); now7.say(JSON.stringify({ v: 1, hello: nonce7 })); now7.line = await lineKeys(k.secret, nonce7, JSON.parse(await now7.next()).hello, 'addon');
    (async () => { for (;;) { const m = await now7.next(); if (m === null) break; const q = await unseal(now7.line, m); if (q.op === 'hi') { now7.say(await seal(now7.line, { id: q.id, ok: { version: '9.9.9', fills: 2 } })); continue; }
      asks.push({ ...q.args, at: Date.now() }); await sleep(q.args.look ? lookWait : typed === 'late' ? 250 : 0); now7.say(await seal(now7.line, { id: q.id, ok: q.args.look ? 'ok' : typed })); } })().catch(() => {});
    const nearEnd = async before => { admin(['docs', 'allow', A.origin, '-', 'My card']); const allowed = Date.now(); asks = []; await sleep(FRESH - before); return allowed; }, cardNow = () => call('fill', { in: 'chrome', url: A.origin + '/shop', item: 'My card', field: 'name on card' });
    lookWait = 0; typed = 'ok'; admin(['docs', 'allow', A.origin, '-', 'My card']); const inTime = await cardNow(), sentInTime = asks.filter(q => !q.look).length;
    lookWait = 3000; const t1 = await nearEnd(1500), slowLook = await cardNow(), sentLate = asks.filter(q => !q.look).length;
    lookWait = 0; typed = 'late'; const t2 = await nearEnd(1000), lateTyping = await cardNow(), deadlines = asks.filter(q => !q.look).map(q => q.until);
    check('a card asked for just before its time is up is not sent once the time is up: not after a slow look, and no deadline given to the page goes past the end of that time', inTime.result === 'filled' && sentInTime === 1 && slowLook.result === 'not_allowed' && /only within \d+ minutes? of their own yes/.test(slowLook.why) && sentLate === 0
      && lateTyping.result === 'not_allowed' && deadlines.length >= 1 && deadlines.every(u => u <= t2 + FRESH), `in time: ${inTime.result}; slow look: ${slowLook.result}, sent ${sentLate}; late typing: ${lateTyping.result}, ${deadlines.length} tries, latest deadline ${Math.max(...deadlines) - (t2 + FRESH)} ms past the end`);
    now7.s.destroy(); }
  A.close(); B.close(); C.close(); D.close();
  }

  const all = [replies.join('\n'), readFileSync(join(DIR, 'log.jsonl'), 'utf8'), gwOut].join('\n');
  check('no password, key, sign-in cookie or document number in replies, log or output', ![PASS, SHARED, encodeURIComponent(PASS), encodeURIComponent(SHARED), TOTP_KEY, SESSION, ...NUMBERS].some(x => all.includes(x)) && (posts.some(p => p.carriedPassword) || NUMBERS.length > 0));
} catch (e) { check('the run itself', false, e.stack); }
finally { br?.kill('SIGKILL'); gw?.kill('SIGTERM'); await sleep(1200); stopSite(); rmSync(DIR, { recursive: true, force: true }); rmSync(SOCK, { force: true }); }
const failed = results.filter(p => !p).length;
console.log(`\n${results.length - failed} of ${results.length} checks passed`);
process.exit(failed ? 1 : 0);
