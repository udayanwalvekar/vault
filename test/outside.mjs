// vault browser: signing in inside another browser of the owner's, against a fake website on this Mac. Its own vault and
// its own ports, so it can run next to test/run.mjs. Exits non-zero if any check fails.
//   TEST_DIR=<empty scratch folder> node test/outside.mjs
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findChrome } from '../gateway/browser.mjs';
import { startSite } from './site.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = process.env.TEST_DIR; if (!DIR) { console.error('set TEST_DIR'); process.exit(2); }
const USER = 'test-user@example.com', PASS = randomBytes(15).toString('base64url') + '!Aa1', SHARED = randomBytes(15).toString('base64url') + '!Bb2';
const names = ['plain', 'two', 'spa', 'trap', 'show', 'frame', 'code', 'inject', 'getform', 'redraw', 'totp', 'choose', 'digits', 'codeaway', 'totpwrong', 'samepage', 'otherform', 'ghost', 'puzzle', 'box', 'slide'];
const ports = Object.fromEntries(names.map((n, i) => [n, 8741 + i]));
// The other browser's port: one nobody has, on any address. Another program's server on a fixed one would answer for it.
const OUT = await new Promise(y => { const s = net.createServer().listen(0, () => { const { port } = s.address(); s.close(() => y(port)); }); });
const B32 = n => [...randomBytes(n)].map(b => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[b & 31]).join('');
const TOTP_KEY = B32(32), SESSION = randomBytes(24).toString('hex'), SOCK = join(homedir(), `.avto-${process.pid}.sock`);
const env = { ...process.env, VAULT_DIR: DIR, VAULT_SOCK: SOCK, VAULT_ALLOW_HTTP_LOCAL: '1', VAULT_CODES_PORT: '8793' };
const posts = [], replies = [], results = [], sleep = ms => new Promise(r => setTimeout(r, ms)), at = n => `http://127.0.0.1:${ports[n]}`;
const check = (name, pass, detail = '') => { results.push(pass); console.log((pass ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')); };
const call = (cmd, args = {}) => new Promise((resolve, reject) => {
  const c = net.createConnection(SOCK, () => c.write(JSON.stringify({ cmd, caller: 'test', ...args }) + '\n'));
  let out = ''; c.on('data', d => out += d); c.on('end', () => { replies.push(out); try { resolve(JSON.parse(out)); } catch (e) { reject(e); } }); c.on('error', reject);
});
const admin = (args, input = '') => { try { return execFileSync('node', [join(ROOT, 'cli/vault-admin.mjs'), ...args], { env, input, stdio: ['pipe', 'pipe', 'pipe'] }).toString(); } catch (e) { return 'NO ' + e.stderr; } };
const signIn = (n, more = {}) => call('login', { in: OUT, url: at(n) + '/', ...more });

mkdirSync(DIR, { recursive: true, mode: 0o700 });
const stopSite = startSite({ user: USER, pass: PASS, ports, record: posts, totpKey: TOTP_KEY, fileBytes: Buffer.from('%PDF-1.4\n'), session: SESSION });
let gw, gwOut = '';
const startGateway = async () => {
  gw = spawn('node', [join(ROOT, 'gateway/server.mjs')], { env }); let mine = '';
  for (const s of [gw.stdout, gw.stderr]) s.on('data', d => { mine += d; gwOut += d; });
  for (let i = 0; i < 360 && !mine.includes('gateway ready') && gw.exitCode === null; i++) await sleep(250);
  if (!mine.includes('gateway ready')) throw new Error('the gateway did not start in 90 seconds. It said: ' + (mine || 'nothing') + (gw.exitCode === null ? '' : ' (it stopped, ' + gw.exitCode + ')'));
};
// A new hour for the caps: they live in a file of the vault's, read at start.
const newHour = async () => { gw.kill('SIGTERM'); await new Promise(y => gw.on('exit', y)); rmSync(join(DIR, 'caps.json'), { force: true }); await startGateway(); };
let out = null;
try {
  await startGateway();
  for (const n of ['plain', 'two', 'trap', 'code', 'totp', 'spa', 'choose']) admin(['add', at(n), USER], PASS);
  for (const n of ['totp', 'choose']) admin(['2fa', at(n), USER], TOTP_KEY);

  let r = await signIn('plain');
  check('a browser the owner did not allow is refused', r.result === 'not_allowed', r.result);
  check('a port that is not one is refused', ['80', '99999', 'x'].every(p => /^NO vault: give /.test(admin(['browser', p]))));
  const allowed = admin(['browser', String(OUT)]);
  r = await signIn('plain');
  check('no browser on that port is a plain answer', r.result === 'no_browser' && /could read a password/.test(allowed), r.result);

  // Whatever answers on that port, the gateway stands.
  const outcome = {};
  for (const kind of ['page', 'elsewhere', 'junk', 'gone']) {
    const socks = new Set(), srv = http.createServer((q, a) => a.end(kind === 'page' ? 'hello' : JSON.stringify({ webSocketDebuggerUrl: `ws://${kind === 'elsewhere' ? '203.0.113.9' : '127.0.0.1'}:${OUT}/devtools/browser/x` })));
    srv.on('connection', s => { socks.add(s); s.on('error', () => {}); });
    srv.on('upgrade', (q, s) => { if (kind === 'junk') s.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'); s.destroy(); });
    await new Promise(y => srv.listen(OUT, '127.0.0.1', y));
    outcome[kind] = (await signIn('plain')).result; for (const s of socks) s.destroy(); await new Promise(y => srv.close(y));
  }
  check('a bad answer on that port is a plain "no", and the gateway stands', Object.values(outcome).every(x => x === 'no_browser') && !!(await call('status')).version, JSON.stringify(outcome));

  const profile = join(DIR, 'outside'); mkdirSync(profile);
  out = spawn(findChrome(), [`--user-data-dir=${profile}`, `--remote-debugging-port=${OUT}`, '--headless', '--use-mock-keychain', '--password-store=basic', '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  const local = p => fetch(`http://127.0.0.1:${OUT}${p}`, { method: p.startsWith('/json/new') ? 'PUT' : 'GET' });
  for (let i = 0; i < 60; i++) { try { await local('/json/version'); break; } catch { await sleep(250); } }
  const pages = async () => (await (await local('/json/list')).json()).filter(p => p.type === 'page').map(p => p.id).sort().join();
  const home = async () => {   // what a page of that browser says
    const { id, webSocketDebuggerUrl } = await (await local('/json/new?' + encodeURIComponent(at('plain') + '/home'))).json(); await sleep(800);
    const ws = new WebSocket(webSocketDebuggerUrl); await new Promise(y => { ws.onopen = y; });
    const text = await new Promise(y => { ws.onmessage = m => y(JSON.parse(m.data).result?.result?.value); ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: 'document.body.innerText' } })); });
    ws.close(); await local('/json/close/' + id); return text;
  };
  const own = await pages(), first = await home();
  r = await signIn('plain');
  const after = await home(), vaultTab = (await call('open', { url: at('plain') + '/home' })).tab, atHome = await call('see', { tab: vaultTab });
  check('it signs in inside the other browser, and only there', /Not signed in/.test(first) && r.result === 'signed_in' && r.in === OUT && /Signed in\./.test(after) && /Not signed in/.test(atHome.page), `${r.result} ${r.why || ''}; there: ${after?.split('\n').pop()}`);
  check('its tab is gone, and the tabs that were there are left alone', await pages() === own && !(await call('tabs')).tabs.some(x => x.in));
  r = await signIn('two');
  check('name first, then password', r.result === 'signed_in', `${r.result} ${r.why || ''}`);
  r = await signIn('totp');
  check('the authenticator code is typed too', r.result === 'signed_in' && /authenticator/.test(r.two_step || ''), `${r.result} ${r.why || ''}`);
  const sent = posts.length; r = await signIn('trap');
  check('a page that steals the cursor gets nothing', r.result === 'refused' && posts.slice(sent).every(p => !p.carriedPassword), r.result);

  const kinds = []; for (const u of ['https://accounts.google.com/signin', 'https://www.icicibank.com/', 'https://github.com/login', 'https://mail.zoho.com']) kinds.push((await call('login', { in: OUT, url: u })).result);
  check('Google, banks and accounts that reset others are never typed there', kinds.every(k => k === 'vault_only'), kinds.join(', '));

  // A step is left (a code the vault has no key for): the tab stays for the agent's own browser tool. Through the vault it
  // can only be signed in on and closed.
  r = await signIn('code');
  const left = r.tab, no = await Promise.all([['see'], ['click', { ref: 1 }], ['type', { ref: 1, text: 'x' }], ['press', { key: 'Enter' }], ['goto', { url: at('plain') + '/' }], ['tick'], ['download', { url: at('plain') + '/' }], ['share']].map(([c, more]) => call(c, { tab: left, ...more })));
  check('a code the vault has no key for is left to the agent, in a tab the vault does nothing else in', r.result === 'needs_code' && /own browser tool/.test(r.why) && r.ref === undefined && (await call('tabs')).tabs.some(x => x.tab === left && x.in === OUT) && no.every(x => /own browser tool/.test(x.error || '')), `${r.result}; ${no[0].error}`);
  r = await signIn('plain');
  check('at most 5 sign-ins an hour', r.result === 'capped' && /outside/.test(r.why), `${r.result}: ${r.why}`);
  await call('close', { tab: left });
  check('the vault closes its tab in that browser and holds none there, and the browser stays open', await pages() === own && !(await call('tabs')).tabs.some(x => x.in));

  // A password that also opens an account that stays home is not typed outside, in any of its forms of login.
  await newHour(); r = await signIn('spa'); const fine = r.result;
  admin(['add', at('spa'), USER], SHARED); admin(['add', 'https://accounts.google.com', USER], SHARED);
  const before = posts.length; r = await signIn('spa');
  check('a password also used for Google is not typed outside', fine === 'signed_in' && r.result === 'vault_only' && /same password/.test(r.why) && posts.length === before, `${fine}, then ${r.result}`);
  admin(['remove', 'https://accounts.google.com', USER]); admin(['add', at('spa'), USER], PASS); r = await signIn('spa');
  check('once it is not, the site works again', r.result === 'signed_in', r.result);

  // What the vault itself knows about a site is said there too, as at home: the owner's word on the site, with the line for
  // them. And nothing in the words sends the agent to vault see, which does not work in that browser.
  admin(['how', at('show'), 'owner', '-', at('redraw'), 'email', 'inbox@example.com']);
  const theirs = await signIn('show'), byMail = await signIn('redraw'); admin(['how', at('show'), 'off', '-', at('redraw'), 'off', '-']);
  // Two addresses of one site (names of this Mac): a login saved for one is named at the other, with the line for the owner.
  const sister = `http://www.shop.localhost:${ports.plain}`, here = `http://account.shop.localhost:${ports.plain}`; admin(['add', sister, USER], PASS);
  const other = await call('login', { in: OUT, url: here + '/' }); admin(['remove', sister, USER]);
  check('in another browser too, the answer carries the owner\'s word on the site and the line for them, and never points at vault see', theirs.result === 'owner_only' && theirs.how === 'owner' && theirs.set === 'by the owner' && /^Signing in to .* is yours/.test(theirs.reply || '') && theirs.in === OUT
    && byMail.result === 'other_way' && byMail.how === 'email' && byMail.account === 'inbox@example.com' && /Find the email box there with your own browser tool/.test(byMail.why) && !/vault see/.test(byMail.why + theirs.why)
    && other.result === 'no_login' && JSON.stringify(other.saved_for) === JSON.stringify([sister]) && (other.reply || '').includes(`vault add ${here} --same-as ${sister}`), `${theirs.result} ${theirs.how}; ${byMail.result}: ${(byMail.why || '').slice(0, 120)}`);

  // A page that goes on to another site. If that site is one the owner spoke for (vault how), the answer names it and
  // carries the owner's word whole: the line for them, or that they have no account there. A site the vault knows
  // nothing of is still not named.
  const hop = http.createServer((q, s) => { s.writeHead(302, { location: at(q.url.slice(1)) + '/' }); s.end(); }); await new Promise(y => hop.listen(0, '127.0.0.1', y)); const HOP = `http://127.0.0.1:${hop.address().port}`;
  admin(['how', at('show'), 'owner', '-', at('redraw'), 'none', '-']);
  const onward = await call('login', { in: OUT, url: HOP + '/show' }), noAccount = await call('login', { in: OUT, url: HOP + '/redraw' }); admin(['how', at('show'), 'off', '-', at('redraw'), 'off', '-']);
  const unknownSite = await call('login', { in: OUT, url: HOP + '/show' }); hop.close();
  check('a sign-in that goes on to a site the owner spoke for keeps its address, the owner\'s word and the line for them; "no account there" is not told to try another address; an unknown site is still not named', onward.result === 'owner_only' && onward.origin === at('show') && onward.how === 'owner' && /^Signing in to .* is yours/.test(onward.reply || '')
    && noAccount.result === 'no_login' && noAccount.how === 'none' && noAccount.set === 'by the owner' && noAccount.origin === at('redraw') && /has no account on .* and does not want one made/.test(noAccount.why) && !/went on to another site/.test(noAccount.why)
    && unknownSite.result === 'no_login' && unknownSite.origin === undefined && unknownSite.reply === undefined && /went on to another site/.test(unknownSite.why), JSON.stringify([onward, noAccount, unknownSite]).slice(0, 600));

  // The password is right, and the page asks how to check it is you: not called signed in, and the tab stays to finish.
  r = await signIn('choose'); const asks = r.result; const pick = (await (await local('/json/list')).json()).find(p => p.url.startsWith(at('choose')));
  if (pick) { const ws = new WebSocket(pick.webSocketDebuggerUrl); await new Promise(y => { ws.onopen = y; }); ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: `[...document.querySelectorAll('a, button')].find(x => /authenticator/i.test(x.innerText)).click()`, userGesture: true } })); await sleep(1500); ws.close(); }
  r = await call('login', { tab: r.tab });
  check('a page that asks how to check it is you is not "signed in"; the vault types the code once the app is picked', asks === 'needs_code' && r.result === 'signed_in' && /authenticator/.test(r.two_step || '') && !(await call('tabs')).tabs.some(x => x.in), `${asks}, then ${r.result} ${r.why || ''}`);

  // The other browser going away mid-way takes its tabs with it and nothing else.
  r = await signIn('code'); out.kill('SIGKILL'); await sleep(600);
  const rest = (await call('tabs')).tabs; r = await signIn('plain');
  check('that browser closing takes only its own tabs', !rest.some(x => x.in) && r.result === 'no_browser', r.result);
  admin(['browser', String(OUT), 'off']); r = await signIn('plain');
  check('the owner can stop it', r.result === 'not_allowed' && !(await call('browser')).browsers.length, r.result);
  await call('lock'); check('lock stops it', (await signIn('plain')).result === 'locked');

  const all = [replies.join('\n'), readFileSync(join(DIR, 'log.jsonl'), 'utf8'), gwOut].join('\n');
  check('no password, key or sign-in cookie in replies, log or output', ![PASS, SHARED, encodeURIComponent(PASS), encodeURIComponent(SHARED), TOTP_KEY, SESSION].some(x => all.includes(x)) && posts.some(p => p.carriedPassword));
} finally {
  out?.kill('SIGKILL'); gw?.kill('SIGTERM'); await sleep(1200); stopSite(); rmSync(DIR, { recursive: true, force: true }); rmSync(SOCK, { force: true });
}
const failed = results.filter(p => !p).length;
console.log(`\n${results.length - failed} of ${results.length} checks passed`);
process.exit(failed ? 1 : 0);
