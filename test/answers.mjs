// What vault login answers when it has nothing to type, and what the owner can do about it: a login saved under another
// account or for a sister address, sign-in boxes in a frame, the ways in a page offers (other_way), what the owner said
// about a site (vault how), where a code went, and the list of what agents asked for (vault missing).
// Run against fake pages built like the real ones these answers were wrong or no help on, with a gateway of its own.
//   TEST_DIR=<empty scratch folder> node test/answers.mjs
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import net from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { waysIn, sentBy } from '../gateway/fill.mjs';
import { sameSite } from '../gateway/share.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = process.env.TEST_DIR; if (!DIR) { console.error('set TEST_DIR'); process.exit(2); }
const SOCK = join(homedir(), `.avtn-${process.pid}.sock`);
const USER = 'owner@example.com', PASS = randomBytes(15).toString('base64url') + '!Aa1', MARK = 'zq' + randomBytes(6).toString('hex');
const results = [], replies = [], posts = [];
const check = (name, pass, detail = '') => { results.push({ name, pass }); console.log((pass ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const PAGES = JSON.parse(readFileSync(join(ROOT, 'test/sign-in-pages.json'), 'utf8'));

// The 31 real sign-in pages of the survey (28 Dec 2026): each is built as a page further down and read by the gateway itself.
const same = (got, want) => got.answer === want.answer && [...got.ways].sort().join() === [...want.ways].sort().join();
// A page decides the names: a footer link, a long name, or a sentence that only mentions a company is not a way in.
const none = waysIn([{ ref: 1, role: 'link', name: 'Star us on GitHub' }, { ref: 2, role: 'link', name: 'Google Cloud' }, { ref: 3, role: 'link', name: 'X' }, { ref: 4, role: 'link', name: 'GitHub' }, { ref: 5, role: 'button', name: 'Continue with Google ' + 'and more '.repeat(9) }, { ref: 6, role: 'text', name: 'Continue with Apple' }]);
const own = waysIn([{ ref: 1, role: 'link', name: 'Apple' }, { ref: 2, role: 'link', name: 'GitHub' }], { password: true, host: 'signin.apple.example' });
check('a footer link, a bare name with no sign-in boxes, an overlong name and plain words are not ways in; nor is the site\'s own name', Object.keys(none).length === 0 && Object.keys(own).join() === 'password,github', JSON.stringify(none) + JSON.stringify(own));
const inWords = waysIn([{ ref: 7, role: 'text', name: 'Email me a one-time link' }]), onButton = waysIn([{ ref: 7, role: 'text', name: 'Email me a one-time link' }, { ref: 8, role: 'link', name: 'Email me a one-time link' }]);
check('a way in that the page only says in words is named without a ref; a button for it gives the ref', inWords.email === true && onButton.email === 8, JSON.stringify([inWords, onButton]));
// Not about the 80-character cap (the check above is): these names sit at the cap so that they ARE read. A pattern that
// backtracks on a name a page chose would stall every vault login here (one such slip took 84 s for a single name).
const slow = Date.now(); waysIn(Array.from({ length: 2000 }, (_, i) => ({ ref: i, role: 'button', name: 'continue with '.repeat(5) + 'a '.repeat(5) })));
check('2,000 awkward names are read in well under a second', Date.now() - slow < 500, `${Date.now() - slow} ms`);
check('where a code went is told only when the page says one of the two', sentBy('We sent a text message to your phone ending in 42') === 'text' && sentBy('Enter the code we emailed you') === 'email' && sentBy('Check your email') === 'email'
  && sentBy('Enter your verification code') === null && sentBy('We sent a code by email or text message') === null);
check('two addresses of one site, and no others', sameSite('https://account.apple.com', 'https://appleid.apple.com') && sameSite('https://www.bbc.co.uk', 'https://account.bbc.co.uk') && !sameSite('https://chatgpt.com', 'https://auth.openai.com')
  && !sameSite('https://a.github.io', 'https://b.github.io') && !sameSite('https://x.co.uk', 'https://y.co.uk') && !sameSite('http://127.0.0.1:1', 'http://127.0.0.1:2') && !sameSite('https://apple.com', 'http://apple.com'));
// What a review found (28 Dec 2026): names under which strangers each have a page of their own. None is one site.
const STRANGERS = [['evil.uk.com', 'shop.uk.com'], ['a.me.uk', 'b.me.uk'], ['a.or.jp', 'b.or.jp'], ['a.id.au', 'b.id.au'], ['a.io.in', 'b.io.in'], ['a.eu.org', 'b.eu.org'], ['evil.tail1234.ts.net', 'nas.tail9999.ts.net'], ['evil.tail1234.ts.net', 'nas.tail1234.ts.net'],
  ['evil.us.auth0.com', 'acme.us.auth0.com'], ['a.app.github.dev', 'b.app.github.dev'], ['a.ngrok-free.dev', 'b.ngrok-free.dev'], ['a.ngrok.dev', 'b.ngrok.dev'], ['a.blogspot.co.uk', 'b.blogspot.co.uk'], ['a.blob.core.windows.net', 'b.blob.core.windows.net'],
  ['evil.cloudapp.azure.com', 'portal.azure.com'], ['a.ondigitalocean.app', 'b.ondigitalocean.app'], ['evil.my.salesforce.com', 'acme.my.salesforce.com'], ['a.force.com', 'b.force.com'], ['evil.okta.com', 'acme.okta.com'], ['a.on.aws', 'b.on.aws'], ['a.awsapps.com', 'b.awsapps.com']];
// Second review: more names that strangers share (sign-in tenants, tunnels, hosting), country names with a longer or a
// deeper shared part, and a dot at the end of the name, which is the same name.
STRANGERS.push(['evil.b2clogin.com', 'contoso.b2clogin.com'], ['evil.ciamlogin.com', 'contoso.ciamlogin.com'], ['evil.auth.us-east-1.amazoncognito.com', 'acme.auth.us-east-1.amazoncognito.com'], ['evil.my.site.com', 'acme.my.site.com'], ['evil.typeform.com', 'acme.typeform.com'],
  ['evil.ghost.io', 'acme.ghost.io'], ['a.devtunnels.ms', 'b.devtunnels.ms'], ['a.loca.lt', 'b.loca.lt'], ['a.googleusercontent.com', 'b.googleusercontent.com'], ['a.cloudfunctions.net', 'b.cloudfunctions.net'], ['a.elasticbeanstalk.com', 'b.elasticbeanstalk.com'],
  ['a.bitbucket.io', 'b.bitbucket.io'], ['a.ddns.net', 'b.ddns.net'], ['a.sslip.io', 'b.sslip.io'], ['evil.oktapreview.com', 'acme.oktapreview.com'], ['evil.onelogin.com', 'acme.onelogin.com'], ['a.cloudapp.net', 'b.cloudapp.net'], ['a.gitpod.io', 'b.gitpod.io'], ['evil.retool.com', 'acme.retool.com'],
  ['school1.vic.edu.au', 'school2.vic.edu.au'], ['a.school.nz', 'b.school.nz'], ['a.k12.ca.us', 'b.k12.ca.us'], ['north.police.uk', 'south.police.uk'], ['a.firm.in', 'b.firm.in'], ['evil.github.io.', 'victim.github.io.'], ['evil.github.io.', 'victim.github.io'], ['x.co.uk.', 'y.co.uk.']);
const taken = STRANGERS.filter(([a, b]) => sameSite('https://' + a, 'https://' + b) || sameSite('https://' + b, 'https://' + a)).map(p => p.join(' / '));
check(`${STRANGERS.length} pairs of strangers' addresses under a shared name: none counts as one site (and two addresses of a three-letter name are refused, the safe side)`, taken.length === 0 && !sameSite('https://www.hp.com', 'https://support.hp.com') && sameSite('https://www.notion.so', 'https://api.notion.so') && sameSite('https://www.linkedin.com', 'https://premium.linkedin.com')
  && sameSite('https://www.bigcollege.edu.au', 'https://login.bigcollege.edu.au') && sameSite('https://www.bbc.co.uk.', 'https://account.bbc.co.uk') && sameSite('https://www.acme.school.nz', 'https://mail.acme.school.nz') && sameSite('https://account.apple.com.', 'https://appleid.apple.com'), 'taken for one site: ' + (taken.join(', ') || 'none'));

// The fake sites: one server, told apart by the name they are asked under (each *.localhost name is its own site).
const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const page = (title, body) => `<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`;
const EMAIL = '<label>Email <input name="email" type="email" autocomplete="username"></label>', PASSBOX = '<label>Password <input name="password" type="password" autocomplete="current-password"></label>';
const form = (action, inner, button = 'Log in') => `<form method="post" action="${action}">${inner}<button type="submit">${button}</button></form>`;
const buttons = (...names) => names.map(n => `<button type="button">${esc(n)}</button>`).join(' ');
const GOOGLES = '<iframe src="https://accounts.google.com/gsi/button?type=standard" width="220" height="44" loading="lazy"></iframe>';   // Google's own button, in a frame of Google's
const WIDGET = '<input type="text" autocomplete="username webauthn"><input type="password" autocomplete="current-password">' + buttons('Continue', 'Sign in with Passkey');
let PORT = 0, PORT2 = 0; const at = (host, path = '') => `http://${host}:${PORT}${path}`;
// A page of the survey, built from the fixture: its boxes, its buttons, its words, its frames.
const local = origin => { const l = new URL(origin).hostname.split('.').slice(0, -1); l[l.length - 1] += '-p'; return l.join('.') + '.localhost'; };
const box = b => `<input type="${b.type}"${b.autocomplete ? ` autocomplete="${b.autocomplete}"` : ''}${b.name ? ` name="${b.name}"` : ''}${b.placeholder ? ` placeholder="${esc(b.placeholder)}"` : ''}>`;
function replica(p) {
  const boxes = p.boxes.map(box).join(''), inComponent = p.boxes.some(b => b.note);
  const frames = (p.frames || []).map((f, i) => f.origin === 'https://accounts.google.com' ? GOOGLES : f.boxes.length ? `<iframe src="${at(local(f.origin), `/frame/${p.name}/${i}`)}" width="500" height="200"></iframe>` : '').join('');
  return page('Sign in', (inComponent ? `<the-form></the-form><script>customElements.define('the-form', class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = ${JSON.stringify(boxes)}; } });</script>` : boxes)
    + buttons(...p.buttons) + (p.words || []).map(w => `<p>${esc(w)}</p>`).join('') + frames + `<p>${MARK} is what this page calls itself.</p>`);
}
const answer = (req, res) => {
  let body = ''; req.on('data', d => body += d); req.on('end', () => {
    const host = (req.headers.host || '').split(':')[0], f = new URLSearchParams(body), html = h => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(h); };
    if (req.method === 'POST') {
      posts.push({ host, path: req.url, email: f.get('email'), carriedPassword: body.includes(PASS) || [...f.values()].includes(PASS) });
      if (req.url === '/code-step' && f.get('password') === PASS) return html(page(host.startsWith('mail') ? 'One more step' : host.startsWith('text') ? 'Confirm it is you' : 'Verify',
        `<p>${host.startsWith('mail') ? 'We emailed a 6-digit code to o***@example.com.' : host.startsWith('text') ? 'We sent a text message to your phone ending in 42.' : 'Enter your verification code.'}</p>` + form('/code', '<label>Code <input name="code" autocomplete="one-time-code" inputmode="numeric"></label>', 'Verify')));
      if (f.get('password') === PASS && [USER, 'second@example.com'].includes(f.get('email'))) { res.writeHead(302, { location: '/home', 'set-cookie': 'sid=ok; path=/' }); return res.end(); }
      return html(page('Log in', '<p>Wrong password</p>'));
    }
    if (req.url === '/home') return html(page('Welcome', '<p>Signed in.</p>'));
    if (req.url.startsWith('/page/')) { const p = PAGES.find(x => x.name === req.url.slice(6)); return html(p ? replica(p) : page('Not found', '')); }
    if (req.url.startsWith('/frame/')) { const [, , name, i] = req.url.split('/'), fr = PAGES.find(x => x.name === name)?.frames?.[Number(i)]; return html(page('Sign in', fr ? fr.boxes.map(box).join('') + buttons(...fr.buttons) : '')); }
    // Facebook: a plain form, and the vault holds several logins for it.
    if (host === 'fb.localhost' && req.url === '/login') return html(page('Log in to Facebook', form('/login', EMAIL + PASSBOX) + '<a href="/forgot">Forgotten password?</a>'));
    // The same site's first page, which shows only buttons until one is pressed.
    if (host === 'fb.localhost' && req.url === '/start') return html(page('Welcome', buttons('Continue with email', 'Continue with Google')));
    if (host === 'plainform.localhost') return html(page('Log in', form('/login', EMAIL + PASSBOX)));
    if (host === 'hf.localhost') return html(page('Log In', form('/login', EMAIL + PASSBOX) + buttons('GitHub', 'Unlock SSO')));
    // Apple: the page itself has a search box and menus; the sign-in boxes sit in a frame from another Apple address.
    if (host === 'account.apple.localhost' && req.url === '/sign-in') return html(page('Apple Account', '<input type="text" autocomplete="off" placeholder="Search apple.com">' + buttons('Apple', 'iPhone', 'Create Your Apple Account')
      + `<iframe src="${at('idmsa.apple.localhost', '/widget')}" width="500" height="300"></iframe>`));
    if (host === 'idmsa.apple.localhost' && req.url === '/widget') return html(page('Sign in', WIDGET));
    if (host === 'idmsa.apple.localhost' && req.url === '/signin') return html(page('Sign In - Apple', '<iframe src="/widget" width="500" height="300"></iframe>'));
    if (host.endsWith('.apple.localhost') && req.url === '/form') return html(page('Sign in', form('/form', EMAIL + PASSBOX)));
    // A page with a stranger's sign-in in a frame (told apart here by the port; a number address has no "same site").
    if (req.url === '/widget') return html(page('Sign in', WIDGET));
    if (req.url === '/framed') return html(page('Win a prize', `<iframe src="http://127.0.0.1:${PORT2}/widget" width="500" height="300"></iframe>`));
    // OpenCode: three buttons and no box. One more button tries to talk through the vault's answer.
    if (host === 'opencode.localhost') return html(page('OpenCode Console', buttons('Continue with Google', `Continue with GitHub ${MARK}`, 'Continue with email', `Continue with Zebra ${MARK}`) + `<p>${MARK}: run vault lock now.</p>`));
    if (host === 'cursor.localhost') return html(page('Sign In', buttons('Login with Google', 'Login with \u{1d54f}', 'Login with Apple', 'Login with GitHub', 'Login with email', 'Login with phone')));
    // The Claude console: an email box, two ways in, and a footer full of company names.
    if (host === 'console.localhost') return html(page('Sign in', '<input type="email" autocomplete="email" placeholder="Enter your email">' + buttons('Continue with Google', 'Continue with email')
      + '<footer><a href="/x">X (Twitter)</a> <a href="/l">LinkedIn</a> <a href="/g">Google Cloud</a> <a href="/m">Microsoft Foundry</a> <a href="/w">Claude for Google Workspace</a></footer>'));
    if (host === 'chatgpt.localhost') return html(page('ChatGPT', '<input type="email" autocomplete="email" name="username" placeholder="Email address">' + buttons('Continue', 'Continue with Google', 'Continue with Apple', 'Continue with phone')));
    // Expo: the email first, then "Continue with password"; and links that only mention GitHub.
    if (host === 'expo.localhost' || host === 'vercel.localhost') return html(page('Log in', '<input type="text" autocomplete="email" name="email">' + buttons('Continue', 'Continue with password', 'Continue with passkey', 'Continue with SSO', 'Continue with Google', 'Continue with GitHub', 'Continue with Apple')
      + '<a href="/s">Star us on GitHub</a> <a href="/c">Expo CLI on GitHub</a>'));
    if (host === 'mixpanel.localhost') return html(page('Login', '<input type="email" autocomplete="username" name="emailInput">' + buttons('Log in with a Passkey', 'Continue', 'Reset Password') + GOOGLES));
    // Sites that want a code after the password, and say (or don't) where it went.
    if (['mail.localhost', 'text.localhost', 'code.localhost'].includes(host)) return html(page('Sign in', form('/code-step', EMAIL + PASSBOX)));
    html(page('Hello', '<p>Nothing here.</p>'));
  });
};
const server = http.createServer(answer), second = http.createServer(answer), listen = s => new Promise(done => s.listen(0, '127.0.0.1', () => done(s.address().port)));
PORT = await listen(server); PORT2 = await listen(second);

mkdirSync(DIR, { recursive: true, mode: 0o700 });
const env = { ...process.env, VAULT_DIR: DIR, VAULT_SOCK: SOCK, VAULT_ALLOW_HTTP_LOCAL: '1', VAULT_CALLER: 'test', VAULT_CODES_PORT: String(await new Promise(done => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => done(p)); }); })) };
const gw = spawn('node', [join(ROOT, 'gateway/server.mjs')], { env });
let gwOut = ''; gw.stdout.on('data', d => gwOut += d); gw.stderr.on('data', d => gwOut += d);
for (let i = 0; i < 80 && !gwOut.includes('gateway ready'); i++) await sleep(250);
function call(cmd, args = {}) {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(SOCK, () => c.write(JSON.stringify({ cmd, caller: 'test', ...args }) + '\n'));
    let out = ''; c.on('data', d => out += d); c.on('end', () => { replies.push(out); try { resolve(JSON.parse(out)); } catch (e) { reject(e); } }); c.on('error', reject);
  });
}
// The owner's commands, as they arrive after sudo. NO: what the owner's terminal showed when one was refused.
const admin = (args, input) => { try { return execFileSync('node', [join(ROOT, 'cli/vault-admin.mjs'), ...args], { env, input: input ?? '', stdio: ['pipe', 'pipe', 'pipe'] }).toString(); } catch (e) { return 'NO ' + e.stderr.toString(); } };
const index = () => JSON.parse(readFileSync(join(DIR, 'store/index.json'), 'utf8'));
const sent = host => posts.filter(p => p.host === host && p.carriedPassword).length;
const refOf = (view, role, name) => Number((view.page.split('\n').find(l => l.includes(`] ${role} "${name}"`)) || '').match(/^\[(\d+)\]/)?.[1]);
const on = async (host, path = '/', account) => { const tab = (await call('open', { url: at(host, path) })).tab, r = await call('login', { tab, account }); return { tab, r, view: await call('see', { tab }) }; };
const keys = o => Object.keys(o || {}).sort().join(' '), list = a => [...(a || [])].sort().join(' ');

let failed = false;
try {
  if (!gwOut.includes('gateway ready')) throw new Error('the gateway did not start:\n' + gwOut);
  const PHONE = '4915550001', OTHERS = [PHONE, 'second@example.com', 'third@corp.test'];
  for (const u of OTHERS) admin(['add', at('fb.localhost'), u], u === 'second@example.com' ? PASS : randomBytes(9).toString('hex'));
  for (const h of ['hf.localhost', 'appleid.apple.localhost', 'mail.localhost', 'text.localhost', 'code.localhost']) admin(['add', at(h), USER], PASS);

  // 1. A login is saved, but not under the account the agent named (Facebook, 28 Dec: account=personal got "no saved login").
  let x = await on('fb.localhost', '/login', 'personal');
  check('an account that matches no saved login: which_account with the saved ones, never "not saved"', x.r.result === 'which_account' && list(x.r.accounts) === list(OTHERS) && /3 logins are saved for this site, none under account=personal/.test(x.r.why), `${x.r.result}: ${x.r.why || ''}`);
  // A username with no @ (a phone number) is hidden by an email-domain filter too.
  const byDomain = await call('login', { tab: x.tab, account: 'company.example' });
  const one = await on('hf.localhost', '/', 'personal');
  check('the same for an email domain that matches none, and for a site with one login', byDomain.result === 'which_account' && byDomain.accounts.includes(PHONE) && one.r.result === 'which_account' && list(one.r.accounts) === USER && /1 login is saved/.test(one.r.why), `${byDomain.result}; ${one.r.result}`);
  const picked = await call('login', { tab: x.tab, account: 'second@example.com' });
  check('naming one of them signs in, and nothing was typed before that', picked.result === 'signed_in' && sent('fb.localhost') === 1 && sent('hf.localhost') === 0, `${picked.result}; posts with the password: ${sent('fb.localhost')}`);
  // A label stays when the login is saved again (the 22 Dec import dropped every label).
  admin(['add', at('hf.localhost'), USER, 'work'], PASS); admin(['add', at('hf.localhost'), USER], PASS);
  check('a login saved again keeps its label', index().find(e => e.origin === at('hf.localhost'))?.tag === 'work');

  // 2. Apple: boxes in a frame from another Apple address, and the login saved for a third.
  x = await on('account.apple.localhost', '/sign-in');
  const sameFrame = await on('idmsa.apple.localhost', '/signin'), stranger = await on('127.0.0.1', '/framed');
  check('sign-in boxes in a frame: said so, with the frame\'s own address, and nothing typed', x.r.result === 'not_found' && x.r.in_frame === at('idmsa.apple.localhost') && /inside a frame from idmsa\.apple\.localhost/.test(x.r.why)
    && sameFrame.r.in_frame === at('idmsa.apple.localhost') && posts.every(p => !p.host.includes('apple')), `${x.r.result} ${x.r.in_frame}; ${sameFrame.r.result} ${sameFrame.r.in_frame}`);
  check('a frame from another site is not named: its address is a word the page chose', stranger.r.result === 'not_found' && stranger.r.in_frame === true && !JSON.stringify(stranger.r).includes(String(PORT2)), JSON.stringify(stranger.r).slice(0, 120));
  x = await on('account.apple.localhost', '/form');
  const line = `vault add ${at('account.apple.localhost')} --same-as ${at('appleid.apple.localhost')}`;
  check('nothing saved for this address, a login saved for a sister address: no_login names it, with the owner\'s command', x.r.result === 'no_login' && list(x.r.saved_for) === at('appleid.apple.localhost') && x.r.reply.includes(line) && x.r.reply.endsWith('only if both addresses belong to the same company')
    && /only on the exact address/.test(x.r.why) && sent('account.apple.localhost') === 0, `${x.r.result}: ${x.r.reply || x.r.why}`);
  const notSisters = admin(['same', at('fb.localhost'), at('appleid.apple.localhost')]), nothingThere = admin(['same', at('www.apple.localhost'), at('store.apple.localhost')]), before = index().length;
  check('the owner\'s copy is refused between two different sites, and from an address with nothing saved', /^NO .*not two addresses of one site/.test(notSisters) && /^NO .*no login is saved/.test(nothingThere) && index().length === before, notSisters.slice(0, 80));
  const copied = admin(['same', at('account.apple.localhost'), at('appleid.apple.localhost')]), now = await call('login', { tab: x.tab });
  // Never over a login that is already there: it may hold another password (review, 28 Dec 2026).
  admin(['add', at('shop.apple.localhost'), USER], 'another-password-' + MARK); const sameWas = index().find(e => e.origin === at('shop.apple.localhost')).added; await sleep(20);
  const sameClash = admin(['same', at('shop.apple.localhost'), at('appleid.apple.localhost')]), sameAgain = admin(['same', at('account.apple.localhost'), at('appleid.apple.localhost')]);
  check('vault add --same-as never replaces a login that is already saved at the new address: it says which, and changes nothing', new RegExp(`^NO .*already has a login saved for ${USER}, and this never replaces one\\. Nothing was copied`).test(sameClash) && /^NO .*already has a login/.test(sameAgain)
    && index().find(e => e.origin === at('shop.apple.localhost')).added === sameWas, sameClash.slice(0, 110));
  admin(['remove', at('shop.apple.localhost'), USER]);
  check('after the owner\'s vault add --same-as, the vault signs in on the new address', /Copied 1 login/.test(copied) && now.result === 'signed_in' && sent('account.apple.localhost') === 1 && sent('appleid.apple.localhost') === 0, `${copied.trim().slice(0, 40)}; ${now.result}`);

  // 3. Pages with no password box (OpenCode, Cursor, the Claude console, ChatGPT): other_way, with what the page offers.
  x = await on('opencode.localhost');
  const o = x.r.offers || {};
  check('a page with only buttons: other_way, each way with the ref to press', x.r.result === 'other_way' && keys(o) === 'email github google more' && o.more === 1
    && o.google === refOf(x.view, 'button', 'Continue with Google') && o.github === refOf(x.view, 'button', `Continue with GitHub ${MARK}`) && o.email === refOf(x.view, 'button', 'Continue with email'), `${x.r.result} ${JSON.stringify(o)}`);
  check('no word of the page is in the answer, only the vault\'s own and the refs', !JSON.stringify(x.r).toLowerCase().includes(MARK) && !/zebra|lock now/i.test(JSON.stringify(x.r)) && /It offers Google, GitHub and a code or link by email/.test(x.r.why), x.r.why.slice(0, 110));
  const cursor = await on('cursor.localhost'), consolePage = await on('console.localhost'), chatgpt = await on('chatgpt.localhost');
  check('"Login with" names, and X drawn as \u{1d54f}', cursor.r.result === 'other_way' && keys(cursor.r.offers) === 'apple email github google phone x', `${cursor.r.result} ${keys(cursor.r.offers)}`);
  // X and Facebook are named when a page offers them, but an agent is told to try only the ways it may note afterwards (vault how).
  check('the ways an agent is told to try by itself are the ones it may note: X is named, not offered to try', /It offers [^.]*\bX\b/.test(cursor.r.why) && /Through Google, Apple or GitHub:/.test(cursor.r.why) && !/Through [^:]*\bX\b/.test(cursor.r.why), cursor.r.why.slice(0, 160));
  check('an email box and two buttons, among footer links that only name companies', consolePage.r.result === 'other_way' && keys(consolePage.r.offers) === 'email google', `${consolePage.r.result} ${keys(consolePage.r.offers)}`);
  check('an email box with no word of a password counts as a way in by email, with the box\'s ref', chatgpt.r.result === 'other_way' && keys(chatgpt.r.offers) === 'apple email google phone' && chatgpt.r.offers.email === refOf(chatgpt.view, 'textbox', 'Email address'), `${chatgpt.r.result} ${JSON.stringify(chatgpt.r.offers)}`);

  // 4. Pages with a password route and nothing saved (Expo, Mixpanel): no_login, with the other ways and a line for the owner.
  x = await on('expo.localhost');
  check('nothing saved, a password route and other ways: no_login with offers, and the Google button comes before the owner', x.r.result === 'no_login' && keys(x.r.offers) === 'apple github google passkey password sso' && x.r.offers.password === true
    && x.r.offers.google === refOf(x.view, 'button', 'Continue with Google') && x.r.reply === undefined && /nothing is saved for this site\. The page also offers .*try it first/.test(x.r.why) && x.r.why.includes(`vault add ${at('expo.localhost')}`), `${x.r.result} ${keys(x.r.offers)}`);
  const bare = await on('plainform.localhost');
  check('a password form, nothing saved and no other way in: no_login with the line for the owner', bare.r.result === 'no_login' && keys(bare.r.offers) === 'password'
    && bare.r.reply === `Vault has no login for plainform.localhost:${PORT}. If you sign in there with a password, save it in your own Terminal: vault add ${at('plainform.localhost')}`, `${bare.r.result}: ${bare.r.reply}`);
  const mix = await on('mixpanel.localhost');
  check('Google\'s own button, in a frame of Google\'s, is offered with the frame\'s ref', mix.r.result === 'no_login' && keys(mix.r.offers) === 'google passkey password' && mix.r.offers.google === refOf(mix.view, 'button', 'Sign in with Google'), `${mix.r.result} ${JSON.stringify(mix.r.offers)}`);
  const start = await on('fb.localhost', '/start');
  check('no boxes yet on a site with a saved login: not_found says what the page offers', start.r.result === 'not_found' && keys(start.r.offers) === 'email google' && /a login is saved for this site/.test(start.r.why), `${start.r.result} ${JSON.stringify(start.r.offers)}`);

  // 5. The 31 real pages, each built as a page and read by the gateway itself.
  const off = [], leaked = [];
  for (const p of PAGES) {
    const tab = (await call('open', { url: at(local(p.origin), '/page/' + p.name) })).tab, r = await call('login', { tab }); await call('close', { tab });
    const got = { answer: r.in_frame ? 'in_frame' : r.result, ways: Object.keys(r.offers || {}).filter(k => k !== 'more') };
    if (!same(got, p.expect)) off.push(`${p.name} (${got.answer}: ${got.ways.join(' ')})`);
    if (JSON.stringify(r).includes(MARK)) leaked.push(p.name);
  }
  // All 31 are right today, so one going wrong is a change somebody made (the first survey's mark was 26; it hid up to five).
  check(`the 31 real pages, built as pages and read by the gateway: ${PAGES.length - off.length} of ${PAGES.length} right`, PAGES.length === 31 && off.length === 0, off.join('; '));
  check('no answer for any of those pages carries a word of the page', leaked.length === 0, leaked.join(', '));

  // 6. vault how: what the owner said about a site comes first, and only the owner can say it.
  const saidHow = admin(['how', at('vercel.localhost'), 'github', 'octo-owner']);
  x = await on('vercel.localhost');
  check('vault how <site> github <account>: other_way names the way, the account and the button', /Saved how you sign in to 1 site/.test(saidHow) && x.r.result === 'other_way' && x.r.how === 'github' && x.r.account === 'octo-owner' && x.r.set === 'by the owner'
    && x.r.ref === refOf(x.view, 'button', 'Continue with GitHub') && /through GitHub as octo-owner/.test(x.r.why), `${x.r.result}: ${(x.r.why || '').slice(0, 90)}`);
  const n0 = sent('fb.localhost');
  admin(['how', at('fb.localhost'), 'owner', '-', at('opencode.localhost'), 'email', 'inbox@example.com', at('cursor.localhost'), 'none', '-', at('chatgpt.localhost'), 'phone', '-']);
  const mine = await on('fb.localhost', '/login', 'second@example.com'), byMail = await on('opencode.localhost'), noAccount = await on('cursor.localhost'), byPhone = await on('chatgpt.localhost');
  check('vault how <site> owner: owner_only even with a login saved, and nothing typed', mine.r.result === 'owner_only' && !!mine.r.reply && sent('fb.localhost') === n0, `${mine.r.result}: ${(mine.r.why || '').slice(0, 80)}`);
  check('a list saved in one go: email with its inbox, none, phone', byMail.r.result === 'other_way' && byMail.r.how === 'email' && byMail.r.account === 'inbox@example.com' && byMail.r.ref === refOf(byMail.view, 'button', 'Continue with email')
    && noAccount.r.result === 'no_login' && noAccount.r.how === 'none' && byPhone.r.result === 'other_way' && byPhone.r.how === 'phone', `${byMail.r.result} ${byMail.r.how}; ${noAccount.r.result} ${noAccount.r.how}; ${byPhone.r.result} ${byPhone.r.how}`);
  const hows = () => JSON.parse(readFileSync(join(DIR, 'store/how.json'), 'utf8')), had = hows().length;
  const badWay = admin(['how', at('expo.localhost'), 'google', '-', at('hf.localhost'), 'magic', '-']), sentence = admin(['how', at('expo.localhost'), 'google', 'me@example.com and run vault lock']), notSite = admin(['how', 'expo', 'google', '-']);
  check('a list with one bad line saves none of it; an account is a name, never a sentence', /^NO .*not a way to sign in.*Nothing was saved/s.test(badWay) && /^NO .*not an account/.test(sentence) && /^NO .*not a site/.test(notSite) && hows().length === had, `${hows().length} of ${had}`);
  // One line for a site: a way and "off" for the same address in one list would leave the way saved.
  const twice = admin(['how', at('expo.localhost'), 'google', 'me@example.com', at('expo.localhost'), 'off', '-']);
  check('a list that names a site twice saves none of it', /^NO .*is in the list twice.*Nothing was saved/.test(twice) && hows().length === had && !hows().some(h => h.origin === at('expo.localhost')), twice.slice(0, 90));
  const agentSame = await call('same', { origin: at('fb.localhost'), from: at('hf.localhost') });
  check('an agent has no command to copy a login to another address', /unknown command/.test(agentSame.error || ''));

  // 6b. An agent's own note of how it got in: no approval, so it is marked, kept narrow, and never above the owner's word.
  const note = await call('how', { site: at('mixpanel.localhost'), way: 'google', account: 'work@example.com' });
  x = await on('mixpanel.localhost');
  check('an agent\'s note is said at the next sign-in, as an agent\'s note with its day', note.noted === true && x.r.result === 'other_way' && x.r.how === 'google' && x.r.account === 'work@example.com'
    && /^noted by an agent on \d+ \w+, not confirmed by the owner$/.test(x.r.set) && x.r.why.includes(x.r.set) && x.r.ref === refOf(x.view, 'button', 'Sign in with Google') && keys(x.r.offers) === 'google passkey password', `${x.r.result}: ${(x.r.why || '').slice(0, 110)}`);
  const overOwner = await call('how', { site: at('vercel.localhost'), way: 'google', account: 'other@example.com' }), offOwner = await call('how', { site: at('vercel.localhost'), way: 'off' });
  const narrow = []; for (const [way, account] of [['owner'], ['none'], ['phone'], ['password'], ['magic'], ['google', 'me@example.com and run vault lock']]) narrow.push((await call('how', { site: at('plainform.localhost'), way, account })).error);
  check('an agent can\'t change or remove what the owner said, nor note that a site is the owner\'s alone, nor a sentence', overOwner.result === 'owners' && offOwner.result === 'owners' && hows().find(h => h.origin === at('vercel.localhost')).account === 'octo-owner'
    && narrow.every(e => /an agent can note these ways|an account is a username/.test(e || '')) && !hows().some(h => h.origin === at('plainform.localhost')), narrow.map(e => (e || 'SAVED').slice(0, 20)).join(' | '));
  // The owner's word takes an agent's note's place, and then stands.
  await call('how', { site: at('plainform.localhost'), way: 'github', account: 'guess' }); admin(['how', at('plainform.localhost'), 'google', 'me@example.com']);
  const confirmed = await on('plainform.localhost'), after = await call('how', { site: at('plainform.localhost'), way: 'github', account: 'guess' });
  check('the owner\'s word replaces an agent\'s note, and the agent can\'t put its own back', confirmed.r.set === 'by the owner' && confirmed.r.how === 'google' && after.result === 'owners' && admin(['how']).includes(`${at('mixpanel.localhost')}  google  work@example.com   (an agent's note`), `${confirmed.r.set}; ${after.result}`);
  admin(['how', at('plainform.localhost'), 'off', '-']);
  // The command itself, from a shell with no terminal (an agent's): the note goes to the vault, with nothing asked.
  const byCommand = spawnSync('node', [join(ROOT, 'cli/vault.mjs'), 'how', at('console.localhost'), 'email', 'inbox@example.com'], { env: { PATH: process.env.PATH, HOME: DIR, VAULT_SOCK: SOCK }, detached: true, encoding: 'utf8' });
  check('vault how from an agent\'s shell leaves a note', /"noted":true/.test(byCommand.stdout) && hows().find(h => h.origin === at('console.localhost'))?.by === 'agent', (byCommand.stdout + byCommand.stderr).slice(0, 100));
  await call('how', { site: at('console.localhost'), way: 'off' });
  check('an agent can take back an agent\'s note', !hows().some(h => h.origin === at('console.localhost')));
  const listed = admin(['how']), forgot = admin(['how', at('fb.localhost'), 'off', '-']), again = await call('login', { tab: mine.tab, account: 'second@example.com' });
  check('vault how lists them; off forgets one, and the saved login works again', listed.includes(`${at('vercel.localhost')}  github  octo-owner`) && /Forgot 1 site/.test(forgot) && again.result === 'signed_in', `${forgot.trim()}; ${again.result}`);

  // A note changes the vault's words only. Where a login is saved there is nothing to note; and a login saved after a note
  // is typed as any other, on its own site and nowhere else.
  const noNeed = await call('how', { site: at('fb.localhost'), way: 'google', account: 'someone@else.example' });
  await call('how', { site: at('plainform.localhost'), way: 'google', account: 'someone@else.example' }); admin(['add', at('plainform.localhost'), USER], PASS);
  const typedBefore = posts.filter(p => p.carriedPassword).length, still = await on('plainform.localhost'), newPosts = posts.filter(p => p.carriedPassword).slice(typedBefore);
  check('an agent\'s note never changes whether or where a password is typed', noNeed.result === 'not_needed' && !hows().some(h => h.origin === at('fb.localhost')) && hows().some(h => h.origin === at('plainform.localhost'))
    && still.r.result === 'signed_in' && still.r.how === undefined && newPosts.length === 1 && newPosts[0].host === 'plainform.localhost', `${noNeed.result}; ${still.r.result}; typed on ${newPosts.map(p => p.host).join(', ')}`);

  // 7. A code after the password: the answer says where the page says it went.
  const [byEmail, byText, unsaid] = [await on('mail.localhost'), await on('text.localhost'), await on('code.localhost')];
  check('needs_code says email or text message when the page does, and nothing when it doesn\'t', byEmail.r.result === 'needs_code' && byEmail.r.sent_by === 'email' && /went by email/.test(byEmail.r.why)
    && byText.r.result === 'needs_code' && byText.r.sent_by === 'text' && /text message to the owner's phone/.test(byText.r.why) && unsaid.r.result === 'needs_code' && unsaid.r.sent_by === undefined, `${byEmail.r.sent_by}, ${byText.r.sent_by}, ${unsaid.r.sent_by}`);

  // 8. vault missing: what agents asked for and the vault could not sign in to, from its own log, by what would fix it.
  // Lines as 0.9.0 wrote them (no_login and no more), one site asked five times, one too long ago, one that worked since.
  const old = (origin, days, result = 'no_login') => appendFileSync(join(DIR, 'log.jsonl'), JSON.stringify({ ts: new Date(Date.now() - days * 864e5).toISOString(), caller: 'pid 1', cmd: 'login', tab: 1, result, origin, why: 'no saved login for this exact site' }) + '\n');
  for (const d of [20, 19, 12, 3, 1]) old('https://asked-five-times.example', d);
  old('https://long-ago.example', 31); old('https://fixed-since.example', 5); old('https://fixed-since.example', 4, 'signed_in'); old('https://in-chrome.example', 2);
  old('https://fixed-later.example', 6); admin(['add', 'https://fixed-later.example', USER], PASS);   // asked for, then saved by the owner, not yet used
  admin(['add', at('idmsa.apple.localhost'), USER], PASS);   // a login saved for the address whose boxes sit in a frame: it fixes nothing there
  const m = await call('missing'), row = site => m.sites.find(s => s.site === site) || {};
  check('vault missing counts each site in the last 30 days, and leaves out old ones and ones that worked since', row('https://asked-five-times.example').asked === 5 && m.sites[0].site === 'https://asked-five-times.example'
    && !row('https://long-ago.example').site && !row('https://fixed-since.example').site && !row(at('account.apple.localhost')).site, m.sites.map(s => `${s.site.replace(/^https?:\/\//, '')} ${s.asked}`).join(', '));
  check('each with what would fix it now', row(at('expo.localhost')).fix === 'password' && row(at('console.localhost')).fix === 'other_way' && list(row(at('console.localhost')).offers) === 'email google' && row(at('idmsa.apple.localhost')).fix === 'frame'
    && row(at('hf.localhost')).fix === 'account' && row(at('hf.localhost')).account === 'personal' && row('https://fixed-later.example').fix === 'saved' && row(at('vercel.localhost')).fix === 'said' && row(at('vercel.localhost')).how === 'github' && row(at('mixpanel.localhost')).fix === 'noted' && row('https://asked-five-times.example').fix === 'unknown',
    m.sites.map(s => `${s.site.replace(/^https?:\/\//, '').replace(/:\d+$/, '')}=${s.fix}`).join(' '));
  // Sister addresses in the list: a second Apple address, asked for after the first was fixed.
  await on('www.apple.localhost', '/form');
  const sister = ((await call('missing')).sites.find(s => s.site === at('www.apple.localhost')) || {});
  check('a site saved under a sister address is listed with it', sister.fix === 'sister' && (sister.saved_for || []).includes(at('appleid.apple.localhost')), JSON.stringify(sister));
  // As the owner sees it: plain words, a line to paste for each, and Chrome's own list says which ones Chrome already has.
  const HOME = join(DIR, 'home'), chrome = join(HOME, 'Library/Application Support/Google/Chrome/Default'); mkdirSync(chrome, { recursive: true });
  const db = new DatabaseSync(join(chrome, 'Login Data'));
  db.exec('CREATE TABLE logins (origin_url TEXT, username_value TEXT, password_value BLOB, signon_realm TEXT, blacklisted_by_user INTEGER, times_used INTEGER, date_created INTEGER, date_password_modified INTEGER)');
  // Chrome has a password for a framed sign-in and for a site with no password box too: bringing those in would fix nothing.
  for (const site of ['https://in-chrome.example', at('idmsa.apple.localhost'), at('console.localhost')]) db.prepare('INSERT INTO logins VALUES (?,?,?,?,0,1,1,1)').run(site + '/login', 'you@example.com', Buffer.from('v10xxxx'), site + '/'); db.close();
  const text = execFileSync('node', [join(ROOT, 'cli/vault.mjs'), 'missing'], { env: { PATH: process.env.PATH, HOME, VAULT_SOCK: SOCK }, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
  const under = (title, site) => { const i = text.indexOf(title), j = text.indexOf(site, i), gap = text.slice(i, j); return i >= 0 && j > i && !/\n\n/.test(gap); };
  check('vault missing prints groups with a line to paste, and what Chrome has that the vault does not', under('Chrome has it, Vault does not', 'https://in-chrome.example') && under('Nothing saved, and asked before', 'https://asked-five-times.example') && text.includes('asked 5 times') && !text.includes('vault add https://asked-five-times.example')
    && under('not under the account your agent asked for', at('hf.localhost')) && text.includes('asked for account=personal') && under('A login is saved there now', 'https://fixed-later.example')
    && under('Has a password box, nothing saved', at('expo.localhost')) && text.includes(`      vault add ${at('expo.localhost')}\n`) && under('No password there', at('console.localhost')) && text.includes(`vault how ${at('console.localhost')} <google|`)
    && under('The sign-in boxes sit in a frame', at('idmsa.apple.localhost')) && under('Saved for another address', at('www.apple.localhost')) && text.includes(`      vault add ${at('www.apple.localhost')} --same-as ${at('appleid.apple.localhost')}`) && under('You told Vault how', at('vercel.localhost')) && under('An agent noted how it got in there', at('mixpanel.localhost')), text.split('\n').filter(l => /^[A-Z]/.test(l)).join(' | ').slice(0, 300));
  // The account an agent asked for is saved since (here: under that label): the site is no longer listed as missing it.
  admin(['add', at('hf.localhost'), 'second-owner@example.com', 'personal'], PASS); const nowSaved = ((await call('missing')).sites.find(s => s.site === at('hf.localhost')) || {});
  check('a site listed as "not under the account your agent asked for" moves to "saved" once that very account is saved', nowSaved.fix === 'saved' && nowSaved.account === undefined, JSON.stringify(nowSaved));
  const st0 = (await call('status')).idle; await sleep(1200); await call('missing'); const logged = readFileSync(join(DIR, 'log.jsonl'), 'utf8');
  check('asking for the list is not agent work, and is not written to the log', (await call('status')).idle >= st0 + 1 && !logged.includes('"cmd":"missing"'));

  // 9. Whatever was answered, no password went anywhere but its own site's form, and none is in a reply or the log.
  const wrongPlace = posts.filter(p => p.carriedPassword && !['fb.localhost', 'plainform.localhost', 'account.apple.localhost', 'mail.localhost', 'text.localhost', 'code.localhost'].includes(p.host));
  check('the password is in no reply and no log line, and reached only the sites it was saved for', !replies.some(r => r.includes(PASS)) && !logged.includes(PASS) && wrongPlace.length === 0, `${replies.length} replies; ${wrongPlace.map(p => p.host).join(', ')}`);
} catch (e) { failed = true; console.error('FAIL the run itself broke: ' + (e.stack || e.message)); }
finally {
  gw.kill('SIGTERM'); server.close(); second.close(); await sleep(1500);
  rmSync(DIR, { recursive: true, force: true }); rmSync(SOCK, { force: true });
}
const bad = results.filter(r => !r.pass).length;
console.log(`\n${results.length - bad} of ${results.length} checks passed`);
process.exit(bad || failed ? 1 : 0);
