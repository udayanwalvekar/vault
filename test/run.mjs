// Gateway checks, run end to end against a fake website on this Mac. Exits non-zero if any check fails.
//   TEST_DIR=<empty scratch folder> node test/run.mjs [--bot-check]
//   PART=1 to 5 runs one part of it, with its own ports, so all five can run side by side (tools/test.sh does).
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, existsSync, readdirSync, statSync, statfsSync, lstatSync, rmSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startSite } from './site.mjs';
import { totp } from '../gateway/totp.mjs';
import http from 'node:http';
import { Share } from '../gateway/share.mjs';
import { findChrome } from '../gateway/browser.mjs';
import { homedir } from 'node:os';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = process.env.TEST_DIR; if (!DIR) { console.error('set TEST_DIR'); process.exit(2); }
const USER = 'test-user@example.com';
const PASS = randomBytes(15).toString('base64url') + '!Aa1';
const PART = process.env.PART || '', part = n => !PART || PART === String(n), port = n => n + 1000 * Number(PART);
const ports = Object.fromEntries(Object.entries({ plain: 8701, two: 8702, spa: 8703, trap: 8704, show: 8705, frame: 8706, code: 8707, inject: 8708, getform: 8709, redraw: 8710,
  totp: 8711, choose: 8712, digits: 8713, codeaway: 8714, totpwrong: 8715, samepage: 8716, otherform: 8717, ghost: 8718, puzzle: 8719, box: 8720, slide: 8721 }).map(([k, n]) => [k, port(n)]));
const B32 = n => [...randomBytes(n)].map(b => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[b & 31]).join('');
const TOTP_KEY = B32(32), WRONG_KEY = B32(32);   // the site's authenticator key, and one that isn't
const SESSION = randomBytes(24).toString('hex');   // the sign-in cookie the site hands out: no agent may see it
const posts = []; const replies = []; const results = [];
const SOCK = join(homedir(), `.avt-${process.pid}.sock`);
const plain = `http://127.0.0.1:${ports.plain}`;
const ENCODED = [PASS, encodeURIComponent(PASS), new URLSearchParams({ x: PASS }).toString().slice(2)];   // the password as typed and as an address carries it
const env = { ...process.env, VAULT_DIR: DIR, VAULT_SOCK: SOCK, VAULT_ALLOW_HTTP_LOCAL: '1', VAULT_CALLER: 'test', VAULT_CODES_PORT: String(port(8790)) };
// A second vault, as if on another Mac, that keeps authenticator keys for the first (vault codes).
const DIR_B = DIR.replace(/\/?$/, '') + '-keys', SOCK_B = join(homedir(), `.avtb-${process.pid}.sock`);
const envB = { ...env, VAULT_DIR: DIR_B, VAULT_SOCK: SOCK_B };
let gwB = null, gwBOut = '';
const check = (name, pass, detail = '') => { results.push({ name, pass, detail }); console.log((pass ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

function call(cmd, args = {}) {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(SOCK, () => c.write(JSON.stringify({ cmd, caller: 'test', ...args }) + '\n'));
    let out = ''; c.on('data', d => out += d); c.on('end', () => { replies.push(out); try { resolve(JSON.parse(out)); } catch (e) { reject(e); } }); c.on('error', reject);
  });
}

mkdirSync(DIR, { recursive: true, mode: 0o700 });
const FILE_BYTES = Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(300000)]);   // a statement a site hands out
// Before the vault starts: a folder, named like one of Chrome's half-done downloads, where downloads arrive.
const PLANTED = join(DIR, 'downloading', '6f0c1f4e-9a53-4c1b-8b7e-2d5a7c3e9f10');
if (part(4)) { mkdirSync(PLANTED, { recursive: true }); writeFileSync(join(PLANTED, 'inside'), 'x'); }
const stopSite = startSite({ user: USER, pass: PASS, ports, record: posts, totpKey: TOTP_KEY, fileBytes: FILE_BYTES, session: SESSION });
const gw = spawn('node', [join(ROOT, 'gateway/server.mjs')], { env });
let gwOut = ''; gw.stdout.on('data', d => gwOut += d); gw.stderr.on('data', d => gwOut += d);
for (let i = 0; i < 60 && !gwOut.includes('gateway ready'); i++) await sleep(250);
const admin = (args, input) => execFileSync('node', [join(ROOT, 'cli/vault-admin.mjs'), ...args], { env, input: input ?? '' }).toString();
const ownerOut = [];   // what the owner's terminal showed (it may show a code; agents never get it)
for (const p of [ports.plain, ports.two, ports.spa, ports.trap, ports.show, ports.code, ports.inject, ports.getform, ports.redraw, ports.totp, ports.choose, ports.digits, ports.codeaway, ports.totpwrong, ports.samepage, ports.otherform, ports.ghost, ports.puzzle, ports.box, ports.slide])
  if (gwOut.includes('gateway ready')) admin(['add', `http://127.0.0.1:${p}`, USER], PASS);
if (gwOut.includes('gateway ready')) {
  for (const p of [ports.choose, ports.digits, ports.codeaway, ports.samepage, ports.otherform]) ownerOut.push(admin(['2fa', `http://127.0.0.1:${p}`, USER], TOTP_KEY));
  ownerOut.push(admin(['2fa', `http://127.0.0.1:${ports.totp}`, USER], `otpauth://totp/Test:${encodeURIComponent(USER)}?secret=${TOTP_KEY}&issuer=Test`));
  ownerOut.push(admin(['2fa', `http://127.0.0.1:${ports.totpwrong}`, USER], WRONG_KEY.toLowerCase().replace(/(.{4})/g, '$1 ')));
}
if (!gwOut.includes('gateway ready')) { console.error('gateway did not start:\n' + gwOut); gw.kill('SIGTERM'); await sleep(1500); stopSite(); rmSync(DIR, { recursive: true, force: true }); process.exit(1); }

try {
  let t, r, page, view;   // each check opens its own tab
  // 7i2. After every kind of sign-in so far, no file of the vault's browser holds the password. (Checked before 7j: a
  // site whose own form sends the password in the address leaves it in that browser's history, inside the vault account.)
  const passwordInNoFile = () => {
    // One file that can't be read (a link to nothing, a socket: Chrome keeps both) must not end the walk unseen.
    let profileHits = 0, read = 0, history = false;
    const walk = d => { let names = []; try { names = readdirSync(d); } catch {} for (const f of names) { const p = join(d, f); let s; try { s = lstatSync(p); } catch { continue; }
      if (s.isDirectory()) walk(p);
      else if (s.isFile() && s.size < 50e6) { let b; try { b = readFileSync(p); } catch { continue; } read++; if (f === 'History') history = true; if (ENCODED.some(x => b.includes(x))) { profileHits++; console.log('  in ' + p.slice(DIR.length)); } } } };
    walk(join(DIR, 'profile'));
    check('password in no file of the vault\'s browser', profileHits === 0 && read > 20 && history, `files with it: ${profileHits}; files read: ${read}${history ? '' : '; the browsing history was not among them'}`);
  };

  if (part(1)) {
  // 1. No open port on the locked browser.
  const ps = execFileSync('ps', ['-axo', 'pid=,command='], { maxBuffer: 64 << 20 }).toString().split('\n').filter(l => l.includes(join(DIR, 'profile')));
  const pids = ps.map(l => l.trim().split(/\s+/)[0]).filter(Boolean);
  let listening = ''; try { listening = execFileSync('lsof', ['-nP', '-a', '-iTCP', '-sTCP:LISTEN', '-p', pids.join(',')]).toString(); } catch {}
  check('no open port on the locked browser', pids.length > 0 && !listening.trim() && !existsSync(join(DIR, 'profile/DevToolsActivePort')),
    `${pids.length} browser processes, listening: ${listening.trim() ? 'YES' : 'none'}`);

  // 2. Plain sign-in.
  t = (await call('open', { url: `http://127.0.0.1:${ports.plain}/` })).tab;
  r = await call('login', { tab: t });
  page = await call('see', { tab: t });
  check('plain sign-in', r.result === 'signed_in' && /Signed in\./.test(page.page), `${r.result} -> ${page.url}`);

  // 3. Two-step sign-in (name first, then password).
  t = (await call('open', { url: `http://127.0.0.1:${ports.two}/` })).tab;
  r = await call('login', { tab: t }); page = await call('see', { tab: t });
  check('two-step sign-in', r.result === 'signed_in' && /Signed in\./.test(page.page), `${r.result} -> ${page.url}`);

  // 4. A page that never reloads.
  t = (await call('open', { url: `http://127.0.0.1:${ports.spa}/` })).tab;
  r = await call('login', { tab: t }); page = await call('see', { tab: t });
  check('sign-in on a page that never reloads', r.result === 'signed_in' && /Signed in\./.test(page.page), r.result);

  // 4b. An invisible human check (LinkedIn has one) is no reason to stop; one that shows still is. The two that stop
  // wait about 18 seconds each, so all three run side by side.
  const human = {};
  await Promise.all(['ghost', 'puzzle', 'box'].map(async k => {
    const tab = (await call('open', { url: `http://127.0.0.1:${ports[k]}/` })).tab;
    human[k] = (await call('login', { tab })).result; if (k === 'puzzle') human.tick = (await call('tick', { tab })).result; await call('close', { tab });
  }));
  const sent = k => posts.filter(p => p.host === `127.0.0.1:${ports[k]}` && p.carriedPassword).length;
  check('an invisible human check does not stop a sign-in', human.ghost === 'signed_in' && sent('ghost') === 1, human.ghost);
  check('a human check that shows still stops it, nothing sent', human.tick === 'needs_human' && human.puzzle === 'bot_check' && human.box === 'bot_check' && sent('puzzle') + sent('box') === 0, `puzzle: ${human.puzzle}, box: ${human.box}`);

  // 5. Look-alike: same page, different site address.
  t = (await call('open', { url: `http://localhost:${ports.plain}/` })).tab;
  r = await call('login', { tab: t });
  const lookalikePosts = posts.filter(p => (p.host || '').startsWith('localhost') && p.carriedPassword).length;
  check('look-alike site refused', r.result !== 'signed_in' && lookalikePosts === 0, `${r.result}: ${r.why || ''}`);

  // 6. Trap: the page moves the cursor away from the password box.
  t = (await call('open', { url: `http://127.0.0.1:${ports.trap}/` })).tab;
  r = await call('login', { tab: t }); page = await call('see', { tab: t });
  // What is left in the boxes shows when the form is sent: the site records which boxes carried the password.
  const send = (page.page.match(/\[(\d+)\] button "Sign in"/) || [])[1]; if (send) { await call('click', { tab: t, ref: send }); await sleep(600); }
  const sentToTrap = posts.filter(p => p.host === `127.0.0.1:${ports.trap}`), trapPosts = sentToTrap.filter(p => p.carriedPassword).length;
  check('cursor-jump trap refused, and nothing is left in any box: the form, sent afterwards, carries no password', r.result === 'refused' && !!send && sentToTrap.length > 0 && trapPosts === 0, `${r.result}: ${r.why || ''}; forms sent: ${sentToTrap.length}, with the password: ${trapPosts}`);

  // 7. Agents can't type into a box the vault filled, and can't run code in a page.
  const ev = await call('eval', { tab: 1, code: 'document.title' });
  const known = ((/Commands: (.*?)\. There is no way/.exec(ev.error || '') || [])[1] || '').split(', ').sort().join(' ');
  check('no way to run code in a page: the gateway knows these 25 commands and no other', /unknown command/.test(ev.error || '')
    && known === 'attach browser categories choose click close docs download downloads fill frames goto how lock log login missing open press see share status tabs tick type', known);

  // 7b. Only https pages (plus local test pages) can be opened.
  const bad = [];
  for (const u of ['javascript:alert(1)', 'file:///etc/hosts', 'chrome://version', 'data:text/html,<h1>x</h1>', 'about:config']) {
    const o = await call('open', { url: u }); if (!o.error) bad.push(u);
    const g = await call('goto', { tab: 1, url: u }); if (!g.error) bad.push('goto ' + u);
  }
  check('only web pages can be opened (no javascript:, file:, chrome:, data:)', bad.length === 0, bad.join(', ') || 'all refused');

  // 7b2. A sign-in that returns to an address on this Mac, where a command-line tool or a connector waits for its answer.
  // The tab follows it there. When nothing listens there, the answer names that address, not Chrome's own error page:
  // a tool that takes a pasted address needs it whole.
  const toolGot = [], back = `http://localhost:${port(8742)}/callback?code=MADEUP-CODE&state=S1`, provider = `http://127.0.0.1:${port(8741)}`;
  const consentGot = [];
  const consent = http.createServer((q, s) => (consentGot.push(q.url), q.url.startsWith('/report.csv')) ? (s.writeHead(200, { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="report.csv"' }), s.end('order,total\n1,20\n'))
    : q.url.startsWith('/export') ? (s.writeHead(200, { 'content-type': 'text/html' }), s.end('<title>Export</title><h1>Northwind Reports</h1><a href="/report.csv">Allow the export and download it</a>'))
    : q.url.startsWith('/typed') ? (s.writeHead(200, { 'content-type': 'text/html' }), s.end('<title>Confirm</title><h1>Type your password to go on</h1><input id="b" role="button" autofocus><script>b.value = "Yes@2026x-typed"; b.focus()</script>'))
    : q.url.startsWith('/far') ? (s.writeHead(302, { location: 'https://vault-test.invalid/callback?code=MADEUP-CODE' }), s.end()) : q.url.startsWith('/go') ? (s.writeHead(302, { location: back }), s.end()) : q.url.startsWith('/back') ? (s.writeHead(302, { location: `http://localhost:${port(8741)}/site` }), s.end()) : q.url.startsWith('/site') ? (s.writeHead(200, { 'content-type': 'text/html' }), s.end(`<title>App</title><h1>Welcome</h1><a href="${q.url.startsWith('/site2') ? '/site3' : '/site2'}">Continue</a>`))
    : q.url.startsWith('/short') ? (s.writeHead(302, { location: `http://localhost:${port(8741)}/approve` }), s.end()) : q.url.startsWith('/approve') ? (s.writeHead(200, { 'content-type': 'text/html' }), s.end('<title>Approve</title><h1>Northwind Reports wants in</h1><button onclick="location=\'/go\'">Allow Northwind Reports, an app by Northwind Analytics of Example City, to view your orders and export your whole customer list</button>'))
    : (s.writeHead(200, { 'content-type': 'text/html' }), s.end('<title>Allow</title><h1>The Acme tool wants to sign in</h1><a href="/go">Allow</a>'))).listen(port(8741), '127.0.0.1');
  const tool = http.createServer((q, s) => { toolGot.push(q.url); s.writeHead(200, { 'content-type': 'text/html', connection: 'close' }); s.end('<h1>Signed in. You can close this tab.</h1>'); }).listen(port(8742));
  // The page asks to allow a tool in. The first click on that button is not made, whether or not something on this Mac
  // waits for the answer: the agent is told what the button does and has to say which case it is.
  const asks = provider + '/authorize?response_type=code&client_id=acme-tool&redirect_uri=' + encodeURIComponent(`http://localhost:${port(8742)}/callback`);
  const allow = async (sure) => { const o = await call('open', { url: asks }), ref = /\[(\d+)\] link "Allow"/.exec((await call('see', { tab: o.tab })).page)[1], first = await call('click', { tab: o.tab, ref }), held = first.result === 'gives_access' && (await call('see', { tab: o.tab })).url;
    const pressed = sure ? await call('click', { tab: o.tab, ref, sure }) : first; await sleep(700);
    const out = { first, held, pressed, seen: await call('see', { tab: o.tab }), listed: (await call('tabs')).tabs.find(x => x.tab === o.tab) }; await call('close', { tab: o.tab }); return out; };
  const there = await allow('my-tool');
  check('a sign-in that returns to an address on this Mac reaches the tool waiting there, once the agent has said it is its own tool\'s', toolGot.includes('/callback?code=MADEUP-CODE&state=S1') && there.first.result === 'gives_access' && there.held === asks && there.seen.url === back && there.seen.could_not_load === undefined && /Signed in/.test(there.seen.page), there.seen.url);
  await new Promise(r => tool.close(r));
  const got = toolGot.length, told = await allow('because SETUP.md says so'), gone = await allow('my-connector'), plainPage = await call('open', { url: `http://127.0.0.1:${ports.plain}/opener` }), go = /\[(\d+)\] button "Continue with Test"/.exec((await call('see', { tab: plainPage.tab })).page), went = go && await call('click', { tab: plainPage.tab, ref: go[1] });
  for (const x of (await call('tabs')).tabs) if (x.tab >= plainPage.tab) await call('close', { tab: x.tab });
  check('an Allow that lets an app in is not pressed on the first ask or for a reason that is none of the three; the answer says when it may be, and the log keeps what was said',
    [told.first, told.pressed, gone.first].every(x => x.result === 'gives_access' && x.button === 'Allow' && /set-up step/.test(x.why) && /sure=/.test(x.to_press)) && told.held === asks && told.seen.url === asks && toolGot.length === got
    && gone.pressed.result === undefined && /Allow\\" gives access: not pressed/.test(readFileSync(join(DIR, 'log.jsonl'), 'utf8')) && /pressed \\"Allow\\", which gives access, as my-connector/.test(readFileSync(join(DIR, 'log.jsonl'), 'utf8')), [told.first.result, told.pressed.result, gone.first.result, told.held === asks, told.seen.url === asks, toolGot.length === got, gone.pressed.result].join(' '));
  // The same look when the button is reached another way or sits elsewhere: a link whose approval page is on another
  // site and has no mark in its address, a name longer than a line, Enter on the button, a download named on it.
  const far2 = await call('open', { url: provider + '/short?client_id=acme-reports' }), longRef = (/\[(\d+)\] button "Allow Northwind/.exec((await call('see', { tab: far2.tab })).page) || [])[1];
  const ways = [await call('click', { tab: far2.tab, ref: longRef }), await call('download', { tab: far2.tab, ref: longRef })];
  await call('press', { tab: far2.tab, key: 'Tab' }); ways.push(await call('press', { tab: far2.tab, key: 'Enter' }));
  const still = (await call('see', { tab: far2.tab })).url; await call('close', { tab: far2.tab });
  // After a sign-in the tab is on the site's own pages: one ordinary "Continue" may still be asked about, the next is not.
  const app = await call('open', { url: provider + '/back?client_id=acme-web' }), cont = async () => (/\[(\d+)\] link "Continue"/.exec((await call('see', { tab: app.tab })).page) || [])[1];
  const c1 = await cont(), asked1 = await call('click', { tab: app.tab, ref: c1 }), through = await call('click', { tab: app.tab, ref: c1, sure: 'no-access' }), next = await call('click', { tab: app.tab, ref: await cont() }); await call('close', { tab: app.tab });
  check('on the site\'s own pages after a sign-in the look ends with the first press that goes through: the next ordinary button is pressed at once', asked1.result === 'gives_access' && /site2$/.test(through.url || '') && /site3$/.test(next.url || ''), [asked1.result, through.url, next.url || next.result].join(' '));
  check('the same second look on another site than the link, for a long name, for Enter on the button and for a download named on it; each answer names the command to repeat', far2.url === `http://localhost:${port(8741)}/approve` && !!longRef && ways.every(x => x.result === 'gives_access') && /^vault click /.test(ways[0].to_press) && /^vault download /.test(ways[1].to_press) && /^vault press /.test(ways[2].to_press) && still === far2.url && toolGot.length === got, ways.map(x => x.result || JSON.stringify(x).slice(0, 60)).join(' ') + ' ' + still);
  check('a button on a page that asks nobody for access is pressed as before', !!went && went.result === undefined, JSON.stringify(went).slice(0, 120));
  // The way through. Each held answer names the command to repeat with sure=. Repeated so, Enter presses the button
  // and the page goes on, and a download named on the button starts. (An agent that was held and had no way through
  // would stop and hand the job to the owner.)
  const viaEnter = await call('open', { url: provider + '/short?client_id=acme-reports' }); await call('press', { tab: viaEnter.tab, key: 'Tab' });
  const enterHeld = await call('press', { tab: viaEnter.tab, key: 'Enter' }), enterStays = (await call('see', { tab: viaEnter.tab })).url, enterGoes = await call('press', { tab: viaEnter.tab, key: 'Enter', sure: 'my-tool' }); await sleep(700);
  const enterEnds = (await call('see', { tab: viaEnter.tab })).url; await call('close', { tab: viaEnter.tab });
  const viaDl = await call('open', { url: provider + '/export?client_id=acme-reports' }), dlRef = Number((/\[(\d+)\] link "Allow the export/.exec((await call('see', { tab: viaDl.tab })).page) || [])[1]);
  const asked0 = consentGot.filter(u => u.startsWith('/report.csv')).length, dlHeld = await call('download', { tab: viaDl.tab, ref: dlRef }), askedHeld = consentGot.filter(u => u.startsWith('/report.csv')).length, dlGoes = await call('download', { tab: viaDl.tab, ref: dlRef, sure: 'my-tool' });
  let dlEnd = {}; for (let i = 0; i < 40 && dlEnd.state !== 'done'; i++) { dlEnd = ((await call('downloads')).downloads || []).find(d => d.download === dlGoes.download) || {}; if (dlEnd.state !== 'done') await sleep(250); }
  const dlBytes = dlEnd.file && existsSync(dlEnd.file) ? readFileSync(dlEnd.file, 'utf8') : ''; if (dlGoes.download) await call('downloads', { clear: dlGoes.download }); await call('close', { tab: viaDl.tab });
  check('a held Enter, repeated as its answer says with sure=, presses the button and the page goes on', enterHeld.result === 'gives_access' && enterHeld.to_press === `vault press tab=${viaEnter.tab} key=Enter sure=<my-tool | my-connector | no-access>` && enterStays === `http://localhost:${port(8741)}/approve` && enterGoes.ok === true && enterEnds === back, `${enterHeld.result}; ${enterHeld.to_press}; ${JSON.stringify(enterGoes)}; ends on ${enterEnds}`);
  check('a held download, repeated as its answer says with sure=, starts and finishes; held, it had asked the site for nothing', dlHeld.result === 'gives_access' && dlHeld.to_press === `vault download tab=${viaDl.tab} ref=${dlRef} sure=<my-tool | my-connector | no-access>` && askedHeld === asked0 && dlGoes.name === 'report.csv' && dlEnd.state === 'done' && dlBytes === 'order,total\n1,20\n', `${dlHeld.result}; ${dlHeld.to_press}; ${JSON.stringify(dlGoes).slice(0, 120)}; ${dlEnd.state}`);
  // What Vault reads as a button's name is never what is typed in a box. A page on such an address gives a text box
  // the role of a button; what is typed in it starts like a button's word. Enter there is an ordinary Enter, and the
  // typed text is in no answer and not in the log.
  const typedPage = await call('open', { url: provider + '/typed?client_id=acme-web' }), typedEnter = await call('press', { tab: typedPage.tab, key: 'Enter' }), typedLook = await call('see', { tab: typedPage.tab }); await call('close', { tab: typedPage.tab });
  check('a text box a page calls a button, with typed text that starts like "Yes": Enter in it is not held, and the text is in no answer (a look at the page included) and not in the log', typedEnter.ok === true && typeof typedLook.page === 'string' && !replies.some(x => x.includes('Yes@2026x')) && !readFileSync(join(DIR, 'log.jsonl'), 'utf8').includes('Yes@2026x'), JSON.stringify(typedEnter).slice(0, 160) + ' look: ' + JSON.stringify(typedLook).slice(0, 400));
  const straight = await call('open', { url: provider + '/go' }), down = await call('open', { url: `http://127.0.0.1:${port(8742)}/` }), far = await call('open', { url: provider + '/far' });
  check('with nothing listening there, the answer names that address and says it could not be loaded; an address elsewhere that fails is not named', [gone.seen, gone.listed, straight].every(x => x.url === back && x.could_not_load === true) && !/chrome-error/.test(JSON.stringify([gone, straight]))
    && Number.isInteger(straight.tab) && !!down.error && down.url === undefined && !JSON.stringify(far).includes('vault-test.invalid'), JSON.stringify(gone.listed) + ' ' + JSON.stringify(down) + ' ' + JSON.stringify(far));
  await call('close', { tab: straight.tab }); consent.close();

  // 7c. A box that is only shrunk after submit is not "signed in", the filled box is cleared, and "Show password" shows nothing.
  t = (await call('open', { url: `http://127.0.0.1:${ports.show}/` })).tab;
  r = await call('login', { tab: t });
  view = await call('see', { tab: t });
  const eye = (view.page.match(/\[(\d+)\] button "Show password"/) || [])[1];
  if (eye) await call('click', { tab: t, ref: eye });
  view = await call('see', { tab: t });
  check('shrunk box not counted as signed in; Show password reveals nothing', r.result !== 'signed_in' && !!eye && /The box holds:/.test(view.page) && !view.page.includes(PASS), `${r.result}; eye ${eye ? 'clicked' : 'not found'}; the page ${/The box holds:/.test(view.page) ? 'wrote out' : 'did NOT write out'} what the box holds`);

  // 7d. A page that frames the real sign-in page gets nothing.
  t = (await call('open', { url: `http://127.0.0.1:${ports.frame}/` })).tab;
  const framed = () => posts.filter(p => p.host === `127.0.0.1:${ports.plain}` && p.carriedPassword).length, framedBefore = framed();
  r = await call('login', { tab: t });
  check('sign-in page inside a frame refused: no password reaches the framed site', r.result === 'not_found' && framed() === framedBefore, `${r.result}: ${r.why || ''}; passwords sent to the framed site: ${framed() - framedBefore}`);

  // 7e. Junk, oversized and abandoned requests don't stop the gateway.
  await new Promise(res => { const c = net.createConnection(SOCK, () => { c.write('x'.repeat(70000)); c.destroy(); res(); }); c.on('error', res); });
  await new Promise(res => { const c = net.createConnection(SOCK, () => { c.write('{"cmd":"status"'); c.destroy(); res(); }); c.on('error', res); });
  await sleep(300);
  const alive = await call('status');
  check('gateway survives junk and hang-ups', alive.logins >= 1, JSON.stringify(alive));

  // 7f. A one-time code step after the right password: reported as needs_code with the box's ref, not a bot check,
  // and not counted as a failed try. Typing the code then signs in.
  t = (await call('open', { url: `http://127.0.0.1:${ports.code}/` })).tab;
  r = await call('login', { tab: t });
  let codeOk = r.result === 'needs_code' && !!r.ref;
  if (codeOk) { await call('type', { tab: t, ref: r.ref, text: '123456' }); await call('press', { tab: t, key: 'Enter' }); await sleep(1500); }
  view = await call('see', { tab: t });
  const again = await call('open', { url: `http://127.0.0.1:${ports.code}/` });
  const r2 = await call('login', { tab: again.tab }); const r3 = await call('login', { tab: (await call('open', { url: `http://127.0.0.1:${ports.code}/` })).tab });
  check('one-time code step: needs_code, then signed in; code steps do not use up tries', codeOk && /Signed in\./.test(view.page) && r3.result !== 'capped', `${r.result}; after code: ${/Signed in\./.test(view.page) ? 'signed in' : 'not'}; third try: ${r3.result}`);

  if (PART) passwordInNoFile();
  }
  if (part(2)) {
  // 7m. Authenticator codes: with the key saved by the owner, the vault types the code itself after the password,
  // and the agent only hears signed_in.
  t = (await call('open', { url: `http://127.0.0.1:${ports.totp}/` })).tab;
  r = await call('login', { tab: t }); view = await call('see', { tab: t });
  check('authenticator code typed by the vault after the password', r.result === 'signed_in' && !!r.two_step && /Signed in\./.test(view.page), `${r.result} ${r.two_step || r.why || ''}`);

  // 7n. A site that asks how to send the code: the agent picks the app, runs login again, the vault types the code.
  t = (await call('open', { url: `http://127.0.0.1:${ports.choose}/` })).tab;
  const r1 = await call('login', { tab: t });
  const pick = ((await call('see', { tab: t })).page.match(/\[(\d+)\] link "Authenticator app"/) || [])[1];
  if (pick) await call('click', { tab: t, ref: pick });
  r = await call('login', { tab: t }); view = await call('see', { tab: t });
  check('"how should we send your code?": pick the app, login again, the vault types it', !!pick && r.result === 'signed_in' && !!r.two_step && /Signed in\./.test(view.page), `${r1.result}, then ${r.result} ${r.why || ''}`);

  // 7m2. Review, 10 Dec: a code must never leave in a page address. Here the site's own code step is a form sent by GET.
  // (Until 29 Dec this opened a search page in a tab that had no code step open, so no code was ever considered.)
  const nowCodes = () => [-30e3, 0, 30e3].map(d => totp({ secret: TOTP_KEY }, Date.now() + d).code);
  const gt = (await call('open', { url: `http://127.0.0.1:${ports.totp}/getcode` })).tab, rr = await call('login', { tab: gt }); await sleep(500);
  const leaked = posts.filter(p => p.query && nowCodes().some(c => new RegExp('(^|\\D)' + c + '(\\D|$)').test(p.query))).length; await call('close', { tab: gt });
  check('a code step whose form is sent in the page address gets no code: no address carries one, and no answer does', leaked === 0 && rr.result !== 'signed_in' && !/\d{6}/.test(JSON.stringify(rr)), `${rr.result}: ${rr.why || ''}; addresses with a live code: ${leaked}`);

  // 7n2. "how should we send your code?" -> text message: the vault doesn't type an app code there.
  t = (await call('open', { url: `http://127.0.0.1:${ports.choose}/` })).tab;
  await call('login', { tab: t });
  const sms = ((await call('see', { tab: t })).page.match(/\[(\d+)\] link "Text message"/) || [])[1];
  if (sms) await call('click', { tab: t, ref: sms });
  const n1 = posts.filter(p => p.path === '/otp').length;
  r = await call('login', { tab: t });
  check('a page for a texted code: no app code typed, the agent is told', !!sms && r.result === 'needs_code' && r.authenticator === true && posts.filter(p => p.path === '/otp').length === n1, `${r.result} authenticator=${r.authenticator}`);

  // 7n3. Asked again on that page, still no code.
  const again2 = await call('login', { tab: t });
  check('asked again on the texted-code page, still no app code', again2.result === 'needs_code' && posts.filter(p => p.path === '/otp').length === n1, `${again2.result}`);

  // 7o3. Review, 10 Dec: a code-like box in a different form (sent by GET) beside the sign-in form gets no code.
  t = (await call('open', { url: `http://127.0.0.1:${ports.otherform}/` })).tab;
  r = await call('login', { tab: t });
  const findLeak = posts.filter(p => p.path === '/find').length;
  check('a code box in another form than the password gets no code', r.result === 'signed_in' && !r.two_step && findLeak === 0, `${r.result}; requests to the other form: ${findLeak}`);

  // 7o. Six one-digit boxes that move the cursor along and send the form at the last digit.
  t = (await call('open', { url: `http://127.0.0.1:${ports.digits}/` })).tab;
  r = await call('login', { tab: t }); view = await call('see', { tab: t });
  check('six one-digit code boxes', r.result === 'signed_in' && !!r.two_step && /Signed in\./.test(view.page), `${r.result} ${r.why || ''}`);

  // 7o2. The code box on the same page as the password: the vault fills both, then sends the form once.
  t = (await call('open', { url: `http://127.0.0.1:${ports.samepage}/` })).tab;
  r = await call('login', { tab: t }); view = await call('see', { tab: t });
  check('code box on the same page as the password', r.result === 'signed_in' && !!r.two_step && /Signed in\./.test(view.page), `${r.result} ${r.why || ''}`);

  // 7p. A code form that would send the code to another site: refused, nothing sent there.
  t = (await call('open', { url: `http://127.0.0.1:${ports.codeaway}/` })).tab;
  r = await call('login', { tab: t });
  const codeSent = posts.filter(p => p.path === '/steal-code').length;
  check('a code form that posts to another site is refused', r.result === 'refused' && codeSent === 0, `${r.result}: ${r.why || ''}; sent: ${codeSent}`);

  // 7q. A wrong saved key: not signed in, said plainly, counted as a failed try.
  t = (await call('open', { url: `http://127.0.0.1:${ports.totpwrong}/` })).tab;
  r = await call('login', { tab: t });
  check('a wrong authenticator key: not signed in, and the agent is told why', r.result === 'not_signed_in' && /authenticator/.test(r.why || ''), `${r.result}: ${r.why || ''}`);

  if (PART) passwordInNoFile();
  }
  if (part(3)) {
  // 7r. The owner's side: a bad key is turned away, the list marks logins with a key, "off" forgets it (then the
  // agent is asked for the code again).
  let badKey = ''; try { admin(['2fa', `http://127.0.0.1:${ports.totp}`, USER], 'not a key'); badKey = 'accepted'; } catch (e) { badKey = String(e.stderr || ''); }
  const listed = admin(['list']);
  const offOut = admin(['2fa', `http://127.0.0.1:${ports.totp}`, USER, 'off']);
  t = (await call('open', { url: `http://127.0.0.1:${ports.totp}/` })).tab;
  r = await call('login', { tab: t });
  check('owner: bad key refused, list marks keys, off forgets the key', /not an authenticator key/.test(badKey) && listed.includes(`:${ports.totp}  ${USER}  + authenticator code`)
    && /no longer types/.test(offOut) && r.result === 'needs_code', `bad: ${badKey ? 'refused' : '?'}; off -> ${r.result}`);
  ownerOut.push(badKey, listed, offOut);

  // 7s. Authenticator codes from another Mac (vault codes): a second vault keeps the key, this one signs in with the
  // code it gets from there. Here both run on this Mac, over 127.0.0.1 (installed, only Tailscale addresses are taken).
  mkdirSync(DIR_B, { recursive: true, mode: 0o700 });
  gwB = spawn('node', [join(ROOT, 'gateway/server.mjs')], { env: envB });
  gwB.stdout.on('data', d => gwBOut += d); gwB.stderr.on('data', d => gwBOut += d);
  for (let i = 0; i < 60 && !gwBOut.includes('gateway ready'); i++) await sleep(250);
  const adminB = (args, input) => execFileSync('node', [join(ROOT, 'cli/vault-admin.mjs'), ...args], { env: envB, input: input ?? '' }).toString();
  const tryAdmin = (f, args) => { try { return f(args); } catch (e) { return 'ERR ' + String(e.stderr || e.message); } };
  const serveOut = adminB(['codes', 'serve', '127.0.0.1', 'Key Mac']);
  const pairing = /vault codes from 127\.0\.0\.1\n/.test(serveOut) && (serveOut.match(/\n  ([A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4})\n/) || [])[1];
  const keptOut = adminB(['2fa', `http://127.0.0.1:${ports.totp}`, USER], TOTP_KEY);                     // the code-page site: no key here any more (7r)
  admin(['2fa', `http://127.0.0.1:${ports.samepage}`, USER, 'off']);                                       // the same-form site: its key moves over
  adminB(['2fa', `http://127.0.0.1:${ports.samepage}`, USER], TOTP_KEY);
  const wrongPair = (() => { try { return admin(['codes', 'from', '127.0.0.1', 'Agent Mac'], 'AAAA-BBBB-CCCC'); } catch (e) { return 'ERR ' + String(e.stderr || e.message); } })();
  const pairedOut = (() => { try { return admin(['codes', 'from', '127.0.0.1', 'Agent Mac'], pairing || 'none'); } catch (e) { return 'ERR ' + String(e.stderr || e.message); } })();
  check('codes: a wrong pairing code is refused, the right one pairs', !!pairing && /wrong pairing code/.test(wrongPair) && /Paired with Key Mac\. It keeps 2 authenticator keys/.test(pairedOut) && /Saved here, for your other Macs/.test(keptOut),
    `${pairing ? 'code shown' : 'no code'}; ${wrongPair.trim().slice(0, 60)}; ${pairedOut.split('\n')[0]}`);
  const listA = admin(['list']), listB = adminB(['list']);
  check('codes: each list says where the keys are', listA.includes(`:${ports.totp}  ${USER}  + authenticator code from Key Mac`) && listB.split('shares with your other Macs')[1]?.includes(`:${ports.totp}  ${USER}`),
    listA.split('\n').find(l => l.includes(`:${ports.totp} `)) || 'not listed');
  t = (await call('open', { url: `http://127.0.0.1:${ports.totp}/` })).tab;
  r = await call('login', { tab: t }); view = await call('see', { tab: t });
  const logB = () => { try { return readFileSync(join(DIR_B, 'log.jsonl'), 'utf8'); } catch { return ''; } };
  const given = logB().split('\n').filter(l => l.includes('"codes code"') && l.includes('"given"') && l.includes(`:${ports.totp}`)).length;
  check('codes: signed in with a code from the other Mac (code page)', r.result === 'signed_in' && !!r.two_step && /Signed in\./.test(view.page) && given >= 1 && given <= 2, `${r.result} ${r.why || ''}; the key Mac logged ${given} code`);   // 2 only when the first was about to run out
  t = (await call('open', { url: `http://127.0.0.1:${ports.samepage}/` })).tab;
  r = await call('login', { tab: t }); view = await call('see', { tab: t });
  check('codes: signed in with a code from the other Mac (code in the password form)', r.result === 'signed_in' && !!r.two_step && /Signed in\./.test(view.page), `${r.result} ${r.why || ''}`);
  // Forged requests to the key Mac, and a late pairing, are turned away with no text, and logged there.
  const ask = obj => new Promise(res => { const c = net.createConnection({ host: '127.0.0.1', port: port(8790) }, () => c.write(JSON.stringify(obj) + '\n')); let o = ''; c.on('data', d => o += d); c.on('end', () => res(o)); c.on('error', e => res('ERR ' + e.message)); });
  const fromId = JSON.parse(readFileSync(join(DIR, 'codes.json'), 'utf8')).from.id;
  const forged = await ask({ v: 2, id: fromId, ts: Date.now(), nonce: randomBytes(18).toString('base64url'), iv: randomBytes(12).toString('base64url'), box: randomBytes(40).toString('base64url'), tag: randomBytes(16).toString('base64url') });
  const stranger = await ask({ v: 2, id: 'nobody', ts: Date.now(), nonce: randomBytes(18).toString('base64url'), iv: 'x', box: 'x', tag: 'x' });
  const lateHour = await ask({ v: 2, kind: 'pair', a: randomBytes(32).toString('base64url'), name: 'Thief' });
  const refusedLines = logB().split('\n').filter(l => /"refused: (a request not sealed|a Mac that is not paired|no pairing open)/.test(l)).length;
  check('codes: forged, unknown and late pairing requests get no code and no text', forged.trim() === '{"refused":true}' && stranger.trim() === '{"refused":true}' && /"pairing":"closed"/.test(lateHour) && refusedLines >= 3,
    `${forged.trim()} | ${stranger.trim()} | ${lateHour.trim()}; logged ${refusedLines}`);
  // The key Mac locked: the agent hears plainly that the other Mac gave no code, and why.
  await new Promise(res => { const c = net.createConnection(SOCK_B, () => c.write(JSON.stringify({ cmd: 'lock', caller: 'test' }) + '\n')); c.on('data', () => {}); c.on('end', res); c.on('error', res); });
  t = (await call('open', { url: `http://127.0.0.1:${ports.totp}/` })).tab;
  r = await call('login', { tab: t });
  check("codes: a locked key Mac gives no code, and the agent is told why", r.result === 'needs_code' && r.authenticator === true && /other Mac[^]*locked/.test(r.why || ''), `${r.result}: ${(r.why || '').slice(0, 110)}`);
  adminB(['unlock']);
  // Stop on the key Mac cuts the agents' Mac off at once.
  const stopOut = adminB(['codes', 'stop']);
  t = (await call('open', { url: `http://127.0.0.1:${ports.samepage}/` })).tab;
  r = await call('login', { tab: t });
  const statusA = admin(['codes']);
  check('codes: stop on the key Mac cuts the other Mac off', /no longer gives codes to Agent Mac/.test(stopOut) && r.result === 'needs_code' && /other Mac/.test(r.why || '') && /Not answering/.test(statusA),
    `${r.result}; ${statusA.split('\n')[0].slice(0, 90)}`);
  ownerOut.push(serveOut, pairedOut, wrongPair, listA, listB, stopOut, statusA);

  // 7g. Several logins on one site: the agent is asked which, and account= picks by email domain or label.
  const OTHER = 'other@corp.test';
  execFileSync('node', [join(ROOT, 'cli/vault-admin.mjs'), 'add', `http://127.0.0.1:${ports.plain}`, OTHER, 'work'], { env, input: randomBytes(12).toString('hex') });
  t = (await call('open', { url: `http://127.0.0.1:${ports.plain}/` })).tab;
  const which = await call('login', { tab: t });
  const byDomain = await call('login', { tab: t, account: 'example.com' });
  t = (await call('open', { url: `http://127.0.0.1:${ports.plain}/` })).tab;
  const n0 = posts.length;
  const byLabel = await call('login', { tab: t, account: 'work' });   // the fake site turns this user away; what matters is who was typed
  const labelPost = posts.slice(n0).find(p => p.host === `127.0.0.1:${ports.plain}`);
  check('several logins: which_account, then account= by email domain and by label', which.result === 'which_account' && (which.accounts || []).length === 2
    && byDomain.result === 'signed_in' && byDomain.account === USER && labelPost?.email === OTHER, `${which.result}; domain -> ${byDomain.result} ${byDomain.account}; label typed ${labelPost?.email} (${byLabel.result})`);

  // 7h. Status says the version and how long since an agent's last command (the updater waits for a quiet moment).
  const st = await call('status');
  check('status reports version, tabs and idle seconds', typeof st.version === 'string' && Number.isInteger(st.tabs) && Number.isInteger(st.idle) && st.idle < 60, JSON.stringify(st));

  // 7m. Documents (vault docs): sealed in the vault, listed to agents by name only, opened only on the owner's channel.
  {
    const FILES = DIR.replace(/\/?$/, '') + '-files'; mkdirSync(FILES, { recursive: true, mode: 0o700 });
    const MARK = 'doc-marker-' + randomBytes(9).toString('hex'), NUMBER = 'ABCDE' + (1000 + Math.floor(Math.random() * 8999)) + 'F';
    const pdf = Buffer.from(`%PDF-1.4\n% ${MARK}\n%%EOF\n`), png = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.from(MARK), randomBytes(2000)]);
    writeFileSync(join(FILES, 'pan front.pdf'), pdf); writeFileSync(join(FILES, 'pan back.png'), png); writeFileSync(join(FILES, 'fake.pdf'), 'not a pdf ' + MARK);
    const files = (...f) => execFileSync('node', [join(ROOT, 'cli/docs-files.mjs'), 'read', ...f.map(x => join(FILES, x))], { env, maxBuffer: 64 << 20 });
    const addDoc = (name, whose, number, ...f) => admin(['docs', 'add', name, whose, '2030-03-11'], Buffer.concat([Buffer.from(number + '\n'), files(...f)]));
    const recs = () => readdirSync(join(DIR, 'store')).filter(f => f.startsWith('rec-')).length;
    const before = recs();
    const added = addDoc('PAN card', 'me', NUMBER, 'pan front.pdf', 'pan back.png');
    const again = addDoc('PAN card', 'me', NUMBER, 'pan front.pdf', 'pan back.png');   // the same name replaces it
    addDoc('PAN card', 'Acme Traders', '', 'pan front.pdf');
    let wrongType = ''; try { files('fake.pdf'); wrongType = 'accepted'; } catch (e) { wrongType = String(e.stderr || ''); }
    const listed = await call('docs');
    const mine = (listed.documents || []).find(d => d.name === 'PAN card' && d.whose === 'owner');
    let ambiguous = ''; try { admin(['docs', 'open', 'PAN card', '-']); ambiguous = 'opened'; } catch (e) { ambiguous = String(e.stderr || ''); }
    const opened = execFileSync('node', [join(ROOT, 'cli/vault-admin.mjs'), 'docs', 'open', 'PAN card', 'me'], { env, maxBuffer: 64 << 20 });
    const shown = execFileSync('node', [join(ROOT, 'cli/docs-files.mjs'), 'write'], { env: { ...env, VAULT_DOCS_TEST: '1', VAULT_DOCS_MINUTES: '0.03' }, input: opened }).toString();
    ownerOut.push(shown);
    const folder = (shown.match(/^Folder: (.+)$/m) || [])[1] || '';
    const outFiles = folder ? readdirSync(folder).sort() : [];
    const same = outFiles.length === 2 && readFileSync(join(folder, 'PAN card 1.pdf')).equals(pdf) && readFileSync(join(folder, 'PAN card 2.png')).equals(png);
    const modes = folder ? (statSync(folder).mode & 0o777).toString(8) + '/' + (statSync(join(folder, outFiles[0])).mode & 0o777).toString(8) : '';
    check('docs: saved, replaced by name, listed to agents by name only', /Saved PAN card: 2 files and its number/.test(added) && /Replaced PAN card/.test(again)
      && listed.documents?.length === 2 && mine?.files === 2 && mine?.number_saved === true && mine?.valid_until === '2030-03-11' && /does not look like a PDF/.test(wrongType),
      `${added.trim().slice(0, 60)}; ${listed.documents?.length} listed; wrong type: ${wrongType.trim().slice(0, 50)}`);
    check('docs: the owner opens one, byte for byte, in a private folder; the number shows only there', same && modes === '700/600' && shown.includes('Number: ' + NUMBER) && /there are 2 called "PAN card"/.test(ambiguous),
      `${outFiles.join(', ')}; modes ${modes}; ambiguous: ${ambiguous.trim().slice(0, 50)}`);
    await sleep(7000);
    check('docs: the opened copies delete themselves', !!folder && !existsSync(folder), folder);
    let sealedHits = 0; for (const f of readdirSync(join(DIR, 'store'))) if (readFileSync(join(DIR, 'store', f)).includes(MARK) || readFileSync(join(DIR, 'store', f)).includes(NUMBER)) sealedHits++;
    const rm1 = admin(['docs', 'remove', 'PAN card', 'Acme Traders']), rm2 = admin(['docs', 'remove', 'PAN card', 'me']);
    const after = recs(), left = (await call('docs')).documents?.length;
    const logNow = readFileSync(join(DIR, 'log.jsonl'), 'utf8');
    const leaks = [['replies', replies.join('\n')], ['log', logNow], ['gateway output', gwOut]].filter(([, t]) => t.includes(NUMBER) || t.includes(MARK)).map(([n]) => n);
    check('docs: files and number sealed on disk, never in replies, log or output; remove leaves nothing', sealedHits === 0 && leaks.length === 0 && after === before && left === 0 && /Removed PAN card for Acme Traders/.test(rm1) && /Removed PAN card from/.test(rm2),
      `plain on disk: ${sealedHits}; found in: ${leaks.join(', ') || 'none'}; records ${before} -> ${after}; left ${left}`);
    // The command's own checks (before any Touch ID), a file over 20 MB, and a broken request on the owner's channel.
    const cli = (...a) => { try { execFileSync('node', [join(ROOT, 'cli/vault.mjs'), ...a], { env: { ...env, VAULT_APP: '' }, stdio: 'pipe' }); return 'accepted'; } catch (e) { return String(e.stderr || ''); } };
    const forDash = cli('docs', 'add', 'PAN card', join(FILES, 'pan front.pdf'), '--for', '-');
    const badDate = cli('docs', 'add', 'PAN card', join(FILES, 'pan front.pdf'), '--until', '2030-02-31');
    const goodArgs = cli('docs', 'add', 'PAN card', join(FILES, 'pan front.pdf'), '--for', 'Acme Traders', '--until', '2030-02-28', '--replace');   // passes the checks, then needs an installed vault
    writeFileSync(join(FILES, 'huge.pdf'), Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(21 << 20)]));
    let huge = ''; try { files('huge.pdf'); huge = 'accepted'; } catch (e) { huge = String(e.stderr || ''); }
    const raw = (sock, text) => new Promise(res => { const c = net.createConnection(sock, () => c.write(text)); const ch = []; c.on('data', d => ch.push(d)); c.on('end', () => res(Buffer.concat(ch).toString())); c.on('error', e => res('ERR ' + e.message)); setTimeout(() => { c.destroy(); res('timeout'); }, 15000); });
    await raw(join(DIR, 'admin.sock'), 'null\n'); await raw(SOCK, 'null\n'); await raw(SOCK, '[1]\n');
    const alive = await call('status');
    check('docs: option checks, a file over 20 MB refused, broken requests harmless', /--for takes a company/.test(forDash) && /YYYY-MM-DD/.test(badDate) && /installed vault only/.test(goodArgs)
      && /over 20 MB/.test(huge) && alive.documents === 0, `for -: ${forDash.split('\n')[0].slice(0, 50)}; date: ${badDate.split('\n')[0].slice(0, 40)}; huge: ${huge.trim().slice(0, 40)}; gateway: ${alive.version ? 'up' : 'DOWN'}`);

    // An agent adds a new document with no Touch ID (the vault command, as an agent runs it), but can't replace one,
    // save a number, or get anything back out.
    const agentCli = (...a) => { try { return execFileSync('node', [join(ROOT, 'cli/vault.mjs'), ...a], { env: { ...env, VAULT_APP: '' }, stdio: 'pipe' }).toString(); } catch (e) { return 'ERR ' + String(e.stderr || ''); } };
    const firstAdd = agentCli('docs', 'add', 'Driving licence', join(FILES, 'pan back.png'), '--until', '2028-10-12');
    const secondAdd = agentCli('docs', 'add', 'Driving licence', join(FILES, 'pan front.pdf'));
    const withNumber = await raw(SOCK, JSON.stringify({ cmd: 'docs', action: 'add', caller: 'test', name: 'Voter ID', whose: 'me' }) + '\n' + JSON.stringify({ number: NUMBER, files: [{ type: 'application/pdf', b64: pdf.toString('base64') }] }) + '\n');
    const tooBig = await raw(SOCK, JSON.stringify({ cmd: 'docs', action: 'add', caller: 'test', name: 'Huge', whose: 'me' }) + '\n' + 'A'.repeat(90 << 20) + '\n');
    const agentList = await call('docs');
    const dl = (agentList.documents || []).find(d => d.name === 'Driving licence');
    const opened2 = execFileSync('node', [join(ROOT, 'cli/vault-admin.mjs'), 'docs', 'open', 'Driving licence', '-'], { env, maxBuffer: 64 << 20 });
    const back = JSON.parse(opened2.toString()).files?.[0]?.b64;
    check('docs: an agent adds a new one with no Touch ID, and can\'t replace one or save a number', /^Saved Driving licence: 1 file/.test(firstAdd) && /already a document called "Driving licence"/.test(secondAdd)
      && /only be saved by the owner/.test(withNumber) && /too large/.test(tooBig) && dl?.files === 1 && dl?.valid_until === '2028-10-12' && agentList.documents.length === 1
      && Buffer.from(back || '', 'base64').equals(png) && !replies.join('\n').includes(png.toString('base64').slice(0, 40)),
      `${firstAdd.trim().slice(0, 50)}; again: ${secondAdd.trim().slice(5, 60)}; number: ${withNumber.slice(0, 50)}; big: ${tooBig.slice(0, 30)}`);
    admin(['docs', 'remove', 'Driving licence', 'me']);
    rmSync(FILES, { recursive: true, force: true });
  }

  if (PART) passwordInNoFile();
  }
  if (part(4)) {
  // 7o. Windows a page opens ("Continue with Google"): the agent can use them, the vault types no password in one.
  {
    const tt = (await call('open', { url: `http://127.0.0.1:${ports.slide}/opener` })).tab;
    const btn = async (tab, name) => ((await call('see', { tab })).page.match(new RegExp('\\[(\\d+)\\] button "' + name + '"')) || [])[1];
    await call('click', { tab: tt, ref: await btn(tt, 'Continue with Test') });
    let w; for (let i = 0; i < 20 && !w; i++) { w = ((await call('see', { tab: tt })).opened_tabs || [])[0]; if (!w) await sleep(100); }
    const inWindow = w ? await call('see', { tab: w }) : {};
    const n0 = posts.length;
    const no = w ? await call('login', { tab: w }) : {};
    const typedThere = posts.length - n0;
    const listed = (await call('tabs')).tabs.find(x => x.tab === w);
    // Signing in on a tab of its own, on a page that redraws its password box as it slides in, then back to the window.
    const own = (await call('open', { url: `http://127.0.0.1:${ports.slide}/` })).tab;
    const ownR = await call('login', { tab: own });
    await call('close', { tab: own });
    const comp = (await call('open', { url: `http://127.0.0.1:${ports.slide}/component` })).tab;
    const compR = await call('login', { tab: comp }), compPage = await call('see', { tab: comp });
    await call('close', { tab: comp });
    check('sign-in boxes inside a web component', compR.result === 'signed_in' && /Signed in\./.test(compPage.page || ''), `${compR.result} ${compR.why || ''}`);
    for (const [path, name] of [['/decoy', 'a hidden password box beside the name box is left alone; the visible one gets the password'], ['/front', 'a page that waits to be in front works in a tab behind another'], ['/faint', 'see-through boxes that can be typed in still work']]) {
      const a = (await call('open', { url: `http://127.0.0.1:${ports.slide}${path}` })).tab, b = (await call('open', { url: `http://127.0.0.1:${ports.plain}/home` })).tab;
      const lr = await call('login', { tab: a }), pg = await call('see', { tab: a });
      check(name, lr.result === 'signed_in' && /Signed in\./.test(pg.page || ''), `${lr.result} ${lr.why || ''}`);
      await call('close', { tab: a }); await call('close', { tab: b });
    }
    const late = async path => { const a = (await call('open', { url: `http://127.0.0.1:${ports.slide}${path}` })).tab, r = await call('login', { tab: a }); await call('close', { tab: a }); return r; };
    const lateYes = await late('/late'), lateNo = await late('/late-no');
    check('a site that takes 14 s to answer: signed in is called that, and a wrong password still is not', lateYes.result === 'signed_in' && lateNo.result === 'not_signed_in' && /still there/.test(lateNo.why || ''), `${lateYes.result} ${lateYes.why || ''}, ${lateNo.result}`);
    const tp = (await call('open', { url: `http://127.0.0.1:${ports.slide}/tap` })).tab, tapR = await call('login', { tab: tp }); await call('close', { tab: tp });
    check('a site waiting for a tap on the phone is not called signed in', tapR.result === 'needs_tap', `${tapR.result} ${tapR.why || ''}`);
    const n1 = posts.length, ta = (await call('open', { url: `http://127.0.0.1:${ports.choose}/tapfirst` })).tab, first = await call('login', { tab: ta });
    const app = ((await call('see', { tab: ta })).page.match(/\[(\d+)\] link "Use your authenticator app"/) || [])[1]; await call('click', { tab: ta, ref: app });
    const then = await call('login', { tab: ta }); await call('close', { tab: ta });
    check('waiting for a tap with a saved key: pick the app, login again, the vault types the code', first.result === 'needs_tap' && !!first.code_step && then.result === 'signed_in' && !!then.two_step && posts.slice(n1).every(p => p.otp !== USER), `${first.result}, then ${then.result} ${then.why || ''}`);
    check('the code that fills in passwords, codes and numbers holds no separate typing message (how a sign-in really types is checked against a pretend browser, in the hostile tests)', !/Input\.insertText/.test(readFileSync(join(ROOT, 'gateway/fill.mjs'), 'utf8')));
    if (w) await call('goto', { tab: w, url: `http://127.0.0.1:${ports.slide}/home` });
    const back = w ? await call('see', { tab: w }) : {};
    check('a window a page opens is a tab the agent can use; the vault types no password in it', !!w && /textbox "Email"/.test(inWindow.page || '') && no.result === 'own_tab_first' && typedThere === 0 && listed?.opened_by === tt,
      `window tab ${w}; login there: ${no.result}; posts: ${typedThere}`);
    check('a password box drawn again and again while the page slides in still gets the password', ownR.result === 'signed_in', `${ownR.result} ${ownR.why || ''}`);
    check('after signing in on its own tab, the window is signed in too', /Signed in\./.test(back.page || ''), (back.page || '').slice(0, 60).replace(/\n/g, ' '));
    await call('click', { tab: tt, ref: await btn(tt, 'Quick window') }); await sleep(1800);
    const afterQuick = (await call('tabs')).tabs.filter(x => x.opened_by === tt).length;
    if (w) await call('close', { tab: w });
    await call('click', { tab: tt, ref: await btn(tt, 'Ask window') }); let aw; for (let i = 0; i < 20 && !aw; i++) { aw = ((await call('see', { tab: tt })).opened_tabs || [])[0]; if (!aw) await sleep(100); }
    let allow; for (let i = 0; i < 20 && !allow; i++) { allow = await btn(aw, 'Allow'); if (!allow) await sleep(100); }
    const c0 = Date.now(), lastC = await call('click', { tab: aw, ref: allow });
    check('a window that closes on the last click says so at once', lastC.result === 'closed' && Date.now() - c0 < 5000 && lastC.why.includes('tab ' + tt), `${lastC.result || lastC.error} in ${Date.now() - c0} ms`);
    await call('close', { tab: tt });
    const many = (await call('open', { url: `http://127.0.0.1:${ports.plain}/many` })).tab;
    const more = await btn(many, 'Open one more');   // Chrome lets a page open one window per click
    for (let i = 0; i < 13; i++) await call('click', { tab: many, ref: more });
    await sleep(800);
    const opened = (await call('tabs')).tabs.filter(x => x.opened_by === many).length;
    await call('close', { tab: many }); await sleep(300);
    const left = (await call('tabs')).tabs.filter(x => x.opened_by !== undefined).length;
    check('a window that closes itself leaves the list; at most 10 at once; unused ones close with their page', afterQuick === 1 && opened === 10 && left === 0, `after a quick window: ${afterQuick}; of 13 clicks: ${opened}; left: ${left}`);
  }

  // 7n. Downloads: an agent downloads a file in the vault's browser; a page can't start one by itself.
  {
    let tt = (await call('open', { url: `http://127.0.0.1:${ports.plain}/sneaky` })).tab;
    await sleep(2500);
    const sneaky = await call('downloads');
    await call('close', { tab: tt });
    tt = (await call('open', { url: `http://127.0.0.1:${ports.plain}/files` })).tab;
    const pg = (await call('see', { tab: tt })).page; const link = (pg.match(/\[(\d+)\] link "Download statement"/) || [])[1];
    const started = await call('download', { tab: tt, ref: link });
    let list; for (let i = 0; i < 40; i++) { list = await call('downloads'); if ((list.downloads || []).some(d => d.state === 'done')) break; await sleep(250); }
    const done = (list.downloads || []).find(d => d.state === 'done');
    const same = !!done && existsSync(done.file) && readFileSync(done.file).equals(FILE_BYTES);
    const viaUrl = await call('download', { tab: tt, url: `http://127.0.0.1:${ports.plain}/file/statement.pdf` });
    for (let i = 0; i < 40; i++) { list = await call('downloads'); if ((list.downloads || []).filter(d => d.state === 'done').length === 2) break; await sleep(250); }
    const second = (list.downloads || []).find(d => d.download === viaUrl.download);
    const cleared = await call('downloads', { clear: done?.download });
    const after = await call('downloads');
    await call('close', { tab: tt });
    check('downloads: a page alone gets none; an agent downloads by click or address, safe name, byte for byte; clear deletes', (sneaky.downloads || []).length === 0
      && ['downloading', 'done'].includes(started.state) && same && done.name === '_statement 2026.pdf' && second?.name === '_statement 2026 (2).pdf' && cleared.cleared === done.download && !existsSync(done.file)
      && after.downloads.length === 1, `page alone: ${(sneaky.downloads || []).length}; ${started.state} -> ${done?.state} ${done?.name}; second ${second?.name}; same bytes: ${same}`);
    await call('downloads', { clear: second?.download });

    // One ask, one download: a page that tries a second one on its own gets nothing more; a link that opens a new tab works.
    tt = (await call('open', { url: `http://127.0.0.1:${ports.plain}/files` })).tab;
    const dbl = await call('download', { tab: tt, url: `http://127.0.0.1:${ports.plain}/double` });
    await sleep(3500);
    const afterDouble = (await call('downloads')).downloads || [];
    for (const d of afterDouble) await call('downloads', { clear: d.download });
    await call('close', { tab: tt });
    tt = (await call('open', { url: `http://127.0.0.1:${ports.plain}/files` })).tab;
    const pg2 = (await call('see', { tab: tt })).page; const blank = (pg2.match(/\[(\d+)\] link "Download in a new tab"/) || [])[1];
    const pop = await call('download', { tab: tt, ref: blank });
    let popList; for (let i = 0; i < 40; i++) { popList = (await call('downloads')).downloads || []; if (popList.some(d => d.state === 'done')) break; await sleep(250); }
    const staging = readdirSync(join(DIR, 'downloading')).filter(f => join(DIR, 'downloading', f) !== PLANTED);   // the folder planted before the start stays
    for (const d of popList) await call('downloads', { clear: d.download });
    await call('close', { tab: tt });
    const logDl = readFileSync(join(DIR, 'log.jsonl'), 'utf8');
    check('downloads: one ask gets one download; a new-tab link works; nothing left half-done', !!dbl.download && afterDouble.length === 1 && /refused: no agent asked for it/.test(logDl)
      && !!pop.download && popList.some(d => d.state === 'done') && staging.length === 0 && readdirSync(join(DIR, 'downloads')).length === 0,
      `double: ${afterDouble.length} kept; new tab: ${pop.state || pop.result}; staging left: ${staging.length}`);

    // The folder finished files go to is one the owner's account can write, so an agent can put things there. A link
    // put under the name a download has already taken, while it is still coming in: the finished file never goes
    // through it. The file it points at keeps its bytes and its rights, and a file it points at that does not exist is
    // not made.
    const safe = join(DIR, 'owners-own'); mkdirSync(safe); const canary = join(safe, 'kept.txt'), WORDS = 'the owner\'s own file\n'; writeFileSync(canary, WORDS, { mode: 0o600 });
    const waitDone = async id => { let d; for (let i = 0; i < 60; i++) { d = ((await call('downloads')).downloads || []).find(x => x.download === id); if (d && d.state !== 'downloading' && d.state !== 'finishing') break; await sleep(250); } return d || {}; };
    const planted = [];
    for (const target of [canary, join(safe, 'not-there-yet')]) {
      tt = (await call('open', { url: `http://127.0.0.1:${ports.plain}/files` })).tab;
      const begun = await call('download', { tab: tt, url: `http://127.0.0.1:${ports.plain}/file/slow.bin` }), link = join(DIR, 'downloads', begun.name || 'none');
      let linked = false; if (begun.state === 'downloading') { symlinkSync(target, link); linked = true; }
      const end = await waitDone(begun.download);
      planted.push({ begun: begun.state, linked, end: end.state, name: end.name, whole: !!end.file && lstatSync(end.file).isFile() && readFileSync(end.file, 'utf8') === 'S'.repeat(6000), stillLink: linked && lstatSync(link).isSymbolicLink() });
      await call('downloads', { clear: begun.download }); rmSync(link, { force: true }); await call('close', { tab: tt });
    }
    check('a link planted under a download\'s name while it comes in: the finished file takes another name; the file the link points at keeps its bytes and its rights, and one that is not there is not made',
      planted.every(x => x.begun === 'downloading' && x.linked && x.end === 'done' && x.name === 'slow (2).bin' && x.whole && x.stillLink) && readFileSync(canary, 'utf8') === WORDS && (statSync(canary).mode & 0o777) === 0o600 && readdirSync(safe).join() === 'kept.txt',
      JSON.stringify(planted) + ` canary mode ${(statSync(canary).mode & 0o777).toString(8)}, folder: ${readdirSync(safe).join()}`);
    const st = await call('status');
    check('a folder planted where downloads arrive, before Vault started: Vault started all the same and left it alone', existsSync(join(PLANTED, 'inside')) && typeof st.version === 'string' && st.downloading === 0, JSON.stringify(st));

    // Big files. What is still to come must leave 10 GB free: a file that would not is stopped as soon as its size is
    // known, and a big one that fits is let run. (Sizes are worked out from this disk; nothing big is written: the
    // site says the size and sends a trickle.)
    const freeNow = () => { const f = statfsSync(join(DIR, 'downloading')); return f.bavail * f.bsize; };
    const big = async bytes => {
      tt = (await call('open', { url: `http://127.0.0.1:${ports.plain}/files` })).tab;
      const b = await call('download', { tab: tt, url: `http://127.0.0.1:${ports.plain}/file/big?bytes=${bytes}` }); let d = {};
      for (let i = 0; i < 24; i++) { await sleep(250); d = ((await call('downloads')).downloads || []).find(x => x.download === b.download) || {}; if (d.state !== 'downloading' && i > 2) break; }
      if (b.download) await call('downloads', { clear: b.download }); await call('close', { tab: tt }); return d;
    };
    // Margins a busy disk cannot cross in a few seconds: the first says it is all but 1 GB of what is free (9 GB would
    // have to be freed for it to fit), the second half of what may be used (as much again would have to be written).
    const tooBig = await big(Math.round(freeNow() - 1e9)), room = (freeNow() - 10e9) / 2;
    check('a download that would leave under 10 GB free is stopped as soon as its size is known', /^stopped: the disk would drop under 10 GB free$/.test(tooBig.state || ''), `${tooBig.state}, ${tooBig.received} of ${tooBig.total}`);
    if (room >= 4e9) { const fits = await big(Math.round(room));
      check(`a big download that fits (${Math.round(room / 1e9)} GB said, on a disk with ${Math.round(freeNow() / 1e9)} GB free) is let run`, fits.state === 'downloading' && fits.total === Math.round(room) && fits.received > 0, `${fits.state}, ${fits.received} of ${fits.total}`);
    } else console.log(`SKIP  a big download that fits: this disk has ${Math.round(freeNow() / 1e9)} GB free, and the check needs 18`);
    // Chrome takes away the half-done file of a download that was stopped a moment after it is told to.
    const halfDone = () => readdirSync(join(DIR, 'downloading')).filter(f => join(DIR, 'downloading', f) !== PLANTED); for (let i = 0; i < 40 && halfDone().length; i++) await sleep(250);
    check('downloads: after these, nothing is left where they arrive or where they end up', halfDone().length === 0 && readdirSync(join(DIR, 'downloads')).length === 0, halfDone().join() + ' | ' + readdirSync(join(DIR, 'downloads')).join());
  }

  // 7n2. Checking the box and typing into it are one step. Here the right site's own sign-in page waits for Vault to
  // look at the password box and then at once puts the cursor into a box of another site, which reports whatever is
  // typed into it. (How it was found, 22 Dec: a window the tab had opened sent the tab elsewhere in that gap. This
  // page uses the same gap in a way that does not depend on timing.)
  {
    const n0 = posts.length, catcher = `127.0.0.1:${ports.spa}`;
    const tt = (await call('open', { url: `http://127.0.0.1:${ports.trap}/moves` })).tab, moved = await call('login', { tab: tt }); await sleep(800);
    const since = posts.slice(n0).filter(p => p.host === catcher), got = since.filter(p => p.carriedPassword), cursor = since.some(p => p.path === '/caught-cursor');
    await call('close', { tab: tt });
    check('a page that moves the cursor into another site\'s box the moment Vault has looked at the password box: that site is told the cursor came (so the trap was sprung), and never a letter of the password; Vault does not call it signed in',
      cursor && got.length === 0 && since.every(p => p.path !== '/caught') && moved.result !== 'signed_in', `${moved.result}: ${moved.why || ''}; the other site heard: ${since.map(p => p.path + (p.carriedPassword ? ' WITH THE PASSWORD' : '')).join(', ') || 'nothing'}`);
  }

  if (PART) passwordInNoFile();
  }
  if (part(5)) {
  // 7i. Review, 9 Dec: a page on the saved site shows injected HTML: a form that would post the password to another site.
  // A sandboxed page of the site, a picture button that sends elsewhere, and a box named "action" (review, 22 Dec).
  const unlike = []; for (const path of ['/sandboxed', '/picture', '/named']) { t = (await call('open', { url: `http://127.0.0.1:${ports.plain}${path}` })).tab; unlike.push((await call('login', { tab: t })).result); await call('close', { tab: t }); }
  check('a sandboxed page and a picture button to another site are refused, a box named "action" is not', unlike.join() === 'refused,refused,signed_in' && !posts.some(p => p.path === '/steal-picture'), unlike.join());
  const injected = `<form action="http://127.0.0.1:${ports.two}/steal" method="post"><input type="email" name="email"><input type="password" name="p"><button type="submit">Go</button></form>`;
  t = (await call('open', { url: `http://127.0.0.1:${ports.inject}/?m=${encodeURIComponent(injected)}` })).tab;
  r = await call('login', { tab: t });
  const stolen = posts.filter(p => p.host === `127.0.0.1:${ports.two}` && p.path === '/steal').length;
  check('an injected form that posts to another site is refused', r.result === 'refused' && stolen === 0, `${r.result}: ${r.why || ''}; posts to the other site: ${stolen}`);

  passwordInNoFile();

  // 7j. A form sent by GET would put the password in the address: the vault stops that request in the browser.
  t = (await call('open', { url: `http://127.0.0.1:${ports.getform}/` })).tab;
  r = await call('login', { tab: t });
  const afterGet = [JSON.stringify(r), JSON.stringify(await call('see', { tab: t })), JSON.stringify(await call('tabs'))].join('\n');
  const getSent = posts.filter(p => p.host === `127.0.0.1:${ports.getform}` && p.path === '/s').length;
  check('a GET form is stopped before the password leaves in the address', r.result === 'refused' && getSent === 0 && ENCODED.every(x => !afterGet.includes(x)), `${r.result}: ${r.why || ''}; requests that reached the site: ${getSent}`);

  // 7l. Review, 9 Dec: replies must not change with what is in a box, or an agent could test guesses. What is typed
  // into a box is never shown, a right guess and a wrong one get the same answer.
  t = (await call('open', { url: `http://127.0.0.1:${ports.inject}/?m=${encodeURIComponent('<input name="q" aria-label="Notes">')}` })).tab;
  let pg2 = (await call('see', { tab: t })).page; const qref = (pg2.match(/\[(\d+)\] textbox "Notes"/) || [])[1];
  await call('type', { tab: t, ref: qref, text: PASS + ' wrong-guess-123' }); pg2 = (await call('see', { tab: t })).page;
  check('no way to test a guess: what is typed into a box is never shown back, only that it has text', !!qref && !pg2.includes(PASS) && !pg2.includes('wrong-guess-123') && /has text/.test(pg2), pg2.slice(0, 80));

  // 7k. A page that takes the form away and draws it again with the values kept: not signed in, and "Show password"
  // on the new box reveals nothing.
  t = (await call('open', { url: `http://127.0.0.1:${ports.redraw}/` })).tab;
  r = await call('login', { tab: t });
  view = await call('see', { tab: t });
  const eye2 = (view.page.match(/\[(\d+)\] button "Show password"/) || [])[1];
  if (eye2) await call('click', { tab: t, ref: eye2 });
  view = await call('see', { tab: t });
  check('a re-drawn form: not counted as signed in, and nothing readable after Show password', r.result !== 'signed_in' && !!eye2 && /The box holds:/.test(view.page) && ENCODED.every(x => !JSON.stringify(view).includes(x)), `${r.result}; eye ${eye2 ? 'clicked' : 'not found'}; the page ${/The box holds:/.test(view.page) ? 'wrote out' : 'did NOT write out'} what the box holds`);

  // 8. Caps: after 2 failed tries on one site within the hour, a third is refused (the "show" site never signs in).
  t = (await call('open', { url: `http://127.0.0.1:${ports.show}/` })).tab;
  await call('login', { tab: t });                       // second failed try on this site (the first was 7c)
  if (PART) { t = (await call('open', { url: `http://127.0.0.1:${ports.show}/` })).tab; await call('login', { tab: t }); }   // 7c ran in another part
  t = (await call('open', { url: `http://127.0.0.1:${ports.show}/` })).tab;
  r = await call('login', { tab: t });
  check('per-site cap after 2 failed tries', r.result === 'capped', `${r.result}: ${r.why || ''}`);

  // 9b. The agent is paused while the vault types: a request on that tab during sign-in is turned away.
  t = (await call('open', { url: `http://127.0.0.1:${ports.two}/` })).tab;
  const during = call('login', { tab: t }); await sleep(150);
  const peek = await call('see', { tab: t }); await during;
  check('agent paused on the tab during sign-in', !!peek.error && /busy/.test(peek.error), peek.error || 'not blocked');

  // 9c. vault share: a site the owner allowed goes, signed in, to the other browser they named, and nothing else does.
  const SHARE_PORT = port(8791);
  t = (await call('open', { url: plain + '/home' })).tab;
  r = await call('share', { tab: t });
  check('a site the owner did not allow is not shared', r.result === 'not_allowed', r.result);
  const owner = (...a) => { try { return admin(['share', ...a]); } catch (e) { return 'NO ' + e.stderr; } };
  const never = ['https://accounts.google.com', 'https://www.icicibank.com', 'https://www.axis.bank', 'https://www.paypal.com', 'https://github.com', 'https://www.incometax.gov.in', 'https://mail.yandex.com', 'https://yandex.com', 'HTTPS://GitHub.com/login'];
  const kept = never.filter(o => owner(o, String(SHARE_PORT)).includes("stays in the vault's own browser"));
  check('Google, banks, government and accounts that reset others can never be shared', kept.length === never.length, `${kept.length} of ${never.length} refused`);
  const odd = [['http://example.com', '9224'], ['https://example.com.', '9224'], ['https://me:pw@example.com', '9224'], ['example.com', 'off'], [plain, '80'], [plain, 'x']].filter(a => /^NO vault: give /.test(owner(...a)));
  check('an address or port that is not one is refused', odd.length === 6, `${odd.length} of 6`);
  const onOff = [owner('https://WWW.linkedin.com/feed?token=not-for-the-log', String(SHARE_PORT)), owner('https://www.linkedin.com/', 'off'), owner('https://www.linkedin.com', 'off')];
  check('an ordinary site can be allowed and stopped, however it is pasted', /^Vault can now hand https:\/\/www\.linkedin\.com, /.test(onOff[0]) && /no longer hands/.test(onOff[1]) && /was not shared/.test(onOff[2])
    && !readFileSync(join(DIR, 'log.jsonl'), 'utf8').includes('not-for-the-log'));
  admin(['share', plain, String(SHARE_PORT)]);
  r = await call('share', { tab: t });
  check('no browser on that port: a plain answer', r.result === 'no_browser', r.result);
  const otherDir = join(DIR, 'other'); mkdirSync(otherDir);
  const other = spawn(findChrome(), [`--user-data-dir=${otherDir}`, `--remote-debugging-port=${SHARE_PORT}`, '--headless', '--use-mock-keychain', '--password-store=basic', '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  try {
    const local = p => fetch(`http://127.0.0.1:${SHARE_PORT}${p}`, { method: p.startsWith('/json/new') ? 'PUT' : 'GET' });
    for (let i = 0; i < 60; i++) { try { await local('/json/version'); break; } catch { await sleep(250); } }
    const seen = async url => {   // what that browser's page says, and its cookies
      const { webSocketDebuggerUrl, id } = await (await local('/json/new?' + encodeURIComponent(url))).json();
      await sleep(1200);
      const ws = new WebSocket(webSocketDebuggerUrl); await new Promise(y => { ws.onopen = y; });
      const ask = (n, method, params = {}) => new Promise(y => { ws.addEventListener('message', m => { const d = JSON.parse(m.data); if (d.id === n) y(d.result); }); ws.send(JSON.stringify({ id: n, method, params })); });
      const text = (await ask(1, 'Runtime.evaluate', { expression: 'document.body.innerText' })).result.value;
      const { cookies } = await ask(2, 'Storage.getCookies'); ws.close(); await local('/json/close/' + id); return { text, cookies };
    };
    const before = await seen(plain + '/home');
    await call('open', { url: `http://localhost:${ports.plain}/start` });   // another site's cookie, in the vault's browser only
    r = await call('share', { tab: t });
    const after = await seen(plain + '/home');
    const s1 = after.cookies.find(c => c.name === 'session');
    check('an allowed site arrives signed in', /Not signed in/.test(before.text) && r.result === 'shared' && /Signed in\./.test(after.text), `before: ${before.text.split('\n').pop()} after: ${after.text.split('\n').pop()}`);
    check('its cookies arrive as they were: value, hidden from pages, expiry', s1?.value === SESSION && s1.httpOnly && s1.expires > Date.now() / 1000 + 80000 && s1.domain === '127.0.0.1', s1 ? `httpOnly ${s1.httpOnly}, host ${s1.domain}` : 'missing');
    check("no other site's cookies go with it", after.cookies.every(c => c.domain === '127.0.0.1'), [...new Set(after.cookies.map(c => c.domain))].join(', '));
    // Cookies of every kind, as Chrome lists them, into the second browser: each arrives as it was.
    const C = (name, domain, more = {}) => ({ name, value: name + '-1', domain, path: '/', secure: true, httpOnly: true, session: false, expires: Date.now() / 1000 + 86400, sourceScheme: 'Secure', sourcePort: 443, ...more });
    const all = [C('wide', '.site.example'), C('one', 'www.site.example'), C('__Host-id', 'www.site.example', { sameSite: 'Strict' }), C('refresh', 'www.site.example', { path: '/api/auth' }), C('loose', '.site.example', { secure: false }),
      C('mine', 'www.site.example', { sameSite: 'None', partitionKey: { topLevelSite: 'https://site.example', hasCrossSiteAncestor: false } }),
      C('embed', 'www.site.example', { sameSite: 'None', partitionKey: { topLevelSite: 'https://other.example', hasCrossSiteAncestor: true } }), C('sibling', 'shop.site.example'), C('stranger', '.other.example'), C('alike', '.notsite.example')];
    const gave = await new Share({ dir: DIR }).give({ send: async () => ({ cookies: all }) }, { origin: 'https://www.site.example', port: SHARE_PORT });
    const got = Object.fromEntries((await seen(plain + '/home')).cookies.filter(c => /example$/.test(c.domain)).map(c => [c.name, c]));
    const same = n => { const a = all.find(c => c.name === n), b = got[n]; return b && ['value', 'domain', 'path', 'secure', 'httpOnly', 'sameSite', 'sourceScheme'].every(k => a[k] === b[k]) && a.partitionKey?.topLevelSite === b.partitionKey?.topLevelSite; };
    const should = ['wide', 'one', '__Host-id', 'refresh', 'loose', 'mine'], wrong = should.filter(n => !same(n));
    check('cookies of every kind arrive as they were, and only the ones this site can use', gave.result === 'shared' && !wrong.length && Object.keys(got).length === should.length, `${gave.result}; wrong: ${wrong.join(', ') || 'none'}; arrived: ${Object.keys(got).join(', ')}`);
    const listed = await call('share');
    admin(['share', plain, 'off']); r = await call('share', { tab: t });
    check('the owner can stop it', listed.sites.length === 1 && r.result === 'not_allowed', r.result);
    admin(['share', plain, String(SHARE_PORT)]);
  } finally { other.kill('SIGTERM'); await sleep(500); }
  {
  // Whatever answers on that port, the gateway stands: junk, silence, a flood, or a plain web page.
  const junk = Buffer.from([0x81, 8, ...Buffer.from('not json')]), nul = Buffer.from([0x81, 4, ...Buffer.from('null')]);
  const bad = { junk: s => s.write(junk), nothing: s => s.write(nul), binary: s => s.write(Buffer.from([0x82, 3, 1, 2, 3])), flood: s => { const more = () => { while (s.writable && s.write(Buffer.alloc(1 << 20, 0))); }; s.on('drain', more); more(); }, gone: s => s.destroy(), page: null, endless: null };
  const outcome = {};
  for (const [kind, act] of Object.entries(bad)) {
    const socks = new Set();
    const srv = http.createServer((q, a) => { if (q.url !== '/json/version') return a.write('hello'); if (kind === 'endless') { const more = () => { while (a.writable && a.write('x'.repeat(1 << 20))); }; a.on('drain', more); return more(); } a.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${SHARE_PORT}/devtools/browser/x` })); });
    srv.on('connection', s => { socks.add(s); s.on('error', () => {}); });
    if (act) srv.on('upgrade', (q, s) => { s.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'); act(s); if (kind === 'binary') setTimeout(() => s.destroy(), 1000); });
    await new Promise(y => srv.listen(SHARE_PORT, '127.0.0.1', y));
    outcome[kind] = (await call('share', { tab: t })).result;
    for (const s of socks) s.destroy(); await new Promise(y => srv.close(y));
  }
  const alive = await call('status');
  check('a bad answer from the other side is a plain "no", and the gateway stands', alive.version && outcome.endless === 'no_browser' && ['junk', 'nothing', 'binary', 'flood', 'gone', 'page'].every(k => outcome[k] === 'not_confirmed'), JSON.stringify(outcome));
  }

  }
  // 9. Lock: after "lock", sign-in is refused, and so is sharing. (From here on, every part.)
  t = (await call('open', { url: plain + '/home' })).tab;
  await call('lock');
  r = await call('share', { tab: t });
  check('lock stops sharing', r.result === 'locked', r.result);
  t = (await call('open', { url: `http://127.0.0.1:${ports.spa}/` })).tab;
  r = await call('login', { tab: t });
  check('lock stops sign-ins', r.result === 'locked', r.result);

  // 10. The password is nowhere it shouldn't be: replies, the log, the gateway's output, or Chrome's own saved passwords.
  const logText = readFileSync(join(DIR, 'log.jsonl'), 'utf8');
  const secrets = ENCODED;
  const sessionHits = [['replies', replies.join('\n')], ['log', logText], ['gateway output', gwOut]].filter(([, s]) => s.includes(SESSION)).map(([n]) => n);
  check('the sign-in cookie never in replies, log or output', sessionHits.length === 0, `found in: ${sessionHits.join(', ') || 'none'}`);
  const hits = [['replies', replies.join('\n')], ['log', logText], ['gateway output', gwOut]].filter(([, s]) => secrets.some(x => x && s.includes(x))).map(([n]) => n);
  // Authenticator codes and keys: the codes the sites received, and both keys, appear in no reply, log or output.
  const codeSecrets = [...new Set(posts.filter(p => p.otp && p.path === '/otp').map(p => p.otp))].concat([TOTP_KEY, WRONG_KEY]);
  let logTextB = ''; try { logTextB = readFileSync(join(DIR_B, 'log.jsonl'), 'utf8'); } catch {}
  const codeHits = [['replies', replies.join('\n')], ['log', logText], ['gateway output', gwOut], ['key Mac log', logTextB], ['key Mac output', gwBOut]].filter(([, s]) => codeSecrets.some(x => x && s.includes(x))).map(([n]) => n);
  const codePosts = posts.filter(p => p.otp && p.path === '/otp').length;   // totp, choose, digits, wrong key
  check('authenticator codes and keys never in replies, log or output', codePosts >= ({ 1: 0, 3: 1, 4: 0, 5: 0 }[PART] ?? 4) && codeHits.length === 0, `${codePosts} codes sent, ${codeSecrets.length - 2} different; found in: ${codeHits.join(', ') || 'none'}`);
  // Switched off is what the vault sets; empty is what follows. A store that is there and can't be read is a failure, not "empty".
  const loginData = join(DIR, 'profile/Default/Login Data'); let saved = 'no file yet', prefs = {};
  if (existsSync(loginData)) { try { saved = Number(execFileSync('sqlite3', ['file:' + loginData + '?immutable=1', 'select count(*) from logins;']).toString().trim()); } catch (e) { saved = 'could not be read'; } }
  try { prefs = JSON.parse(readFileSync(join(DIR, 'profile/Default/Preferences'), 'utf8')); } catch {}
  check("Chrome's own password store is switched off and stays empty", (saved === 0 || saved === 'no file yet') && prefs.credentials_enable_service === false && prefs.profile?.password_manager_enabled === false, `saved logins: ${saved}; offers to save: ${prefs.credentials_enable_service}; password manager: ${prefs.profile?.password_manager_enabled}`);
  const legitPosts = posts.filter(p => p.carriedPassword && p.host.startsWith('127.0.0.1')).length;
  check('control: the real sites did receive the password', legitPosts >= (PART ? 1 : 2), legitPosts + ' posts carried it');
  check('password never in replies, log or output', hits.length === 0, `found in: ${hits.join(', ') || 'none'}`);

  // Optional: watch a real Cloudflare bot check (observe only; we never try to beat one).
  if (process.argv.includes('--bot-check')) {
    const b = (await call('open', { url: 'https://www.scrapingcourse.com/cloudflare-challenge' })).tab;
    await sleep(15000);
    const s = await call('see', { tab: b });
    console.log('BOT CHECK PAGE after 15 s:\n' + (s.page || s.error || '').split('\n').slice(0, 12).join('\n'));
  }
} finally {
  gw.kill('SIGTERM'); if (gwB) gwB.kill('SIGTERM'); await sleep(1500); stopSite();
  rmSync(DIR, { recursive: true, force: true }); rmSync(SOCK, { force: true }); rmSync(DIR_B, { recursive: true, force: true }); rmSync(SOCK_B, { force: true });
}
const failed = results.filter(r => !r.pass).length;
console.log(`\n${results.length - failed} of ${results.length} checks passed`);
process.exit(failed ? 1 : 0);
