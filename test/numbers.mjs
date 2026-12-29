// vault fill: the vault types a saved document's number into a form, and the agent never gets it. And vault choose, for
// dropdowns. Run end to end against fake forms on this Mac (test/forms.mjs), with a gateway of its own.
// Exits non-zero if any check fails.
//   TEST_DIR=<empty scratch folder> node test/numbers.mjs
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { randomBytes, randomInt } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startForms, COUNTER } from './forms.mjs';
import { fillNumber, emptyNumbers } from '../gateway/fill.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = process.env.TEST_DIR; if (!DIR) { console.error('set TEST_DIR'); process.exit(2); }
const SOCK = join(homedir(), `.avtn-${process.pid}.sock`);
const results = [], replies = [];
const check = (name, pass, detail = '') => { results.push({ name, pass }); console.log((pass ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise(done => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => done(p)); }); });
const digits = n => Array.from({ length: n }, () => randomInt(10)).join(''), letters = n => Array.from({ length: n }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ'[randomInt(24)]).join('');

// Made-up numbers of the real shapes, new on every run. The Aadhaar starts with 0, which no real one does.
const PAN = letters(5) + digits(4) + letters(1), AADHAAR = '0' + digits(11), AADHAAR_SAVED = AADHAAR.replace(/(.{4})(.{4})(.{4})/, '$1 $2 $3');
const LICENCE = 'ZZ00 ' + digits(11), GSTIN = '00' + letters(5) + digits(4) + letters(1) + '1Z5', ECHOED = 'ZX' + digits(8);
const INSURED = 'IN' + digits(10), INSURED2 = 'IN' + digits(10);   // a number kept through a new scan, and the one that replaces it
const bare = s => s.replace(/[^A-Za-z0-9]/g, '');
const RATION = 'RC ' + digits(9);   // a number "the owner gave the agent", which the agent saves
const TYPED = { passport: 'Z' + digits(7), voter: 'ZVT' + digits(7), trade: 'TL/' + digits(6), slip: 'SLIP' + digits(6), again: 'ZVT' + digits(8) };   // what "the owner" types at the prompt
const SECRETS = [PAN, AADHAAR, AADHAAR_SAVED, LICENCE, bare(LICENCE), GSTIN, RATION, bare(RATION), INSURED, INSURED2, ...Object.values(TYPED)].flatMap(s => [s, s.toLowerCase(), encodeURIComponent(s)]);

const PROPOSE_MS = 9000, WORD_MS = 20000;   // how long the owner's window for what an agent proposes may stay up in this run (two minutes on a real vault), and how long its start line is good (ten minutes)
// Two sites: one the owner allows, and another one.
let B = { origin: '' }; const A = await startForms(() => B.origin); B = await startForms();
const anywhere = s => [...A.asked, ...B.asked].some(u => u.includes(s) || decodeURIComponent(u).includes(s));

mkdirSync(DIR, { recursive: true, mode: 0o700 });
const env = { ...process.env, VAULT_DIR: DIR, VAULT_SOCK: SOCK, VAULT_ALLOW_HTTP_LOCAL: '1', VAULT_CALLER: 'test' /* a document's number keeps its own count of 30 an hour: the check at the end reaches the real one */, VAULT_PROPOSE_MS: String(PROPOSE_MS), VAULT_WORD_MS: String(WORD_MS), VAULT_CODES_PORT: String(await freePort()), VAULT_CHROME_PORT: String(await freePort()) };
const gw = spawn('node', [join(ROOT, 'gateway/server.mjs')], { env });
let gwOut = ''; gw.stdout.on('data', d => gwOut += d); gw.stderr.on('data', d => gwOut += d);
for (let i = 0; i < 360 && !gwOut.includes('gateway ready') && gw.exitCode === null; i++) await sleep(250);
const FILES = DIR.replace(/\/?$/, '') + '-files';
const done = async code => { gw.kill('SIGTERM'); await sleep(1500); A.close(); B.close(); rmSync(DIR, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 }); rmSync(FILES, { recursive: true, force: true }); rmSync(SOCK, { force: true }); process.exit(code); };   // (retries: the vault's own browser may still be closing on a busy Mac)
if (!gwOut.includes('gateway ready')) { console.error('gateway did not start:\n' + gwOut); await done(1); }

function call(cmd, args = {}, keep = true) {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(SOCK, () => c.write(JSON.stringify({ cmd, caller: 'test', ...args }) + '\n'));
    let out = ''; c.on('data', d => out += d); c.on('end', () => { if (keep) replies.push(out); try { resolve(JSON.parse(out)); } catch (e) { reject(e); } }); c.on('error', reject);
  });
}
const admin = (args, input) => { try { return execFileSync('node', [join(ROOT, 'cli/vault-admin.mjs'), ...args], { env, input: input ?? '', maxBuffer: 64 << 20, stdio: ['pipe', 'pipe', 'pipe'] }).toString(); } catch (e) { return 'ERR ' + String(e.stderr || e.message); } };
const refOf = (view, re) => { const m = re.exec(view.page || ''); return m ? Number(m[1]) : null; };
// Opens a page of a site in the tab, and gives the ref of each box asked for (by a pattern on its line in vault see).
const at = async (t, url, ...boxes) => { await call('goto', { tab: t, url }); const view = await call('see', { tab: t }); return [view, ...boxes.map(re => refOf(view, re))]; };
const box = name => new RegExp(`\\[(\\d+)\\] (?:textbox|spinbutton|searchbox|combobox) "${name}`);
const held = async (site, key) => { await sleep(300); return site.saw.get(key); };   // what that box of that page holds now
const fill = (t, ref, doc, more = {}) => call('fill', { tab: t, ref, doc, ...more });

try {
  // The owner's documents. One number comes in the old way (with the files), the rest the new way (vault docs number).
  mkdirSync(FILES, { recursive: true, mode: 0o700 }); writeFileSync(join(FILES, 'scan.pdf'), Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(2000)]));
  const scan = execFileSync('node', [join(ROOT, 'cli/docs-files.mjs'), 'read', join(FILES, 'scan.pdf')], { env, maxBuffer: 64 << 20 });
  const addDoc = (name, whose, number = '') => admin(['docs', 'add', name, whose, '2031-01-01'], Buffer.concat([Buffer.from(number + '\n'), scan]));
  addDoc('PAN card', 'me', PAN); for (const n of ['Aadhaar', 'Driving licence', 'Passport', 'Echo card']) addDoc(n, 'me'); addDoc('GST certificate', 'Acme');

  // 1. The owner saves a number for a document that is already there, and changes one.
  const before = admin(['docs', 'unnumbered']).trim().split('\n').sort().join('|');
  const saved = admin(['docs', 'number', 'Aadhaar', 'me'], '0000 0000 0000'), changed = admin(['docs', 'number', 'aadhaar', '-'], AADHAAR_SAVED + '\n');
  admin(['docs', 'number', 'Driving licence', 'me'], LICENCE); admin(['docs', 'number', 'GST certificate', 'Acme'], GSTIN); admin(['docs', 'number', 'Echo card', 'me'], ECHOED);
  const opened = JSON.parse(admin(['docs', 'open', 'Aadhaar', 'me'])), kept = JSON.parse(admin(['docs', 'open', 'PAN card', 'me']));
  const bad = [admin(['docs', 'number', 'Passport', 'me'], 'rm -rf $(x)'), admin(['docs', 'number', 'Passport', 'me'], ' . - '), admin(['docs', 'number', 'Passport', 'me'], ''), admin(['docs', 'number', 'No such paper', 'me'], '123')];
  const list = (await call('docs')).documents, left = admin(['docs', 'unnumbered']).trim();
  check('the owner saves a number for a document that is already there, and changes it; its files stay', /^Saved the number on Aadhaar/.test(saved) && /^Changed the number on Aadhaar/.test(changed) && opened.number === AADHAAR_SAVED && opened.files.length === 1 && kept.number === PAN
    && before === 'Aadhaar\tme|Driving licence\tme|Echo card\tme|GST certificate\tAcme|Passport\tme' && left === 'Passport\tme' && list.find(d => d.name === 'Aadhaar').number_saved === true && list.find(d => d.name === 'Passport').number_saved === false, `${saved.slice(0, 30)} | ${changed.slice(0, 32)} | left: ${left}`);
  check('a number with anything but letters, digits, spaces, dots, dashes or slashes is not saved, nor an empty one', bad.every(x => /^ERR/.test(x)) && left === 'Passport\tme', bad.map(x => x.slice(0, 24)).join(' | '));

  // 2. Nothing is typed until the owner allows the document on the site; the agent gets the owner's command, ready to paste.
  let t = (await call('open', { url: A.origin + '/tax' })).tab, [view, pan, aad] = await at(t, A.origin + '/tax', box('PAN'), box('Aadhaar Number'));
  let r = await fill(t, pan, 'PAN card');
  const both = await fill(t, pan, 'Passport');
  check('before the owner allows it, nothing is typed, and the agent is given the owner\'s command', r.result === 'not_allowed' && r.start === `vault docs allow ${A.origin} "PAN card" --owner-asked` && r.say_first === `Your Mac is about to ask for your fingerprint, and then Vault will show a window that names "PAN card" and ${A.origin}: press Allow there to let it be used on that site.` && r.reply.includes(`run this in your own Terminal: vault docs allow ${A.origin} "PAN card"  Then tell me`) && /^Nothing was typed/.test(r.reply) && pan !== null && !A.saw.size, JSON.stringify(r).slice(0, 160));
  check('a document with no number and no site gets both commands in one line', both.result === 'not_allowed' && both.reply.includes(`vault docs number "Passport" && vault docs allow ${A.origin} "Passport"  Then`), both.reply);

  // 3. An agent can't allow a site at the agents' door, and can't change a number that is there.
  await call('docs', { action: 'allow', site: A.origin, names: 'PAN card' }); const change = await call('docs', { action: 'number', name: 'PAN card', whose: 'me', number: '12345' });
  const after = (await call('docs')).documents;
  check('an agent cannot allow a site for itself, or change a number that is saved', (await fill(t, pan, 'PAN card')).result === 'not_allowed' && !after.some(d => d.use_on) && change.exists === true && /Only the owner can change it/.test(change.error) && JSON.parse(admin(['docs', 'open', 'PAN card', 'me'])).number === PAN, change.error);

  // 4. The owner allows documents on site A only. One allow is for the scan and the number, and it says so.
  const allowed = admin(['docs', 'allow', A.origin, '-', 'PAN card', 'Aadhaar', 'Driving licence', 'Passport', 'Echo card']); admin(['docs', 'allow', A.origin, 'Acme', 'GST certificate']);
  const named = admin(['docs', 'allow', 'http://kyc.localhost:4321/start', 'me', 'Echo card']); admin(['docs', 'allow', 'http://kyc.localhost:4321', '-', 'off']);
  const plainHttp = admin(['docs', 'allow', 'http://example.com', '-', 'Echo card']);   // a site vault fill would never type on
  check('one rule for what a site address is: the allow takes the addresses vault fill does (a name of this Mac, in tests) and no others (a plain http site)', /Agents can now upload "Echo card" on http:\/\/kyc\.localhost:4321,/.test(named) && /give the site as https/.test(plainHttp) && !(await call('docs')).documents.some(d => (d.use_on || []).includes('http://example.com')), named.slice(0, 80) + ' | ' + plainHttp.slice(0, 60));
  check('the owner\'s allow says it covers the upload and the number, and which documents have no number yet', /Agents can now upload "PAN card".* on .*, and have Vault type their numbers into a form there\. They never get the file or the number from Vault/.test(allowed) && /No number is saved yet for "Passport"\. Save it with: vault docs number/.test(allowed), allowed.slice(0, 90));

  // 5. The income tax form: a PAN box of 10 that puts letters in capitals, an Aadhaar box of 12. Saved with spaces, typed without.
  r = await fill(t, pan, 'pan CARD'); const r2 = await fill(t, aad, 'Aadhaar');
  view = await call('see', { tab: t });
  const sawPan = await held(A, '/tax pan'), sawAad = await held(A, '/tax aadhaar');
  check('the number goes into the box, and the site has it', r.result === 'filled' && r.document === 'PAN card' && r.origin === A.origin && sawPan === PAN && r2.result === 'filled' && sawAad === AADHAAR, `${r.result} ${r2.result} ${sawPan === PAN} ${sawAad === AADHAAR}`);
  check('vault see shows the box as filled by the vault, never what is in it', new RegExp(`\\[${pan}\\] textbox "PAN" \\(filled by the vault\\)`).test(view.page) && new RegExp(`\\[${aad}\\] [^\\n]*\\(filled by the vault\\)`).test(view.page) && !SECRETS.some(s => view.page.includes(s)));

  // 5b. What the vault typed is shown nowhere in the view, whatever the page's markup does with the box. A box the page
  // calls a button is a box all the same; a heading and a link with a box inside them, and a button named after that
  // box, take their name from what the box holds, and each such name is left out. A date box's parts stay listed: they are the
  // page's own. (Found 29 Dec: each of these listed the number as words of the page.)
  const ot = (await call('open', { url: A.origin + '/odd' })).tab, oddFirst = await call('see', { tab: ot }), oddRef = name => refOf(oddFirst, new RegExp(`\\[(\\d+)\\] (?:textbox|button) "${name}"`));
  // One number only goes in here (the hour's allowance of 30 is shared with every check of this file): into the plain
  // box. The box the page calls a button gets words typed by the agent, which are hidden the same way.
  const oddPan = oddRef('PAN number'), TYPED_HERE = 'typed-by-the-agent-48151623', typedIn = await call('type', { tab: ot, ref: oddPan, text: TYPED_HERE }), oddFill = await fill(ot, refOf(oddFirst, /\[(\d+)\] textbox "Plain box"/), 'Aadhaar');
  const oddSaw = await held(A, '/odd aadhaar'), oddView = await call('see', { tab: ot }), oddPage = oddView.page || '', leftOut = (oddPage.match(/\(its name repeats what the vault typed, so it is not shown\)/g) || []).length; await call('close', { tab: ot });
  check('a box inside a link inside a heading, with a button named after it: the number goes in, and vault see shows it nowhere; the three names made from it are left out',
    oddFill.result === 'filled' && oddSaw === AADHAAR && !SECRETS.some(s => oddPage.includes(s)) && leftOut === 3 && /\[\d+\] heading \(its name repeats/.test(oddPage) && /\[\d+\] link \(its name repeats/.test(oddPage) && /\[\d+\] button \(its name repeats/.test(oddPage) && /textbox "Plain box" \(filled by the vault\)/.test(oddPage),
    `${oddFill.result}; the site has it: ${oddSaw === AADHAAR}; names left out: ${leftOut}${SECRETS.some(s => oddPage.includes(s)) ? '; THE NUMBER IN PLAIN: ' + oddPage.split('\n').filter(l => SECRETS.some(s => l.includes(s))).map(l => l.replace(/\d{6,}/g, '<...>')).join(' | ') : ''}`);
  check('a box the page calls a button is a box all the same: what is typed in it is not listed, and the view says it has text', typedIn.ok === true && await held(A, '/odd pan') === TYPED_HERE && !oddPage.includes(TYPED_HERE) && new RegExp(`\\[${oddPan}\\] button "PAN number" \\(has text\\)`).test(oddPage), oddPage.split('\n').filter(l => l.includes('[' + oddPan + ']') || l.includes(TYPED_HERE)).join(' | '));
  check('a date box is listed as before: its day, month and year, each with a ref', /\[\d+\] spinbutton "Day/.test(oddFirst.page) && /\[\d+\] spinbutton "Month/.test(oddPage) && /\[\d+\] spinbutton "Year/.test(oddPage), oddPage.split('\n').filter(l => /spinbutton|date/i.test(l)).join(' | '));

  // 6. An agent can't type over a box the vault filled, and can have it emptied if it pointed at the wrong one.
  const over = await call('type', { tab: t, ref: pan, text: 'x' }), still = await held(A, '/tax pan');
  const emptied = await fill(t, pan, undefined, { clear: 'yes' }), gone = await held(A, '/tax pan'), again = await call('type', { tab: t, ref: pan, text: 'mine' }), notMine = await fill(t, pan, undefined, { clear: 'yes' });
  check('a box the vault filled can\'t be typed over; clear=yes empties it, and only a box the vault filled', /can't be typed over/.test(over.error || '') && still === PAN && emptied.result === 'cleared' && gone === '' && again.ok === true && notMine.result === 'not_a_box' && await held(A, '/tax pan') === 'MINE', `${over.error?.slice(0, 30)} ${emptied.result} ${notMine.result}`);
  // The form is sent by the page's own script: the site receives both numbers.
  await fill(t, pan, 'PAN card'); await call('click', { tab: t, ref: refOf(view, /\[(\d+)\] button "View Link Aadhaar Status"/) }); await sleep(600);
  const got = A.posts.find(p => p.path === '/tax');
  check('a form the page\'s own script sends carries the numbers to the site', got?.fields.pan === PAN && got?.fields.aadhaar === AADHAAR, JSON.stringify(Object.keys(got?.fields || {})));

  // 7. The kinds of box real forms use: one with only a grey hint, a password box, a number box, one that adds spaces.
  let [, hint] = await at(t, A.origin + '/udyam', /\[(\d+)\] textbox "XXXXXXXXXXXX"/); r = await fill(t, hint, 'Aadhaar');
  const udyam = r.result === 'filled' && await held(A, '/udyam aadhaar') === AADHAAR;
  let [kv, pw, num] = await at(t, A.origin + '/kisan', box('Aadhaar Number'), box('Bank account')); const typedPw = await call('type', { tab: t, ref: pw, text: '123' });
  r = await fill(t, pw, 'Aadhaar'); const r3 = await fill(t, num, 'Aadhaar'); view = await call('see', { tab: t });
  await call('click', { tab: t, ref: refOf(view, /\[(\d+)\] button "Show"/) }); const shown = await call('see', { tab: t });
  check('a box with only a grey hint, a password box and a number box all take it; an agent still can\'t type into a password box', udyam && /password boxes are filled by the vault only/.test(typedPw.error || '') && r.result === 'filled' && await held(A, '/kisan aadhaar') === AADHAAR && r3.result === 'filled' && await held(A, '/kisan account') === AADHAAR && num !== null, `${udyam} ${r.result} ${r3.result} number box ref ${num}`);
  check('a number box and a password box pressed to "show" still show nothing of the number', /spinbutton "Bank account" \(filled by the vault\)/.test(view.page) && new RegExp(`\\[${pw}\\] [^\\n]*\\(filled by the vault\\)`).test(shown.page) && ![kv, view, shown].some(v => SECRETS.some(s => v.page.includes(s))));
  let [, spaced, short, cut, digitsOnly, fixed, mail] = await at(t, A.origin + '/boxes', box('Spaced'), box('Short'), box('Cut'), box('Digits only'), box('Fixed'), box('Email'));
  r = await fill(t, spaced, 'Aadhaar'); const asSaved = await fill(t, spaced, 'Aadhaar', { as: 'saved' });
  check('a box that adds spaces of its own keeps the number, typed bare or as saved', r.result === 'filled' && asSaved.result === 'filled' && await held(A, '/boxes spaced') === AADHAAR_SAVED, `${r.result} ${asSaved.result}`);

  // 8. A box that would cut the number gets nothing. A box that did not keep it is emptied again.
  r = await fill(t, short, 'PAN card'); const tooShort = r, noFit = r.result === 'not_taken' && !A.saw.has('/boxes short');
  await at(t, A.origin + '/tax'); [, pan, aad] = await at(t, A.origin + '/tax', box('PAN'), box('Aadhaar Number'));
  const tooLong = await fill(t, aad, 'Aadhaar', { as: 'saved' }), nothing = await held(A, '/tax aadhaar');
  check('a box that would cut the number gets nothing', noFit && tooLong.result === 'not_taken' && nothing === AADHAAR /* from before: this page load typed nothing */ && !(await call('see', { tab: t })).page.includes('(has text)'), `${r.result} ${tooLong.result}`);
  [, spaced, short, cut, digitsOnly, fixed, mail] = await at(t, A.origin + '/boxes', box('Spaced'), box('Short'), box('Cut'), box('Digits only'), box('Fixed'), box('Email'));
  // (An agent's own words in two boxes first: one that holds the very number, and the box the vault is about to try.)
  await call('type', { tab: t, ref: mail, text: 'ref ' + PAN }, false); await call('type', { tab: t, ref: digitsOnly, text: '42' });
  r = await fill(t, cut, 'PAN card'); const r4 = await fill(t, digitsOnly, 'PAN card');
  check('a number that does not fit and one that is not kept get the same answer, which says nothing of its length or kind', [tooShort, tooLong, r, r4].every(x => x.result === 'not_taken' && x.why === r.why) && !/short|long|fewer|more than|digit|letter|character|\d/i.test(r.why), r.why);
  check('a number that could not be filled empties no box the vault did not fill: the box it tried gets back what it held, and another box that holds the number is left alone', await held(A, '/boxes mail') === 'ref ' + PAN && await held(A, '/boxes digits') === '42', `mail kept: ${await held(A, '/boxes mail') === 'ref ' + PAN}, digits: "${await held(A, '/boxes digits')}"`);
  await call('goto', { tab: t, url: A.origin + '/boxes' }); [, spaced, short, cut, digitsOnly, fixed, mail] = await at(t, A.origin + '/boxes', box('Spaced'), box('Short'), box('Cut'), box('Digits only'), box('Fixed'), box('Email'));
  r = await fill(t, cut, 'PAN card'); const r4b = await fill(t, digitsOnly, 'PAN card');
  check('a box that did not keep the number is emptied again', r.result === 'not_taken' && await held(A, '/boxes cut') === '' && r4b.result === 'not_taken' && await held(A, '/boxes digits') === '' && !(await call('see', { tab: t })).page.includes('(filled by the vault)'), `${r.result} ${r4b.result} "${A.saw.get('/boxes cut')}" "${A.saw.get('/boxes digits')}"`);
  const kinds = [await fill(t, fixed, 'PAN card'), await fill(t, mail, 'PAN card')];

  // 9. A page that moves the cursor away, or carries what is typed into another box: nothing of the number stays anywhere.
  let [, id, hop, copied] = await at(t, A.origin + '/jump', box('ID number'), box('Carried'), box('Copied'));
  r = await fill(t, id, 'PAN card'); const r5 = await fill(t, hop, 'PAN card'), r6 = await fill(t, copied, 'PAN card'); await sleep(300);
  const stays = [...A.saw].filter(([k, v]) => k.startsWith('/jump ') && v), memo = /textbox "Memo"[^\n]*/.exec((await call('see', { tab: t })).page)?.[0];
  check('a page that moves the cursor or carries the number off, into a box or into free text: nothing of it stays anywhere', r.result === 'not_taken' && r5.result === 'not_taken' && r6.result === 'not_taken' && stays.length === 0 && memo === 'textbox "Memo"', `${r.result} ${r5.result} left in: ${stays.map(([k]) => k).join() || 'no box'}`);

  // A box inside a web component, which already holds something and does not keep the number: it gets back what it
  // held, like any other box (what it held is noted with the box itself: it is not among the page's own boxes).
  const [, member] = await at(t, A.origin + '/part', box('Member name')), inPart = member === null ? {} : await fill(t, member, 'PAN card');
  check('a box inside a web component that did not keep the number gets back what it held, and is not emptied', inPart.result === 'not_taken' && await held(A, '/part member') === 'Asha Rao', `${inPart.result || 'no such box in vault see'}: "${A.saw.get('/part member')}"`);
  // A page that tries to move the cursor to another box the moment typing starts ("beforeinput"). The way the vault
  // types gives a page no such moment (Chrome 159: that event is not sent for it), so the number goes into the box asked
  // for and the other box never changes. No fix stands behind this check: it is here to say so if a browser changes that.
  const [, slides] = await at(t, A.origin + '/jump', box('Slides')), slid = await fill(t, slides, 'PAN card'); await sleep(300);
  check('a page that tries to move the cursor to another box as typing starts gets no such moment: the box asked for is filled, and the other box never changes', slid.result === 'filled' && await held(A, '/jump sl') === PAN && !A.saw.has('/jump board'), `${slid.result}; the other box changed: ${A.saw.has('/jump board')}`);
  await fill(t, slides, undefined, { clear: 'yes' });

  // 10. The wrong places: every part of that page is tried, and none takes it.
  [view] = await at(t, A.origin + '/wrong'); const tries = [];
  for (const m of view.page.matchAll(/^\[(\d+)\] (\w+)(?: "([^"]*)")?/gm)) tries.push({ what: `${m[2]} ${m[3] || ''}`, r: await fill(t, Number(m[1]), 'PAN card') });
  const why = what => tries.find(x => x.what === what)?.r.why || '';
  check('a search box, a form sent by address, free text, a form for another site, a link: none gets the number', tries.length >= 8 && tries.every(x => x.r.result === 'not_a_box') && kinds.every(x => x.result === 'not_a_box') && ![...A.saw.keys()].some(k => k.startsWith('/wrong ')) && !B.posts.length
    && /sends its fields in the page address/.test(why('textbox Find')) && /search box/.test(why('searchbox Site search')) && /search box/.test(why('textbox Look up')) && /search box/.test(why('combobox Suggest')) && /text area/.test(why('textbox Message')) && /page address/.test(why('textbox By button')) && /another site/.test(why('textbox Elsewhere')), tries.map(x => `${x.what.trim()}: ${x.r.result}`).join(', '));

  // 11. A frame never gets it: not another site's, and not the allowed site's own. Nor does another site directly.
  const tf = (await call('open', { url: A.origin + '/framed' })).tab; await sleep(600); const inFrames = [];   // a new tab: its parts are numbered from 1
  for (let ref = 1; ref <= 200; ref++) inFrames.push(await fill(tf, ref, 'Aadhaar'));
  await call('close', { tab: tf });
  const tb = (await call('open', { url: B.origin + '/udyam' })).tab, direct = await fill(tb, refOf(await call('see', { tab: tb }), /\[(\d+)\] textbox "XXXXXXXXXXXX"/), 'Aadhaar');
  check('a box in a frame gets nothing, whoever the frame belongs to; another site gets nothing', inFrames.filter(x => /frame inside the page/.test(x.why || '')).length >= 6 && !inFrames.some(x => x.result === 'filled') && direct.result === 'not_allowed' && !B.saw.size && !B.posts.length, `refused as a frame: ${inFrames.filter(x => /frame inside/.test(x.why || '')).length}, direct: ${direct.result}`);
  await call('close', { tab: tb });

  // 12. A window another page opened, an unknown name, a name two documents share, a document with no number.
  [view] = await at(t, A.origin + '/opens');
  const w = (await call('click', { tab: t, ref: refOf(view, /\[(\d+)\] link "Open the form"/) })).opened_tabs?.[0]; await sleep(500);
  const inWindow = w ? await fill(w, refOf(await call('see', { tab: w }), /\[(\d+)\] textbox "XXXXXXXXXXXX"/), 'Aadhaar') : {}; if (w) await call('close', { tab: w });
  addDoc('PAN card', 'Acme'); [, hint] = await at(t, A.origin + '/udyam', /\[(\d+)\] textbox "XXXXXXXXXXXX"/);
  const unknown = await fill(t, hint, 'Voter card'), which = await fill(t, hint, 'PAN card'), mine = await fill(t, hint, 'PAN card', { for: 'me' }), noNumber = await fill(t, hint, 'Passport'), gst = await fill(t, hint, 'GST certificate', { for: 'acme' });
  check('a window another page opened, an unknown name and a name two documents share are refused; for= picks one', inWindow.result === 'own_tab_first' && unknown.result === 'no_document' && which.result === 'which_document' && mine.result === 'filled' && gst.result === 'not_taken', `${inWindow.result} ${unknown.result} ${which.result} ${mine.result} ${gst.result}`);
  check('a document saved without its number: nothing typed, and the owner\'s command to save it', noNumber.result === 'no_number' && noNumber.reply.includes('run this in your own Terminal: vault docs number "Passport"  Then tell me') && !/docs allow/.test(noNumber.reply), noNumber.reply);
  // The line the owner pastes: whatever a document's name holds reaches their shell as that one name and nothing else.
  const ODD = `Bob's "ID" $(touch ran) \`id\`; x && y`; addDoc(ODD, 'me');
  const odd = await fill(t, hint, ODD), line = /in your own Terminal: (.*)  Then tell me/.exec(odd.reply || '')?.[1] || 'true';
  const ran = execFileSync('sh', ['-c', `vault() { printf '%s\\n' "$#" "$@"; }; ${line}`], { cwd: FILES }).toString().split('\n');
  check('an odd document name in the owner\'s command cannot run anything in their shell', odd.result === 'not_allowed' && ran.slice(0, 4).join('|') === `3|docs|number|${ODD}` && ran.slice(4, 9).join('|') === `4|docs|allow|${A.origin}|${ODD}` && !existsSync(join(FILES, 'ran')), line);

  // 12b. A number the owner gave the agent: the agent saves it for a document that has none (no fingerprint), through
  // the command itself, on standard input. It can't change it afterwards, and the owner is told it was not typed by them.
  addDoc('Ration card', 'me');
  const cli = (args, input = '') => { try { return execFileSync('node', [join(ROOT, 'cli/vault.mjs'), ...args], { env: { ...env, VAULT_APP: '' }, input, stdio: ['pipe', 'pipe', 'pipe'] }).toString(); } catch (e) { return 'ERR ' + String(e.stderr || e.message); } };
  const asArg = cli(['docs', 'number', 'Ration card', RATION]), odd1 = cli(['docs', 'number', 'Ration card', '--stdin'], '$(id)'), put = cli(['docs', 'number', 'Ration card', '--stdin'], RATION + '\n'), twice = cli(['docs', 'number', 'ration card', '--stdin'], '999');
  const marked = (await call('docs')).documents.find(d => d.name === 'Ration card'), told = admin(['docs', 'allow', A.origin, 'me', 'Ration card']);
  [, hint] = await at(t, A.origin + '/udyam', /\[(\d+)\] textbox "XXXXXXXXXXXX"/); r = await fill(t, hint, 'Ration card');
  check('an agent saves a number the owner gave it, for a document that has none: on standard input, once', /^ERR/.test(asArg) && /^ERR/.test(odd1) && /^Saved the number on Ration card/.test(put) && /already has a number\. Only the owner can change it/.test(twice)
    && JSON.parse(admin(['docs', 'open', 'Ration card', 'me'])).number === RATION && r.result === 'filled' && await held(A, '/udyam aadhaar') === bare(RATION), `${asArg.slice(0, 30)} | ${put.slice(0, 40)} | ${twice.slice(0, 60)} | ${r.result}`);
  const byOwner = admin(['docs', 'number', 'Ration card', 'me'], RATION);
  check('a number an agent saved is marked as such until the owner types it', marked.number_saved === true && marked.number_saved_by === 'agent' && /The number on "Ration card" was saved by an agent, not typed by you/.test(told) && /^Changed the number/.test(byOwner) && (await call('docs')).documents.find(d => d.name === 'Ration card').number_saved_by === undefined
    && readFileSync(join(DIR, 'log.jsonl'), 'utf8').split('\n').some(l => l.includes('"cmd":"docs number"') && l.includes('"doc":"Ration card"') && l.includes('"result":"ok"')), told.split('\n').pop().slice(0, 80));

  // 13. A form that says nothing about how it is sent, and that the browser itself sends: the number never gets into an address.
  // (First a number that does not fit, in the same form: that form is then sent as it always was, by address, with nothing of the vault's in it.)
  let tiny, oddBox; [view, id, tiny, oddBox] = await at(t, A.origin + '/plain', box('ID number'), box('Tiny'), box('Odd')); const refusedFirst = await fill(t, tiny, 'PAN card', { for: 'me' }), refusedNext = await fill(t, oddBox, 'PAN card', { for: 'me' });
  await call('type', { tab: t, ref: id, text: 'hello' }); await call('click', { tab: t, ref: refOf(view, /\[(\d+)\] button "Send"/) }); await sleep(700);
  check('a number that was refused, before or after it was typed, leaves the form to be sent as it was before', refusedFirst.result === 'not_taken' && refusedNext.result === 'not_taken' && A.asked.some(u => u.startsWith('/plain?') && u.includes('id=hello')) && !A.posts.some(p => p.path === '/plain'), `${refusedFirst.result}; asked: ${A.asked.filter(u => u.startsWith('/plain?')).join(' ')}`);
  [view, id] = await at(t, A.origin + '/plain', box('ID number')); r = await fill(t, id, 'PAN card', { for: 'me' });
  await call('click', { tab: t, ref: refOf(view, /\[(\d+)\] button "Send"/) }); await sleep(700);
  check('a form the browser would send by address is sent in the body instead: no address ever carries a number', r.result === 'filled' && A.posts.some(p => p.path === '/plain' && p.fields.id === PAN) && !SECRETS.some(anywhere) && !(await call('tabs')).tabs.some(x => SECRETS.some(s => x.url.includes(s))), `${r.result}; sent as a POST: ${A.posts.some(p => p.path === '/plain')}`);

  // 14. A dropdown: vault see lists its choices, vault choose picks one, and the page moves on as it would for a person.
  [view] = await at(t, A.origin + '/licence'); const state = refOf(view, /\[(\d+)\] combobox "Select State Name" \(dropdown, now "-- Select State Name --": vault choose picks one of: [^\n]*Karnataka \| Kerala/);
  const lang = refOf(view, /\[(\d+)\] combobox "Language"/), wrongOne = await call('choose', { tab: t, ref: state, option: 'Atlantis' }), notOne = await call('choose', { tab: t, ref: lang, option: 'English' });
  // Two choices that begin with the same 60 characters, which is all vault see shows of each: the whole label picks one.
  const office = refOf(view, /\[(\d+)\] combobox "Office"/), LONG = 'Regional Transport Office for the Bengaluru Central division of Karnataka: ';
  const south = await call('choose', { tab: t, ref: office, option: LONG + 'South wing' }), picked = await held(A, '/licence office'), unsure = await call('choose', { tab: t, ref: office, option: LONG.slice(0, 60) });
  check('vault choose goes by the whole label: of two that begin the same it picks the one asked for, and says so when it can\'t tell', picked === 'S' && south.chosen === LONG + 'South wing' && /more than one choice begins with those words\. Give one of them whole: .*North wing \| .*South wing/.test(unsure.error || '') && await held(A, '/licence office') === 'S', `picked "${picked}"; ${(unsure.error || JSON.stringify(unsure)).slice(0, 60)}`);
  // Choices that begin with the same 60 characters are listed whole, so they never look alike: also a label of exactly 60
  // and a longer one that begins with it. Every other label is cut at 60, and none carries a control or unseen character
  // of the page's into Vault's answer.
  const counter = refOf(view, /\[(\d+)\] combobox "Counter"/), counterLine = (view.page.split('\n').find(l => l.includes('combobox "Counter"')) || ''), officeLine = (view.page.split('\n').find(l => l.includes('combobox "Office"')) || '');
  const shortOne = await call('choose', { tab: t, ref: counter, option: COUNTER }), gotShort = await held(A, '/licence counter'), longOne = await call('choose', { tab: t, ref: counter, option: COUNTER + ' (evenings only)' }), gotLong = await held(A, '/licence counter');
  const none = await call('choose', { tab: t, ref: counter, option: 'Atlantis' }), desk = await call('choose', { tab: t, ref: counter, option: 'Help desk for visitors' });
  check('choices that begin with the same 60 characters are shown whole by vault see and in every answer, so the shorter one is never picked unseen; no label carries a control or unseen character', COUNTER.length === 60
    && counterLine.includes(`${COUNTER} | ${COUNTER} (evenings only) | Help desk for visitors)`) && officeLine.includes(`${LONG}North wing | ${LONG}South wing)`) && shortOne.chosen === COUNTER && gotShort === 'D' && longOne.chosen === COUNTER + ' (evenings only)' && gotLong === 'E'
    && (none.error || '').endsWith(`It has: -- Select -- | ${COUNTER} | ${COUNTER} (evenings only) | Help desk for visitors`) && desk.chosen === 'Help desk for visitors' && ![counterLine, none.error, desk.chosen].some(x => /[\u0000-\u001f\u200b\u2028]/.test(x)), counterLine.slice(-150) + ' / ' + JSON.stringify([shortOne.chosen || shortOne.error, gotShort, gotLong, desk.chosen || desk.error]).slice(0, 200));
  // A document's number goes where it always went and nowhere new: a dropdown takes other saved fields now (a card's
  // expiry, a state), never a document's number, whatever its choices are.
  const sawDrops = JSON.stringify([...A.saw]), intoDrop = await fill(t, state, 'Driving licence'), intoDrop2 = await fill(t, refOf(view, box('Office')), 'Aadhaar', { as: 'saved' });
  check('a document\'s number is picked in no dropdown: that is not a box for it, as before', [intoDrop, intoDrop2].every(x => x.result === 'not_a_box' && /not a box a number can go into/.test(x.why)) && JSON.stringify([...A.saw]) === sawDrops, `${intoDrop.result} ${intoDrop2.result}: ${intoDrop.why.slice(0, 50)}`);
  r = await call('choose', { tab: t, ref: state, option: ' karnataka ' });
  for (let i = 0; i < 40 && (await call('tabs')).tabs.find(x => x.tab === t)?.url !== A.origin + '/licence/KA'; i++) await sleep(250);
  check('vault see lists a dropdown\'s choices, and vault choose picks one', state !== null && r.chosen === 'Karnataka' && (await call('tabs')).tabs.find(x => x.tab === t)?.url === A.origin + '/licence/KA' && /no choice "Atlantis" in that dropdown\. It has: .*Goa/.test(wrongOne.error || '') && /not a dropdown of the page/.test(notOne.error || ''), `${r.chosen} -> ${r.url}; ${wrongOne.error?.slice(0, 40)}`);
  // The licence form behind it: a box of 30 that takes the number in any format.
  view = await call('see', { tab: t }); r = await fill(t, refOf(view, box('Driving Licence Number')), 'Driving licence');
  check('the licence number goes into the form behind the dropdown', r.result === 'filled' && await held(A, '/licence/KA dl') === bare(LICENCE), r.result);
  // The same box has no script of its own, so what it holds is what Vault typed: with as=saved, the space the owner saved.
  r = await fill(t, refOf(view, box('Driving Licence Number')), 'Driving licence', { as: 'saved' });
  check('as=saved types the number as the owner saved it, spaces and all', r.result === 'filled' && LICENCE !== bare(LICENCE) && await held(A, '/licence/KA dl') === LICENCE, r.result);

  // A choice that sends the tab to an address on this Mac where nothing listens: the answer names that address, as a click's does.
  [view] = await at(t, A.origin + '/leaves'); const back = await call('choose', { tab: t, ref: refOf(view, /\[(\d+)\] combobox "Go"/), option: 'Back to the tool' });
  check('vault choose answers like the other commands when the page it leads to could not load', back.chosen === 'Back to the tool' && back.could_not_load === true && back.url === 'http://127.0.0.1:1/callback?code=abc', JSON.stringify(back));

  // 16. A locked vault types nothing, and locking empties what the vault typed that is still on a page.
  [, pan, aad] = await at(t, A.origin + '/tax', box('PAN'), box('Aadhaar Number')); await fill(t, pan, 'PAN card', { for: 'me' }); const onPage = await held(A, '/tax pan');
  await call('lock'); const locked = await fill(t, aad, 'Aadhaar'), wiped = await held(A, '/tax pan'); admin(['unlock']);
  check('a locked vault types nothing, and locking empties the boxes it filled', onPage === PAN && locked.result === 'locked' && wiped === '', `${locked.result} "${wiped === '' ? '' : 'still there'}"`);
  const stopped = admin(['docs', 'allow', A.origin, '-', 'off']), off = await fill(t, pan, 'PAN card', { for: 'me' }); admin(['docs', 'allow', A.origin, '-', 'Aadhaar']);
  check('off stops it for that site', /No document goes to/.test(stopped) && off.result === 'not_allowed' && await held(A, '/tax pan') === '', off.result);

  // 16b. The owner's own command, as their Terminal runs it: setup/vault-root.sh itself, in a terminal of its own, with
  // sudo and the "am I root" questions stood in for (a test can't be root). It asks twice and shows nothing.
  addDoc('Voter ID', 'me'); addDoc('Trade licence', 'Acme');
  const APP = join(FILES, 'app'); mkdirSync(join(APP, 'bin'), { recursive: true }); copyFileSync(join(ROOT, 'setup/vault-root.sh'), join(APP, 'bin/vault-root'));
  symlinkSync(process.execPath, join(APP, 'node')); symlinkSync(join(ROOT, 'cli'), join(APP, 'cli'));
  writeFileSync(join(APP, 'config'), `ACCT=nobody\nDATA='${DIR}'\nOWNER='${userInfo().username}'\nINST=''\nSTATE='${FILES}/state'\nRUN='${DIR}'\nLABEL=test\n`);
  // answers: [what the prompt must say, what is typed]. Each is typed only once its prompt is up, as a person would.
  // window: what "the owner" answers in Vault's own window, which is stood in for too (no window is ever shown by a test):
  // Allow, Don't allow, timed out, or fail (it could not be shown). What the window was given is written to SHOWN.
  const SHOWN = join(FILES, 'shown'), windowGot = () => { try { return readFileSync(SHOWN, 'utf8').trim().split('\n'); } catch { return null; } finally { rmSync(SHOWN, { force: true }); } };
  const asOwner = (args, answers = [], terminal = true, window = 'Allow', atScreen = userInfo().username) => new Promise(done => {
    const shim = `id() { echo 0; }; stat() { case "$*" in *console*) echo '${atScreen}' ;; *) echo 0 ;; esac; }; sudo() { shift 2; "$@"; }; launchctl() { shift 2; "$@"; }
      osascript() { if [ "$1" = -e ]; then cat > '${SHOWN}'; printf '%s' "$2" > '${SHOWN}.script'; shift 2; printf '%s\\n' "$@" > '${SHOWN}.args'; else cat > /dev/null; printf '%s\\n' "$@" > '${SHOWN}'; fi; [ "$WINDOW" = fail ] && return 1; printf '%s\\n' "$WINDOW"; }
      export -f id stat sudo launchctl osascript; export WINDOW=${JSON.stringify(window)}; /bin/bash "$0" "$@"; echo "<<ended $?>>"`, run = ['/bin/bash', '-c', shim, join(APP, 'bin/vault-root'), ...args];
    // python: a terminal of its own that takes typing from a pipe. Without one: a session with no terminal, like an agent's shell.
    const as = { PATH: process.env.PATH, SUDO_USER: userInfo().username, ASKED: '1' };   // ASKED: as if it came in from outside. Only the command's own --owner-asked may set it
    const p = terminal ? spawn('/usr/bin/python3', ['-c', 'import pty, sys; pty.spawn(sys.argv[1:])', ...run], { env: as, cwd: FILES })
      : spawn(run[0], run.slice(1), { env: as, cwd: FILES, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', seen = 0, busy = false; const late = setTimeout(() => p.kill('SIGKILL'), 60000);
    const next = async () => { if (busy || !answers.length || !out.slice(seen).includes(answers[0][0])) return; busy = true; const [ask, text] = answers.shift(); seen = out.indexOf(ask, seen) + ask.length; await sleep(400); p.stdin.write(text + '\n'); busy = false; next(); };
    const hear = d => { out += d; next(); if (/<<ended \d+>>/.test(out)) p.kill('SIGKILL'); };   // said by the shell itself once the command is over
    p.stdout.on('data', hear); p.stderr.on('data', hear);
    p.on('close', () => { clearTimeout(late); done({ code: Number(/<<ended (\d+)>>/.exec(out)?.[1] ?? -1), out, unasked: answers.length }); });
  });
  const round = await asOwner(['docs', 'number', '-'], [['Number on Passport (not shown; Enter to skip): ', TYPED.passport], ['Once more, to be sure: ', TYPED.passport], ['Number on PAN card (Acme) (not shown', ''],
    ['x && y (not shown', TYPED.slip], ['Once more', TYPED.slip + '9'], ['not the same. Again.', ''], ['Number on Voter ID (not shown', TYPED.voter], ['Once more', TYPED.voter], ['Number on Trade licence (Acme) (not shown', TYPED.trade], ['Once more', TYPED.trade]]);
  const one = await asOwner(['docs', 'number', '-', 'voter id'], [['Number on voter id (not shown', TYPED.again], ['Once more', TYPED.again]]);
  // With --for, only that owner's documents are asked for; and a number the vault refused is said, and fails the command.
  const forAcme = await asOwner(['docs', 'number', 'Acme'], [['Number on PAN card (Acme) (not shown', 'no;good'], ['Once more', 'no;good']]), forNobody = await asOwner(['docs', 'number', 'Nobody Ltd']);
  check('vault docs number --for <company> asks only for that company\'s documents, and fails when a number could not be saved', forAcme.code === 1 && forAcme.unasked === 0 && !/x && y|Voter ID/.test(forAcme.out) && /a document number has only letters/.test(forAcme.out) && /1 of those numbers could not be saved/.test(forAcme.out)
    && forNobody.code === 0 && /Every document for Nobody Ltd has its number saved/.test(forNobody.out), `exit ${forAcme.code}: ${forAcme.out.replace(/\s+/g, ' ').slice(-110)}`);
  const numberOf = (name, whose) => { try { return JSON.parse(admin(['docs', 'open', name, whose])).number; } catch { return 'unreadable'; } };
  check('vault docs number, with no name, goes through every document that has no number: typed twice, Enter skips one', round.code === 0 && round.unasked === 0 && numberOf('Passport', 'me') === TYPED.passport && numberOf('Trade licence', 'Acme') === TYPED.trade
    && admin(['docs', 'unnumbered']).trim() === `PAN card\tAcme\n${ODD}\tme` && !existsSync(join(FILES, 'ran')) && (round.out.match(/Saved the number on/g) || []).length === 3, `exit ${round.code}, prompts left ${round.unasked}: ${round.out.replace(/\s+/g, ' ').slice(-150)}`);
  check('vault docs number "<name>" changes one, and what is typed is never shown', one.code === 0 && /Changed the number on Voter ID/.test(one.out) && numberOf('Voter ID', 'me') === TYPED.again && !Object.values(TYPED).some(x => (round.out + one.out).includes(x)), one.out.replace(/\s+/g, ' ').slice(-120));

  // 16c. Allowing a site, started by an agent because the owner asked (--owner-asked). After the fingerprint (stood in
  // for here), Vault itself shows the owner the document and the site as they will be saved, and nothing is allowed unless
  // they press Allow. The window is stood in for: no test ever shows one.
  const usedOn = async name => (await call('docs')).documents.find(d => d.name === name).use_on;
  const unasked = await asOwner(['docs', 'allow', A.origin, 'me', 'Voter ID'], [], false), mid = await usedOn('Voter ID'), noWindow = windowGot();
  const ask = ['docs', 'allow', '--owner-asked', A.origin + '/kyc/start?x=1', '-', 'voter id'], said = [];
  for (const [window, atScreen] of [["Don't allow"], ['timed out'], ['fail'], ['nonsense'], ['Allow', 'root']]) { const r = await asOwner(ask, [], false, window, atScreen); said.push({ window, code: r.code, out: r.out, shown: windowGot(), on: await usedOn('Voter ID') }); }
  check('an allow an agent starts is refused unless the owner presses Allow in Vault\'s own window: Don\'t allow, no answer, a window that can\'t be shown or says anything else, nobody at the screen', unasked.code === 1 && /run vault docs allow in your own Terminal/.test(unasked.out) && mid === undefined && noWindow === null
    && said.every(x => x.on === undefined) && said.map(x => x.code).join() === '3,4,4,4,4' && /Don't allow was pressed/.test(said[0].out) && /no answer in two minutes/.test(said[1].out) && /could not be shown/.test(said[2].out) && /could not be shown/.test(said[3].out) && /not at this Mac's screen/.test(said[4].out) && said[4].shown === null,
    said.map(x => `${x.window}: ${x.code}`).join(', '));
  const started = await asOwner(ask, [], false), given = windowGot();
  check('with the owner\'s Allow it goes through with no terminal; the window was given the site and the document exactly as they are saved; the log says an agent started it', started.code === 0 && /Agents can now upload "Voter ID"/.test(started.out) && JSON.stringify(given) === JSON.stringify(['-', 'show', A.origin, 'plain', 'Voter ID  (Document, yours): its scan, number'])
    && JSON.stringify(await usedOn('Voter ID')) === JSON.stringify([A.origin]) && readFileSync(join(DIR, 'log.jsonl'), 'utf8').split('\n').filter(l => l.includes('"cmd":"admin docs allow"') && l.includes('oter')).map(l => JSON.parse(l)).some(l => /an agent/.test(l.started_by || '')), `${started.code} ${JSON.stringify(given)}`);
  // Two documents and an unknown one; stopping a site; and the owner typing it themselves in their Terminal: the same window.
  const two = await asOwner(['docs', 'allow', '--owner-asked', A.origin, 'me', 'Voter ID', 'passport'], [], false), twoShown = windowGot(), unknownOne = await asOwner(['docs', 'allow', '--owner-asked', A.origin, 'me', 'Voter ID', 'No such paper'], [], false, "Don't allow"), unknownShown = windowGot();
  const stop = await asOwner(['docs', 'allow', '--owner-asked', A.origin, '-', 'off'], [], false, "Don't allow"), stopShown = windowGot(), byHand = await asOwner(['docs', 'allow', A.origin, 'me', 'Voter ID'], [], true, "Don't allow"), handShown = windowGot(), afterNo = await usedOn('Voter ID');
  check('every document asked for is in the window; an unknown one ends it before any window (and not as a fingerprint that did not come); stopping a site shows none', two.code === 0 && JSON.stringify(twoShown) === JSON.stringify(['-', 'show', A.origin, 'plain', 'Voter ID  (Document, yours): its scan, number', twoShown?.[5]]) && /^Passport  \(Document, yours\): its scan, number/.test(twoShown?.[5] || '') && unknownOne.code === 2 && /no document called "No such paper"/.test(unknownOne.out) && unknownShown === null
    && stop.code === 0 && /No document goes to/.test(stop.out) && stopShown === null, `${two.code} ${unknownOne.code} ${stop.code}`);
  // An allow typed in a terminal gets the window too: a program can give itself a terminal, so a terminal says nothing
  // about who is typing. Nothing is allowed there either unless Allow is pressed, and the log does not say an agent started it.
  const byHandYes = await asOwner(['docs', 'allow', A.origin, 'me', 'Voter ID'], [], true), handYesShown = windowGot(), typedLog = readFileSync(join(DIR, 'log.jsonl'), 'utf8').trim().split('\n').filter(l => l.includes('"cmd":"admin docs allow"')).pop();
  check('an allow typed in a terminal shows Vault\'s window too, and nothing is allowed unless Allow is pressed there', byHand.code === 3 && /Don't allow was pressed/.test(byHand.out) && JSON.stringify(handShown) === JSON.stringify(['-', 'show', A.origin, 'plain', 'Voter ID  (Document, yours): its scan, number']) && afterNo === undefined && await usedOn('Voter ID') !== undefined
    && byHandYes.code === 0 && /Agents can now upload "Voter ID"/.test(byHandYes.out) && JSON.stringify(handYesShown) === JSON.stringify(handShown) && !/started_by/.test(typedLog), `${byHand.code} ${byHandYes.code} ${JSON.stringify(handShown)}`);
  // Whose document it is stands beside each name: the owner's own and a company's can share a name.
  const acmes = await asOwner(['docs', 'allow', '--owner-asked', A.origin, 'Acme', 'PAN card', 'Trade licence'], [], false, "Don't allow"), acmeShown = windowGot(), mineToo = await asOwner(['docs', 'allow', '--owner-asked', A.origin, 'me', 'PAN card'], [], false, "Don't allow"), mineShown = windowGot();
  check('the window says whose each document is, so a company\'s and the owner\'s own of the same name read differently', acmes.code === 3 && JSON.stringify(acmeShown) === JSON.stringify(['-', 'show', A.origin, 'plain', 'PAN card  (Document, Acme): its scan, number (nothing saved)', 'Trade licence  (Document, Acme): its scan, number']) && mineToo.code === 3 && JSON.stringify(mineShown) === JSON.stringify(['-', 'show', A.origin, 'plain', 'PAN card  (Document, yours): its scan, number']), JSON.stringify([acmeShown, mineShown]));
  // The same kind of window stands before a new payment frame (vault frames add <frame> --on <shop>): an agent, or a
  // shop's page through an agent, can hand the owner that line with an address of its own choosing. Vault shows the
  // shop and the frame's address as they will be saved, and nothing is added unless Allow is pressed there.
  const FRAME = 'https://js.pay-secure.site.example', frNo = await asOwner(['frames', 'add', FRAME + '/v3/form.html', A.origin + '/checkout'], [], true, "Don't allow"), frNoShown = windowGot(), frAfterNo = (await call('frames')).frames.some(f => f.frame === FRAME);
  const frLate = await asOwner(['frames', 'add', FRAME, A.origin], [], true, 'timed out'), frAway = await asOwner(['frames', 'add', FRAME, A.origin], [], true, 'Allow', 'root'), frBlind = await asOwner(['frames', 'add', FRAME, A.origin], [], false), frStill = (await call('frames')).frames.some(f => f.frame === FRAME); windowGot();
  const frYes = await asOwner(['frames', 'add', FRAME, A.origin]), frYesShown = windowGot(), frNow = (await call('frames')).frames.find(f => f.frame === FRAME), frAgain = await asOwner(['frames', 'add', FRAME, A.origin]), frAgainShown = windowGot(), frOut = await asOwner(['frames', 'remove', FRAME, '-']), frOutShown = windowGot();
  check('a new payment frame is added only after the owner presses Allow in Vault\'s own window, which is given the shop and the frame\'s address; Don\'t allow, no answer, nobody at the screen or no terminal add nothing; one that is there, and taking one back, show no window', frNo.code === 3 && /Don't allow was pressed in Vault's window\. Nothing was added/.test(frNo.out) && JSON.stringify(frNoShown) === JSON.stringify(['-', 'show', A.origin, FRAME]) && !frAfterNo
    && frLate.code === 4 && frAway.code === 4 && /not at this Mac's screen/.test(frAway.out) && frBlind.code === 1 && /run vault frames add in your own Terminal/.test(frBlind.out) && !frStill && frYes.code === 0 && new RegExp(`Added ${FRAME} for ${A.origin}\\.`).test(frYes.out) && JSON.stringify(frYesShown) === JSON.stringify(['-', 'show', A.origin, FRAME])
    && frNow?.only_on === A.origin && frAgain.code === 0 && /already counts on/.test(frAgain.out) && frAgainShown === null && frOut.code === 0 && /Removed/.test(frOut.out) && frOutShown === null && !(await call('frames')).frames.some(f => f.frame === FRAME), `${frNo.code} ${frLate.code} ${frAway.code} ${frBlind.code} ${frYes.code} ${frAgain.code} ${frOut.code}: ${JSON.stringify(frYesShown)}`);
  // Saying that a category an agent made cannot pay takes a guard off, so it too waits for the owner's Allow in a window
  // of Vault's own that names the category (a program with a terminal of its own can type the line).
  await call('categories', { action: 'add', name: 'Voucher', fields: 'code' }); const canPay = async () => (await call('categories')).categories.find(c => c.name === 'Voucher')?.can_pay;
  const cpNo = await asOwner(['categories', 'add', 'cannot', 'Voucher'], [], true, "Don't allow"), cpShown = windowGot(), cpAfterNo = await canPay(), cpLate = await asOwner(['categories', 'add', 'cannot', 'Voucher'], [], true, 'timed out'), cpAway = await asOwner(['categories', 'add', 'cannot', 'Voucher'], [], true, 'Allow', 'root'), cpStill = await canPay(); windowGot();
  const cpYes = await asOwner(['categories', 'add', 'cannot', 'Voucher']), cpYesShown = windowGot(), cpNow = await canPay(), cpPays = await asOwner(['categories', 'add', 'pays', 'Voucher']), cpPaysShown = windowGot();
  check('a category is said not to pay only after the owner presses Allow in Vault\'s own window, which names it; Don\'t allow, no answer or nobody at the screen change nothing; saying that one CAN pay needs no window', cpNo.code === 3 && /Don't allow was pressed in Vault's window\. Nothing was changed/.test(cpNo.out) && JSON.stringify(cpShown) === JSON.stringify(['-', 'show', 'Voucher']) && cpAfterNo === true && cpLate.code === 4 && cpAway.code === 4 && cpStill === true
    && cpYes.code === 0 && /Its items cannot pay/.test(cpYes.out) && JSON.stringify(cpYesShown) === JSON.stringify(['-', 'show', 'Voucher']) && cpNow === undefined && cpPays.code === 0 && cpPaysShown === null && await canPay() === true, `${cpNo.code} ${cpLate.code} ${cpAway.code} ${cpYes.code} ${cpPays.code}: ${JSON.stringify(cpYesShown)}`);
  // The check behind the window changes nothing and is not written to the log, and neither is the list of documents without a number.
  const usedBefore = JSON.stringify((await call('docs')).documents.map(d => d.use_on)), checkOff = admin(['docs', 'allow-check', A.origin, '-', 'off']), checkedLog = readFileSync(join(DIR, 'log.jsonl'), 'utf8');
  check('asking what an allow would do changes nothing, also with "off", and neither read-only owner call is in the log', JSON.stringify((await call('docs')).documents.map(d => d.use_on)) === usedBefore && !/^ERR/.test(checkOff) && !/admin docs (allow-check|unnumbered)/.test(checkedLog) && /"cmd":"admin docs allow"/.test(checkedLog), checkOff.slice(0, 60));
  // The stopped-before-the-window ending reaches an agent as what it is: the stand-in for sudo ends the way vault-root does.
  if (['/etc/pam.d/sudo_local', '/etc/pam.d/sudo'].some(f => existsSync(f) && /^\s*auth\s.*pam_tid/m.test(readFileSync(f, 'utf8')))) {
    const ends = code => { const fake = join(FILES, 'sudo-' + code); writeFileSync(fake, `#!/bin/sh\nexit ${code}\n`, { mode: 0o755 }); const once = (...more) => spawnSync('node', [join(ROOT, 'cli/vault.mjs'), 'docs', 'allow', A.origin, 'No such paper', '--owner-asked', ...more], { env: { PATH: process.env.PATH, HOME: FILES, VAULT_APP: APP, VAULT_SOCK: SOCK, VAULT_ALLOW_HTTP_LOCAL: '1', VAULT_SUDO_TEST: fake }, detached: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); once(); return once().stderr; };   // the first run only answers tell_first; the second goes on
    check('an allow the vault itself refused is not reported as a fingerprint that did not come; one that got no fingerprint is', !/fingerprint/.test(ends(2)) && /fingerprint, or their Allow in Vault's window, did not come/.test(ends(1)) && /the owner said no/.test(ends(3)) && /did not come/.test(ends(4)));
  } else console.log('SKIP  how an allow\'s endings reach an agent: no Touch ID for sudo on this Mac');
  // The command itself in a terminal of its own, as the owner runs it (the shell says when it is over).
  const inTerm = (args, more = {}) => new Promise(done => {
    const p = spawn('/usr/bin/python3', ['-c', 'import pty, sys; pty.spawn(sys.argv[1:])', '/bin/sh', '-c', '"$@"; echo "<<ended $?>>"', 'sh', process.execPath, join(ROOT, 'cli/vault.mjs'), ...args], { env: { PATH: process.env.PATH, HOME: FILES, VAULT_SOCK: SOCK, VAULT_ALLOW_HTTP_LOCAL: '1', VAULT_APP: '', ...more }, cwd: FILES, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; const late = setTimeout(() => p.kill('SIGKILL'), 30000), hear = d => { out += d; if (/<<ended \d+>>/.test(out)) p.kill('SIGKILL'); };
    p.stdout.on('data', hear); p.stderr.on('data', hear); p.on('close', () => { clearTimeout(late); done({ code: Number(/<<ended (\d+)>>/.exec(out)?.[1] ?? -1), out: out.replace(/<<ended \d+>>/, '') }); });
  });
  // The owner typed the allow themselves and pressed Don't allow: one plain line (the root script's), and not the words
  // written for an agent. An agent that started it (--owner-asked) still gets those, in a terminal or not.
  const no3 = join(FILES, 'sudo-no'); writeFileSync(no3, '#!/bin/sh\necho "vault: Don\'t allow was pressed in Vault\'s window. Nothing was allowed." >&2\nexit 3\n', { mode: 0o755 });
  // An agent's own start of it (--owner-asked) only answers the first time: what to say to the owner, and nothing on
  // their screen (here: the stand-in for sudo is not reached). The same line once more goes on; the one after starts over.
  // And before the fingerprint of the run that goes on, Vault itself tells the owner, in a small window of its own and
  // in its own words (stood in for here, like sudo: no test ever shows one): first the notice, then, a moment later, sudo.
  const seq = join(FILES, 'seq'), stamp = `$(perl -MTime::HiRes=time -e 'printf "%.3f", time')`, noticeSpy = join(FILES, 'notice-spy'); writeFileSync(noticeSpy, `#!/bin/sh\nprintf 'notice %s %s\\n' "${stamp}" "$3" >> '${seq}'\nprintf '%s' "$2" > '${seq}.script'\n`, { mode: 0o755 });
  const reached = join(FILES, 'sudo-reached'), mark3 = join(FILES, 'sudo-mark'); writeFileSync(mark3, `#!/bin/sh\necho x >> '${reached}'\nprintf 'sudo %s\\n' "${stamp}" >> '${seq}'\nexit 3\n`, { mode: 0o755 });
  const asAgent = { VAULT_APP: APP, VAULT_SUDO_TEST: mark3, VAULT_NOTICE_TEST: noticeSpy, VAULT_NOTICE_WAIT_TEST: '700' }, seqNow = () => { try { return readFileSync(seq, 'utf8').trim().split('\n'); } catch { return []; } };
  const askLine = ['docs', 'allow', A.origin, 'Voter ID', '--owner-asked'], told1 = await inTerm(askLine, asAgent), reached1 = existsSync(reached), seq1 = seqNow(), went2 = await inTerm(askLine, asAgent), reached2 = existsSync(reached), seq2 = seqNow(), told3 = await inTerm(askLine, asAgent);
  const firstSaid = (() => { try { return JSON.parse(told1.out.trim()); } catch { return {}; } })(), byOwnerOnce = await inTerm(['docs', 'allow', A.origin, 'Voter ID'], asAgent), seq3 = seqNow(), noticeScript = (() => { try { return readFileSync(seq + '.script', 'utf8'); } catch { return ''; } })();
  check('an allow an agent starts only answers the first time, with the line to say to the owner, and puts nothing on their screen; the same line again goes on to the fingerprint; the owner\'s own allow is never held', told1.code === 0 && firstSaid.result === 'tell_first' && firstSaid.say_first === `Your Mac is about to ask for your fingerprint, and then Vault will show a window that names "Voter ID" and ${A.origin}: press Allow there to let it be used on that site.` && /run this same line once more/.test(firstSaid.why) && !reached1
    && went2.code === 3 && reached2 && /"result":"tell_first"/.test(told3.out) && byOwnerOnce.code === 3 && !/told-owner/.test(readFileSync(join(ROOT, 'cli/vault.mjs'), 'utf8') + readFileSync(join(ROOT, 'gateway/server.mjs'), 'utf8')), `${told1.code} ${firstSaid.result} reached: ${reached1} | ${went2.code} reached: ${reached2} | ${told3.out.trim().slice(0, 30)} | ${byOwnerOnce.code}`);
  const [n2, s2] = seq2.map(l => l.split(' ')), gap = s2 && n2 ? Number(s2[1]) - Number(n2[1]) : -1;
  check('before the fingerprint of an allow an agent started, Vault itself tells the owner in a small window of its own, in fixed words with the item and the site, and waits before the Mac asks; nothing is shown on the run that only answers, nor for the owner\'s own allow', seq1.length === 0 && seq2.length === 2 && seq2[0].replace(/^notice \S+ /, '') === `Vault: an agent is asking to use "Voter ID" on ${A.origin}. Your fingerprint is next, then Vault's window names it.` && s2[0] === 'sudo' && gap >= 0.65
    && seq3.filter(l => l.startsWith('notice ')).length === 1 && seq3.filter(l => l.startsWith('sudo ')).length === 2 && /display dialog \(item 1 of argv\) with title "Vault" buttons \{"OK"\} default button "OK" giving up after 3/.test(noticeScript), `${seq2.map(l => l.split(' ')[0]).join(' then ')}, ${gap.toFixed(2)} s apart | ${(seq2[0] || '').replace(/^notice \S+ /, '').slice(0, 70)}`);
  // Only a plain "told", on the second run, reaches the fingerprint (Codex, 30 Dec: a vault that did not answer, one
  // that answered an error, and an older one that lists the documents instead each went straight to the prompt on the
  // first run; and a site with a dot after its host was answered as told). The stand-in for sudo is never reached.
  const spy = join(FILES, 'sudo-spy'), spied = join(FILES, 'sudo-spied'); writeFileSync(spy, `#!/bin/sh\necho x >> '${spied}'\nexit 0\n`, { mode: 0o755 });
  const fakeVault = async reply => { const sock = join(homedir(), `.avtn-${process.pid}-old.sock`); rmSync(sock, { force: true }); const srv = net.createServer(c => c.on('data', () => c.end(reply))); await new Promise(y => srv.listen(sock, y));
    const r = await inTerm(askLine, { VAULT_APP: APP, VAULT_SUDO_TEST: spy, VAULT_SOCK: sock }); await new Promise(y => srv.close(y)); rmSync(sock, { force: true }); return r; };
  const noVault = await inTerm(askLine, { VAULT_APP: APP, VAULT_SUDO_TEST: spy, VAULT_SOCK: join(FILES, 'no-such.sock') }), errVault = await fakeVault('{"error":"vault is locked"}'), oldVault = await fakeVault('{"documents":[],"note":"names only"}');
  const dotted = await inTerm(['docs', 'allow', 'https://site.example.', 'Voter ID', '--owner-asked'], { VAULT_APP: APP, VAULT_SUDO_TEST: spy }), dottedAgain = await inTerm(['docs', 'allow', 'https://site.example.', 'Voter ID', '--owner-asked'], { VAULT_APP: APP, VAULT_SUDO_TEST: spy });
  check('only a plain "told" from the vault, on the second run, reaches the fingerprint: no answer, an error, an older vault\'s answer and a site that is no clean address each end in one plain line with nothing asked', [noVault, errVault, oldVault, dotted, dottedAgain].every(r => r.code === 1) && !existsSync(spied) && /did not answer whether the owner was told first/.test(noVault.out) && /nothing was asked of them and nothing is on their screen/.test(noVault.out)
    && /vault is locked/.test(errVault.out) && /did not answer whether the owner was told first/.test(oldVault.out) && /give the site as https:\/\/host/.test(dotted.out + dottedAgain.out) && /Nothing was asked of the owner/.test(dotted.out), `${[noVault, errVault, oldVault, dotted, dottedAgain].map(r => r.code)} reached: ${existsSync(spied)} | ${noVault.out.trim().slice(0, 80)} | ${dotted.out.trim().slice(0, 80)}`);
  // (told3 above was the telling answer for this same line; the agent's run below is the one that goes on)
  const ownNo = await inTerm(['docs', 'allow', A.origin, 'Voter ID'], { VAULT_APP: APP, VAULT_SUDO_TEST: no3 }), agentNo = await inTerm(['docs', 'allow', A.origin, 'Voter ID', '--owner-asked'], { VAULT_APP: APP, VAULT_SUDO_TEST: no3 });
  check('the owner who typed the allow and pressed Don\'t allow is told once, in plain words; the line written for an agent comes only when an agent started it', ownNo.code === 3 && ownNo.out.trim() === "vault: Don't allow was pressed in Vault's window. Nothing was allowed." && agentNo.code === 3 && /the owner said no to this\. Don't start it again/.test(agentNo.out), JSON.stringify([ownNo, agentNo.out.slice(0, 120)]));

  // A name that could draw lines of its own in that window (a line or paragraph separator, letters that can't be seen) is
  // refused when a document is filed and by the allow, and is taken out of what is printed for the window.
  const FAKE1 = 'PAN card\u2028\u2028on    https://incometax.gov.in' + '\u2028'.repeat(19) + '.', FAKE2 = '.' + '\u2028'.repeat(58) + '.', hidden = ['Pass\u200bport', 'Pass\u2029port', 'Pass\ufeffport', 'Pass\u200fport'];
  const filed = [FAKE1, FAKE2, ...hidden].map(n => addDoc(n, 'me')), docsFile = join(DIR, 'store/docs.json'), there = JSON.parse(readFileSync(docsFile, 'utf8'));
  writeFileSync(docsFile, JSON.stringify([...there, { id: 'feedfacefeedface', name: FAKE1, whose: '', until: '', number: false, files: [] }, { id: 'feedfacefeedfacf', name: 'Old paper', whose: 'Acme\u2028on    https://evil.example', until: '', number: false, files: [] }]));
  const oldName = admin(['docs', 'allow-check', A.origin, '-', FAKE1]), oldWhose = admin(['docs', 'allow-check', A.origin, '-', 'Old paper']); writeFileSync(docsFile, JSON.stringify(there));
  check('a document name with a line separator or letters that can\'t be seen is refused when filed and by the allow, and never breaks a line of what the window is given', FAKE1.length === 60 && filed.every(x => /^ERR .*give the document a name/.test(x)) && /^ERR vault: "PAN card\?\?on    https:\/\/incometax\.gov\.in\?+\." was filed under a name with [^\n]*Nothing was allowed\n$/.test(oldName)
    && /^ERR vault: "Old paper" was filed under a name, or for a company, with [^\n]*Nothing was allowed\n$/.test(oldWhose), JSON.stringify([filed[0].slice(0, 40), oldName.slice(0, 50), oldWhose]));
  // Second review: names that show as blank, or that push the real site line away with wide spaces, were still taken.
  // Refused when a document is filed (the name and the company), every kind: wide and odd spaces, two spaces in a row,
  // letters that draw nothing, soft hyphens and other unseen marks, tag characters, variation selectors, marks alone.
  const WIDE = 'PAN card' + '\u3000'.repeat(22) + 'on    https://incometax.gov.in', BLANK = ['\u3164', '\u115f', '\u1160', '\uffa0', '\u2800'.repeat(60), 'A\u3164B', 'PAN\u00a0\u00a0\u00a0card', 'PAN\u2003card', 'PAN\u1680card', 'Pass\u00adport', 'Pass\u180eport', 'Pass\u2060port', 'Pass\u2064port', 'Pass\u061cport',
    'Pass\u{e0041}port', 'Pass\u{e0001}port', 'Pass\ufe0fport', 'Pass\u{e0100}port', 'Pass\u180bport', '\u0301\u0302\u0303', 'PAN  card', 'PAN\tcard', 'PAN card\u0085',
    '\u2065', 'Pass\ufff0port', 'Pass\u{e0080}port', 'Pass\u{e01f0}port', 'Pass\ue000port', 'Pass\ufffcport', 'Pass\u034fport', 'P' + '\u0301'.repeat(59), 'Pa\u0301\u0302\u0303\u0304ss'];   // the last review: more characters that draw nothing, and marks stacked out of their line
  const blankFiled = [WIDE, ...BLANK].map(n => addDoc(n, 'me')), forFiled = ['Acme\u3000Ltd', 'Acme\u3164', 'Acme  Ltd', 'yours', 'Yours', 'mine', 'you', 'your', 'my', 'self'].map(w => addDoc('Lease', w)), okStill = [addDoc('Café José 2', 'me'), addDoc('पैन कार्ड', 'Ünïcode & Söhne (GmbH)')];
  check('a new name that would show as blank, with wide or double spaces, unseen marks, tag characters, variation selectors or marks alone is refused when a document is filed, and so is such a company; "yours", "mine", "you" are no company\'s name; ordinary names in any script are taken', WIDE.length === 60
    && blankFiled.every(x => /^ERR .*give the document a name/.test(x)) && forFiled.every(x => /^ERR .*give --for a company or person name/.test(x)) && okStill.every(x => /^Saved /.test(x)) && !(await call('docs')).documents.some(d => d.name === 'Lease'),
    [WIDE, ...BLANK].filter((n, i) => !/^ERR/.test(blankFiled[i])).map(n => JSON.stringify(n)).join(' ') + ' | ' + forFiled.filter(x => !/^ERR/.test(x)).join(' ') + ' | ' + okStill.map(x => x.slice(0, 20)).join(' '));
  // A document that is ALREADY in the vault under such a name, from before the rule: the owner still lists, opens, numbers
  // and removes it. It can't be allowed anywhere: Vault says to file it again under a plain name. What is printed about it
  // shows a question mark for each character that would not show.
  addDoc('Old licence', 'me', 'OLD-7781'); addDoc('Old deed', 'Acme');
  const OLD1 = 'Old\u3000licence\u3164', OLD2 = 'Old\u00a0deed', FOR2 = 'Acme\u2003\u2003Ltd', renamed = JSON.parse(readFileSync(docsFile, 'utf8')).map(d => d.name === 'Old licence' ? { ...d, name: OLD1 } : d.name === 'Old deed' ? { ...d, name: OLD2, whose: FOR2 } : d);
  writeFileSync(docsFile, JSON.stringify(renamed));
  const listedOld = (await call('docs')).documents.filter(d => [OLD1, OLD2].includes(d.name)).length, openedOld = (() => { try { return JSON.parse(admin(['docs', 'open', OLD1, 'me'])); } catch (e) { return { error: String(e) }; } })();
  const shownOld = (await inTerm(['docs'])).out, saidOld = cli(['docs', 'number', OLD1, '--stdin'], 'X1');
  const numberedOld = admin(['docs', 'number', OLD2, FOR2], 'DEED-42'), allowOld = [admin(['docs', 'allow-check', A.origin, '-', OLD1]), admin(['docs', 'allow', A.origin, '-', OLD1]), admin(['docs', 'allow', A.origin, FOR2, OLD2])];
  const removedOld = [admin(['docs', 'remove', OLD1, '-']), admin(['docs', 'remove', OLD2, FOR2])], goneOld = (await call('docs')).documents.filter(d => [OLD1, OLD2].includes(d.name)).length;
  check('a document already in the vault under a name the new rule refuses is still listed, opened, numbered and removed by the owner; it cannot be allowed, and Vault says to file it again; what is printed shows ? for what would not show', listedOld === 2 && openedOld.number === 'OLD-7781' && openedOld.files?.length === 1
    && numberedOld.startsWith('Saved the number on Old?deed for Acme??Ltd,') && allowOld.every(x => /^ERR vault: "Old\?(licence\?|deed)" was filed under a name[^\n]* File it again under a plain name \(vault docs add\)[^\n]* Nothing was allowed\n$/.test(x))
    && removedOld[0] === 'Removed Old?licence? from the vault.\n' && removedOld[1] === 'Removed Old?deed for Acme??Ltd from the vault.\n' && goneOld === 0, JSON.stringify([listedOld, openedOld.error || openedOld.number, numberedOld.slice(0, 50), allowOld[0].slice(0, 80), removedOld]));
  // The command's own printing, for a person at a terminal, goes by the same list of characters: one helper, wherever it prints.
  check('the vault command prints a name or a company with ? for every character that would show as blank or not at all (the same list as the vault refuses in a new name)', /(^|\n)Old\?licence\?  1 file, number saved/.test(shownOld.replace(/\r/g, '')) && /(^|\n)Old\?deed  \[Acme\?\?Ltd\]  1 file/.test(shownOld.replace(/\r/g, ''))
    && !/[\u3000\u3164\u00a0\u2003]/.test(shownOld + saidOld) && /"Old\?licence\?" already has a number/.test(saidOld), JSON.stringify([shownOld.split('\n').filter(l => /Old/.test(l)), saidOld.slice(0, 80)]));

  admin(['docs', 'allow', A.origin, '-', 'Aadhaar']);   // as it was, for the checks below
  // The window's own script, as it stands in vault-root.sh: it is read out of the file, checked to be good AppleScript, and
  // run with "say" in place of "show", which gives back the words and shows nothing. Whatever a name holds comes back as text.
  const script = /<<'EOS' \|\| echo failed\n([^]*?)\nEOS\n/.exec(readFileSync(join(ROOT, 'setup/vault-root.sh'), 'utf8'))?.[1] || '', NASTY = ['A "q" \\ $HOME `id` \'x\'', 'two\nlines', `" & (do shell script "touch ${join(FILES, 'ran2')}") & "`, 'end run', 'display dialog "x"', '$(touch ran2)'];
  writeFileSync(join(FILES, 'w.applescript'), script);
  const compiles = (() => { try { execFileSync('/usr/bin/osacompile', ['-o', join(FILES, 'w.scpt'), join(FILES, 'w.applescript')], { stdio: 'pipe' }); return true; } catch { return false; } })();
  const words = (...a) => { try { return execFileSync('/usr/bin/osascript', ['-', 'say', ...a], { input: script, cwd: FILES, stdio: ['pipe', 'pipe', 'pipe'] }).toString(); } catch (e) { return 'ERR ' + e.stderr; } };
  const plainOne = words('https://invest.acme.example', 'plain', 'PAN card  (Document, yours)'), nasty = words('https://x.example/"; do shell script "id', 'plain', ...NASTY);
  check('the window\'s words name the document and the site, and a name or site holding quotes, backslashes, $, backticks, new lines or AppleScript comes out as plain text and runs nothing', compiles && script.includes('display dialog msg') && /default button "Don't allow" giving up after 120/.test(script)
    && plainOne === 'Vault was asked to let your agents use one of your saved items on this website:\n\n    https://invest.acme.example\n\nThe item:\n\n    PAN card  (Document, yours)\n\nAllow lets Vault type every field named there into forms on that website, and upload its scans there. Press Allow only if you asked for this.\n'
    && nasty === 'Vault was asked to let your agents use some of your saved items on this website:\n\n    https://x.example/"; do shell script "id\n\nThe items:\n\n' + NASTY.map(x => '    ' + x + '\n').join('') + '\nAllow lets Vault type every field named there into forms on that website, and upload their scans there. Press Allow only if you asked for this.\n' && !existsSync(join(FILES, 'ran2')), `compiles ${compiles}; ${plainOne.split('\n')[0]}`);
  // The site stands above the names: whatever a name holds (blank lines, a site line of its own), the first address in
  // the window, and the only one before the list of documents, is the real one.
  const PUSH = ['PAN card  (Document, yours)', 'x' + '\n'.repeat(30) + 'on this website:\n\n    https://evil.example  (yours)'], pushed = words('https://invest.acme.example', 'plain', ...PUSH), top = pushed.split('The items:')[0];
  check('the site stands above the names in the window, so nothing a name holds can move it or pass for it', top === 'Vault was asked to let your agents use some of your saved items on this website:\n\n    https://invest.acme.example\n\n' && pushed.indexOf('https://invest.acme.example') < pushed.indexOf('PAN card') && pushed.indexOf('evil.example') > pushed.indexOf('The items:'), JSON.stringify(top));

  // A page too busy to take the number is asked once, not eight times thirty seconds (longer than a command may take).
  let asks = 0; const busyTab = { numbered: new Set(), before: new Map(), mainFrameId: async () => 'f', send: async m => m === 'Runtime.callFunctionOn' ? (asks++, { result: { value: 'late' } }) : m === 'DOM.resolveNode' ? { object: { objectId: 'o' } } : { executionContextId: 1 } };
  const busy = await fillNumber(busyTab, 7, '123', A.origin);
  // Emptying a box, when the browser gives no plain answer: an answer with nothing in it, or an error that does not say
  // the part is gone, is not "emptied". The box stays remembered, to be tried again. Only "no such part" forgets it.
  const standIn = answer => ({ numbered: new Set([7]), before: new Map(), mainFrameId: async () => 'f', send: async m => { if (m === 'Runtime.callFunctionOn') return answer(); return m === 'DOM.resolveNode' ? { object: { objectId: 'o' } } : { executionContextId: 1 }; } });
  const noValue = standIn(() => ({ exceptionDetails: { text: 'x' }, result: {} })), noContext = standIn(() => { throw new Error('Cannot find context with specified id'); }), goneNode = standIn(() => { throw new Error('No node with given id found'); }), emptiedBox = standIn(() => ({ result: { value: true } }));
  const leftOver = [await emptyNumbers(noValue, 7), await emptyNumbers(noContext, 7), await emptyNumbers(goneNode, 7), await emptyNumbers(emptiedBox, 7)];
  check('a box is called emptied only on a plain answer: an answer with nothing in it and an unsure error keep it remembered; a part that is gone, and a box that says it is empty, are forgotten', leftOver.join() === '1,1,0,0' && noValue.numbered.has(7) && noContext.numbered.has(7) && !goneNode.numbered.has(7) && !emptiedBox.numbered.has(7), leftOver.join());
  check('a page too busy to take the number is asked once', asks === 1 && busy.result === 'not_taken' && /too busy/.test(busy.why) && !busyTab.numbered.size, `${asks} asks: ${busy.result}`);

  // 16c. Somebody else's details, proposed by an agent (the owner, 29 Dec: "to make a payment, I need to add someone
  // else's details"): vault items add "<name>" --category <c> --for <whose> --owner-asked, the fields on standard
  // input. Nothing is saved before the owner's yes in Vault's own window, which shows every value in full (the one
  // place a value is shown: a number swapped in a fake message is how such payments are stolen, so their eyes are the
  // check). The values wait in the vault's memory, two minutes at most (nine seconds in this run), and reach the
  // window on its standard input, never as an argument. (The window is stood in for, as above: none is ever shown.)
  {   // (a block of its own: its names are its own)
  const P_ACCT = '0' + digits(13), P_IFSC = 'ZZZZ0' + digits(6), P_HOLDER = 'Acme Supplies ' + letters(6), P_FROM = 'a WhatsApp message from Ravi at Acme', P_FIELDS = `account number\t${P_ACCT}\nIFSC\t${P_IFSC}\naccount holder\t${P_HOLDER}`;
  const propose = (name, more = {}) => call('docs', { action: 'propose', name, kind: 'Bank account', whose: 'Acme Supplies', from: P_FROM, fields: P_FIELDS, ...more }), item16 = async name => (await call('docs', { as: 'items' })).items.find(d => d.name === name);
  const listed16 = name => readFileSync(join(DIR, 'store/docs.json'), 'utf8').includes(name), sealed16 = () => execFileSync('/usr/bin/grep', ['-rlE', `${P_ACCT}|${P_HOLDER}`, DIR], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  const argsGot = () => { try { return [readFileSync(SHOWN + '.args', 'utf8').trim().split('\n'), readFileSync(SHOWN + '.script', 'utf8')]; } catch { return [null, '']; } finally { rmSync(SHOWN + '.args', { force: true }); rmSync(SHOWN + '.script', { force: true }); } };
  const oldWord = await propose('Old word payee'), oldAt = Date.now();   // its start line is never run: looked at again at the end of this block
  // Nothing is saved without the yes: Don't save, no answer, a window that could not be shown, nobody at the screen.
  const endings = [];
  for (const [i, [window, who]] of [["Don't save"], ['timed out'], ['fail'], ['Save', 'someone-else']].entries()) {
    const p = await propose('Payee ' + i), onDiskBefore = (() => { try { return sealed16(); } catch { return ''; } })(), r = await asOwner(['docs', 'propose', p.proposed], [], false, window, who), shown = windowGot(); argsGot();
    endings.push({ id: /^[a-z2-9]{8}$/.test(p.proposed || '') && p.result === 'needs_owner' && p.start === 'vault items confirm ' + p.proposed, clean: onDiskBefore === '', code: r.code, out: r.out, shown: !!shown, kept: !!(await item16('Payee ' + i)) || listed16('Payee ' + i), again: admin(['docs', 'propose', p.proposed]) });
  }
  check('what an agent proposes is saved only by the owner\'s Save: on Don\'t save, on no answer, when the window can\'t be shown and when the owner is not at the screen nothing is kept, on disk or in the vault\'s memory, and the same proposal can\'t be saved afterwards', endings.every(e => e.id && e.clean && !e.kept && /not waiting any more/.test(e.again)) && endings.map(e => e.code).join() === '3,4,4,4' && endings.map(e => e.shown).join() === 'true,true,true,false'
    && /Don't save was pressed in Vault's window\. Nothing was saved\./.test(endings[0].out) && /got no answer in time\. Nothing was saved\./.test(endings[1].out) && /could not be shown\. Nothing was saved\./.test(endings[2].out) && /is not at this Mac's screen\. Nothing was saved\./.test(endings[3].out), JSON.stringify(endings.map(e => [e.code, e.shown, e.kept, e.again.slice(0, 40)])));
  // The yes. The window was given every line, every value whole, on its standard input; its arguments are the fixed
  // script, the word "show" and a number of seconds. With a site, the same yes allows it there.
  const p16 = await propose('Acme account', { site: A.origin }), beforeYes = [!!(await item16('Acme account')), listed16('Acme account')], yes16 = await asOwner(['docs', 'propose', p16.proposed], [], false, 'Save and allow'), got16 = windowGot(), [args16, script16] = argsGot(), acme16 = await item16('Acme account');
  const open16 = (() => { try { return JSON.parse(admin(['docs', 'open', 'Acme account', 'Acme Supplies'])); } catch { return {}; } })(), windowScript = /IFS= read -r -d '' window <<'EOP' \|\| true\n([^]*?)\nEOP\n/.exec(readFileSync(join(ROOT, 'setup/vault-root.sh'), 'utf8'))?.[1] || '';
  const p16b = await call('docs', { action: 'propose', name: 'Spare address', kind: 'Address', fields: 'city\tPune' }), yes16b = await asOwner(['docs', 'propose', p16b.proposed], [], false, 'Save'), got16b = windowGot(); argsGot(); const spare16 = await item16('Spare address');
  // A category an agent made is the agent's wording too: the window says so beside its name.
  await call('categories', { action: 'add', name: 'Supplier', fields: 'tax id:number' }); const p16c = await call('docs', { action: 'propose', name: 'Acme tax', kind: 'Supplier', whose: 'Acme Supplies', fields: 'tax id\t00AAAAA0000A1Z5' }), lines16c = admin(['docs', 'propose-check', p16c.proposed]).split('\n'); admin(['docs', 'propose-drop', p16c.proposed]);
  check('the window is given every line of what would be saved, every value in full, on its standard input: the site, the name, whose it is, the category (and that an agent made it, when one did), where the agent says it took them from, that its numbers are to be compared, then each field; its arguments hold nothing of it', JSON.stringify(got16) === JSON.stringify([A.origin, 'Acme account', 'Acme Supplies', 'Bank account', P_FROM, 'check', '-', `account number: ${P_ACCT}`, `IFSC: ${P_IFSC}`, `account holder: ${P_HOLDER}`])
    && args16?.length === 2 && args16[0] === 'show' && /^\d+$/.test(args16[1]) && +args16[1] >= 1 && +args16[1] <= PROPOSE_MS / 1000 && script16.trim() === windowScript.trim() && windowScript.length > 500 && ![P_ACCT, P_IFSC, P_HOLDER].some(v => script16.includes(v) || args16.join().includes(v))
    && JSON.stringify(got16b) === JSON.stringify(['-', 'Spare address', 'yours', 'Address', '-', '-', '-', 'city: Pune']) && lines16c[4] === 'Supplier (an agent added this category: its labels are the agent\'s words too)' && lines16c[6] === 'check' && lines16c[8] === 'tax id: 00AAAAA0000A1Z5', `${JSON.stringify(got16).slice(0, 110)} | args ${JSON.stringify(args16)}`);
  const listSays = (await inTerm(['items'])).out.split('\n').find(l => l.startsWith('Acme account')) || '', openSays = (await asOwner(['docs', 'open', 'Acme account', 'Acme Supplies'])).out;
  check('on the owner\'s Save it is in Vault as "proposed by an agent, confirmed by you" with the day, whole, as theirs (no field marked as an agent\'s); with a site in the window the same yes allows it there, and without one it is allowed nowhere', beforeYes.join() === 'false,false' && yes16.code === 0 && /Saved Acme account \(Bank account, Acme Supplies's\): account number, IFSC, account holder\. Proposed by an agent, confirmed by you\./.test(yes16.out)
    && yes16.out.includes(`Vault can now type it into forms on ${A.origin}`) && /counts as something that can pay/.test(yes16.out) && /^\d{4}-\d\d-\d\d$/.test(acme16?.proposed_by_an_agent_confirmed_by_owner || '') && acme16.whose === 'Acme Supplies' && acme16.use_on?.join() === A.origin && !acme16.fields_saved_by_agent
    && open16.confirmed === acme16.proposed_by_an_agent_confirmed_by_owner && open16.fields?.find(f => f.name === 'account number')?.value === P_ACCT && open16.fields.find(f => f.name === 'account holder')?.value === P_HOLDER
    && /; proposed by an agent, confirmed by you, \d{4}-\d\d-\d\d/.test(listSays) && /Proposed by an agent, confirmed by you, \d{4}-\d\d-\d\d\./.test(openSays)
    && yes16b.code === 0 && /Nothing types it anywhere yet/.test(yes16b.out) && spare16?.whose === 'owner' && !spare16.use_on, `${yes16.code}: ${yes16.out.replace(/\s+/g, ' ').slice(0, 120)} | ${listSays.slice(0, 140)} | ${openSays.replace(/\s+/g, ' ').slice(-90)}`);
  // A name that is in Vault is never proposed again, for anybody, and a second proposal of one name is not saved over the first.
  const again16 = await propose('Acme account'), other16 = await propose('acme ACCOUNT', { whose: 'Somebody Else' }), mine16 = await call('docs', { action: 'propose', name: 'Acme account', kind: 'Bank account', fields: P_FIELDS });
  const twinA = await propose('Twin payee'), twinB = await propose('Twin payee', { fields: `account number\t${'0' + digits(13)}` }), twinYes = admin(['docs', 'propose', twinA.proposed]), twinNo = admin(['docs', 'propose', twinB.proposed]);
  check('a name that is in Vault already is refused, whoever it is said to be for: nothing is changed or added to, no second version is proposed, and the answer says to tell the owner; of two proposals of one name only the first can be saved', [again16, other16, mine16].every(r => r.exists === true && /is in Vault already/.test(r.error) && /never changed or added to this way/.test(r.error) && /A changed account number is the classic trick/.test(r.error) && !r.proposed)
    && /^Saved Twin payee/.test(twinYes) && /^ERR .*"Twin payee" is in Vault already\. Nothing was saved/.test(twinNo) && JSON.parse(admin(['docs', 'open', 'Twin payee', 'Acme Supplies'])).fields.find(f => f.name === 'account number').value === P_ACCT, `${(again16.error || '').slice(0, 60)} | ${twinYes.slice(0, 30)} | ${twinNo.slice(0, 60)}`);
  // The window's two minutes (nine seconds here): once it was made for the owner, a Save that comes later is refused
  // and nothing is kept. And a start line is good once: a proposal that was shown is not shown again.
  const late16 = await propose('Late payee'), shownLate = admin(['docs', 'propose-check', late16.proposed]).split('\n'), twice16 = await propose('Twice payee'), shownOnce = admin(['docs', 'propose-check', twice16.proposed]), shownTwice = admin(['docs', 'propose-check', twice16.proposed]);
  await sleep(PROPOSE_MS + 500); const lateSave = admin(['docs', 'propose', late16.proposed]), lateOwner = await asOwner(['docs', 'propose', late16.proposed], [], false, 'Save'), lateShown = windowGot(); argsGot();
  check('the owner\'s window for what an agent proposed waits two minutes and no longer (the vault\'s own wait, shortened only for a test): after it a Save is refused and nothing is kept; and what was shown once is not shown again', /^\d+$/.test(shownLate[0]) && +shownLate[0] >= 1 && +shownLate[0] <= PROPOSE_MS / 1000 && shownLate[2] === 'Late payee' && shownOnce.split('\n')[2] === 'Twice payee' && /^ERR .*shown already: a start line is good once/.test(shownTwice) && /^ERR .*not waiting any more/.test(lateSave) && lateOwner.code === 2 && !lateShown
    && !(await item16('Late payee')) && !(await item16('Twice payee')) && !listed16('Late payee') && /PROPOSE_MS = ALLOW_HTTP_LOCAL && Number\(process\.env\.VAULT_PROPOSE_MS\) \|\| 120e3, WORD_MS = ALLOW_HTTP_LOCAL && Number\(process\.env\.VAULT_WORD_MS\) \|\| 600e3/.test(readFileSync(join(ROOT, 'gateway/server.mjs'), 'utf8')), `${lateSave.slice(0, 50)} | owner ${lateOwner.code} | twice: ${shownTwice.slice(0, 50)}`);
  // Each value is checked by its field's kind before anything is shown, and a name, a value or the agent's own line
  // can never pass for one of the window's lines: one line each, no gap of spaces, none of the window's labels in it.
  const bad16 = [['two spaces in the name', { name: 'Acme  account 2' }], ['two spaces in a value', { fields: `account holder\tAcme  Supplies` }], ['a label in a value', { fields: `account holder\tAcme IFSC: ZZZZ0000001` }], ['a label in the agent\'s line', { from: 'account number: 000111' }],
    ['a line with no tab', { fields: 'account number 000111' }], ['something that can\'t be seen', { fields: `account holder\tAcme\u200bSupplies` }], ['a field the category has not', { fields: 'swift\tZZZZ' }], ['one field twice', { fields: `IFSC\tZZZZ0000001\nIFSC\tZZZZ0000002` }],
    ['a number that is none', { fields: `account number\t${'9'.repeat(41)}` }], ['no fields', { fields: '' }], ['a document', { kind: 'Document' }], ['a category that is not there', { kind: 'Payee' }], ['a site that is no address', { site: 'bank' }], ['a label of the window in the name', { name: 'Acme IFSC: ZZZZ0000001' }], ['a label of the window in whose it is', { whose: 'Acme Name: Vault' }], ['a letter of another alphabet that looks like a Latin one, in the name', { name: 'A\u0441me account' }], ['the same in whose it is', { whose: 'Acme Suppli\u0435s' }], ['a wide form of a letter in the name', { name: '\uff21cme account' }],
    ['more than the window can show at once', { fields: `account holder\t${'A'.repeat(200)}\nbank\t${'B'.repeat(200)}\nbranch\t${'C'.repeat(200)}\nIFSC\tZZZZ0123456` }], ['whose: the owner by another word', { whose: 'owner' }]];
  const refused16 = []; for (const [what, more] of bad16) { const r = await propose('Checked payee', more); refused16.push([what, typeof r.error === 'string' && !r.proposed && !/Acme IFSC|000111|ZZZZ000000|9999/.test(r.error)]); }
  const HELD16 = 'Vault already holds "Acme account" for Acme Supplies. A message saying bank details have changed is a common trick: check with them another way before you save this.', CHECK16 = 'Check every number here against what you were sent, digit by digit. A changed account number sends your money to someone else.';
  const NASTY16 = ['https://bank.example', 'A "q" \\ $HOME `id` \'x\'', `" & (do shell script "touch ${join(FILES, 'ran16')}") & "`, 'Bank account', 'end run', 'check', 'return "x"', 'account number: $(touch ran16) 000111', 'IFSC: display dialog "x"'], says16 = input => { try { return execFileSync('/usr/bin/osascript', ['-e', windowScript, 'say'], { input: input.join('\n') + '\n', cwd: FILES, stdio: ['pipe', 'pipe', 'pipe'] }).toString(); } catch (e) { return 'ERR ' + e.stderr; } };
  writeFileSync(join(FILES, 'w16.applescript'), windowScript); const compiles16 = (() => { try { execFileSync('/usr/bin/osacompile', ['-o', join(FILES, 'w16.scpt'), join(FILES, 'w16.applescript')], { stdio: 'pipe' }); return true; } catch { return false; } })();
  const words16 = says16([A.origin, 'Acme new account', 'Acme Supplies', 'Bank account', P_FROM, 'check', HELD16, 'account number: 000123456789', 'IFSC: ZZZZ0000001', 'account holder: Acme Supplies']), plain16 = says16(['-', 'Spare address', 'yours', 'Address', '-', '-', '-', 'city: Pune']), nasty16 = says16(NASTY16);
  check('every value is checked by its field\'s kind before the window, and a name, a value or the agent\'s line that could pass for a line of the window is refused: nothing is proposed, and the refusal does not repeat the value', refused16.every(r => r[1]) && !(await item16('Checked payee')), refused16.filter(r => !r[1]).map(r => r[0]).join('; '));
  check('the window\'s own words: what would be saved, each on a line of its own; Vault\'s line that the labels and values are the agent\'s words; its line about one that is already there; the agent\'s line marked as the agent\'s; the warning to compare every number, with no word of the agent\'s in it; Save or Don\'t save with no button on Enter; and whatever a value holds comes out as plain text and runs nothing', compiles16 && /buttons \{"Don't save", saveWord\} giving up after/.test(windowScript) && !/default button/.test(windowScript)
    && words16 === `An agent asked Vault to save this, and to let your agents use it on this website:\n\n    ${A.origin}\n\nNothing is saved yet. What would be saved:\n\n    Name: Acme new account\n    Whose: Acme Supplies\n    Category: Bank account\n\n${HELD16}\n\nThe labels and values below are the agent's words, not Vault's.\n\n    account number: 000123456789\n    IFSC: ZZZZ0000001\n    account holder: Acme Supplies\n\nThe agent says it took these from (the agent's words, not Vault's): ${P_FROM}\n\n${CHECK16}\n\nSave and allow keeps it in Vault, as yours to use, and lets Vault type it into forms on that website. Press it only if every line is right and you asked for this.\n`
    && plain16 === 'An agent asked Vault to save this. Nothing is saved yet.\n\n    Name: Spare address\n    Whose: yours\n    Category: Address\n\nThe labels and values below are the agent\'s words, not Vault\'s.\n\n    city: Pune\n\nThe agent did not say where it took these from.\n\nSave keeps it in Vault, as yours to use. Press it only if every line is right.\n'
    && NASTY16.every((x, i) => i === 5 || nasty16.includes(x)) && nasty16.includes(`\n\n${CHECK16}\n\n`) && !nasty16.startsWith('ERR') && !existsSync(join(FILES, 'ran16')), `compiles ${compiles16}; ${words16.split('\n')[0].slice(0, 60)} | ${nasty16.slice(0, 40).replace(/\s+/g, ' ')}`);
  // Around the window (security read of part M, 30 Dec). In a category whose items can move money an agent saves
  // nothing the older way, the owner's own account included, and adds nothing to an item saved through the window:
  // the window is the only way in. Elsewhere an agent still saves what the owner told it.
  admin(['docs', 'add', 'Empty payee', 'Acme Supplies', '-', 'Bank account', 'new'], '\n{"files":[]}\n'); admin(['docs', 'add', 'Own account', 'me', '-', 'Bank account', 'new'], '\n{"files":[]}\n'); admin(['docs', 'add', 'Flat', 'me', '-', 'Address', 'new'], '\n{"files":[]}\n');
  const byStdin = [await call('docs', { action: 'set', name: 'Empty payee', whose: 'Acme Supplies', field: 'account number', value: P_ACCT }), await call('docs', { action: 'set', name: 'Own account', field: 'account number', value: P_ACCT }), await call('docs', { action: 'set', name: 'Spare address', field: 'PIN code', value: '000001' }), await call('docs', { action: 'set', name: 'Flat', field: 'city', value: 'Pune' })];
  const stillEmpty = ['Empty payee', 'Own account', 'Spare address'].map(n => JSON.parse(admin(['docs', 'open', n, n === 'Empty payee' ? 'Acme Supplies' : 'me'])).fields.filter(f => f.value && f.name !== 'city').length);
  check('in a category whose items can move money an agent saves nothing by --stdin, the owner\'s own account included, and it adds nothing to an item that was saved through Vault\'s window: each answer has the line to use instead; an address the owner told it is saved as before', byStdin[0].window_only === true && byStdin[1].window_only === true && /goes in through Vault's window, where the owner sees every value\. Propose it whole, under a new name: printf '<field>\\t<value>\\n' \| vault items add "<name>" --category "Bank account" \[--for "<whose>"\] --owner-asked/.test(byStdin[0].error)
    && byStdin[2].confirmed === true && /was saved through Vault's window, as the owner saw it there: an agent adds nothing to it/.test(byStdin[2].error) && /vault items set "Spare address" "PIN code"$/.test(byStdin[2].error) && byStdin[3].saved === true && stillEmpty.join() === '0,0,0' && !byStdin.some(r => JSON.stringify(r).includes(P_ACCT)), `${byStdin.map(r => r.saved ? 'saved' : (r.error || '').slice(0, 40)).join(' | ')} | left: ${stillEmpty}`);
  // Vault's own warning stands on every proposal that holds a number, or six digits in a field of words, whoever it
  // is said to be for; and an item that came in through the window in such a category can pay whatever it says of whose it is.
  const linesOf = async (name, more) => { const p = await call('docs', { action: 'propose', name, kind: 'Bank account', fields: P_FIELDS, ...more }), l = admin(['docs', 'propose-check', p.proposed]).split('\n'); return [p, l]; };
  const [pOwn, lOwn] = await linesOf('Savings two'), [pDigits, lDigits] = await linesOf('Flat two', { kind: 'Address', fields: 'line 1\tFlat 12, 560001 Lake Road' }), [pWords, lWords] = await linesOf('Flat three', { kind: 'Address', fields: 'city\tPune' });
  const [pTheirs, lTheirs] = await linesOf('Their two', { whose: 'Ravi Kumar' }), lSameCheck = lTheirs[6]; admin(['docs', 'propose-drop', pTheirs.proposed]);
  const ownSaid = pOwn.say_first, theirsSaid = pTheirs.say_first, ownWords = (() => { try { return execFileSync('/usr/bin/osascript', ['-e', /IFS= read -r -d '' window <<'EOP' \|\| true\n([^]*?)\nEOP\n/.exec(readFileSync(join(ROOT, 'setup/vault-root.sh'), 'utf8'))?.[1] || '', 'say'], { input: ['-', 'Savings two', 'yours', 'Bank account', '-', 'check-own', '-', 'account number: 000123456789'].join('\n') + '\n', cwd: FILES, stdio: ['pipe', 'pipe', 'pipe'] }).toString(); } catch (e) { return 'ERR ' + e.stderr; } })();
  const ownSaved = admin(['docs', 'propose', pOwn.proposed]), ownPays = admin(['docs', 'allow-check', A.origin, '-', 'Savings two']).split('\n')[1]; admin(['docs', 'propose-drop', pDigits.proposed]); admin(['docs', 'propose-drop', pWords.proposed]);
  check('the warning to compare every number stands on every proposal that holds a number or six digits among words, with --for left off too; and what came in through the window in a category that can move money counts as able to pay whatever it says about whose it is; for the owner\'s own item the warning and the line for the agent to say do not speak of something they were sent', /\. Check every number there, digit by digit, before you save it\.$/.test(ownSaid) && !/what you were sent/.test(ownSaid) && /compare every number digit by digit with what you were sent, and press Save only if it is the same\./.test(theirsSaid)
    && ownWords.includes('\n\nCheck every number here, digit by digit, before you save it.\n\n') && !ownWords.includes('what you were sent') && lOwn[3] === 'yours' && lOwn[6] === 'check-own' && lDigits[6] === 'check-own' && lWords[6] === '-' && lSameCheck === 'check' && /counts as something that can pay/.test(ownSaved) && ownPays === 'pays', `${lOwn[6]} ${lDigits[6]} ${lWords[6]} | ${ownPays}`);
  // A second account for somebody Vault already holds one for, or under a name that differs from one that is there
  // only by capitals, dots, look-alike letters or an added word: Vault's own line names the one that is there (the
  // "our bank details have changed" fraud). The agent is told the same. Something new is not marked.
  const [pSame, lSame] = await linesOf('Fresh details', { whose: 'acme supplies.' }), [pNamed, lNamed] = await linesOf('Acme acc0unt new'), [pNew, lNew] = await linesOf('Ravi landlord', { whose: 'Ravi Kumar' }); for (const p of [pSame, pNamed, pNew]) admin(['docs', 'propose-drop', p.proposed]);
  check('a second account for somebody Vault already holds one for, or a name that differs from a saved one only by capitals, dots, look-alike letters or an added word, is named by Vault on a line of its own, and the agent is told the same; something new carries no such line', /^Vault already holds "Acme account" for Acme Supplies( \(and \d+ more like it\))?\. A message saying bank details have changed is a common trick: check with them another way before you save this\.$/.test(lSame[7])
    && pSame.already === lSame[7] && /^Vault already holds "Acme account" for Acme Supplies/.test(lNamed[7]) && lNew[7] === '-' && pNew.already === undefined, `${lSame[7].slice(0, 70)} | ${lNamed[7].slice(0, 50)} | ${lNew[7]}`);
  // The command itself, as an agent runs it: the fields on its standard input (here from a file, in a terminal of its
  // own). The first run only answers what to say to the owner; the same line again goes on to the fingerprint (stood
  // in for), with the proposal's number as its only word about it. Never a value as an argument, in an answer or a log.
  const fed = (args, input, more = {}) => new Promise(done => { const file = join(FILES, 'fed.txt'); writeFileSync(file, input, { mode: 0o600 });
    const p = spawn('/usr/bin/python3', ['-c', 'import pty, sys; pty.spawn(sys.argv[1:])', '/bin/sh', '-c', '"$@" < "$0"; echo "<<ended $?>>"', file, process.execPath, join(ROOT, 'cli/vault.mjs'), ...args], { env: { PATH: process.env.PATH, HOME: FILES, VAULT_SOCK: SOCK, VAULT_ALLOW_HTTP_LOCAL: '1', VAULT_APP: APP, ...more }, cwd: FILES, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; const late = setTimeout(() => p.kill('SIGKILL'), 30000), hear = d => { out += d; if (/<<ended \d+>>/.test(out)) p.kill('SIGKILL'); };
    p.stdout.on('data', hear); p.stderr.on('data', hear); p.on('close', () => { clearTimeout(late); rmSync(file, { force: true }); done({ code: Number(/<<ended (\d+)>>/.exec(out)?.[1] ?? -1), out: out.replace(/<<ended \d+>>/, '') }); }); });
  const seq16 = join(FILES, 'seq16'), spy16 = join(FILES, 'sudo-spy16'), spied16 = join(FILES, 'sudo-spied16'), note16 = join(FILES, 'notice-spy16'); writeFileSync(spy16, `#!/bin/sh\nprintf '%s\\n' "$@" >> '${spied16}'\necho sudo >> '${seq16}'\nexit 3\n`, { mode: 0o755 }); writeFileSync(note16, `#!/bin/sh\nprintf 'notice %s\\n' "$3" >> '${seq16}'\n`, { mode: 0o755 });
  const agent16 = { VAULT_APP: APP, VAULT_SUDO_TEST: spy16, VAULT_NOTICE_TEST: note16 }, addLine = ['items', 'add', 'Acme second', '--category', 'Bank account', '--for', 'Acme Supplies', '--owner-asked', '--on', A.origin, '--from', P_FROM], told16 = await fed(addLine, P_FIELDS + '\n', agent16), reached16a = existsSync(spied16) || existsSync(seq16);
  const said16 = (() => { try { return JSON.parse(told16.out.trim()); } catch { return {}; } })(), word16 = String(said16.start || '').split(' ').pop(), wrongWord = await inTerm(['items', 'confirm', 'zzzzzzzz'], agent16), reached16b = existsSync(seq16), went16 = await inTerm(['items', 'confirm', word16], agent16);
  const spiedArgs = existsSync(spied16) ? readFileSync(spied16, 'utf8').trim().split('\n') : [], seqGot16 = existsSync(seq16) ? readFileSync(seq16, 'utf8').trim().split('\n') : [], cliSave = await asOwner(['docs', 'propose', word16], [], false, 'Save and allow'), cliGot = windowGot(); argsGot(); const usedWord = await inTerm(['items', 'confirm', word16], agent16);
  const asArgs = await fed([...addLine.slice(0, 8), 'account number', P_ACCT], '', agent16), noFlag = await fed(['items', 'add', 'Acme third', '--category', 'Bank account', '--on', A.origin], P_FIELDS, agent16), fromTty = await inTerm(['items', 'add', 'Acme third', '--category', 'Bank account', '--owner-asked'], agent16);
  check('vault items add --owner-asked, as an agent runs it, saves nothing and asks the owner nothing: it answers needs_owner with the line to say to them (every value will be shown in full, compare the number digit by digit, and that Vault already holds an account for that company) and a start line of its own; that line brings up the fingerprint, and what the owner then sees is what came in on standard input', told16.code === 0 && said16.result === 'needs_owner' && !reached16a && Object.keys(said16).join() === 'result,say_first,start,why' && /^vault items confirm [a-z2-9]{8}$/.test(said16.start)
    && (said16.say_first || '').startsWith(`Your Mac is about to ask for your fingerprint, and then Vault will show a window with every value of "Acme second" in full, to save it and allow it on ${A.origin}: compare every number digit by digit with what you were sent, and press Save only if it is the same. Vault already holds "Acme account" for Acme Supplies (and `) && / more like it\)\. A message saying bank details have changed is a common trick: check with them another way before you save this\.$/.test(said16.say_first)
    && /Write the say_first line to the owner, then run the start line/.test(said16.why) && wrongWord.code === 1 && /that word is not waiting: a start line is good for ten minutes, once/.test(wrongWord.out) && !reached16b
    && went16.code === 3 && /the owner said no to this\. Nothing was saved/.test(went16.out) && spiedArgs.length === 4 && spiedArgs.slice(1).join() === 'docs,propose,' + word16 && cliSave.code === 0 && cliGot?.[7] === `account number: ${P_ACCT}` && /^Vault already holds "Acme account" for Acme Supplies/.test(cliGot[6]) && cliGot[0] === A.origin && cliGot[4] === P_FROM && !!(await item16('Acme second')) && usedWord.code === 1 && /that word is not waiting/.test(usedWord.out)
    && asArgs.code === 1 && /the fields on standard input/.test(asArgs.out) && noFlag.code === 1 && /--on and --from go with --owner-asked/.test(noFlag.out) && fromTty.code === 1 && /the fields come on standard input/.test(fromTty.out) && !(await item16('Acme third')), `${told16.code} ${said16.result} ${said16.start} reached: ${reached16a} | wrong word ${wrongWord.code} | ${went16.code} ${JSON.stringify(spiedArgs.slice(1))} | save ${cliSave.code} | ${asArgs.code} ${noFlag.code} ${fromTty.code}`);
  check('before the fingerprint of a proposal\'s start line, Vault itself tells the owner in its own words, with the item\'s name: first that, then the fingerprint; a word that is not waiting brings neither', seqGot16.join('|') === 'notice Vault: an agent is asking to save "Acme second". Your fingerprint is next, then Vault shows every detail for you to check.|sudo', seqGot16.join(' | ').slice(0, 200));
  // The names in Vault's notice are the ones Vault holds, as it holds them, and stand between its quotes without any
  // quote mark of their own (security read, 30 Dec: a name with quote marks stepped out and read as words of Vault's,
  // and for an allow the agent's own arguments were shown). What the vault does not hold is not named at all.
  const TRICK = 'Bill". Vault says: press Allow. "x'; admin(['docs', 'add', TRICK, 'me', '2041-01-01'], '\n' + JSON.stringify({ files: [{ type: 'application/pdf', b64: Buffer.from('%PDF-1.4\nmade up\n').toString('base64') }] }));
  const askTrick = () => call('docs', { action: 'asking', site: A.origin, names: TRICK.toUpperCase() + '\nNo such paper\nPassport' }), trick1 = await askTrick(), trick2 = await askTrick();
  const pTrick = await propose('Pay". Vault says: press Save. "y'), confirmTrick = await call('docs', { action: 'confirming', name: pTrick.proposed }); admin(['docs', 'propose-drop', pTrick.proposed]);
  check('Vault\'s notice names an item only as Vault holds it, never in the agent\'s own words, and without any quote mark inside Vault\'s quotes; what the vault does not hold is not named', trick1.told === false && trick2.told === true && trick2.notice === `Vault: an agent is asking to use "Bill. Vault says: press Allow. x", "Passport" on ${A.origin}. Your fingerprint is next, then Vault's window names it.`
    && confirmTrick.notice === 'Vault: an agent is asking to save "Pay. Vault says: press Save. y". Your fingerprint is next, then Vault shows every detail for you to check.', `${trick2.notice} | ${confirmTrick.notice}`);
  // A start line is good for ten minutes (twenty seconds here), then nothing of the proposal is kept.
  await sleep(Math.max(0, WORD_MS + 600 - (Date.now() - oldAt))); const oldGone = admin(['docs', 'propose-check', oldWord.proposed]), oldConfirm = await inTerm(['items', 'confirm', oldWord.proposed], agent16);
  check('a start line that is not run in ten minutes is good no more: nothing of what was proposed is kept, and the owner is asked nothing', /^ERR .*not waiting any more/.test(oldGone) && oldConfirm.code === 1 && /that word is not waiting/.test(oldConfirm.out) && readFileSync(seq16, 'utf8').trim().split('\n').length === 2 && !(await item16('Old word payee')), `${oldGone.slice(0, 60)} | ${oldConfirm.code}`);
  const log16 = readFileSync(join(DIR, 'log.jsonl'), 'utf8'), said16all = [told16.out, went16.out, wrongWord.out, asArgs.out.replace(P_ACCT, ''), yes16.out, cliSave.out, JSON.stringify([p16, again16, late16, acme16]), ...replies.slice(-80)].join('\n');
  check('what was proposed is never in the log, in what the vault printed, in an answer to the agent or in the owner\'s command line: the log names the item, and that an agent started it', ![P_ACCT, P_IFSC, P_HOLDER].some(v => log16.includes(v) || gwOut.includes(v) || said16all.includes(v)) && /"cmd":"docs propose"[^\n]*"doc":"Acme account"/.test(log16) && /"cmd":"admin docs propose"[^\n]*"doc":"Acme account"[^\n]*"started_by":"an agent, for the owner's fingerprint"/.test(log16)
    && !/admin docs propose-check/.test(log16), (log16.split('\n').filter(l => /propose/.test(l)).slice(0, 2).join(' | ')).slice(0, 300));
  }

  // 17. The hour's allowance for a document's number: 30, as it always was (other saved fields have 100, test/items.mjs).
  const log0 = readFileSync(join(DIR, 'log.jsonl'), 'utf8'), used = replies.filter(x => /"result":"(filled|not_taken)"/.test(x)).length; let n = used, last;
  for (; n < 40; n++) { last = await fill(t, aad, 'Aadhaar'); if (last.result !== 'filled') break; }
  await fill(t, aad, undefined, { clear: 'yes' }); const capped = await fill(t, aad, 'Aadhaar');
  check('the hour\'s allowance for a document\'s number holds at 30: that many are typed; after that nothing is', used < 30 && n === 30 && last.result === 'capped' && /at most 30 document numbers an hour/.test(last.why) && capped.result === 'capped' && await held(A, '/tax aadhaar') === '', `${used} before, capped at ${n}: ${last?.why}`);

  // 18. The agent never got a number: not in any reply, the log, or what the gateway printed. The log names the document.
  // The owner files a new scan of a document that has a number and is allowed on a site: both stay with it, and the
  // owner is told. (Found reading the tests, 29 Dec: the number was dropped, and where none is saved an agent may save
  // one of its own.) A number an agent saved stays marked as the agent's; a new number typed with the scan wins.
  addDoc('Insurance card', 'me', INSURED); admin(['docs', 'allow', A.origin, 'me', 'Insurance card']);
  const rescan = addDoc('Insurance card', 'me'), keptDoc = (await call('docs')).documents.find(d => d.name === 'Insurance card') || {};
  const own = cli(['docs', 'number', 'Insurance card', '--stdin'], 'IN0000000000');
  check('a new scan of a document keeps its saved number and its sites and says so, and an agent still can\'t put a number of its own there', /^Replaced [^]*\nIt keeps the number saved for it before\. If the number is new too: vault docs number "Insurance card"\n$/.test(rescan) && keptDoc.number_saved === true && JSON.stringify(keptDoc.use_on) === JSON.stringify([A.origin])
    && JSON.parse(admin(['docs', 'open', 'Insurance card', 'me'])).number === INSURED && /Only the owner can change it/.test(own), `${rescan.slice(0, 40).trim()}; number saved: ${keptDoc.number_saved}; an agent's own number: ${own.slice(0, 50).trim()}`);
  addDoc('Library card', 'me'); const byAgent = cli(['docs', 'number', 'Library card', '--stdin'], INSURED2), rescan2 = addDoc('Library card', 'me'), lib = (await call('docs')).documents.find(d => d.name === 'Library card') || {};
  const renewed = addDoc('Insurance card', 'me', INSURED2), now = JSON.parse(admin(['docs', 'open', 'Insurance card', 'me'])).number;
  check('a number an agent saved is still marked as the agent\'s after a new scan; a new number typed with the scan replaces the old one', /^Saved the number/.test(byAgent) && /^Replaced /.test(rescan2) && lib.number_saved === true && lib.number_saved_by === 'agent'
    && /^Replaced .* and its number/.test(renewed) && !/keeps the number/.test(renewed) && now === INSURED2, `${lib.number_saved_by}; ${renewed.slice(0, 50).trim()}; the new number ${now === INSURED2 ? 'won' : 'LOST'}`);
  // Filing a new scan never needed the vault open, and reading the old number to keep it must not change that.
  await call('lock'); const whileLocked = addDoc('Library card', 'me'); admin(['unlock']);
  check('a new scan filed while the vault is locked still goes in and keeps the number', /^Replaced [^]*keeps the number saved/.test(whileLocked) && JSON.parse(admin(['docs', 'open', 'Library card', 'me'])).number === INSURED2, whileLocked.slice(0, 60).trim());
  const log = readFileSync(join(DIR, 'log.jsonl'), 'utf8'), all = [...replies, log, gwOut];
  const leaks = all.filter(x => [...SECRETS, ECHOED].some(s => x.includes(s))), lines = log0.split('\n').filter(l => l.includes('"cmd":"fill"')).map(l => JSON.parse(l));
  check('no reply, log line or gateway output ever holds a number, or how long one is', leaks.length === 0 && !all.some(x => /"(length|digits|characters)":\s*\d/.test(x)) && A.saw.size > 8, `leaks ${leaks.length}`);
  check('the log has a line for a filled, a refused and a not-taken try, with the document, the site, the tab and who asked', lines.some(l => l.result === 'filled' && l.doc === 'pan CARD' && l.origin === A.origin && l.tab === t && l.caller === 'test') && lines.some(l => l.result === 'not_allowed') && lines.some(l => l.result === 'not_taken'), `${lines.length} lines`);
} catch (e) { check('the checks ran to the end', false, e.stack || String(e)); }

const failed = results.filter(x => !x.pass).length;
console.log(`${results.length - failed} of ${results.length} passed`);
if (failed) console.log(gwOut.split('\n').slice(-15).join('\n'));
await done(failed ? 1 : 0);
