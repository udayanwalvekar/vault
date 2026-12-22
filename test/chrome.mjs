// vault browser chrome: signing in inside the owner's Chrome through the add-on, against a fake website on this Mac. Its
// own vault, browser and ports, so it can run next to the other checks. Exits non-zero if any check fails.
//   TEST_DIR=<empty scratch folder> node test/chrome.mjs       SHOTS=<folder> also saves pictures of the add-on's page
//   CHROME=<path of a Google Chrome> runs them in that one, in a profile of its own and out of sight.
//   PART=1 to 5 runs one part of it, with its own ports, so all five can run side by side (tools/test.sh does).
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findChrome } from '../gateway/browser.mjs';
import { ADDON_ID } from '../gateway/chrome.mjs';
import { startSite } from './site.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = process.env.TEST_DIR; if (!DIR) { console.error('set TEST_DIR'); process.exit(2); }
const USER = 'test-user@example.com', PASS = randomBytes(15).toString('base64url') + '!Aa1', SHARED = randomBytes(15).toString('base64url') + '!Bb2';
const PART = process.env.PART || '', part = n => !PART || PART === String(n), port = n => 14000 + 40 * Number(PART) + n;
const names = ['plain', 'two', 'spa', 'trap', 'show', 'frame', 'code', 'inject', 'getform', 'redraw', 'totp', 'choose', 'digits', 'codeaway', 'totpwrong', 'samepage', 'otherform', 'ghost', 'puzzle', 'box', 'slide'];
const ports = Object.fromEntries(names.map((n, i) => [n, port(i)])), LINE = port(30), DEBUG = port(31);
const B32 = n => [...randomBytes(n)].map(b => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[b & 31]).join('');
const TOTP_KEY = B32(32), SESSION = randomBytes(24).toString('hex'), SOCK = join(homedir(), `.avtc-${process.pid}.sock`);
const env = { ...process.env, VAULT_DIR: DIR, VAULT_SOCK: SOCK, VAULT_ALLOW_HTTP_LOCAL: '1', VAULT_CODES_PORT: String(port(32)), VAULT_CHROME_PORT: String(LINE) };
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

mkdirSync(DIR, { recursive: true, mode: 0o700 });
const stopSite = startSite({ user: USER, pass: PASS, ports, record: posts, totpKey: TOTP_KEY, fileBytes: Buffer.from('%PDF-1.4\n'), session: SESSION });
let gw, gwOut = '', br = null;
const startGateway = async () => {
  gw = spawn('node', [join(ROOT, 'gateway/server.mjs')], { env }); let mine = '';
  for (const s of [gw.stdout, gw.stderr]) s.on('data', d => { mine += d; gwOut += d; });
  if (!(await until(() => mine.includes('gateway ready') || gw.exitCode !== null, 90000)) || gw.exitCode !== null) throw new Error('the gateway did not start in 90 seconds. It said: ' + (mine || 'nothing') + (gw.exitCode === null ? '' : ' (it stopped, ' + gw.exitCode + ')'));
};
const newHour = async () => { gw.kill('SIGTERM'); await new Promise(y => gw.on('exit', y)); rmSync(join(DIR, 'caps.json'), { force: true }); await startGateway(); };

try {
  await startGateway();
  for (const n of ['plain', 'two', 'spa', 'trap', 'show', 'code', 'getform', 'inject', 'totp', 'digits', 'samepage', 'slide', 'ghost', 'choose']) admin(['add', at(n), USER], PASS);
  for (const n of ['totp', 'digits', 'samepage', 'choose']) admin(['2fa', at(n), USER], TOTP_KEY);

  // The words the add-on looks for are the gateway's own.
  if (part(1)) {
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
  // A tab that behaves as the one in front (it gets focus, which a page can react to), open at a sign-in page.
  const inFront = async (path, act) => { const t = await (await local('/json/new?' + encodeURIComponent(path))).json(); try { return await inTab(t, async (js, send) => { await send('Emulation.setFocusEmulationEnabled', { enabled: true }); await until(() => js(`document.readyState === 'complete' && document.hasFocus()`)); return act(); }); } finally { await local('/json/close/' + t.id); } };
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
  check('after a restart it connects again, and a sign-in page already open is used, and left open', r.result === 'signed_in' && there.length === 1 && !/password/i.test(says), `${r.result} ${r.why || ''}; tabs ${there.length}`);
  await local('/json/close/' + waiting.id);
  n = posts.length; r = await inFront(at('trap') + '/', () => signIn('trap')); const took = posts.slice(n).flatMap(p => p.boxes || []);
  check('a page that moves the cursor a moment later: the password is in its own box only', r.result === 'signed_in' && took.join() === 'password', `${r.result}; it was in: ${took.join() || 'nothing'}`);
  n = posts.length; r = await inFront(at('trap') + '/snatch', () => call('login', { in: 'chrome', url: at('trap') + '/snatch' }));
  check('a page that grabs the cursor at once gets nothing', r.result === 'refused' && posts.slice(n).every(p => !p.carriedPassword), `${r.result}: ${r.why || ''}`);
  await newHour(); n = posts.length; r = await signIn('getform');
  check('a form that would put the password in the address is stopped', r.result === 'refused' && posts.slice(n).every(p => p.path !== '/s'), `${r.result}: ${r.why || ''}`);
  n = posts.length; r = await call('login', { in: 'chrome', url: `${at('inject')}/?m=${encodeURIComponent(`<form action="${at('two')}/steal" method="post"><input type="email" name="email"><input type="password" name="p"><button type="submit">Go</button></form>`)}` });
  check('a form that sends to another site is refused', r.result === 'refused' && posts.slice(n).every(p => p.path !== '/steal'), `${r.result}: ${r.why || ''}`);
  n = posts.length; r = await call('login', { in: 'chrome', url: at('slide') + '/component-get' });
  check('a web component\'s form that would put the password in the address is stopped too', r.result === 'refused' && posts.slice(n).every(p => !JSON.stringify(p).includes(PASS)), `${r.result} ${r.why || ''}`);
  r = await signIn('show'); check('a wrong or stuck sign-in is not called signed in', r.result === 'not_signed_in', `${r.result}: ${r.why || ''}`);
  }

  if (part(3)) {
  await newHour();
  r = await signIn('code'); const kept = await sites();
  check('a code the vault has no key for: said so, and its tab stays for it', r.result === 'needs_code' && kept.length === 1, `${r.result}; tabs ${kept.length}`);
  for (const t of (await list()).filter(p => p.type === 'page' && p.url.startsWith('http'))) await local('/json/close/' + t.id);
  r = await call('login', { in: 'chrome', url: at('slide') + '/component' }); check('sign-in boxes inside a web component', r.result === 'signed_in', `${r.result} ${r.why || ''}`);
  r = await signIn('slide'); check('a page that slides in and draws its boxes again', r.result === 'signed_in', `${r.result} ${r.why || ''}`);
  r = await signIn('ghost'); check('a hidden password box beside the name box is left alone', r.result === 'signed_in', `${r.result} ${r.why || ''}`);
  const kinds = []; for (const u of ['https://accounts.google.com/signin', 'https://www.icicibank.com/', 'https://github.com/login']) kinds.push((await call('login', { in: 'chrome', url: u })).result);
  admin(['add', at('spa'), USER], SHARED); admin(['add', 'https://github.com', USER], SHARED); n = posts.length; r = await signIn('spa');
  check('accounts that stay home, and a password shared with one, are never typed there', kinds.every(k => k === 'vault_only') && r.result === 'vault_only' && posts.slice(n).every(p => !p.carriedPassword), [...kinds, r.result].join(', '));

  // The line itself: a page, another add-on or a plain program gets nothing out of it, and nothing in.
  const knock = (origin, words) => new Promise(y => { const s = net.createConnection(LINE, '127.0.0.1', () => s.write(`GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nOrigin: ${origin}\r\n\r\n`));
    let got = Buffer.alloc(0), i = 0; s.on('error', () => {}); s.on('close', () => y(got.toString('latin1'))); setTimeout(() => s.destroy(), 1500);
    s.on('data', d => { got = Buffer.concat([got, d]); if (i < words.length) { const body = Buffer.from(words[i++]), h = body.length > 125 ? Buffer.from([0x81, 254, body.length >> 8, body.length & 255]) : Buffer.from([0x81, 128 | body.length]); s.write(Buffer.concat([h, Buffer.alloc(4), body])); } }); });
  const me = `chrome-extension://${ADDON_ID}`, hello = JSON.stringify({ v: 1, hello: 'x'.repeat(24) });
  const [page, forged, noPair, big, junk] = await Promise.all([knock('https://evil.example', [hello]), knock(me, [hello, 'AAAA']), knock(me, [JSON.stringify({ v: 1, pair: 'AAAA' })]), knock(me, ['x'.repeat(40000)]), knock(me, ['nonsense'])]);
  check('only the add-on may call, and only a sealed word is heard', page === '' && /101/.test(forged) && /closed/.test(noPair) && !/closed|hello/.test(big + junk) && (await call('browser')).browsers[0].open === true, 'the paired line is still up');
  check('the gateway takes calls from this Mac only', execFileSync('lsof', ['-nP', '-a', '-iTCP:' + LINE, '-sTCP:LISTEN', '-p', String(gw.pid)]).toString().includes(`127.0.0.1:${LINE}`));

  const off = admin(['browser', 'chrome', 'off']); r = await signIn('plain'); await sleep(300);
  let listening = ''; try { listening = execFileSync('lsof', ['-nP', '-iTCP:' + LINE, '-sTCP:LISTEN']).toString(); } catch {}
  check('the owner can stop it, and the line closes', /no longer signs in/.test(off) && r.result === 'not_allowed' && !listening, r.result);
  await call('lock'); check('lock stops it', (await signIn('plain')).result === 'locked');
  }
  if (part(5)) {
  await newHour(); await until(async () => (await call('browser')).browsers[0]?.open, 40000);
  const open = async path => (await (await local('/json/new?' + encodeURIComponent(path))).json()), VALUES = `[...document.querySelectorAll('input:not([type=hidden])')].map(x => x.value).join()`;
  // What the owner typed is theirs: the vault neither uses that tab nor empties it.
  const theirs = await open(at('plain') + '/'); await sleep(600); await inTab(theirs, js => js(`document.querySelector('[type=password]').value = 'their own words'`));
  r = await signIn('plain'); const kept = await inTab(theirs, js => js(VALUES)), none = await call('login', { in: 'chrome', url: at('show') + '/', account: 'nobody@example.com' });
  check('a page the owner is typing in is left alone', r.result === 'signed_in' && /their own words/.test(kept) && none.result === 'no_login', `${r.result}; ${none.result}`);
  await local('/json/close/' + theirs.id);
  // Stopped before the password: the name the vault typed goes too.
  const stay = await open(at('trap') + '/snatch'); await sleep(600);
  await inTab(stay, async (js, send) => { await send('Emulation.setFocusEmulationEnabled', { enabled: true }); r = await call('login', { in: 'chrome', url: at('trap') + '/snatch' }); });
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
  const w = (await list()).find(t => t.type === 'service_worker' && t.url.includes(ADDON_ID)); await local('/json/close/' + w.id); r = await cut;
  const gone = await until(async () => !(await sites()).length, 45000);
  check('the add-on stopped half way: no password typed late, and its tab goes once it is back', gone && r.result === 'failed', `${r.result} ${r.why || ''}; tabs ${(await sites()).length}`);
  }

  if (part(4)) {
  await newHour(); await until(async () => (await call('browser')).browsers[0]?.open, 40000);
  // The password is right, and the page asks how to check it is you.
  r = await signIn('choose'); const asks = r.result, pick = (await list()).find(p => p.url.startsWith(at('choose')));
  if (pick) await inTab(pick, js => js(`[...document.querySelectorAll('a, button')].find(x => /authenticator/i.test(x.innerText)).click()`)); await sleep(1000);
  r = await signIn('choose');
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

  const all = [replies.join('\n'), readFileSync(join(DIR, 'log.jsonl'), 'utf8'), gwOut].join('\n');
  check('no password, key or sign-in cookie in replies, log or output', ![PASS, SHARED, encodeURIComponent(PASS), encodeURIComponent(SHARED), TOTP_KEY, SESSION].some(x => all.includes(x)) && posts.some(p => p.carriedPassword));
} catch (e) { check('the run itself', false, e.stack); }
finally { br?.kill('SIGKILL'); gw?.kill('SIGTERM'); await sleep(1200); stopSite(); rmSync(DIR, { recursive: true, force: true }); rmSync(SOCK, { force: true }); }
const failed = results.filter(p => !p).length;
console.log(`\n${results.length - failed} of ${results.length} checks passed`);
process.exit(failed ? 1 : 0);
