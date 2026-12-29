// vault items and vault categories: anything the owner saves that is not a login (a card, an address, their own details,
// a document) sits in a category, which is data, and has named fields. The vault types one field into one box, picks it
// in a dropdown or sets a date box, and the agent never gets it. And the pay stop: a second look before a button is
// pressed while a card is in a form. Run end to end against fake forms on this Mac (test/forms.mjs: a checkout, an
// older checkout with dropdowns, an address form), with a gateway of its own.
// Exits non-zero if any check fails.
//   TEST_DIR=<empty scratch folder> node test/items.mjs
import { spawn, execFileSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startForms } from './forms.mjs';
import { toSave, toType, fieldSpec } from '../gateway/items.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = process.env.TEST_DIR; if (!DIR) { console.error('set TEST_DIR'); process.exit(2); }
const SOCK = join(homedir(), `.avti-${process.pid}.sock`);
const results = [], replies = [];
const check = (name, pass, detail = '') => { results.push({ name, pass }); console.log((pass ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise(done => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => done(p)); }); });
const digits = n => Array.from({ length: n }, () => randomInt(10)).join(''), letters = n => Array.from({ length: n }, () => 'abcdefghjklmnpqrstuvwxyz'[randomInt(24)]).join(''), two = n => String(n).padStart(2, '0');
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// Made-up values of the real shapes, new on every run. The card number starts with 0, which no real card does.
const CARD = '0' + digits(15), CARD_SAVED = CARD.replace(/(.{4})(?=.)/g, '$1 '), MM = two(1 + randomInt(12)), YY = String(31 + randomInt(6)), EXPIRY = `${MM}/${YY}`;
const HOLDER = 'Asha ' + letters(7), STREET = `${1 + randomInt(98)}, ${letters(6)} Lake View Road, 2nd Cross`, CITY = 'Zed' + letters(6), PIN = '0' + digits(5), PHONE = '90000' + digits(5), MAIL = letters(8) + '@site.example';
const DOB = { d: two(1 + randomInt(28)), m: two(1 + randomInt(12)), y: String(1961 + randomInt(30)) }, DOB_TYPED = `${DOB.d}-${DOB.m}-${DOB.y}`, DOB_ISO = `${DOB.y}-${DOB.m}-${DOB.d}`;
const MEMBER = 'ZM-' + digits(9), TIER = 'Tier ' + letters(6), GIVEN = 'Given ' + letters(8);   // a category of the owner's own, and a value "the owner gave the agent"
// What may never be in an answer, the log or the gateway's output. Short ones (a security code, an expiry, a PIN) are
// searched for with the page refs, tab numbers, ports and times taken out first: those are small numbers too.
let CVC = digits(4);
const LONG = () => [CARD, CARD_SAVED, HOLDER, HOLDER.toUpperCase(), STREET, CITY, PHONE, MAIL, DOB_TYPED, DOB_ISO, `${DOB.d}/${DOB.m}/${DOB.y}`, MEMBER, MEMBER.replace(/\W/g, ''), TIER, GIVEN].flatMap(s => [s, s.toLowerCase(), encodeURIComponent(s)]);
const SHORT = () => [CVC, PIN, PIN.replace(/(...)/, '$1 '), EXPIRY, `${MM} / ${YY}`, `20${YY}-${MM}`, `${MM}/20${YY}`];
const scrub = t => String(t).replace(/"ts":"[^"]*"/g, '').replace(/127\.0\.0\.1:\d+/g, '').replace(/\[\d+\] /g, '').replace(/"(?:ref|tab|opened_by)":\d+/g, '').replace(/(?:ref|tab)=\d+/g, '').replace(/\bref \d+/g, '');

// Two sites: one the owner allows, and another one.
let B = { origin: '' }; const A = await startForms(() => B.origin); B = await startForms();
while ([A.origin, B.origin].some(o => o.includes(CVC)) || /^(?:19|20)/.test(CVC)) CVC = digits(4);   // not a port of these two sites, and not a year

mkdirSync(DIR, { recursive: true, mode: 0o700 });
const env = { ...process.env, VAULT_DIR: DIR, VAULT_SOCK: SOCK, VAULT_ALLOW_HTTP_LOCAL: '1', VAULT_CALLER: 'test', VAULT_CODES_PORT: String(await freePort()), VAULT_CHROME_PORT: String(await freePort()) };
const gw = spawn('node', [join(ROOT, 'gateway/server.mjs')], { env });
let gwOut = ''; gw.stdout.on('data', d => gwOut += d); gw.stderr.on('data', d => gwOut += d);
for (let i = 0; i < 360 && !gwOut.includes('gateway ready') && gw.exitCode === null; i++) await sleep(250);
const FILES = DIR.replace(/\/?$/, '') + '-files';
const done = async code => { gw.kill('SIGTERM'); await sleep(1500); A.close(); B.close(); rmSync(DIR, { recursive: true, force: true }); rmSync(FILES, { recursive: true, force: true }); rmSync(SOCK, { force: true }); process.exit(code); };
if (!gwOut.includes('gateway ready')) { console.error('gateway did not start:\n' + gwOut); await done(1); }

function call(cmd, args = {}) {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(SOCK, () => c.write(JSON.stringify({ cmd, caller: 'test', ...args }) + '\n'));
    let out = ''; c.on('data', d => out += d); c.on('end', () => { replies.push(out); try { resolve(JSON.parse(out)); } catch (e) { reject(e); } }); c.on('error', reject);
  });
}
// The owner's channel, and the vault command itself as an agent runs it (no terminal, nothing installed).
const admin = (args, input) => { try { return execFileSync('node', [join(ROOT, 'cli/vault-admin.mjs'), ...args], { env, input: input ?? '', maxBuffer: 64 << 20, stdio: ['pipe', 'pipe', 'pipe'] }).toString(); } catch (e) { return 'ERR ' + String(e.stderr || e.message); } };
const cli = (args, input = '') => { try { const out = execFileSync('node', [join(ROOT, 'cli/vault.mjs'), ...args], { env: { ...env, VAULT_APP: '' }, input, stdio: ['pipe', 'pipe', 'pipe'] }).toString(); replies.push(out); return out; } catch (e) { replies.push(String(e.stderr || '')); return 'ERR ' + String(e.stderr || e.message); } };
const refOf = (view, re) => { const m = re.exec(view.page || ''); return m ? Number(m[1]) : null; };
const at = async (t, url, ...boxes) => { await call('goto', { tab: t, url }); const view = await call('see', { tab: t }); return [view, ...boxes.map(re => refOf(view, re))]; };
const box = name => new RegExp(`\\[(\\d+)\\] (?:textbox|spinbutton|combobox|Date|DateTime) "${name}`);
const held = async (site, key) => { await sleep(300); return site.saw.get(key); };   // what that box of that page holds now
const fill = (t, ref, item, field, more = {}) => call('fill', { tab: t, ref, item, field, ...more });
const newItem = (name, kind, whose = 'me') => admin(['docs', 'add', name, whose, '-', kind], '\n{"files":[]}\n'), set = (name, field, value, whose = 'me') => admin(['docs', 'set', name, whose, field], value);
const opened = (name, whose = 'me') => { try { const o = JSON.parse(admin(['docs', 'open', name, whose])); return { number: o.number, ...Object.fromEntries(o.fields.map(f => [f.name, f.value])) }; } catch { return {}; } };
const listed = async name => (await call('docs', { as: 'items' })).items.find(d => d.name === name);

try {
  // 1. Categories are data. The ones Vault starts with are listed with their fields; anyone adds a new one, or new
  // fields to one that is there; nothing that is there is changed.
  const first = (await call('categories')).categories, card0 = first.find(c => c.name === 'Card');
  check('the categories Vault starts with are listed with their fields and kinds, and a card is one that can pay', first.map(c => c.name).join() === 'Document,Card,Address,Bank account,Personal details' && card0.can_pay === true && !first.find(c => c.name === 'Address').can_pay
    && JSON.stringify(card0.fields) === JSON.stringify([{ name: 'number', type: 'number', hidden: true }, { name: 'expiry', type: 'month' }, { name: 'security code', type: 'number', hidden: true }, { name: 'name on card', type: 'text' }]), first.map(c => `${c.name}: ${c.fields.length}`).join(', '));
  const made = cli(['categories', 'add', 'Loyalty card', 'number:number:hidden', 'member since:date', 'tier']), more = cli(['categories', 'add', 'card', 'billing PIN:number', 'EXPIRY:text']), again = cli(['categories', 'add', 'loyalty CARD', 'tier:number']);
  const now = (await call('categories')).categories, loyal = now.find(c => c.name === 'Loyalty card'), card1 = now.find(c => c.name === 'Card');
  check('an agent adds a category of its own, and a new field to one that is there, with no Touch ID; a field that is there keeps its kind', /^Added the category Loyalty card: number, member since, tier\./.test(made) && /^Added to Card: billing PIN\./.test(more) && /nothing was added/.test(again)
    && loyal.added_by === 'agent' && loyal.fields.map(f => `${f.name}:${f.type}`).join() === 'number:number,member since:date,tier:text' && card1.fields.map(f => f.name).join() === 'number,expiry,security code,name on card,billing PIN' && card1.fields[1].type === 'month' && card1.fields[4].added_by === 'agent', `${made.split('\n')[0]} | ${more.split('\n')[0]} | ${again.split('\n')[0]}`);
  const BAD = [['x', 'a:nope'], ['x', 'a:number', 'A'], ['x'], ['', 'a'], ['A name that is far too long for a category', 'a'], ['Wide\u3000name', 'a'], ['x', 'un\u200bseen'], ['x', 'f'.repeat(31)], ['off', 'a'], ['x', ...Array.from({ length: 21 }, (_, i) => 'f' + i)]];
  const bad = BAD.map(([name, ...f]) => call('categories', { action: 'add', name, fields: f.join('\n') })), badSaid = await Promise.all(bad);
  check('a category or a field with a name that is not plain, a kind the vault does not know, the same field twice, no field at all, or more than 20 fields is not added', badSaid.every(r => typeof r.error === 'string') && (await call('categories')).categories.length === 6, badSaid.map(r => (r.error || 'ADDED').slice(0, 28)).join(' | '));
  // Only the owner says that a category can pay, and only the owner removes one, and not while something is saved in it.
  const sneaky = await call('categories', { action: 'add', name: 'Gift card', fields: 'code:number:hidden', pays: true, can_pay: true }), ownPays = admin(['categories', 'add', 'pays', 'Debit card', 'number:number:hidden', 'expiry:month']), marked = admin(['categories', 'add', 'pays', 'Gift card']);
  const cats = (await call('categories')).categories, gone = admin(['categories', 'remove', 'Loyalty card']), back = cli(['categories', 'add', 'Loyalty card', 'number:number:hidden', 'member since:date', 'tier']);
  check('a category can pay only when the owner said so: an agent\'s "pays" is not taken, the owner\'s is', sneaky.created === true && sneaky.can_pay === false && cats.find(c => c.name === 'Debit card').can_pay === true && cats.find(c => c.name === 'Debit card').added_by === undefined && /^Gift card: no new field/.test(marked) && /Its items can pay/.test(marked) && (await call('categories')).categories.find(c => c.name === 'Gift card').can_pay === true, `${JSON.stringify(sneaky).slice(0, 80)} | ${marked.split('\n')[0]}`);
  newItem('Coffee club', 'Loyalty card');
  const used = admin(['categories', 'remove', 'loyalty card']), starter = admin(['categories', 'remove', 'Address']), ownPart = admin(['categories', 'remove', 'Card']), unknownCat = admin(['categories', 'remove', 'No such']), agentRm = await call('categories', { action: 'remove', name: 'Gift card' });
  check('the owner removes a category only while nothing is saved in it; one Vault starts with stays, and an agent removes none', /^Removed the category Loyalty card\./.test(gone) && /^Added the category/.test(back) && /^ERR vault: 1 item is saved in the category Loyalty card/.test(used) && /^ERR .*one of the categories Vault starts with/.test(starter) && /as far as it was yours/.test(ownPart) && /^ERR .*no category called/.test(unknownCat)
    && typeof agentRm.error === 'string' && (await call('categories')).categories.map(c => c.name).join() === 'Document,Card,Address,Bank account,Personal details,Gift card,Debit card,Loyalty card' && (await call('categories')).categories.find(c => c.name === 'Card').fields.length === 4, `${used.slice(0, 50)} | ${starter.slice(0, 50)} | ${ownPart.trim().slice(0, 60)}`);

  // 2. Items. An agent files a new one with nothing in it (a card and an address have no scan); a document still needs its scan.
  const viaCli = cli(['items', 'add', 'Travel card', '--category', 'card']), twice = cli(['items', 'add', 'travel card', '--category', 'Card']), noCat = cli(['items', 'add', 'Thing', '--category', 'No such']), noScan = cli(['items', 'add', 'Paper', '--category', 'Document']), bare = cli(['items', 'add', 'Paper']);
  const travel = await listed('Travel card');
  check('an agent files a new item in a category, with nothing in its fields; not one that is there, not in a category that is not, and a document not without its scan', /^Saved Travel card \(Card\)\. Nothing is saved in its fields yet \(number, expiry, security code, name on card\)/.test(viaCli) && /there is already a document called "travel card"/.test(twice) && /no category called "No such"/.test(noCat) && /give one to ten files/.test(noScan) && /say what it is with --category/.test(bare)
    && travel.category === 'Card' && travel.files === 0 && travel.fields_saved.length === 0 && travel.fields_missing.join() === 'number,expiry,security code,name on card' && !(await listed('Thing')) && !(await listed('Paper')), `${viaCli.split('\n')[0]} | ${twice.slice(0, 50)} | ${noScan.slice(0, 40)}`);
  // The owner saves each field (here on the owner's channel; the prompts themselves are tried further down).
  newItem('Main card', 'Card'); const saved = [set('Main card', 'number', CARD_SAVED), set('Main card', 'expiry', EXPIRY), set('Main card', 'SECURITY code', CVC), set('Main card', 'name on card', HOLDER)];
  newItem('Home', 'Address'); for (const [f, v] of [['full name', HOLDER], ['phone', PHONE], ['line 1', STREET], ['city', CITY], ['state', 'karnataka'], ['PIN code', PIN.replace(/(...)/, '$1 ')], ['country', 'India']]) saved.push(set('Home', f, v));
  newItem('Me', 'Personal details'); saved.push(set('Me', 'date of birth', DOB_TYPED), set('Me', 'email', MAIL)); newItem('Far away', 'Address'); saved.push(set('Far away', 'state', 'Atlantis'), set('Far away', 'line 1', 'x'.repeat(150)));
  set('Coffee club', 'number', MEMBER); set('Coffee club', 'tier', TIER); set('Coffee club', 'member since', `${DOB.d}/${DOB.m}/2019`);
  const got = opened('Main card'), home = opened('Home'), me = opened('Me'), club = opened('Coffee club'), mainCard = await listed('Main card');
  check('the owner saves each field; a month and a date are kept one way however they were typed; the list names the fields, never what is in them', saved.every(x => /^Saved the /.test(x)) && got.number === CARD_SAVED && got.expiry === `20${YY}-${MM}` && got['security code'] === CVC && got['name on card'] === HOLDER && home['line 1'] === STREET && home['PIN code'] === PIN.replace(/(...)/, '$1 ') && me['date of birth'] === DOB_ISO && club['member since'] === `2019-${DOB.m}-${DOB.d}`
    && mainCard.fields_saved.join() === 'number,expiry,security code,name on card' && mainCard.fields_missing.length === 0 && mainCard.number_saved === true && (await listed('Home')).number_saved === undefined && (await listed('Home')).fields_missing.join() === 'line 2,landmark', saved.filter(x => !/^Saved the /.test(x)).join(' | ').slice(0, 200));
  const wrong = [set('Main card', 'expiry', '13/31'), set('Main card', 'expiry', 'soon'), set('Me', 'date of birth', '31-02-1990'), set('Me', 'date of birth', '1990'), set('Main card', 'security code', 'a;b'), set('Home', 'city', 'two\nlines'), set('Home', 'city', 'un\u200bseen'), set('Home', 'city', 'x'.repeat(201)), set('Home', 'city', ''), set('Home', 'pet', 'Rex'), set('No such', 'city', 'x')];
  check('a month that is none, a date that is none, a number with other marks, words with a line break or something unseen, too long or empty, a field the category has not: none is saved', wrong.every(x => /^ERR/.test(x)) && /takes a month and a year, typed as MM\/YY/.test(wrong[0]) && /takes a real date, typed as DD-MM-YYYY/.test(wrong[2]) && /has no field called "pet"\. Its fields: full name, phone, line 1/.test(wrong[9])
    && opened('Main card').expiry === `20${YY}-${MM}` && opened('Home').city === CITY, wrong.map(x => x.slice(11, 50)).join(' | '));

  // 2b. A value the owner gave the agent: the agent saves it where none is saved (no fingerprint), on standard input,
  // through the command itself. It can't change one, nor one the owner saved; the owner is told which an agent saved.
  const asArg = cli(['items', 'set', 'Travel card', 'name on card', GIVEN]), put = cli(['items', 'set', 'Travel card', 'name on card', '--stdin'], GIVEN + '\n'), over = cli(['items', 'set', 'travel card', 'NAME on card', '--stdin'], 'Mallory'), overOwners = cli(['items', 'set', 'Main card', 'expiry', '--stdin'], '01/40'), overNumber = cli(['items', 'set', 'Main card', 'number', '--stdin'], '4000 0000 0000 0002');
  const tr = await listed('Travel card'), shownTr = admin(['docs', 'open', 'Travel card', 'me']), byOwner = set('Travel card', 'name on card', HOLDER);
  check('an agent saves a value the owner gave it, for a field that has none: on standard input, once; it changes none that is saved, its own or the owner\'s', /^ERR/.test(asArg) && /^Saved the name on card of Travel card, sealed in the vault\. From here on only the owner can change it/.test(put) && /is saved already\. Only the owner can change it/.test(over) && /is saved already\. Only the owner can change it/.test(overOwners) && /already has a number\. Only the owner can change it/.test(overNumber)
    && JSON.parse(shownTr).fields.find(f => f.name === 'name on card').value === GIVEN && opened('Main card').expiry === `20${YY}-${MM}` && opened('Main card').number === CARD_SAVED, `${put.slice(0, 50)} | ${over.slice(0, 60)}`);
  check('a field an agent saved is marked as the agent\'s until the owner types it', tr.fields_saved_by_agent?.join() === 'name on card' && JSON.parse(shownTr).fields.find(f => f.name === 'name on card').by === 'agent' && /^Changed the name on card of Travel card/.test(byOwner) && (await listed('Travel card')).fields_saved_by_agent === undefined && opened('Travel card')['name on card'] === HOLDER, JSON.stringify(tr.fields_saved_by_agent));

  // 3. Nothing is typed until the owner allows the item on the site; the agent gets the owner's command, ready to paste.
  let t = (await call('open', { url: A.origin + '/checkout' })).tab, [view, name, num, exp, cvc] = await at(t, A.origin + '/checkout', box('Name on card'), box('Card number'), box('Expiry'), box('Security code'));
  let r = await fill(t, exp, 'Main card', 'expiry'); const unsaved = await fill(t, exp, 'Travel card', 'expiry'), noField = await fill(t, exp, 'Main card', 'pin'), noNumber = await fill(t, exp, 'Home'), unknown = await fill(t, exp, 'Platinum card', 'expiry');
  check('before the owner allows it, nothing is typed, and the agent is given the owner\'s command for an item', r.result === 'not_allowed' && r.field === 'expiry' && r.start === `vault items allow ${A.origin} "Main card" --owner-asked` && r.say_first.includes(`names "Main card" and ${A.origin}`) && r.reply.includes(`run this in your own Terminal: vault items allow ${A.origin} "Main card"  Then tell me`) && /calls for this item on this site/.test(r.why) && !A.saw.size, JSON.stringify(r).slice(0, 200));
  check('a field with nothing saved, on a site not allowed: both of the owner\'s commands in one line; a field the item has not, and an item with no number, say which fields there are', unsaved.result === 'not_allowed' && unsaved.reply.includes(`vault items set "Travel card" "expiry" && vault items allow ${A.origin} "Travel card"  Then`) && /printf '%s' '<the value>' \| vault items set "Travel card" "expiry" --stdin/.test(unsaved.why)
    && noField.result === 'no_field' && /"Main card" \(Card\) has no field called "pin"\. Say which with field=: number, expiry, security code, name on card/.test(noField.why) && noNumber.result === 'no_field' && /has no field called "number"\. Say which with field=: full name, phone, line 1/.test(noNumber.why) && unknown.result === 'no_document', `${unsaved.reply} | ${noField.why}`);
  const selfAllow = await call('docs', { action: 'allow', site: A.origin, names: 'Main card' });
  check('an agent cannot allow a site for itself', (await fill(t, exp, 'Main card', 'expiry')).result === 'not_allowed' && !(await call('docs')).documents.some(d => d.use_on) && Array.isArray(selfAllow.documents));
  // The owner allows. What Vault's window would be given names each item with its category, and says when one can pay.
  const asked = admin(['docs', 'allow-check', A.origin, '-', 'Main card', 'Home']), askedPlain = admin(['docs', 'allow-check', A.origin, '-', 'Home', 'Me']), allowed = admin(['docs', 'allow', A.origin, '-', 'Main card', 'Home', 'Me', 'Far away', 'Coffee club', 'Travel card']);
  check('the owner\'s window is given the site, whether one of them can pay, and each item with its category and whose it is', asked === `${A.origin}\npays\nMain card  (Card, yours)\nHome  (Address, yours)\n` && askedPlain === `${A.origin}\nplain\nHome  (Address, yours)\nMe  (Personal details, yours)\n`, JSON.stringify(asked));
  check('the owner\'s allow says what it covers, that one of them can pay, and where the pay stop does not reach', /^Vault can now type what is saved under "Main card", "Home", [^\n]* into forms on \S+ when an agent asks, and upload their scans there\. Agents never get any of it from Vault/.test(allowed) && /\nOne of these can pay\. In Vault's own browser an agent is stopped once [^\n]* in your own Chrome nothing of Vault's stops it\./.test(allowed) && /Stop it with: vault items allow /.test(allowed), allowed.slice(0, 120));
  // The window's own words, read out of vault-root.sh and run with "say" (nothing is shown): one item or several, and the line about paying.
  const script = /<<'EOS' \|\| echo failed\n([^]*?)\nEOS\n/.exec(readFileSync(join(ROOT, 'setup/vault-root.sh'), 'utf8'))?.[1] || '', words = (...a) => { try { return execFileSync('/usr/bin/osascript', ['-', 'say', ...a], { input: script, stdio: ['pipe', 'pipe', 'pipe'] }).toString(); } catch (e) { return 'ERR ' + e.stderr; } };
  const one = words('https://shop.example', 'pays', 'Main card  (Card, yours)'), some = words('https://shop.example', 'pays', 'Main card  (Card, yours)', 'Home  (Address, yours)'), plain = words('https://shop.example', 'plain', 'Home  (Address, yours)'), liar = words('https://shop.example', 'plain', 'pays', 'Home  (Address, yours)');
  check('Vault\'s window names the site first, then each item with its category, and says in its own words when one can pay; an item\'s name cannot say it for it or unsay it', one === 'Vault was asked to let your agents use one of your saved items on this website:\n\n    https://shop.example\n\nThe item:\n\n    Main card  (Card, yours)\n\nAllow lets Vault type what is saved under it into forms on that website, and upload its scans there. This one can pay: what Vault types into a checkout there can be charged. Press Allow only if you asked for this.\n'
    && some.endsWith('Allow lets Vault type what is saved under them into forms on that website, and upload their scans there. One of these can pay: what Vault types into a checkout there can be charged. Press Allow only if you asked for this.\n') && !/can pay/.test(plain) && !/can pay/.test(liar.split('The items:')[0]) && !/can pay:/.test(liar), one.split('\n').pop() || one.slice(-160));

  // 4. A checkout: the card number into a box that groups its digits, the expiry into one box that puts in its own
  // " / ", the security code into a password box, the name as it was saved.
  const filled = [await fill(t, num, 'Main card', 'number'), await fill(t, exp, 'main CARD', 'EXPIRY'), await fill(t, cvc, 'Main card', 'security code'), await fill(t, name, 'Main card', 'name on card')];
  view = await call('see', { tab: t });
  const sawCard = [await held(A, '/checkout ccnum'), await held(A, '/checkout ccexp'), await held(A, '/checkout cvc'), await held(A, '/checkout ccname')];
  check('a card goes into a checkout: number, expiry, security code and name, each into its own box, and the site has them', filled.every(x => x.result === 'filled' && x.document === 'Main card' && x.origin === A.origin) && filled[1].field === 'expiry' && sawCard.join('|') === [CARD_SAVED, `${MM} / ${YY}`, CVC, HOLDER].join('|'), filled.map(x => x.result).join() + ' ' + sawCard.map((v, i) => v === [CARD_SAVED, `${MM} / ${YY}`, CVC, HOLDER][i]).join());
  check('vault see shows each of those boxes as filled by the vault, and nothing of what is in them', [name, num, exp, cvc].every(ref => new RegExp(`\\[${ref}\\] textbox "[^"]*" \\(filled by the vault\\)`).test(view.page)) && !LONG().some(s => view.page.includes(s)) && !SHORT().some(s => scrub(view.page).includes(s)), view.page.split('\n').filter(l => /filled by/.test(l)).length + ' boxes marked');
  const typedOver = await call('type', { tab: t, ref: exp, text: '01/40' });
  check('an agent cannot type over a box the vault filled', /can't be typed over/.test(typedOver.error || '') && await held(A, '/checkout ccexp') === `${MM} / ${YY}`, typedOver.error);
  // doc= means item=, and with no field it is the number, as before there were fields.
  await fill(t, num, undefined, undefined, { clear: 'yes' }); const old = await call('fill', { tab: t, ref: num, doc: 'Main card' });
  check('doc= still means item=, and no field means the number', old.result === 'filled' && old.field === undefined && /typed the number/.test(old.why) && await held(A, '/checkout ccnum') === CARD_SAVED, JSON.stringify(old).slice(0, 120));

  // 5. The pay stop. While a card the vault typed is in the form, no button is pressed the first time: not the Pay
  // button, not Enter, not a button that only shows something. A tick box is not a button. The agent says which case it is.
  const pay = refOf(view, /\[(\d+)\] button "Pay 499"/), show = refOf(view, /\[(\d+)\] button "Show order details"/), tick = refOf(view, /\[(\d+)\] checkbox "Save this card"/);
  const stopped = await call('click', { tab: t, ref: pay }), entered = await call('press', { tab: t, key: 'Enter' }), wrongWord = await call('click', { tab: t, ref: pay, sure: 'no-access' }), viaDownload = await call('download', { tab: t, ref: pay }); await sleep(500);
  const noPost = !A.posts.some(p => p.path === '/checkout'), ticked = await call('click', { tab: t, ref: tick }), shownHeld = await call('click', { tab: t, ref: show }), shownOk = await call('click', { tab: t, ref: show, sure: 'not-paying' });
  check('with a card in the form, the Pay button, Enter and a download click are not pressed the first time, and a word for another stop does not open this one; nothing was sent', [stopped, entered, wrongWord, viaDownload].every(x => x.result === 'spends_money') && stopped.button === 'Pay 499' && entered.button === 'Enter' && noPost
    && stopped.to_press === `vault click tab=${t} ref=${pay} sure=<owner-asked-to-pay | not-paying>` && /owner-asked-to-pay: the owner asked in this chat for this purchase, from this seller, at the price the page shows now/.test(stopped.why) && /"fill in the card" is not "pay"/.test(stopped.why), `${[stopped, entered, wrongWord, viaDownload].map(x => x.result || 'pressed')} sent: ${!noPost}`);
  check('a tick box is not held; any button is, and goes through once the agent says it is not paying', ticked.result === undefined && ticked.url === A.origin + '/checkout' && await held(A, '/checkout keep') === 'on' && shownHeld.result === 'spends_money' && shownOk.result === undefined && (await call('see', { tab: t })).page.includes('1 x Notebook'), `${ticked.result} ${shownHeld.result} ${shownOk.result}`);
  // The page itself takes the card out of its form (a "use another card" button): nothing of a card is left, and the stop ends.
  const another = await call('click', { tab: t, ref: refOf(view, /\[(\d+)\] button "Use another card"/), sure: 'not-paying' }), emptiedByPage = await held(A, '/checkout ccnum'), afterPage = await call('click', { tab: t, ref: show });
  check('once the page itself has emptied the card\'s boxes, buttons are pressed as always', another.result === undefined && emptiedByPage === '' && await held(A, '/checkout cvc') === '' && afterPage.result === undefined, `${another.result} "${emptiedByPage}" ${afterPage.result}`);
  for (const [ref, f] of [[num, 'number'], [exp, 'expiry'], [cvc, 'security code'], [name, 'name on card']]) await fill(t, ref, 'Main card', f);
  // Emptying the card's boxes ends it: nothing of a card is in the form any more.
  for (const ref of [num, exp, cvc, name]) await fill(t, ref, undefined, undefined, { clear: 'yes' });
  const afterClear = await call('click', { tab: t, ref: show });
  check('once the vault\'s card is out of the form again, buttons are pressed as always', afterClear.result === undefined && await held(A, '/checkout ccnum') === '', JSON.stringify(afterClear).slice(0, 80));
  for (const [ref, f] of [[num, 'number'], [exp, 'expiry'], [cvc, 'security code'], [name, 'name on card']]) await fill(t, ref, 'Main card', f);
  const paid = await call('click', { tab: t, ref: pay, sure: 'owner-asked-to-pay' }); await sleep(600);
  const post = A.posts.find(p => p.path === '/checkout'), payLog = readFileSync(join(DIR, 'log.jsonl'), 'utf8').split('\n').filter(l => l.includes('with a card in the form')).map(l => JSON.parse(l));
  check('when the agent says the owner asked for this purchase, the press goes through and the site gets the card; the log keeps what was not pressed and what was said', paid.result === undefined && post?.fields.ccnum === CARD_SAVED && post?.fields.cvc === CVC && post?.fields.ccexp === `${MM} / ${YY}`
    && payLog.some(l => l.result === '"Pay 499" with a card in the form: not pressed' && l.origin === A.origin && l.caller === 'test') && payLog.some(l => l.result === 'pressed "Pay 499" with a card in the form, as owner-asked-to-pay') && payLog.some(l => l.result === 'pressed "Show order details" with a card in the form, as not-paying'), `${paid.result} ${Object.keys(post?.fields || {})} ${payLog.length} log lines`);

  // 5b. What the vault filled belongs to the page it filled it on. Sent to another site, the tab's parts are numbered
  // from the start again: no box there reads as filled, an agent types into the box of the same number, and no button is
  // held for a card that is not in this form. (Found 29 Dec: a box of the second site was shown as "filled by the vault".)
  // (In a tab of its own: a new tab's parts have small numbers, as the other site's will.)
  const t5 = (await call('open', { url: A.origin + '/checkout' })).tab, view5 = await call('see', { tab: t5 }), mine5 = ['Name on card', 'Card number', 'Expiry'].map(n => refOf(view5, box(n)));
  for (const [i, f] of ['name on card', 'number', 'expiry'].entries()) await fill(t5, mine5[i], 'Main card', f);
  const ELSEWHERE = A.origin.replace('127.0.0.1', 'localhost'), [there] = await at(t5, ELSEWHERE + '/checkout'), boxesThere = [...there.page.matchAll(/^\[(\d+)\] textbox "([^"]+)"(.*)$/gm)].map(m => ({ ref: Number(m[1]), name: m[2], more: m[3] }));
  const stale = boxesThere.find(b => mine5.includes(b.ref) && !/password/.test(b.more));   // a box of this page with the number of a box the vault filled on the last one
  const typedThere = stale ? await call('type', { tab: t5, ref: stale.ref, text: '4321' }) : {}, pressedThere = await call('click', { tab: t5, ref: refOf(there, /\[(\d+)\] button "Show order details"/) }), notMine = stale ? await fill(t5, stale.ref, undefined, undefined, { clear: 'yes' }) : {};
  check('a tab sent to another site forgets what the vault filled on the page before: a box there with the same number is not shown as filled, takes an agent\'s typing, is not emptied as the vault\'s, and no button is held for a card that is not in this form', !!stale && !/filled by the vault/.test(there.page) && typedThere.ok === true && pressedThere.result === undefined && notMine.result === 'not_a_box'
    && (await call('see', { tab: t5 })).page.includes(`[${stale.ref}] textbox "${stale.name}" (has text)`), `a box with a number from the last page: ${stale ? stale.name : 'NONE'}; ${/filled by the vault/.test(there.page) ? 'SHOWN AS FILLED' : 'not shown as filled'}; type: ${typedThere.ok || typedThere.error}; press: ${pressedThere.result || 'pressed'}; clear: ${notMine.result}`);
  await call('close', { tab: t5 });

  // 6. An older checkout: the expiry as dropdowns, built four ways. The vault picks the one choice that is that month
  // or year. vault see shows such a dropdown as filled, not its choices or which is chosen; vault choose can't pick over it.
  let m1, m2, m3, y1, y2, twins; [view, num, m1, m2, m3, y1, y2, twins] = await at(t, A.origin + '/checkout2', box('Card number'), box('Expiry month'), box('Month by name'), box('Month by number'), box('Expiry year'), box('Short year'), box('Twins'));
  const drops = [await fill(t, m1, 'Main card', 'expiry', { as: 'MM' }), await fill(t, m2, 'Main card', 'expiry', { as: 'MM' }), await fill(t, m3, 'Main card', 'expiry', { as: 'M' }), await fill(t, y1, 'Main card', 'expiry', { as: 'YYYY' }), await fill(t, y2, 'Main card', 'expiry', { as: 'YY' })];
  const sawDrops = [await held(A, '/checkout2 m1'), await held(A, '/checkout2 m2'), await held(A, '/checkout2 m3'), await held(A, '/checkout2 y1'), await held(A, '/checkout2 y2')], wantDrops = [String(+MM), 'm' + (+MM - 1), String(+MM), '20' + YY, YY];
  check('an expiry in dropdowns: the month by number with its name, by name alone, by bare number, the year in four digits and in two, each picked', drops.every(x => x.result === 'filled') && sawDrops.join() === wantDrops.join(), `${drops.map(x => x.result)} ${sawDrops.map((v, i) => v === wantDrops[i])}`);
  view = await call('see', { tab: t }); const m1Line = view.page.split('\n').find(l => l.includes(`[${m1}] `)) || '', picked = await call('choose', { tab: t, ref: m1, option: '01 - Jan' }), untouched = /combobox "Twins" \(dropdown, now "Pick": vault choose picks one of: Pick \| Karnataka \| Karnataka\)/.test(view.page);
  check('vault see shows a dropdown the vault picked in as filled, without its choices or the one chosen; vault choose cannot pick over it; other dropdowns are listed as always', m1Line === `[${m1}] combobox "Expiry month" (filled by the vault)` && !view.page.includes(MONTHS[+MM - 1]) && /can't be picked over/.test(picked.error || '') && await held(A, '/checkout2 m1') === String(+MM) && untouched, m1Line);
  // No one choice for it: a value the dropdown has not, two choices that read the same, the wrong part of the date. The
  // answer is the same word and the same sentence as for a box too short, and says nothing of the value.
  const tooShort = await fill(t, num, 'Coffee club', 'tier'), noChoice = await fill(t, twins, 'Far away', 'state'), twoFit = await fill(t, twins, 'Home', 'state'), wrongPart = await fill(t, y1, 'Main card', 'expiry', { as: 'MM' }), wholeInDrop = await fill(t, y1, 'Main card', 'expiry');
  const maxed = await fill(t, num, 'Far away', 'line 1');   // 150 characters into a box of 16
  check('a dropdown with no choice for the value, or with two, gets nothing picked; the answer is the one for a box that would cut the value, and says nothing of it', [noChoice, twoFit, wrongPart, wholeInDrop, maxed].every(x => x.result === 'not_taken' && x.why === maxed.why) && tooShort.result === 'filled' && !/\d/.test(maxed.why.replace(/as=DD-MM-YYYY|as=MM\/YYYY/g, '')) && await held(A, '/checkout2 y1') === '20' + YY && !A.saw.has('/checkout2 twins'), `${[noChoice, twoFit, wrongPart, wholeInDrop, maxed].map(x => x.result)}`);
  const putBack = await fill(t, y1, undefined, undefined, { clear: 'yes' });
  check('clear=yes puts a dropdown the vault picked in back to the choice the page came with', putBack.result === 'cleared' && await held(A, '/checkout2 y1') === '' && /combobox "Expiry year" \(dropdown, now "Year"/.test((await call('see', { tab: t })).page), putBack.result);
  // A card number alone in the form is a card in the form: the pay stop holds here too.
  const pay2 = await call('click', { tab: t, ref: refOf(view, /\[(\d+)\] button "Pay now"/) });
  check('the pay stop holds while any field of a card is in the form, a dropdown too', pay2.result === 'spends_money' && !A.posts.some(p => p.path === '/checkout2'), pay2.result);

  // 7. An address and sign-up form: words into a text area and an email box, a state and a country picked in dropdowns,
  // a PIN saved with a space typed without it, a name the page puts in capitals, a date three ways.
  let full, mobile, email, street, city, state, pin, country, dob, born, since; [view, full, mobile, email, street, city, state, pin, country, dob, born, since] = await at(t, A.origin + '/address', box('Full name'), box('Mobile'), box('Email'), box('Flat, house, street'), box('City'), box('State'), box('PIN code'), box('Country'), box('Date of birth'), box('Born on'), box('Member since'));
  const addr = [await fill(t, full, 'Home', 'full name'), await fill(t, mobile, 'Home', 'phone'), await fill(t, street, 'Home', 'line 1'), await fill(t, city, 'Home', 'city'), await fill(t, state, 'Home', 'state'), await fill(t, pin, 'Home', 'PIN code'), await fill(t, country, 'Home', 'country'), await fill(t, email, 'Me', 'email')];
  const sawAddr = [await held(A, '/address fullname'), await held(A, '/address mobile'), await held(A, '/address street'), await held(A, '/address city'), await held(A, '/address state'), await held(A, '/address pin'), await held(A, '/address country'), await held(A, '/address email')], wantAddr = [HOLDER.toUpperCase(), PHONE, STREET, CITY, 'KA', PIN, 'India', MAIL];
  check('an address goes into its form: the street into a text area, the state and country picked in dropdowns, the PIN without its space, the name kept though the page put it in capitals, the email into an email box', addr.every(x => x.result === 'filled') && sawAddr.join('|') === wantAddr.join('|'), `${addr.map(x => x.result)} ${sawAddr.map((v, i) => v === wantAddr[i])}`);
  const dates = [await fill(t, dob, 'Me', 'date of birth'), await fill(t, born, 'Me', 'date of birth', { as: 'DD-MM-YYYY' }), await fill(t, since, 'Main card', 'expiry')], sawDates = [await held(A, '/address dob'), await held(A, '/address dobtext'), await held(A, '/address since')];
  check('a date goes into a browser\'s own date box, into a typed box in the form asked for, and a month into a browser\'s month box', dates.every(x => x.result === 'filled') && sawDates.join('|') === [DOB_ISO, DOB_TYPED, `20${YY}-${MM}`].join('|'), `${dates.map(x => x.result)} ${sawDates.map((v, i) => v === [DOB_ISO, DOB_TYPED, `20${YY}-${MM}`][i])}`);
  view = await call('see', { tab: t });
  check('vault see shows nothing of the address or the dates: each box, text area, dropdown and date box reads "filled by the vault", and a date box\'s day, month and year are not listed', [full, mobile, email, street, city, state, pin, country, dob, born, since].every(ref => new RegExp(`\\[${ref}\\] [^\\n]*\\(filled by the vault\\)$`, 'm').test(view.page)) && !/spinbutton/.test(view.page) && !LONG().some(s => view.page.includes(s)) && !SHORT().some(s => scrub(view.page).includes(s)) && !new RegExp(`\\b(${DOB.y}|Karnataka|India)\\b`).test(view.page.replace(/Delivery|Deliver here/g, '')),
    view.page.split('\n').filter(l => /spinbutton|Karnataka|India/.test(l)).join(' | ') || 'clean');
  // The wrong box for the kind of value: a number or a date into the text area or the email box, a date of birth into
  // the month box, an expiry into the date box, words into the date box.
  await call('goto', { tab: t, url: A.origin + '/address' }); [view, email, street, dob, since] = await at(t, A.origin + '/address', box('Email'), box('Flat, house, street'), box('Date of birth'), box('Member since'));
  const kinds = [await fill(t, street, 'Home', 'PIN code'), await fill(t, street, 'Me', 'date of birth'), await fill(t, email, 'Home', 'phone'), await fill(t, since, 'Me', 'date of birth'), await fill(t, dob, 'Main card', 'expiry'), await fill(t, dob, 'Home', 'city'), await fill(t, dob, 'Main card', 'number')]; await sleep(300);
  check('a number or a date gets into no text area and no email box; a date box takes only a date, a month box only a month', kinds.every(x => x.result === 'not_a_box') && /text area/.test(kinds[0].why) && /text area/.test(kinds[1].why) && /not a box this field can go into/.test(kinds[2].why) && /not a box a number can go into/.test(kinds[6].why) && ![...A.saw.keys()].some(k => k.startsWith('/address ') && A.saw.get(k) && !['/address fullname', '/address mobile', '/address street', '/address city', '/address state', '/address pin', '/address country', '/address email', '/address dob', '/address dobtext', '/address since'].includes(k))
    && !(await call('see', { tab: t })).page.includes('filled by the vault'), kinds.map(x => x.result).join());
  // as=: the form a date or a month is typed in. A pattern the vault does not know, a day for a month, and a pattern for
  // words or a number are refused before anything is taken out.
  [view, born] = await at(t, A.origin + '/address', box('Born on'));
  const forms = []; for (const [as, want] of [['DD/MM/YYYY', `${DOB.d}/${DOB.m}/${DOB.y}`], ['YYYY-MM-DD', DOB_ISO], ['D.M.YY', `${+DOB.d}.${+DOB.m}.${DOB.y.slice(2)}`], ['DDMMYYYY', DOB.d + DOB.m + DOB.y], [undefined, `${DOB.d}/${DOB.m}/${DOB.y}`]]) { const x = await fill(t, born, 'Me', 'date of birth', as ? { as } : {}); forms.push(x.result === 'filled' && await held(A, '/address dobtext') === want); }
  const badAs = [await fill(t, born, 'Me', 'date of birth', { as: 'saved' }), await fill(t, born, 'Me', 'date of birth', { as: 'DD of MM' }), await fill(t, born, 'Main card', 'expiry', { as: 'DD/MM/YY' }), await fill(t, born, 'Home', 'city', { as: 'DD' }), await fill(t, born, 'Main card', 'number', { as: 'MM' })];
  check('as= gives a date the form the box wants; a pattern the vault does not know is refused with what it takes', forms.every(Boolean) && badAs.every(x => typeof x.error === 'string') && /as= takes a pattern of DD, D, MM, M, YYYY and YY/.test(badAs[1].error) && /as= takes a pattern of MM, M, YYYY and YY/.test(badAs[2].error) && /as= takes only saved here/.test(badAs[3].error), `${forms} ${badAs.map(x => (x.error || x.result).slice(0, 24)).join(' | ')}`);
  // An address is not a card: no button on this page is held.
  await fill(t, born, 'Me', 'date of birth'); const deliver = await call('click', { tab: t, ref: refOf(view, /\[(\d+)\] button "Deliver here"/) }); await sleep(500);
  check('an item that cannot pay puts no stop on the page\'s buttons', deliver.result === undefined && A.posts.some(p => p.path === '/address' && p.fields.dobtext === `${DOB.d}/${DOB.m}/${DOB.y}`), JSON.stringify(deliver).slice(0, 80));

  // 8. A category of the owner's own works like the ones Vault starts with: nothing in the program knows it by name.
  [view, city, full, born] = await at(t, A.origin + '/address', box('City'), box('Full name'), box('Born on'));
  const own = [await fill(t, city, 'Coffee club', 'number'), await fill(t, full, 'Coffee club', 'tier'), await fill(t, born, 'Coffee club', 'member since', { as: 'MM/YY' })], sawOwn = [await held(A, '/address city'), await held(A, '/address fullname'), await held(A, '/address dobtext')];
  const freePress = await call('click', { tab: t, ref: refOf(view, /\[(\d+)\] button "Deliver here"/) });
  check('an item in a category the owner made is typed like any other: its number, its words, its date; and it puts no stop on buttons', own.every(x => x.result === 'filled') && sawOwn[0] === MEMBER.replace(/\W/g, '') && sawOwn[1] === TIER.toUpperCase() && sawOwn[2] === `${DOB.m}/19` && freePress.result === undefined, `${own.map(x => x.result)} ${sawOwn[1] === TIER.toUpperCase()} ${sawOwn[2]}`);
  // One whose category the owner marked as able to pay does.
  newItem('Salary card', 'Debit card'); set('Salary card', 'number', CARD_SAVED); admin(['docs', 'allow', A.origin, '-', 'Salary card']);
  [view, num] = await at(t, A.origin + '/checkout', box('Card number')); await fill(t, num, 'Salary card', 'number');
  const ownStop = await call('click', { tab: t, ref: refOf(view, /\[(\d+)\] button "Pay 499"/) });
  check('an item in a category the owner marked as able to pay gets the pay stop', ownStop.result === 'spends_money', ownStop.result);

  // 9. Where a value never goes, whatever kind it is: another site, a frame, a window another page opened, a search box,
  // a form sent in the page address or to another site.
  const tb = (await call('open', { url: B.origin + '/checkout' })).tab, other = await fill(tb, refOf(await call('see', { tab: tb }), box('Name on card')), 'Main card', 'name on card'); await call('close', { tab: tb });
  [view] = await at(t, A.origin + '/wrong'); const tries = [];
  for (const m of view.page.matchAll(/^\[(\d+)\] (\w+)(?: "([^"]*)")?/gm)) tries.push({ what: `${m[2]} ${m[3] || ''}`, r: await fill(t, Number(m[1]), 'Home', 'city') });
  // Free text takes words, and so does a box that suggests as you type (an address line is often one): the two places on
  // that page a field of words may go. A number and a hidden field go into neither a suggesting box nor a search box.
  const msg = tries.find(x => x.what === 'textbox Message'), sug = tries.find(x => x.what === 'combobox Suggest'), took = [msg, sug];
  check('another site gets nothing; a search box, a form sent by address or to another site get no words either; a text area and a box that suggests as you type do take words', other.result === 'not_allowed' && !B.saw.size && tries.length >= 8 && tries.filter(x => !took.includes(x)).every(x => x.r.result === 'not_a_box') && msg?.r.result === 'filled' && sug?.r.result === 'filled' && await held(A, '/wrong msg') === CITY && await held(A, '/wrong c') === CITY
    && ![...A.saw.keys()].some(k => k.startsWith('/wrong ') && !['/wrong msg', '/wrong c'].includes(k)) && !B.posts.length, tries.map(x => `${x.what.trim()}: ${x.r.result}`).join(', '));
  admin(['categories', 'add', 'plain', 'Secret note', 'phrase:text:hidden']); newItem('Note', 'Secret note'); set('Note', 'phrase', GIVEN); admin(['docs', 'allow', A.origin, '-', 'Note']);
  [view] = await at(t, A.origin + '/wrong'); const suggestBox = refOf(view, /\[(\d+)\] combobox "Suggest"/), intoSuggest = [await fill(t, suggestBox, 'Home', 'PIN code'), await fill(t, suggestBox, 'Note', 'phrase'), await fill(t, suggestBox, 'Main card', 'security code'), await fill(t, suggestBox, 'Me', 'date of birth')]; await sleep(300);
  check('a box that suggests as you type takes no number, no date and no hidden field', intoSuggest.every(x => x.result === 'not_a_box' && /search box/.test(x.why)) && A.saw.get('/wrong c') === CITY /* what an earlier check put there, on the page before this load: nothing new */, intoSuggest.map(x => x.result).join());
  // The payment companies' form frames the vault knows are a list anyone can read, and only the owner adds to.
  const frames = await call('frames'), agentAdds = await call('frames', { action: 'add', site: 'https://pay.site.example' }), ownerAdds = admin(['frames', 'add', 'https://pay.site.example/form?x=1']), mine = (await call('frames')).frames.find(f => f.frame === 'https://pay.site.example'), takenBack = admin(['frames', 'remove', 'https://pay.site.example']);
  check('vault frames lists the payment companies\' form frames and the checkouts every shop shares; an agent adds none, the owner adds and removes their own', frames.frames.map(f => f.frame).includes('https://js.stripe.com') && frames.frames.map(f => f.frame).includes('https://api.razorpay.com') && frames.shared_checkouts.includes('https://checkout.stripe.com')
    && typeof agentAdds.error === 'string' && /^Added https:\/\/pay\.site\.example\./.test(ownerAdds) && mine?.added_by_owner === true && /^Removed https:\/\/pay\.site\.example/.test(takenBack) && !(await call('frames')).frames.some(f => f.frame === 'https://pay.site.example'), `${frames.frames.length} frames; ${ownerAdds.slice(0, 40)}`);
  // A checkout address that every shop of a payment company shares: the window is told, and says so in Vault's own words.
  const sharedAsk = admin(['docs', 'allow-check', 'https://checkout.stripe.com/c/pay/x', '-', 'Main card']), sharedPlain = admin(['docs', 'allow-check', 'https://rzp.io', '-', 'Home']), sharedWords = words('https://checkout.stripe.com', 'pays shared', 'Main card  (Card, yours)'), notShared = words('https://shop.example', 'pays', 'shared  (Card, yours)');
  check('allowing an item on a checkout that every shop shares says so in Vault\'s window; an item named "shared" cannot say it', sharedAsk === 'https://checkout.stripe.com\npays shared\nMain card  (Card, yours)\n' && sharedPlain === 'https://rzp.io\nshared\nHome  (Address, yours)\n'
    && sharedWords.endsWith('and upload its scans there. Every shop that uses this checkout shares this address: this allows them all. This one can pay: what Vault types into a checkout there can be charged. Press Allow only if you asked for this.\n') && !/Every shop/.test(notShared), JSON.stringify(sharedAsk));
  // An item with no scan has nothing to go into an upload box.
  const noFile = await call('attach', { tab: t, ref: 1, item: 'Home' });
  check('an item saved without a scan is not attached anywhere: the answer says it has none', noFile.result === 'not_upload' && /has no scan or file saved with it/.test(noFile.why), JSON.stringify(noFile).slice(0, 120));
  const tf = (await call('open', { url: A.origin + '/framed' })).tab; await sleep(600); const inFrames = [];
  for (let ref = 1; ref <= 120; ref++) inFrames.push(await fill(tf, ref, 'Home', 'city'));
  await call('close', { tab: tf });
  check('a box in a frame gets nothing, whoever the frame belongs to', inFrames.filter(x => /frame inside the page/.test(x.why || '')).length >= 6 && !inFrames.some(x => x.result === 'filled'), `refused as a frame: ${inFrames.filter(x => /frame inside/.test(x.why || '')).length}`);

  // 10. A new scan or a new filing of an item keeps what is saved in its fields, and whose each is.
  const refiled = newItem('Travel card', 'Card'), keptFields = opened('Travel card'), refiledDoc = newItem('Me', 'Personal details');
  check('filing an item again keeps every saved field', /^Replaced Travel card \(Card\)/.test(refiled) && keptFields['name on card'] === HOLDER && /^Replaced Me/.test(refiledDoc) && opened('Me')['date of birth'] === DOB_ISO && opened('Me').email === MAIL && JSON.stringify((await listed('Me')).use_on) === JSON.stringify([A.origin]), refiled.trim());
  const removed = admin(['docs', 'remove', 'Travel card', 'me']), recs = () => execFileSync('/bin/ls', [join(DIR, 'store')]).toString().split('\n').filter(f => f.startsWith('rec-')).length, before = recs();
  newItem('Throwaway', 'Card'); set('Throwaway', 'expiry', EXPIRY); set('Throwaway', 'name on card', HOLDER); const mid = recs(); admin(['docs', 'remove', 'Throwaway', 'me']);
  check('removing an item leaves none of its fields sealed on disk', /^Removed Travel card/.test(removed) && mid === before + 2 && recs() === before && !(await listed('Throwaway')), `records ${before} -> ${mid} -> ${recs()}`);

  // 11. The owner's own commands, as their Terminal runs them: setup/vault-root.sh itself, in a terminal of its own, with
  // sudo and the "am I root" questions stood in for (a test can't be root). A hidden field is asked for twice and
  // nothing shows it; any other field is asked for once. Enter skips one; a value the vault refuses is asked for again.
  mkdirSync(FILES, { recursive: true, mode: 0o700 });
  const APP = join(FILES, 'app'); mkdirSync(join(APP, 'bin'), { recursive: true }); copyFileSync(join(ROOT, 'setup/vault-root.sh'), join(APP, 'bin/vault-root'));
  symlinkSync(process.execPath, join(APP, 'node')); symlinkSync(join(ROOT, 'cli'), join(APP, 'cli'));
  writeFileSync(join(APP, 'config'), `ACCT=nobody\nDATA='${DIR}'\nOWNER='${userInfo().username}'\nINST=''\nSTATE='${FILES}/state'\nRUN='${DIR}'\nLABEL=test\n`);
  const asOwner = (args, answers = [], terminal = true) => new Promise(fin => {
    const shim = `id() { echo 0; }; stat() { case "$*" in *console*) echo '${userInfo().username}' ;; *) echo 0 ;; esac; }; sudo() { shift 2; "$@"; }; launchctl() { shift 2; "$@"; }
      export -f id stat sudo launchctl; /bin/bash "$0" "$@"; echo "<<ended $?>>"`, run = ['/bin/bash', '-c', shim, join(APP, 'bin/vault-root'), ...args];
    const as = { PATH: process.env.PATH, SUDO_USER: userInfo().username };
    const p = terminal ? spawn('/usr/bin/python3', ['-c', 'import pty, sys; pty.spawn(sys.argv[1:])', ...run], { env: as, cwd: FILES })
      : spawn(run[0], run.slice(1), { env: as, cwd: FILES, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', seen = 0, busy = false; const late = setTimeout(() => p.kill('SIGKILL'), 90000);
    const next = async () => { if (busy || !answers.length || !out.slice(seen).includes(answers[0][0])) return; busy = true; const [ask, text] = answers.shift(); seen = out.indexOf(ask, seen) + ask.length; await sleep(400); p.stdin.write(text + '\n'); busy = false; next(); };
    const hear = d => { out += d; next(); if (/<<ended \d+>>/.test(out)) p.kill('SIGKILL'); };
    p.stdout.on('data', hear); p.stderr.on('data', hear);
    p.on('close', () => { clearTimeout(late); fin({ code: Number(/<<ended (\d+)>>/.exec(out)?.[1] ?? -1), out, unasked: answers.length }); });
  });
  const NUM2 = '0' + digits(15), CVC2 = 'K' + digits(5), NAME2 = 'Ravi ' + letters(7);
  const fresh = await asOwner(['docs', 'new', 'Amex', 'me', '-', 'Card'], [['number of Amex (not shown; Enter to skip): ', NUM2], ['Once more, to be sure: ', NUM2], ['expiry of Amex (as MM/YY; Enter to skip): ', '14/33'], ['expiry of Amex (as MM/YY; Enter to skip): ', '11/33'],
    ['security code of Amex (not shown; Enter to skip): ', CVC2], ['Once more, to be sure: ', CVC2 + '9'], ['security code of Amex (not shown', CVC2], ['Once more', CVC2], ['name on card of Amex (Enter to skip): ', '']]);
  const amex = opened('Amex'), echoed = fresh.out.replace(/\r/g, '');
  check('vault items add at the owner\'s Terminal makes the item and asks for each field: a hidden one twice and never shown, another once; a month that is none is said and asked for again; Enter skips one', fresh.code === 0 && fresh.unasked === 0 && /Saved Amex \(Card\), sealed in the vault/.test(echoed) && amex.number === NUM2 && amex.expiry === '2033-11' && amex['security code'] === CVC2 && amex['name on card'] === undefined
    && !echoed.includes(NUM2) && !echoed.includes(CVC2) && /takes a month and a year, typed as MM\/YY/.test(echoed) && (await listed('Amex')).fields_missing.join() === 'name on card', `exit ${fresh.code}, prompts left ${fresh.unasked}: ${echoed.replace(/\s+/g, ' ').slice(-160)}`);
  const rest = await asOwner(['docs', 'set', '-', 'amex'], [['name on card of amex (Enter to skip): ', NAME2]]), one2 = await asOwner(['docs', 'set', 'me', 'Amex', 'EXPIRY'], [['expiry of Amex (as MM/YY; Enter to skip): ', '02/35']]), none = await asOwner(['docs', 'set', '-', 'Amex']), noSuch = await asOwner(['docs', 'set', '-', 'Amex', 'pin']), blind = await asOwner(['docs', 'set', '-', 'Amex', 'expiry'], [], false);
  check('vault items set asks only for the fields with nothing saved, or for the one named; with nothing left it says so; a field the item has not is said; with no terminal nothing is asked', rest.code === 0 && rest.unasked === 0 && !/expiry|number of/.test(rest.out) && opened('Amex')['name on card'] === NAME2 && one2.code === 0 && /Changed the expiry of Amex/.test(one2.out) && opened('Amex').expiry === '2035-02'
    && none.code === 0 && /Every field of Amex has something saved/.test(none.out) && noSuch.code !== 0 && /has no field called "pin"/.test(noSuch.out) && blind.code === 1 && /run vault docs set in your own Terminal/.test(blind.out) && opened('Amex').expiry === '2035-02', `${rest.code} ${one2.code} ${none.code} ${noSuch.code} ${blind.code}: ${noSuch.out.replace(/\s+/g, ' ').slice(0, 100)}`);
  const catNo = await asOwner(['categories', 'add', 'pays', 'Fuel card', 'number:number:hidden'], [], false), catYes = await asOwner(['categories', 'add', 'pays', 'Fuel card', 'number:number:hidden']), catRm = await asOwner(['categories', 'remove', 'Fuel card']);
  check('marking a category as able to pay, and removing one, need the owner\'s Terminal', catNo.code === 1 && /run vault categories add in your own Terminal/.test(catNo.out) && catYes.code === 0 && /Added the category Fuel card: number\.\s+Its items can pay/.test(catYes.out.replace(/\r/g, '')) && catRm.code === 0 && /Removed the category Fuel card/.test(catRm.out) && !(await call('categories')).categories.some(c => c.name === 'Fuel card'), `${catNo.code} ${catYes.code} ${catRm.code}`);
  // What the owner is shown when they open an item: every field, on their own screen only (the test reads it in its place).
  const shownAmex = execFileSync('node', [join(ROOT, 'cli/docs-files.mjs'), 'write'], { env: { ...env, VAULT_DOCS_TEST: '1' }, input: admin(['docs', 'open', 'Amex', 'me']) }).toString();
  check('vault items open shows the owner every saved field of an item that has no scan', shownAmex === `Amex (Card):\nNumber: ${NUM2}\nexpiry: 2035-02\nsecurity code: ${CVC2}\nname on card: ${NAME2}\n`, shownAmex.split('\n')[0]);
  // The list, as a person at a terminal reads it: names of fields, never what is in them.
  const inTerm = args => new Promise(fin => {
    const p = spawn('/usr/bin/python3', ['-c', 'import pty, sys; pty.spawn(sys.argv[1:])', '/bin/sh', '-c', '"$@"; echo "<<ended $?>>"', 'sh', process.execPath, join(ROOT, 'cli/vault.mjs'), ...args], { env: { PATH: process.env.PATH, HOME: FILES, VAULT_SOCK: SOCK, VAULT_ALLOW_HTTP_LOCAL: '1', VAULT_APP: '' }, cwd: FILES, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; const late = setTimeout(() => p.kill('SIGKILL'), 30000), hear = d => { out += d; if (/<<ended \d+>>/.test(out)) p.kill('SIGKILL'); };
    p.stdout.on('data', hear); p.stderr.on('data', hear); p.on('close', () => { clearTimeout(late); fin(out.replace(/<<ended \d+>>/, '').replace(/\r/g, '')); });
  });
  const shownList = await inTerm(['items']), shownCats = await inTerm(['categories']), asDocs = await inTerm(['docs']);
  check('vault items and vault categories read plainly at a terminal: each item with its category and the names of its fields, each category with its fields; vault docs lists the same items', /(^|\n)Amex  \(Card\)  saved: number, expiry, security code, name on card\n/.test(shownList) && /(^|\n)Home  \(Address\)  saved: full name, phone, line 1, city, state, PIN code, country; not yet: line 2, landmark\n    Vault may type it into forms on: /.test(shownList)
    && /(^|\n)Card  \(can pay\)  \d+ saved\n    number \(number, hidden\), expiry \(month\), security code \(number, hidden\), name on card\n/.test(shownCats) && /(^|\n)Loyalty card  \(added by an agent\)  1 saved\n/.test(shownCats) && /(^|\n)Amex  \(Card\)/.test(asDocs) && /vault docs open/.test(asDocs) && /vault items open/.test(shownList)
    && ![shownList, shownCats, asDocs].some(x => LONG().some(s => x.includes(s)) || x.includes(NUM2) || x.includes(CVC2)), shownList.split('\n').slice(0, 2).join(' / '));

  // 12. A locked vault types nothing, and locking empties what the vault put in, a dropdown and a text area too.
  [view, street, state, city] = await at(t, A.origin + '/address', box('Flat, house, street'), box('State'), box('City')); await fill(t, street, 'Home', 'line 1'); await fill(t, state, 'Home', 'state'); const onPage = [await held(A, '/address street'), await held(A, '/address state')];
  await call('lock'); const locked = await fill(t, city, 'Home', 'city'), wiped = [await held(A, '/address street'), await held(A, '/address state')]; admin(['unlock']);
  check('a locked vault types nothing, and locking empties the text area and puts back the dropdown it filled', onPage.join('|') === `${STREET}|KA` && locked.result === 'locked' && wiped.join('|') === '|', `${locked.result} "${wiped.join('|') === '|' ? '' : 'still there'}"`);
  const offNow = admin(['docs', 'allow', A.origin, '-', 'off']), off = await fill(t, city, 'Home', 'city'); admin(['docs', 'allow', A.origin, '-', 'Home', 'Main card']);
  check('off stops every item for that site', /No document goes to/.test(offNow) && off.result === 'not_allowed', off.result);

  // 13. What a field is, how a value is checked and how it is made ready to type: the three small functions on their own.
  const UNSEEN = /[\p{Cc}\p{Cf}]/u, saves = (type, v) => toSave(type, v, UNSEEN).value, types = (type, v, as) => toType(type, v, as);
  check('a date is kept as YYYY-MM-DD and a month as YYYY-MM, whichever way they were typed; what is no date is none', saves('date', '7/3/1988') === '1988-03-07' && saves('date', '07.03.1988') === '1988-03-07' && saves('date', '1988-3-7') === '1988-03-07' && saves('date', '29-02-2024') === '2024-02-29' && saves('date', '29-02-2023') === undefined && saves('date', '07-13-1988') === undefined
    && saves('month', '8/31') === '2031-08' && saves('month', '08 / 2031') === '2031-08' && saves('month', '2031-8') === '2031-08' && saves('month', '0/31') === undefined && saves('month', '08/3') === undefined && saves('number', ' AB 12 ') === 'AB 12' && saves('text', '  two  words ') === 'two  words');
  const aug = types('month', '2031-08', 'MM').how, day = types('date', '1988-03-07', 'D').how, whole = types('date', '1988-03-07', 'DD-MM-YYYY');
  check('for a dropdown, a month may read as its number with or without a nought or as its name, a day and a year likewise; a whole date only as it is typed', JSON.stringify(aug.picks) === '["08","8","august","aug"]' && aug.loose === true && JSON.stringify(day.picks) === '["07","7"]' && JSON.stringify(types('month', '2031-08', 'YY').how.picks) === '["2031","31"]' && whole.s === '07-03-1988' && JSON.stringify(whole.how.picks) === '["07-03-1988"]' && whole.how.loose === false && whole.how.iso === '1988-03-07'
    && types('number', 'AB 12-3').s === 'AB123' && types('number', 'AB 12-3', 'saved').s === 'AB 12-3' && types('text', 'As Saved, 2').s === 'As Saved, 2' && fieldSpec('card number:NUMBER:hidden', () => true).type === 'number' && fieldSpec('a:b', () => true).error !== undefined && fieldSpec('x', () => false).error !== undefined);

  // 14. At most 100 values an hour.
  [view, city] = await at(t, A.origin + '/address', box('City'));
  const spent = replies.filter(x => /"result":"(filled|not_taken)"/.test(x)).length; let n = spent, last;
  for (; n < 110; n++) { last = await fill(t, city, 'Home', 'city'); if (last.result !== 'filled') break; }
  await fill(t, city, undefined, undefined, { clear: 'yes' }); const capped = await fill(t, city, 'Home', 'city');
  check('at most 100 saved values an hour are typed; after that nothing is', spent < 100 && n === 100 && last.result === 'capped' && /at most 100 saved values an hour/.test(last.why) && capped.result === 'capped' && await held(A, '/address city') === '', `${spent} before, capped at ${n}: ${last?.why}`);

  // 15. The agent never got a value: not in any reply, the log, or what the gateway printed. The log names the item and the field.
  const log = readFileSync(join(DIR, 'log.jsonl'), 'utf8'), all = [...replies, log, gwOut], long = [...LONG(), NUM2, CVC2, NAME2], short = SHORT();
  const leaks = all.filter(x => long.some(s => x.includes(s)) || short.some(s => scrub(x).includes(s))), lines = log.split('\n').filter(l => l.includes('"cmd":"fill"')).map(l => JSON.parse(l));
  check('no reply, log line or gateway output ever holds a value, or how long one is', leaks.length === 0 && !all.some(x => /"(length|digits|characters)":\s*\d/.test(x)) && A.saw.size > 20 && replies.length > 150, `leaks ${leaks.length}${leaks.length ? ': ' + leaks[0].slice(0, 160).replace(/\d{5,}/g, '<...>') : ''}`);
  check('the log has a line for each try, with the item, the field, the site, the tab and who asked', lines.some(l => l.result === 'filled' && l.doc === 'main CARD' && l.field === 'EXPIRY' && l.origin === A.origin && l.tab === t && l.caller === 'test') && lines.some(l => l.result === 'not_allowed' && l.field === 'expiry') && lines.some(l => l.result === 'not_taken') && lines.some(l => l.result === 'no_field')
    && log.split('\n').some(l => l.includes('"cmd":"docs set"') && l.includes('"doc":"Travel card"') && l.includes('"field":"name on card"') && l.includes('"result":"ok"')) && log.split('\n').some(l => l.includes('"cmd":"categories add"') && l.includes('"doc":"Loyalty card"')) && log.split('\n').some(l => l.includes('"cmd":"admin docs set"') && l.includes('"field":"expiry"')), `${lines.length} lines`);
} catch (e) { check('the checks ran to the end', false, e.stack || String(e)); }

const failed = results.filter(x => !x.pass).length;
console.log(`${results.length - failed} of ${results.length} passed`);
if (failed) console.log(gwOut.split('\n').slice(-15).join('\n'));
await done(failed ? 1 : 0);
