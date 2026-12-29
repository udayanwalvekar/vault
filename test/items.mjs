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
import { startForms, COUNTER } from './forms.mjs';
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

const CAP = 190;   // the hour's allowance for this run (100 on a real vault): these checks type more than 100 values
// Two sites: one the owner allows, and another one.
let B = { origin: '' }; const A = await startForms(() => B.origin); B = await startForms();
// Three more sites on which no card is ever typed before their check: the stop before paying goes by the site, for the
// whole vault, so "no stop" can only be shown on a site of its own.
const S1 = await startForms(), S2 = await startForms(), S3 = await startForms();
while ([A.origin, B.origin, S1.origin, S2.origin, S3.origin].some(o => o.includes(CVC)) || /^(?:19|20)/.test(CVC)) CVC = digits(4);   // not a port of these two sites, and not a year

mkdirSync(DIR, { recursive: true, mode: 0o700 });
const env = { ...process.env, VAULT_DIR: DIR, VAULT_SOCK: SOCK, VAULT_ALLOW_HTTP_LOCAL: '1', VAULT_CALLER: 'test', VAULT_NUMBERS_PER_HOUR: String(CAP), VAULT_CODES_PORT: String(await freePort()), VAULT_CHROME_PORT: String(await freePort()) };
const gw = spawn('node', [join(ROOT, 'gateway/server.mjs')], { env });
let gwOut = ''; gw.stdout.on('data', d => gwOut += d); gw.stderr.on('data', d => gwOut += d);
for (let i = 0; i < 360 && !gwOut.includes('gateway ready') && gw.exitCode === null; i++) await sleep(250);
const FILES = DIR.replace(/\/?$/, '') + '-files';
const done = async code => { gw.kill('SIGTERM'); await sleep(1500); A.close(); B.close(); S1.close(); S2.close(); S3.close(); rmSync(DIR, { recursive: true, force: true }); rmSync(FILES, { recursive: true, force: true }); rmSync(SOCK, { force: true }); process.exit(code); };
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
const newItem = (name, kind, whose = 'me', mode = 'new') => admin(['docs', 'add', name, whose, '-', kind, mode], '\n{"files":[]}\n'), set = (name, field, value, whose = 'me') => admin(['docs', 'set', name, whose, field], value);
const opened = (name, whose = 'me') => { try { const o = JSON.parse(admin(['docs', 'open', name, whose])); return { number: o.number, ...Object.fromEntries(o.fields.map(f => [f.name, f.value])) }; } catch { return {}; } };
// An answer's own retry line, run as it is written, with the word for sure= put in: what an agent does with it.
const retry = (line, sure) => { const [, cmd, rest] = /^vault (\w+) (.*) sure=<[^>]+>$/.exec(line) || [], args = {}; for (const m of (rest || '').matchAll(/(\w+)=(?:"([^"]*)"|'([^']*)'|(\S+))/g)) args[m[1]] = m[2] ?? m[3] ?? m[4]; return call(cmd, { ...args, sure }); };
const listed = async name => (await call('docs', { as: 'items' })).items.find(d => d.name === name);
const old8Box = view => !/cc-number|cc-exp|cc-csc|cc-name/.test(view.page);   // the page's own markup is not part of what vault see shows
// A document with its scan (one made-up file, or two), as the owner's channel takes it.
const SCAN = n => '\n' + JSON.stringify({ files: Array.from({ length: n }, (_, i) => ({ type: 'application/pdf', b64: Buffer.from(`%PDF-1.4\nmade up ${i}\n`).toString('base64') })) });
const CVC3 = 'Q' + digits(2), P_NUM = 'P' + digits(7), TEST_CARD = '4242 4242 4242 4242';   // a short security code; a passport's number; the payment companies' published test number (it carries a card number's check sum)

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
  const BAD = [['x', 'a:nope'], ['x', 'a:number', 'A'], ['x'], ['', 'a'], ['x', 'off'], ['x', 'a', '__proto__'], ['x', 'number:month'], ['x', 'Number:date:hidden'], ['A name that is far too long for a category', 'a'], ['Wide\u3000name', 'a'], ['x', 'un\u200bseen'], ['x', 'f'.repeat(31)], ['off', 'a'], ['x', ...Array.from({ length: 21 }, (_, i) => 'f' + i)]];
  const bad = BAD.map(([name, ...f]) => call('categories', { action: 'add', name, fields: f.join('\n') })), badSaid = await Promise.all(bad);
  check('a category or a field with a name that is not plain, a kind the vault does not know, the same field twice, no field at all, a field called "off", a field called "number" that is no number, or more than 20 fields is not added', badSaid.every(r => typeof r.error === 'string') && (await call('categories')).categories.length === 6, badSaid.map(r => (r.error || 'ADDED').slice(0, 28)).join(' | '));
  // Only the owner says that a category can pay, and only the owner removes one, and not while something is saved in it.
  const sneaky = await call('categories', { action: 'add', name: 'Gift card', fields: 'code:number:hidden', pays: true, can_pay: true }), counted = (await call('categories')).categories.find(c => c.name === 'Gift card'), agentCannot = await call('categories', { action: 'add', name: 'Gift card', fields: '', pays: 'cannot' });
  const cannot = admin(['categories', 'add', 'cannot', 'Gift card']), afterCannot = (await call('categories')).categories.find(c => c.name === 'Gift card'), ownPays = admin(['categories', 'add', 'pays', 'Debit card', 'number:number:hidden', 'expiry:month']), marked = admin(['categories', 'add', 'pays', 'Gift card']), starterCannot = admin(['categories', 'add', 'cannot', 'Card']);
  const cats = (await call('categories')).categories, gone = admin(['categories', 'remove', 'Loyalty card']), back = admin(['categories', 'add', '-', 'Loyalty card', 'number:number:hidden', 'member since:date', 'tier']);   // this time the owner's own
  check('a category an agent added counts as one that can pay until the owner says it cannot; only the owner says either, and a starter category that can pay stays so', sneaky.created === true && sneaky.can_pay === true && counted.can_pay === true && counted.added_by === 'agent' && agentCannot.can_pay === true && /^Gift card: no new field/.test(cannot) && /Its items cannot pay/.test(cannot) && afterCannot.can_pay === undefined
    && cats.find(c => c.name === 'Debit card').can_pay === true && cats.find(c => c.name === 'Debit card').added_by === undefined && /Its items can pay/.test(marked) && cats.find(c => c.name === 'Gift card').can_pay === true && /^ERR .*starts with as one that can pay/.test(starterCannot) && (await call('categories')).categories.find(c => c.name === 'Card').can_pay === true && (await call('categories')).categories.find(c => c.name === 'Loyalty card').added_by === undefined, `${JSON.stringify(sneaky).slice(0, 80)} | ${cannot.split('\n')[1]} | ${starterCannot.slice(0, 60)}`);
  newItem('Coffee club', 'Loyalty card');
  const used = admin(['categories', 'remove', 'loyalty card']), starter = admin(['categories', 'remove', 'Address']), ownPart = admin(['categories', 'remove', 'Card']), unknownCat = admin(['categories', 'remove', 'No such']), agentRm = await call('categories', { action: 'remove', name: 'Gift card' });
  check('the owner removes a category only while nothing is saved in it; one Vault starts with stays, and an agent removes none', /^Removed the category Loyalty card\./.test(gone) && /^Added the category Loyalty card: number, member since, tier\./.test(back) && /^ERR vault: 1 item is saved in the category Loyalty card/.test(used) && /^ERR .*one of the categories Vault starts with/.test(starter) && /as far as it was yours/.test(ownPart) && /^ERR .*no category called/.test(unknownCat)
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
  cli(['items', 'set', 'Travel card', 'security code', '--stdin'], 'Z41');   // this one stays the agent's: Vault's window says so further down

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
  const HOME_LINE = 'Home  (Address, yours): full name, phone, line 1, line 2 (nothing saved), landmark (nothing saved), city, state, PIN code, country', askedAgent = admin(['docs', 'allow-check', A.origin, '-', 'Travel card']);
  check('the owner\'s window is given the site, whether one of them can pay, and each item with its category, whose it is and every field by name; a field an agent saved, and one with nothing saved, say so', asked === `${A.origin}\npays\nMain card  (Card, yours): number, expiry, security code, name on card\n${HOME_LINE}\n` && askedPlain === `${A.origin}\nplain\n${HOME_LINE}\nMe  (Personal details, yours): full name (nothing saved), first name (nothing saved), last name (nothing saved), father's name (nothing saved), date of birth, gender (nothing saved), phone (nothing saved), email\n`
    && askedAgent === `${A.origin}\npays\nTravel card  (Card, yours): number (nothing saved), expiry (nothing saved), security code (saved by an agent), name on card\n`, JSON.stringify(asked));
  check('the owner\'s allow says what it covers, that one of them can pay, and for how long it is typed in their Chrome', /^Vault can now type what is saved under "Main card", "Home", [^\n]* into forms on \S+ when an agent asks, and upload their scans there\. Agents never get any of it from Vault/.test(allowed) && /\nOne of these can pay\. In your Chrome it can be typed for the next 15 minutes; after that Vault asks you again there\. In Vault's own browser it can be typed until you take this back, and an agent is stopped before any button is pressed on that site after it was typed/.test(allowed) && /Stop it with: vault items allow /.test(allowed), allowed.slice(0, 120));
  // The window's own words, read out of vault-root.sh and run with "say" (nothing is shown): one item or several, and the line about paying.
  const script = /<<'EOS' \|\| echo failed\n([^]*?)\nEOS\n/.exec(readFileSync(join(ROOT, 'setup/vault-root.sh'), 'utf8'))?.[1] || '', words = (...a) => { try { return execFileSync('/usr/bin/osascript', ['-', 'say', ...a], { input: script, stdio: ['pipe', 'pipe', 'pipe'] }).toString(); } catch (e) { return 'ERR ' + e.stderr; } };
  const one = words('https://shop.example', 'pays', 'Main card  (Card, yours)'), some = words('https://shop.example', 'pays', 'Main card  (Card, yours)', 'Home  (Address, yours)'), plain = words('https://shop.example', 'plain', 'Home  (Address, yours)'), liar = words('https://shop.example', 'plain', 'pays', 'Home  (Address, yours)');
  check('Vault\'s window names the site first, then each item with its category, and says in its own words when one can pay; an item\'s name cannot say it for it or unsay it', one === 'Vault was asked to let your agents use one of your saved items on this website:\n\n    https://shop.example\n\nThe item:\n\n    Main card  (Card, yours)\n\nAllow lets Vault type every field named there into forms on that website, and upload its scans there. This one can pay: what Vault types into a checkout there can be charged. In your Chrome it can be typed for the next 15 minutes; in Vault\'s own browser until you take this back. Press Allow only if you asked for this.\n'
    && some.endsWith('Allow lets Vault type every field named there into forms on that website, and upload their scans there. One of these can pay: what Vault types into a checkout there can be charged. In your Chrome it can be typed for the next 15 minutes; in Vault\'s own browser until you take this back. Press Allow only if you asked for this.\n') && !/can pay/.test(plain) && !/can pay/.test(liar.split('The items:')[0]) && !/can pay:/.test(liar), one.split('\n').pop() || one.slice(-160));

  // 4. A checkout: the card number into a box that groups its digits, the expiry into one box that puts in its own
  // " / ", the security code into a password box, the name as it was saved.
  const filled = [await fill(t, num, 'Main card', 'number'), await fill(t, exp, 'main CARD', 'EXPIRY'), await fill(t, cvc, 'Main card', 'security code'), await fill(t, name, 'Main card', 'name on card')];
  view = await call('see', { tab: t });
  const sawCard = [await held(A, '/checkout ccnum'), await held(A, '/checkout ccexp'), await held(A, '/checkout cvc'), await held(A, '/checkout ccname')];
  check('a card goes into a checkout: number, expiry, security code and name, each into its own box, and the site has them', filled.every(x => x.result === 'filled' && x.document === 'Main card' && x.origin === A.origin) && filled[1].field === 'expiry' && sawCard.join('|') === [CARD_SAVED, `${MM} / ${YY}`, CVC, HOLDER].join('|'), filled.map(x => x.result).join() + ' ' + sawCard.map((v, i) => v === [CARD_SAVED, `${MM} / ${YY}`, CVC, HOLDER][i]).join());
  check('vault see shows each of those boxes as filled by the vault, and nothing of what is in them', [name, num, exp, cvc].every(ref => new RegExp(`\\[${ref}\\] textbox "[^"]*" \\(filled by the vault\\)`).test(view.page)) && !LONG().some(s => view.page.includes(s)) && !SHORT().some(s => scrub(view.page).includes(s)), view.page.split('\n').filter(l => /filled by/.test(l)).length + ' boxes marked');
  const typedOver = await call('type', { tab: t, ref: exp, text: '01/40' });
  check('an agent cannot type over a box the vault filled', /can't be typed over/.test(typedOver.error || '') && await held(A, '/checkout ccexp') === `${MM} / ${YY}`, typedOver.error);
  // A box says what it is for in the web's own words (autocomplete: cc-number, cc-exp, cc-csc ...). A field whose
  // category names the words it fits is not typed into a box that declares another: a real card form moves the cursor on
  // by itself, and a click can land one box off (found on a real Stripe form, 29 Dec: the security code was typed into
  // the expiry box and answered "filled"). A field with no such words (a category of the owner's own) goes anywhere a
  // value may go; and what is typed is answered with the box's own word.
  const tbx = (await call('open', { url: A.origin + '/checkout' })).tab, [, nameX, numX, expX] = await at(tbx, A.origin + '/checkout', box('Name on card'), box('Card number'), box('Expiry'));
  const codeIntoExp = await fill(tbx, expX, 'Main card', 'security code'), lineIntoName = await fill(tbx, nameX, 'Home', 'line 1'), ownAnywhere = await fill(tbx, nameX, 'Coffee club', 'tier'), rightBox = await fill(tbx, numX, 'Main card', 'number'); await sleep(300);
  const [, fullX] = await at(tbx, A.origin + '/address', box('Full name')), nameAsName = await fill(tbx, fullX, 'Main card', 'name on card'); await call('close', { tab: tbx });
  check('a field is not typed into a box the page marks for something else, and the answer says so; a field of the owner\'s own category goes where any value may; what is typed is answered with the box\'s own word', [codeIntoExp, lineIntoName].every(x => x.result === 'not_taken' && /marks for something else than this field/.test(x.why)) && !A.saw.get('/checkout ccexp')?.includes(CVC) && filled[0].box === 'cc-number' && filled[2].box === 'cc-csc'
    && ownAnywhere.result === 'filled' && ownAnywhere.box === 'cc-name' && rightBox.result === 'filled' && rightBox.box === 'cc-number' && nameAsName.result === 'filled' && nameAsName.box === 'name' && old8Box(view), `${codeIntoExp.result} ${lineIntoName.result} ${ownAnywhere.result}/${ownAnywhere.box} ${rightBox.box} ${nameAsName.box}`);
  // doc= means item=, and with no field it is the number, as before there were fields.
  await fill(t, num, undefined, undefined, { clear: 'yes' }); const old = await call('fill', { tab: t, ref: num, doc: 'Main card' });
  check('doc= still means item=, and no field means the number', old.result === 'filled' && old.field === undefined && /typed the number/.test(old.why) && await held(A, '/checkout ccnum') === CARD_SAVED, JSON.stringify(old).slice(0, 120));

  // 5. The pay stop. Once the vault typed a card on a site, no button there is pressed the first time: not the Pay
  // button, not Enter, not a button that only shows something. A tick box is not a button. The agent says which case it is.
  const pay = refOf(view, /\[(\d+)\] button "Pay 499"/), show = refOf(view, /\[(\d+)\] button "Show order details"/), tick = refOf(view, /\[(\d+)\] checkbox "Save this card"/);
  const stopped = await call('click', { tab: t, ref: pay }), entered = await call('press', { tab: t, key: 'Enter' }), wrongWord = await call('click', { tab: t, ref: pay, sure: 'no-access' }), viaDownload = await call('download', { tab: t, ref: pay }); await sleep(500);
  const noPost = !A.posts.some(p => p.path === '/checkout'), ticked = await call('click', { tab: t, ref: tick }), shownHeld = await call('click', { tab: t, ref: show }), shownOk = await call('click', { tab: t, ref: show, sure: 'not-paying' });
  check('after a card was typed, the Pay button, Enter and a download click are not pressed the first time, and a word for another stop does not open this one; nothing was sent', [stopped, entered, wrongWord, viaDownload].every(x => x.result === 'spends_money') && stopped.button === 'Pay 499' && entered.button === 'Enter' && noPost
    && stopped.to_press === `vault click tab=${t} ref=${pay} sure=<owner-asked-to-pay | not-paying>` && /owner-asked-to-pay: the owner asked in this chat for this purchase, from this seller, at the price the page shows now/.test(stopped.why) && /"fill in the card" is not "pay"/.test(stopped.why), `${[stopped, entered, wrongWord, viaDownload].map(x => x.result || 'pressed')} sent: ${!noPost}`);
  check('a tick box is not held; any button is, and goes through once the agent says it is not paying', ticked.result === undefined && ticked.url === A.origin + '/checkout' && await held(A, '/checkout keep') === 'on' && shownHeld.result === 'spends_money' && shownOk.result === undefined && (await call('see', { tab: t })).page.includes('1 x Notebook'), `${ticked.result} ${shownHeld.result} ${shownOk.result}`);
  // The stop goes by the site and the time, not by the box: a checkout takes the card on one step and pays on the next,
  // and by then the box is gone. The page empties the card's boxes ("use another card"): still held. The vault's own
  // clear=yes: still held.
  const another = await call('click', { tab: t, ref: refOf(view, /\[(\d+)\] button "Use another card"/), sure: 'not-paying' }), emptiedByPage = await held(A, '/checkout ccnum'), afterPage = await call('click', { tab: t, ref: show });
  for (const [ref, f] of [[num, 'number'], [exp, 'expiry'], [cvc, 'security code'], [name, 'name on card']]) await fill(t, ref, 'Main card', f);
  for (const ref of [num, exp, cvc, name]) await fill(t, ref, undefined, undefined, { clear: 'yes' });
  const afterClear = await call('click', { tab: t, ref: show });
  check('the stop stays when the page empties the card\'s boxes, and when the vault takes its card out again: it goes by the site, not by the box', another.result === undefined && emptiedByPage === '' && await held(A, '/checkout cvc') === '' && afterPage.result === 'spends_money' && afterClear.result === 'spends_money' && await held(A, '/checkout ccnum') === '', `${another.result} "${emptiedByPage}" ${afterPage.result} ${afterClear.result}`);
  // The next step of the checkout: a page with no box at all, and the button that places the order. (Review, 29 Dec:
  // the stop asked at "Continue" and was silent here, and the card was charged.)
  for (const [ref, f] of [[num, 'number'], [exp, 'expiry'], [cvc, 'security code'], [name, 'name on card']]) await fill(t, ref, 'Main card', f);
  const onward = await call('click', { tab: t, ref: refOf(view, /\[(\d+)\] button "Continue to review"/), sure: 'not-paying' }); await sleep(500);
  const review = await call('see', { tab: t }), place = refOf(review, /\[(\d+)\] button "Place order"/), placed = await call('click', { tab: t, ref: place }), enterThere = await call('press', { tab: t, key: 'Enter' }); await sleep(500);
  check('on the next step, a page with no box at all, "Place order" is held and so is Enter: nothing was sent', onward.result === undefined && /\/review$/.test(review.url) && placed.result === 'spends_money' && placed.button === 'Place order' && enterThere.result === 'spends_money' && !A.posts.some(p => p.path === '/review'), `${onward.result} ${review.url} ${placed.result} ${enterThere.result} sent: ${A.posts.some(p => p.path === '/review')}`);
  // A press that fails is not written down as made (a ref that is no part of the page).
  const ghost = await call('click', { tab: t, ref: 987654, sure: 'not-paying' });
  const ordered = await call('click', { tab: t, ref: place, sure: 'owner-asked-to-pay' }); await sleep(600);
  [view] = await at(t, A.origin + '/review'); const freeAfter = await call('click', { tab: t, ref: refOf(view, /\[(\d+)\] button "Show the delivery note"/) });
  check('a press that went through as owner-asked-to-pay ends the stop: the order is placed, and the next button on that site is pressed as always', ordered.result === undefined && A.posts.some(p => p.path === '/review') && freeAfter.result === undefined && typeof ghost.error === 'string', `${ordered.result} ${freeAfter.result} ${ghost.error ? 'the ghost press failed' : 'GHOST PRESSED'}`);
  // And on the card's own page: the Pay button pressed as owner-asked-to-pay, and the site gets the card.
  [view, name, num, exp, cvc] = await at(t, A.origin + '/checkout', box('Name on card'), box('Card number'), box('Expiry'), box('Security code'));
  for (const [ref, f] of [[num, 'number'], [exp, 'expiry'], [cvc, 'security code'], [name, 'name on card']]) await fill(t, ref, 'Main card', f);
  const paid = await call('click', { tab: t, ref: refOf(view, /\[(\d+)\] button "Pay 499"/), sure: 'owner-asked-to-pay' }); await sleep(600);
  const post = A.posts.find(p => p.path === '/checkout'), payLog = readFileSync(join(DIR, 'log.jsonl'), 'utf8').split('\n').filter(l => l.includes('a card was typed on this site')).map(l => JSON.parse(l));
  check('when the agent says the owner asked for this purchase, the press goes through and the site gets the card; the log keeps what was not pressed and what was said, and "pressed" only of a press that was made', paid.result === undefined && post?.fields.ccnum === CARD_SAVED && post?.fields.cvc === CVC && post?.fields.ccexp === `${MM} / ${YY}`
    && payLog.some(l => l.result === '"Pay 499" after a card was typed on this site: not pressed' && l.origin === A.origin && l.caller === 'test') && payLog.some(l => l.result === 'pressed "Pay 499" after a card was typed on this site, as owner-asked-to-pay') && payLog.some(l => l.result === 'pressed "Show order details" after a card was typed on this site, as not-paying')
    && payLog.some(l => l.result === 'pressed "Place order" after a card was typed on this site, as owner-asked-to-pay') && !payLog.some(l => l.result.startsWith('pressed ""')), `${paid.result} ${Object.keys(post?.fields || {})} ${payLog.length} log lines`);

  // 5b. What the vault filled belongs to the page it filled it on. Sent to another site, the tab's parts are numbered
  // from the start again: no box there reads as filled, an agent types into the box of the same number, and no button is
  // held on a site where the vault typed no card. (Found 29 Dec: a box of the second site was shown as "filled by the vault".)
  // (In a tab of its own: a new tab's parts have small numbers, as the other site's will.)
  const t5 = (await call('open', { url: A.origin + '/checkout' })).tab, view5 = await call('see', { tab: t5 }), mine5 = ['Name on card', 'Card number', 'Expiry'].map(n => refOf(view5, box(n)));
  for (const [i, f] of ['name on card', 'number', 'expiry'].entries()) await fill(t5, mine5[i], 'Main card', f);
  const ELSEWHERE = A.origin.replace('127.0.0.1', 'localhost'), [there] = await at(t5, ELSEWHERE + '/checkout'), boxesThere = [...there.page.matchAll(/^\[(\d+)\] textbox "([^"]+)"(.*)$/gm)].map(m => ({ ref: Number(m[1]), name: m[2], more: m[3] }));
  const stale = boxesThere.find(b => mine5.includes(b.ref) && !/password/.test(b.more));   // a box of this page with the number of a box the vault filled on the last one
  const typedThere = stale ? await call('type', { tab: t5, ref: stale.ref, text: '4321' }) : {}, pressedThere = await call('click', { tab: t5, ref: refOf(there, /\[(\d+)\] button "Show order details"/) }), notMine = stale ? await fill(t5, stale.ref, undefined, undefined, { clear: 'yes' }) : {};
  check('a tab sent to another site forgets what the vault filled on the page before: a box there with the same number is not shown as filled, takes an agent\'s typing, is not emptied as the vault\'s, and no button is held on a site where no card was typed', !!stale && !/filled by the vault/.test(there.page) && typedThere.ok === true && pressedThere.result === undefined && notMine.result === 'not_a_box'
    && (await call('see', { tab: t5 })).page.includes(`[${stale.ref}] textbox "${stale.name}" (has text)`), `a box with a number from the last page: ${stale ? stale.name : 'NONE'}; ${/filled by the vault/.test(there.page) ? 'SHOWN AS FILLED' : 'not shown as filled'}; type: ${typedThere.ok || typedThere.error}; press: ${pressedThere.result || 'pressed'}; clear: ${notMine.result}`);
  await call('close', { tab: t5 });

  // 6. An older checkout: the expiry as dropdowns, built four ways. The vault picks the one choice that is that month
  // or year. vault see shows such a dropdown as filled, not its choices or which is chosen; vault choose can't pick over it.
  let m1, m2, m3, y1, y2, twins; [view, num, m1, m2, m3, y1, y2, twins] = await at(t, A.origin + '/checkout2', box('Card number'), box('Expiry month'), box('Month by name'), box('Month by number'), box('Expiry year'), box('Short year'), box('Twins'));
  const drops = [await fill(t, m1, 'Main card', 'expiry', { as: 'MM' }), await fill(t, m2, 'Main card', 'expiry', { as: 'MM' }), await fill(t, m3, 'Main card', 'expiry', { as: 'M' }), await fill(t, y1, 'Main card', 'expiry', { as: 'YYYY' }), await fill(t, y2, 'Main card', 'expiry', { as: 'YY' })];
  const sawDrops = [await held(A, '/checkout2 m1'), await held(A, '/checkout2 m2'), await held(A, '/checkout2 m3'), await held(A, '/checkout2 y1'), await held(A, '/checkout2 y2')], wantDrops = [String(+MM), 'm' + (+MM - 1), String(+MM), '20' + YY, YY];
  check('an expiry in dropdowns: the month by number with its name, by name alone, by bare number, the year in four digits and in two, each picked', drops.every(x => x.result === 'filled') && sawDrops.join() === wantDrops.join(), `${drops.map(x => x.result)} ${sawDrops.map((v, i) => v === wantDrops[i])}`);
  view = await call('see', { tab: t }); const m1Line = view.page.split('\n').find(l => l.includes(`[${m1}] `)) || '', picked = await call('choose', { tab: t, ref: m1, option: '01 - Jan', sure: 'not-paying' }), untouched = /combobox "Twins" \(dropdown, now "Pick": vault choose picks one of: Pick \| Karnataka \| Karnataka\)/.test(view.page);
  check('vault see shows a dropdown the vault picked in as filled, without its choices or the one chosen; vault choose cannot pick over it; other dropdowns are listed as always', m1Line === `[${m1}] combobox "Expiry month" (filled by the vault)` && !view.page.includes(MONTHS[+MM - 1]) && /can't be picked over/.test(picked.error || '') && await held(A, '/checkout2 m1') === String(+MM) && untouched, m1Line);
  // No one choice for it: a value the dropdown has not, two choices that read the same, the wrong part of the date. The
  // answer is the same word and the same sentence as for a box too short, and says nothing of the value.
  const tooShort = await fill(t, num, 'Coffee club', 'tier'), noChoice = await fill(t, twins, 'Far away', 'state'), twoFit = await fill(t, twins, 'Home', 'state'), wrongPart = await fill(t, y1, 'Main card', 'expiry', { as: 'MM' }), wholeInDrop = await fill(t, y1, 'Main card', 'expiry');
  const maxed = await fill(t, num, 'Far away', 'line 1');   // 150 characters into a box of 16
  check('a dropdown with no choice for the value, or with two, gets nothing picked; the answer is the one for a box that would cut the value, and says nothing of it', [noChoice, twoFit, wrongPart, wholeInDrop, maxed].every(x => x.result === 'not_taken' && x.why === maxed.why) && tooShort.result === 'filled' && !/\d/.test(maxed.why.replace(/as=DD-MM-YYYY|as=MM\/YYYY/g, '')) && await held(A, '/checkout2 y1') === '20' + YY && !A.saw.has('/checkout2 twins'), `${[noChoice, twoFit, wrongPart, wholeInDrop, maxed].map(x => x.result)}`);
  const putBack = await fill(t, y1, undefined, undefined, { clear: 'yes' });
  check('clear=yes puts a dropdown the vault picked in back to the choice the page came with', putBack.result === 'cleared' && await held(A, '/checkout2 y1') === '' && /combobox "Expiry year" \(dropdown, now "Year"/.test((await call('see', { tab: t })).page), putBack.result);
  // A card's field picked in a dropdown starts the stop like one typed into a box.
  const pay2 = await call('click', { tab: t, ref: refOf(view, /\[(\d+)\] button "Pay now"/) });
  check('a card\'s expiry picked in a dropdown starts the pay stop too', pay2.result === 'spends_money' && !A.posts.some(p => p.path === '/checkout2'), pay2.result);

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
  // An address is not a card: no button is held for it. (On a site of its own: on this one a card was typed a moment ago.)
  admin(['docs', 'allow', S1.origin, '-', 'Me', 'Coffee club']); const ta = (await call('open', { url: S1.origin + '/address' })).tab; let [va, bornA] = await at(ta, S1.origin + '/address', box('Born on'));
  await fill(ta, bornA, 'Me', 'date of birth'); const deliver = await call('click', { tab: ta, ref: refOf(va, /\[(\d+)\] button "Deliver here"/) }); await sleep(500);
  check('an item that cannot pay puts no stop on the page\'s buttons', deliver.result === undefined && S1.posts.some(p => p.path === '/address' && p.fields.dobtext === `${DOB.d}/${DOB.m}/${DOB.y}`), JSON.stringify(deliver).slice(0, 80));

  // 8. A category of the owner's own works like the ones Vault starts with: nothing in the program knows it by name.
  [va, city, full, born] = await at(ta, S1.origin + '/address', box('City'), box('Full name'), box('Born on'));
  const own = [await fill(ta, city, 'Coffee club', 'number'), await fill(ta, full, 'Coffee club', 'tier'), await fill(ta, born, 'Coffee club', 'member since', { as: 'MM/YY' })], sawOwn = [await held(S1, '/address city'), await held(S1, '/address fullname'), await held(S1, '/address dobtext')];
  const freePress = await call('click', { tab: ta, ref: refOf(va, /\[(\d+)\] button "Deliver here"/) }); await call('close', { tab: ta });
  check('an item in a category the owner made is typed like any other: its number, its words, its date; and it puts no stop on buttons', own.every(x => x.result === 'filled') && sawOwn[0] === MEMBER.replace(/\W/g, '') && sawOwn[1] === TIER.toUpperCase() && sawOwn[2] === `${DOB.m}/19` && freePress.result === undefined, `${own.map(x => x.result)} ${sawOwn[1] === TIER.toUpperCase()} ${sawOwn[2]}`);
  // One whose category the owner marked as able to pay does.
  newItem('Salary card', 'Debit card'); set('Salary card', 'number', CARD_SAVED); admin(['docs', 'allow', S2.origin, '-', 'Salary card']);
  const tp = (await call('open', { url: S2.origin + '/checkout' })).tab, [vp, numP] = await at(tp, S2.origin + '/checkout', box('Card number')), before8 = await call('click', { tab: tp, ref: refOf(vp, /\[(\d+)\] button "Show order details"/) }); await fill(tp, numP, 'Salary card', 'number');
  const ownStop = await call('click', { tab: tp, ref: refOf(vp, /\[(\d+)\] button "Pay 499"/) }); await call('close', { tab: tp });
  check('an item in a category the owner marked as able to pay gets the pay stop (on a site where nothing was held before it was typed)', before8.result === undefined && ownStop.result === 'spends_money', `${before8.result} ${ownStop.result}`);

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
  const frames = await call('frames'), agentAdds = await call('frames', { action: 'add', site: 'https://pay.site.example' }), noShop = admin(['frames', 'add', 'https://pay.site.example/form?x=1']), ownerAdds = admin(['frames', 'add', 'https://pay.site.example/form?x=1', 'https://shop.site.example/cart']);
  const mine = (await call('frames')).frames.find(f => f.frame === 'https://pay.site.example'), takenBack = admin(['frames', 'remove', 'https://pay.site.example', '-']);
  check('vault frames lists the payment companies\' form frames and the checkouts every shop shares; an agent adds none; the owner adds one for one shop only, and takes it back', frames.frames.map(f => f.frame).includes('https://js.stripe.com') && frames.frames.map(f => f.frame).includes('https://api.razorpay.com') && !frames.frames.some(f => /apse/.test(f.frame)) && frames.shared_checkouts.includes('https://checkout.stripe.com')
    && typeof agentAdds.error === 'string' && /say which shop it is for/.test(noShop) && /^Added https:\/\/pay\.site\.example for https:\/\/shop\.site\.example\./.test(ownerAdds) && mine?.added_by_owner === true && mine?.only_on === 'https://shop.site.example' && /^Removed https:\/\/pay\.site\.example/.test(takenBack) && !(await call('frames')).frames.some(f => f.frame === 'https://pay.site.example'), `${frames.frames.length} frames; ${ownerAdds.slice(0, 60)}`);
  // A checkout address that every shop of a payment company shares: the window is told, and says so in Vault's own words.
  const sharedAsk = admin(['docs', 'allow-check', 'https://checkout.stripe.com/c/pay/x', '-', 'Main card']), sharedPlain = admin(['docs', 'allow-check', 'https://rzp.io', '-', 'Home']), sharedWords = words('https://checkout.stripe.com', 'pays shared', 'Main card  (Card, yours): number'), notShared = words('https://shop.example', 'pays', 'shared  (Card, yours): number');
  check('allowing an item on a checkout that every shop shares says so in Vault\'s window; an item named "shared" cannot say it', sharedAsk === 'https://checkout.stripe.com\npays shared\nMain card  (Card, yours): number, expiry, security code, name on card\n' && sharedPlain === `https://rzp.io\nshared\n${HOME_LINE}\n`
    && sharedWords.endsWith('and upload its scans there. Every shop that uses this checkout shares this address: this allows them all. This one can pay: what Vault types into a checkout there can be charged. In your Chrome it can be typed for the next 15 minutes; in Vault\'s own browser until you take this back. Press Allow only if you asked for this.\n') && !/Every shop/.test(notShared), JSON.stringify(sharedAsk));
  // An item with no scan has nothing to go into an upload box.
  const noFile = await call('attach', { tab: t, ref: 1, item: 'Home' });
  check('an item saved without a scan is not attached anywhere: the answer says it has none', noFile.result === 'not_upload' && /has no scan or file saved with it/.test(noFile.why), JSON.stringify(noFile).slice(0, 120));
  const tf = (await call('open', { url: A.origin + '/framed' })).tab; await sleep(600); const inFrames = [];
  for (let ref = 1; ref <= 120; ref++) inFrames.push(await fill(tf, ref, 'Home', 'city'));
  await call('close', { tab: tf });
  check('a box in a frame gets nothing, whoever the frame belongs to', inFrames.filter(x => /frame inside the page/.test(x.why || '')).length >= 6 && !inFrames.some(x => x.result === 'filled'), `refused as a frame: ${inFrames.filter(x => /frame inside/.test(x.why || '')).length}`);

  // 9b. vault see, and a page that draws the card again in its own way: the number in groups of four, the name in
  // capitals, the expiry and a three-character security code after other words (review, 29 Dec: vault see handed the
  // agent the whole card from the picture). None of it is in the view; the rest of the page is.
  newItem('Picture card', 'Card'); for (const [f, v] of [['number', CARD_SAVED], ['expiry', EXPIRY], ['security code', CVC3], ['name on card', HOLDER]]) set('Picture card', f, v); admin(['docs', 'allow', A.origin, '-', 'Picture card']);
  const tpic = (await call('open', { url: A.origin + '/cardpicture' })).tab, [, p1, p2, p3, p4] = await at(tpic, A.origin + '/cardpicture', box('Name on card'), box('Card number'), box('Expiry'), box('Security code'));
  const drawn = [await fill(tpic, p1, 'Picture card', 'name on card'), await fill(tpic, p2, 'Picture card', 'number'), await fill(tpic, p3, 'Picture card', 'expiry'), await fill(tpic, p4, 'Picture card', 'security code')], pic = (await call('see', { tab: tpic })).page; await call('close', { tab: tpic });
  check('vault see leaves out what a page draws again of the card: the number in groups of four, the name in capitals, the expiry and a short security code after other words; the rest of the page stays', drawn.every(x => x.result === 'filled') && !LONG().some(x => pic.includes(x)) && ![CVC3, CVC3.toLowerCase(), EXPIRY].some(x => scrub(pic).includes(x)) && !pic.toLowerCase().includes(HOLDER.toLowerCase())
    && pic.includes('(not shown: it repeats what the vault typed)') && !/YOUR NAME|VALID THRU|CVV/.test(pic) && pic.includes('Notebook, 499') && /button "Pay"/.test(pic), pic.split('\n').filter(l => /not shown|Notebook|VALID|CVV/.test(l)).join(' | '));

  // 9c. A form that sends itself the moment its last box is full pays with no press at all. Nothing can stand before
  // that; the answer and the log at least say that the page moved on by itself.
  const tauto = (await call('open', { url: A.origin + '/autopay' })).tab, [, a1, a2] = await at(tauto, A.origin + '/autopay', box('Card number'), box('Security code'));
  const stays = await fill(tauto, a1, 'Main card', 'number'), goes = await fill(tauto, a2, 'Main card', 'security code'); await sleep(300); await call('close', { tab: tauto });
  check('a form that sends itself on its last box: the answer says the page moved on by itself, and so does the log', stays.result === 'filled' && stays.moved_on === undefined && goes.result === 'filled' && goes.moved_on === true && /moved on by itself right after this was typed/.test(goes.note) && A.posts.some(p => p.path === '/autopay')
    && readFileSync(join(DIR, 'log.jsonl'), 'utf8').split('\n').some(l => l.includes('the page moved on by itself right after a value that can pay was typed') && l.includes('"doc":"Main card"')), `${stays.result}/${stays.moved_on} ${goes.result}/${goes.moved_on}`);

  // 9d. Other things than a click send a form: a choice in a dropdown, the press vault attach makes on a button that is
  // no upload box, and a sign-in (it types the password and presses Enter). After a card was typed they get the same second look.
  admin(['docs', 'add', 'Receipt', 'me', '2041-01-01'], SCAN(1)); admin(['docs', 'allow', A.origin, '-', 'Receipt']);
  const tch = (await call('open', { url: A.origin + '/choosepay' })).tab, [vch, c1, emi] = await at(tch, A.origin + '/choosepay', box('Card number'), box('Instalments')), payParts = refOf(vch, /\[(\d+)\] button "Pay in parts"/);
  await fill(tch, c1, 'Main card', 'number');
  const chosen = await call('choose', { tab: tch, ref: emi, option: '3 payments' }), attached = await call('attach', { tab: tch, ref: payParts, item: 'Receipt' }), signed = await call('login', { tab: tch, account: 'work' }); await sleep(500);
  // A sign-in that did not go through (here: nothing is saved for this site) pressed nothing: the stop is still on after it.
  const signedSure = await retry(signed.to_press, 'owner-asked-to-pay'), afterFailedSignIn = await call('click', { tab: tch, ref: payParts }); await sleep(300);
  check('a sign-in that did not go through does not end the stop, though it was asked for as the owner\'s purchase; its retry line keeps the account', signed.to_press === `vault login tab=${tch} account="work" sure=<owner-asked-to-pay | not-paying>` && signedSure.result !== 'signed_in' && signedSure.result !== 'spends_money' && afterFailedSignIn.result === 'spends_money' && !A.posts.some(p => p.path === '/choosepay'), `${signed.to_press} | ${signedSure.result} | ${afterFailedSignIn.result}`);
  const sentEarly = A.posts.some(p => p.path === '/choosepay'), chosenSure = await call('choose', { tab: tch, ref: emi, option: '3 payments', sure: 'owner-asked-to-pay' }); await sleep(500); await call('close', { tab: tch });
  check('after a card was typed, a choice in a dropdown, the press vault attach makes on a button, and a sign-in are held like a click: nothing was sent; with the owner\'s word the choice is made', [chosen, attached, signed].every(x => x.result === 'spends_money') && /^vault choose tab=\d+ ref=\d+ option="3 payments" sure=</.test(chosen.to_press) && /^vault attach tab=\d+ ref=\d+ item="Receipt" sure=</.test(attached.to_press)
    && /^vault login tab=\d+ account="work" sure=</.test(signed.to_press) && /Vault did not sign in here/.test(signed.why) && !sentEarly && chosenSure.result === undefined && A.posts.some(p => p.path === '/choosepay' && p.fields.emi === '3'), `${[chosen, attached, signed, chosenSure].map(x => x.result || 'done')} sent early: ${sentEarly}`);

  // 9d1. The retry line after a held press is the same request again, whole: the page and the owner of a document for
  // vault attach (without them the retry attached every page, or another owner's), the whole choice for vault choose.
  admin(['docs', 'add', 'Proof', 'Office', '2041-01-01'], SCAN(2)); admin(['docs', 'allow', A.origin, 'Office', 'Proof']);
  const tup = (await call('open', { url: A.origin + '/uploadpay' })).tab, vup = await call('see', { tab: tup }), addProof = refOf(vup, /\[(\d+)\] button "Add proof"/); await fill(tup, refOf(vup, box('Card number')), 'Main card', 'number');
  const heldUp = await call('attach', { tab: tup, ref: addProof, item: 'Proof', page: 2, for: 'Office' }), sent1 = await retry(heldUp.to_press, 'not-paying'), gotFiles = await held(A, '/uploadpay count');
  const [vli] = await at(tup, A.origin + '/licence'), counter = refOf(vli, /\[(\d+)\] combobox "Counter"/), LONG_CHOICE = COUNTER + ' (evenings only)', heldChoice = await call('choose', { tab: tup, ref: counter, option: LONG_CHOICE }), chose = await retry(heldChoice.to_press, 'not-paying'); await call('close', { tab: tup });
  check('the retry line after a held press repeats the request whole: the page and whose document for vault attach (one page goes in, not both), the whole choice for vault choose', heldUp.result === 'spends_money' && heldUp.to_press === `vault attach tab=${tup} ref=${addProof} item="Proof" page=2 for="Office" sure=<owner-asked-to-pay | not-paying>` && sent1.result === 'attached' && gotFiles === '1'
    && heldChoice.result === 'spends_money' && heldChoice.to_press.includes(`option="${LONG_CHOICE}"`) && chose.chosen === LONG_CHOICE && await held(A, '/licence counter') === 'E', `${heldUp.to_press} -> ${sent1.result}, ${gotFiles} file(s) | ${chose.chosen || chose.error || chose.result}`);
  // 9d1b. The stop goes by the site, for the whole vault: a second tab on that site, and a window its page opens, are
  // held like the tab the card was typed in (second security read, 29 Dec: "Place order" was pressed from a second
  // tab). And each site keeps its own half hour: a purchase paid on another site does not end this one's.
  admin(['docs', 'allow', B.origin, '-', 'Main card']); const two = (await call('open', { url: A.origin + '/checkout' })).tab; let [v2a, n2a] = await at(two, A.origin + '/checkout', box('Card number')); await fill(two, n2a, 'Main card', 'number');
  const second = (await call('open', { url: A.origin + '/review' })).tab, inSecond = await call('click', { tab: second, ref: refOf(await call('see', { tab: second }), /\[(\d+)\] button "Place order"/) });
  const [vop] = await at(second, A.origin + '/opens'), opening = await call('click', { tab: second, ref: refOf(vop, /\[(\d+)\] link "Open the form"/), sure: 'not-paying' }), win = opening.opened_tabs?.[0]; await sleep(500);
  const inWindow = win ? await call('click', { tab: win, ref: refOf(await call('see', { tab: win }), /\[(\d+)\] button "Validate/) }) : {}; await sleep(300);
  const [v2b, n2b] = await at(two, B.origin + '/checkout', box('Card number')); await fill(two, n2b, 'Main card', 'number'); const paidB = await call('click', { tab: two, ref: refOf(v2b, /\[(\d+)\] button "Pay 499"/), sure: 'owner-asked-to-pay' }); await sleep(400);
  [v2a] = await at(two, A.origin + '/checkout'); const backOnA = await call('click', { tab: two, ref: refOf(v2a, /\[(\d+)\] button "Show order details"/) }); await at(two, B.origin + '/checkout'); const freeOnB = await call('click', { tab: two, ref: refOf(await call('see', { tab: two }), /\[(\d+)\] button "Show order details"/) });
  if (win) await call('close', { tab: win }); await call('close', { tab: second }); await call('close', { tab: two }); admin(['docs', 'allow', B.origin, '-', 'off']);
  check('the stop holds in a second tab on that site and in a window its page opened; a purchase paid on another site leaves this site\'s stop on, and ends only its own', inSecond.result === 'spends_money' && !A.posts.some(p => p.path === '/review' && p.fields.second) && !!win && inWindow.result === 'spends_money' && !A.posts.some(p => p.path === '/udyam')
    && paidB.result === undefined && B.posts.some(p => p.path === '/checkout') && backOnA.result === 'spends_money' && freeOnB.result === undefined, `second tab: ${inSecond.result}; opened window ${win}: ${inWindow.result}; paid on the other site: ${paidB.result}; back here: ${backOnA.result}; there: ${freeOnB.result}`);

  // 9d2. A button that would both let an app into the owner's account and pay: one answer, to hand the step to the
  // owner, and no word opens it (the two stops used to send an agent from one to the other and back).
  const tboth = (await call('open', { url: A.origin + '/oauth/authorize?client_id=northwind&redirect_uri=' + encodeURIComponent(B.origin + '/cb') })).tab, vboth = await call('see', { tab: tboth }), cont = refOf(vboth, /\[(\d+)\] button "Continue"/); await fill(tboth, refOf(vboth, box('Card number')), 'Main card', 'number');
  const both = [await call('click', { tab: tboth, ref: cont }), await call('click', { tab: tboth, ref: cont, sure: 'owner-asked-to-pay' }), await call('click', { tab: tboth, ref: cont, sure: 'no-access' }), await call('click', { tab: tboth, ref: cont, sure: 'not-paying' })]; await sleep(400); await call('close', { tab: tboth });
  check('a button that would both give an app access and pay is pressed for no word: one answer, with a line for the owner and no way through', both.every(x => x.result === 'spends_money' && x.to_press === undefined && /will not for any sure=/.test(x.why) && /could both give access and pay/.test(x.reply)) && !A.posts.some(p => p.path === '/oauth/authorize'), both.map(x => `${x.result}${x.to_press ? ' WITH A WAY THROUGH' : ''}`).join());

  // 9e. Dropdowns that are easy to get wrong (review, 29 Dec: August became September). A month list numbered from 0, in
  // French and in English, is picked by place. One that shows bare numbers from 0 is not guessed at. What a choice
  // shows counts, not what its markup holds. A choice in a group that is switched off, a pick the page takes back at
  // once, and the last months of a year numbered from 0 in French: nothing is picked, and nothing reads as filled.
  set('Far away', 'city', 'Pune');
  const tdr = (await call('open', { url: A.origin + '/drops' })).tab; let [vdr, dFr, dEn, dZero, dLab, dGrp, dBack, dPart, dShip, dNone, dHold] = await at(tdr, A.origin + '/drops', box('Mois'), box('From nought'), box('Bare noughts'), box('Labelled'), box('Grouped'), box('Taken back'), box('Mois décalés'), box('Ship to'), box('Pick up at'), box('Sticky'));
  const month = ref => fill(tdr, ref, 'Picture card', 'expiry', { as: 'MM' }), byPlace = [await month(dFr), await month(dEn), await month(dLab)], sawPlace = [await held(A, '/drops fr'), await held(A, '/drops en0'), await held(A, '/drops lab')], wantPlace = [String(+MM - 1), String(+MM - 1), 'L' + +MM];
  check('a month list numbered from 0 is picked by place, in French as in English; and a choice goes by what it shows, not by the words in its markup', byPlace.every(x => x.result === 'filled') && sawPlace.join() === wantPlace.join(), `${byPlace.map(x => x.result)} ${sawPlace.map((v, i) => v === wantPlace[i])}`);
  const notPicked = [await month(dZero), await month(dGrp), await month(dBack), await month(dPart)], viewDr = (await call('see', { tab: tdr })).page, backLine = viewDr.split('\n').find(l => l.includes(`[${dBack}] `)) || '';
  check('a list of bare numbers from 0, a choice in a group that is switched off, a pick the page takes back at once, and a list numbered some other way with names the vault does not know: nothing is picked, and none reads as filled', notPicked.every(x => x.result === 'not_taken' && x.why === notPicked[0].why) && !A.saw.get('/drops zero') && !A.saw.get('/drops grp') && !A.saw.get('/drops back') && !A.saw.get('/drops part')
    && /\(dropdown, now "Month"/.test(backLine) && !/filled by the vault/.test(backLine) && (viewDr.match(/filled by the vault/g) || []).length === 3, `${notPicked.map(x => x.result)} | ${backLine.slice(0, 60)}`);
  // 9f. Five times "not taken" for one field in an hour: the vault tries that field no more, the right box included.
  const fifth = await month(dZero), sixth = await month(dFr), otherField = await fill(tdr, dFr, 'Main card', 'expiry', { as: 'MM' });
  check('after five boxes did not take a field in an hour, the vault tries that field no more until the hour is out; another item\'s field is typed as always', fifth.result === 'not_taken' && sixth.result === 'capped' && /did not take this field 5 times in the last hour/.test(sixth.why) && otherField.result === 'filled', `${fifth.result} ${sixth.result} ${otherField.result}`);
  // 9g. clear=yes puts back the choice that was really there before the vault's pick: the one the page's script had
  // set (not the first in the markup), or none at all. A list that does not let go is not called cleared, and stays remembered.
  const ships = [await fill(tdr, dShip, 'Far away', 'city'), await fill(tdr, dNone, 'Far away', 'city'), await fill(tdr, dHold, 'Far away', 'city')], sawShips = [await held(A, '/drops ship'), await held(A, '/drops none'), await held(A, '/drops hold')];
  const unships = [await fill(tdr, dShip, undefined, undefined, { clear: 'yes' }), await fill(tdr, dNone, undefined, undefined, { clear: 'yes' }), await fill(tdr, dHold, undefined, undefined, { clear: 'yes' })], backTo = [await held(A, '/drops ship'), await held(A, '/drops none'), await held(A, '/drops hold')];
  const holdLine = (await call('see', { tab: tdr })).page.split('\n').find(l => l.includes(`[${dHold}] `)) || '', againHold = await fill(tdr, dHold, undefined, undefined, { clear: 'yes' }), badAsClear = await call('fill', { tab: tdr, ref: dFr, clear: 'yes', as: 'nonsense' }), frStill = await held(A, '/drops fr'); await call('close', { tab: tdr });
  check('clear=yes puts a dropdown back to the choice it really had (one a script had set, or none); one that does not let go is answered "failed" and stays marked as filled; a clear with a wrong as= changes nothing', ships.every(x => x.result === 'filled') && sawShips.join() === 'Pune,Pune,Pune' && unships.map(x => x.result).join() === 'cleared,cleared,failed' && backTo.join() === 'Goa,,Pune'
    && /filled by the vault/.test(holdLine) && againHold.result === 'failed' && typeof badAsClear.error === 'string' && frStill === wantPlace[0], `${ships.map(x => x.result)} -> ${unships.map(x => x.result)}: "${backTo.join('|')}" ${againHold.result} ${badAsClear.error ? 'refused' : badAsClear.result}`);

  // 9h. A card filed in a category an agent made (review, 29 Dec: no pay stop, and its number typed into free text).
  // The category counts as one that can pay until the owner says it cannot, and Vault's window says who made it. A value
  // that reads as a card number goes by the rules of a number though its field was made as words.
  cli(['categories', 'add', 'Store card', 'card no', 'pin:number:hidden']); newItem('Shop card', 'Store card'); set('Shop card', 'card no', TEST_CARD);
  const storeAsk = admin(['docs', 'allow-check', A.origin, '-', 'Shop card']); admin(['docs', 'allow', A.origin, '-', 'Shop card']);
  const tst = (await call('open', { url: A.origin + '/wrong' })).tab, [vst] = await at(tst, A.origin + '/wrong'), sawBefore = JSON.stringify([A.saw.get('/wrong msg'), A.saw.get('/wrong c')]);
  const asWords = [await fill(tst, refOf(vst, /\[(\d+)\] textbox "Message"/), 'Shop card', 'card no'), await fill(tst, refOf(vst, /\[(\d+)\] combobox "Suggest"/), 'Shop card', 'card no')]; await sleep(300);
  const [vst2, numS] = await at(tst, A.origin + '/checkout', box('Card number')), intoCard = await fill(tst, numS, 'Shop card', 'card no'), agentStop = await call('click', { tab: tst, ref: refOf(vst2, /\[(\d+)\] button "Pay 499"/) }); await call('close', { tab: tst });
  check('a card in a category an agent made: the window says who made the category and that it can pay; its number goes into no free text and no suggesting box though its field is "words"; and the pay stop holds', storeAsk === `${A.origin}\npays\nShop card  (Store card, category added by an agent, yours): card no, pin (nothing saved)\n` && asWords.every(x => x.result === 'not_a_box') && JSON.stringify([A.saw.get('/wrong msg'), A.saw.get('/wrong c')]) === sawBefore
    && intoCard.result === 'filled' && await held(A, '/checkout ccnum') === TEST_CARD && agentStop.result === 'spends_money', `${asWords.map(x => x.result)} ${intoCard.result} ${agentStop.result} | ${JSON.stringify(storeAsk).slice(0, 120)}`);
  newItem('Gift token', 'Store card'); set('Gift token', 'card no', 'GIFT-' + digits(6)); const tokenAsk = admin(['docs', 'allow-check', S3.origin, '-', 'Gift token']); admin(['docs', 'allow', S3.origin, '-', 'Gift token', 'Shop card']);
  const saidCannot = admin(['categories', 'add', 'cannot', 'Store card']), tst2 = (await call('open', { url: S3.origin + '/checkout' })).tab, [vst3, numS2] = await at(tst2, S3.origin + '/checkout', box('Card number')); await fill(tst2, numS2, 'Gift token', 'card no');
  const noStop = await call('click', { tab: tst2, ref: refOf(vst3, /\[(\d+)\] button "Show order details"/) }), plainAsk = admin(['docs', 'allow-check', S3.origin, '-', 'Gift token']), cardAsk = admin(['docs', 'allow-check', S3.origin, '-', 'Shop card']);
  await fill(tst2, numS2, 'Shop card', 'card no'); const cardStop = await call('click', { tab: tst2, ref: refOf(vst3, /\[(\d+)\] button "Show order details"/) }), endIt = await call('click', { tab: tst2, ref: refOf(vst3, /\[(\d+)\] button "Show order details"/), sure: 'owner-asked-to-pay' }); await call('close', { tab: tst2 });
  check('once the owner says that category cannot pay, an item in it is typed like any other, with no stop; but an item that holds a card number can pay whatever its category says', tokenAsk.startsWith(`${S3.origin}\npays\n`) && /Its items cannot pay/.test(saidCannot) && noStop.result === undefined && plainAsk.startsWith(`${S3.origin}\nplain\nGift token  (Store card, category added by an agent, yours)`)
    && cardAsk.startsWith(`${S3.origin}\npays\nShop card`) && cardStop.result === 'spends_money' && endIt.result === undefined, `${noStop.result} | ${plainAsk.split('\n')[1]} | ${cardAsk.split('\n')[1]} ${cardStop.result}`);
  // 9h2. "Can pay" is a thing of the item, not of its category alone (second security read, 29 Dec: a card kept under
  // Bank account, in a category the owner made, or in an address field had no stop and no short time in Chrome). An item
  // can pay when it holds a value in a field an agent added to its category, or a value that reads as a card number.
  cli(['categories', 'add', 'Bank account', 'card expiry:month', 'cvv:number:hidden']); newItem('Savings', 'Bank account'); set('Savings', 'card expiry', EXPIRY); newItem('Plain account', 'Bank account'); set('Plain account', 'IFSC', 'ZZZZ0' + digits(6));
  newItem('Club card', 'Loyalty card'); set('Club card', 'number', TEST_CARD); newItem('Odd address', 'Address'); set('Odd address', 'line 2', TEST_CARD); set('Odd address', 'city', CITY);
  const paysBy = n => admin(['docs', 'allow-check', S3.origin, '-', n]).split('\n')[1], words16 = ['Savings', 'Plain account', 'Club card', 'Odd address', 'Coffee club', 'Home'].map(paysBy); admin(['docs', 'allow', S3.origin, '-', 'Odd address']);
  const t16 = (await call('open', { url: S3.origin + '/address' })).tab, [v16, c16] = await at(t16, S3.origin + '/address', box('City')), deliver16 = refOf(v16, /\[(\d+)\] button "Deliver here"/), free16 = await call('click', { tab: t16, ref: deliver16 }); await sleep(300);
  const [, c16b] = await at(t16, S3.origin + '/address', box('City')); await fill(t16, c16b, 'Odd address', 'city'); const held16 = await call('click', { tab: t16, ref: refOf(await call('see', { tab: t16 }), /\[(\d+)\] button "Deliver here"/) }); await call('close', { tab: t16 });
  check('an item can pay by what it holds, whatever it is filed as: a value in a field an agent added, or a value that reads as a card number (in a number field of the owner\'s own category, in an address line); one that holds neither cannot; and the stop before paying goes by that', words16.join() === 'pays,plain,pays,pays,plain,plain' && free16.result === undefined && held16.result === 'spends_money', `${words16} | before: ${free16.result} after: ${held16.result}`);

  // 9i. An agent saves a value only into an item that is allowed on no site yet: what the owner said yes to is not added
  // to afterwards (an empty account number of an allowed bank account, filled by a tricked agent, would be typed as theirs).
  newItem('Loose', 'Address'); const intoAllowed = cli(['items', 'set', 'Home', 'landmark', '--stdin'], 'Opp. the lake'), intoLoose = cli(['items', 'set', 'Loose', 'landmark', '--stdin'], 'Opp. the lake'), emptyStill = await fill(t, 1, 'Home', 'landmark');
  check('an agent saves a value only into an item that is allowed nowhere yet; for one that is allowed, the answer has the owner\'s line and no way for the agent', /^ERR vault: "Home" is allowed on a site already, so only the owner saves into it now, in their own Terminal: vault items set "Home" "landmark"/.test(intoAllowed) && /^Saved the landmark of Loose/.test(intoLoose) && opened('Home').landmark === undefined
    && emptyStill.result === 'no_value' && /only the owner saves into it now/.test(emptyStill.why) && !/--stdin/.test(emptyStill.why) && /vault items set "Home" "landmark"/.test(emptyStill.reply), `${intoAllowed.slice(0, 70)} | ${intoLoose.slice(0, 40)} | ${emptyStill.result}`);

  // 9j. A file of the owner's own that is damaged (their categories, their frames) never breaks the rest: documents are
  // listed, a card is typed, and nothing is added to the damaged file.
  const STORE = join(DIR, 'store'), catFile = join(STORE, 'categories.json'), frameFile = join(STORE, 'frames.json'), goodCats = readFileSync(catFile), survived = [];
  admin(['frames', 'add', 'https://pay.site.example', 'https://shop.site.example']); const goodFrames = readFileSync(frameFile);
  for (const bad of ['{}', '[{"name":"X"}]', '[{"name":"X","fields":"none"}]', '[null]', 'not json at all']) {
    writeFileSync(catFile, bad); writeFileSync(frameFile, bad === '[null]' ? '[{"frame":1}]' : bad);
    const items = await call('docs', { as: 'items' }), cats = await call('categories'), fr = await call('frames'), adds = await call('categories', { action: 'add', name: 'Late', fields: 'x' }), [vj, numJ] = await at(t, A.origin + '/checkout2', box('Card number')), typed = await fill(t, numJ, 'Main card', 'number');
    survived.push(items.items?.some(d => d.name === 'Receipt' && d.category === 'Document') && items.items.some(d => d.name === 'Coffee club') && cats.categories?.length === 5 && fr.frames?.length === 7 && /damaged, so nothing was changed/.test(adds.error || '') && typed.result === 'filled' && readFileSync(catFile, 'utf8') === bad);
  }
  writeFileSync(catFile, goodCats); writeFileSync(frameFile, goodFrames); admin(['frames', 'remove', 'https://pay.site.example', '-']);
  check('a damaged categories or frames file of the owner\'s own breaks nothing else: items are listed, a card is typed, the starter lists stand, and nothing is written into the damaged file', survived.length === 5 && survived.every(Boolean) && (await call('categories')).categories.some(c => c.name === 'Loyalty card') && (await listed('Coffee club')).category === 'Loyalty card', survived.join());

  // 10. Filing under a name that is there (review, 29 Dec: an ordinary add took a passport's scan and date away and
  // left a "card" with a passport's number). An item is never filed again as another category, and it is replaced only
  // when the owner said --replace; with no new scan there is nothing to replace, and it stays whole.
  admin(['docs', 'add', 'Passport', 'me', '2041-01-01'], SCAN(1)); admin(['docs', 'number', 'Passport', 'me'], P_NUM); admin(['docs', 'allow', A.origin, '-', 'Passport']);
  const before10 = JSON.stringify(await listed('Passport')), asCard = admin(['docs', 'add', 'passport', 'me', '-', 'Card', 'new'], '\n{"files":[]}\n'), asCardSure = admin(['docs', 'add', 'passport', 'me', '-', 'Card', 'replace'], '\n{"files":[]}\n'), plainAdd = admin(['docs', 'add', 'Passport', 'me', '-', 'Document', 'new'], SCAN(2));
  const refiled = newItem('Travel card', 'Card'), refiledSure = newItem('Travel card', 'Card', 'me', 'replace'), keptFields = opened('Travel card'), after10 = await listed('Passport');
  check('an item is never filed again as another category, and never replaced unless the owner said --replace: the passport keeps its scan, its date, its number and its sites', /^ERR vault: "Passport" is in Vault already, in the category Document\. It can't be filed again as Card/.test(asCard) && /It can't be filed again as Card/.test(asCardSure) && /^ERR vault: "Passport" is in Vault already \(Document\)\. Nothing was changed/.test(plainAdd)
    && JSON.stringify(after10) === before10 && after10.files === 1 && after10.valid_until === '2041-01-01' && after10.category === 'Document' && opened('Passport').number === P_NUM && JSON.stringify(after10.use_on) === JSON.stringify([A.origin]), `${asCard.slice(0, 70)} | ${plainAdd.slice(0, 60)} | files ${after10.files}`);
  check('an item named again with no new scan stays as it is, fields and all, also with --replace', /^ERR vault: "Travel card" is in Vault already \(Card\)\. Nothing was changed\. To type one of its fields: vault items set "Travel card"/.test(refiled) && /^Travel card \(Card\) is in Vault already and stays as it is\./.test(refiledSure) && keptFields['name on card'] === HOLDER && keptFields['security code'] === 'Z41', `${refiled.slice(0, 60)} | ${refiledSure.trim()}`);
  const cardScan = admin(['docs', 'add', 'Travel card', 'me', '-', 'Card', 'replace'], SCAN(1)), cardAfter = opened('Travel card');
  const newScans = admin(['docs', 'add', 'Passport', 'me', '2043-03-03', 'Document', 'replace'], SCAN(2)), after10b = await listed('Passport'), oldWay = admin(['docs', 'add', 'Passport', 'me', '2044-04-04'], SCAN(1)), after10c = await listed('Passport');
  check('with --replace, and with the older vault docs add, a document gets its new scans and keeps its number and its sites; a card given a scan keeps its fields', /^Replaced Travel card \(Card\)/.test(cardScan) && cardAfter['name on card'] === HOLDER && cardAfter['security code'] === 'Z41' && (await listed('Travel card')).files === 1 && /^Replaced/.test(newScans) && after10b.files === 2 && after10b.valid_until === '2043-03-03' && /^Replaced/.test(oldWay) && after10c.files === 1 && after10c.valid_until === '2044-04-04' && opened('Passport').number === P_NUM && JSON.stringify(after10c.use_on) === JSON.stringify([A.origin]), `${newScans.split('\n')[0].slice(0, 60)} | ${oldWay.split('\n')[0].slice(0, 60)}`);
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
  const fresh = await asOwner(['docs', 'new', 'Amex', 'me', '-', 'Card', 'new'], [['number of Amex (not shown; Enter to skip): ', NUM2], ['Once more, to be sure: ', NUM2], ['expiry of Amex (as MM/YY; Enter to skip): ', '14/33'], ['expiry of Amex (as MM/YY; Enter to skip): ', '11/33'],
    ['security code of Amex (not shown; Enter to skip): ', CVC2], ['Once more, to be sure: ', CVC2 + '9'], ['security code of Amex (not shown', CVC2], ['Once more', CVC2], ['name on card of Amex (Enter to skip): ', '']]);
  const amex = opened('Amex'), echoed = fresh.out.replace(/\r/g, '');
  check('vault items add at the owner\'s Terminal makes the item and asks for each field: a hidden one twice and never shown, another once; a month that is none is said and asked for again; Enter skips one', fresh.code === 0 && fresh.unasked === 0 && /Saved Amex \(Card\), sealed in the vault/.test(echoed) && amex.number === NUM2 && amex.expiry === '2033-11' && amex['security code'] === CVC2 && amex['name on card'] === undefined
    && !echoed.includes(NUM2) && !echoed.includes(CVC2) && /takes a month and a year, typed as MM\/YY/.test(echoed) && (await listed('Amex')).fields_missing.join() === 'name on card', `exit ${fresh.code}, prompts left ${fresh.unasked}: ${echoed.replace(/\s+/g, ' ').slice(-160)}`);
  const rest = await asOwner(['docs', 'set', '-', 'amex'], [['name on card of amex (Enter to skip): ', NAME2]]), one2 = await asOwner(['docs', 'set', 'me', 'Amex', 'EXPIRY'], [['expiry of Amex (as MM/YY; Enter to skip): ', '02/35']]), none = await asOwner(['docs', 'set', '-', 'Amex']), noSuch = await asOwner(['docs', 'set', '-', 'Amex', 'pin']), blind = await asOwner(['docs', 'set', '-', 'Amex', 'expiry'], [], false);
  check('vault items set asks only for the fields with nothing saved, or for the one named; with nothing left it says so; a field the item has not is said; with no terminal nothing is asked', rest.code === 0 && rest.unasked === 0 && !/expiry|number of/.test(rest.out) && opened('Amex')['name on card'] === NAME2 && one2.code === 0 && /Changed the expiry of Amex/.test(one2.out) && opened('Amex').expiry === '2035-02'
    && none.code === 0 && /Every field of Amex has something saved/.test(none.out) && noSuch.code !== 0 && /has no field called "pin"/.test(noSuch.out) && blind.code === 1 && /run vault docs set in your own Terminal/.test(blind.out) && opened('Amex').expiry === '2035-02', `${rest.code} ${one2.code} ${none.code} ${noSuch.code} ${blind.code}: ${noSuch.out.replace(/\s+/g, ' ').slice(0, 100)}`);
  // A field an agent added is not asked for in Vault's voice (review, 29 Dec: "ATM PIN of Main card:", after the owner's
  // fingerprint). With no field named it is skipped and named at the end; named, the prompt says who added it. And a
  // field with a capital that is no English letter is found by the vault itself.
  admin(['categories', 'add', '-', 'Club pass', 'member no:number', 'Étage']); cli(['categories', 'add', 'Club pass', 'ATM PIN:number', 'net banking password', 'constructor']); newItem('Pass', 'Club pass');
  const skipsTheirs = await asOwner(['docs', 'set', '-', 'Pass'], [['member no of Pass (Enter to skip): ', '77120'], ['Étage of Pass (Enter to skip): ', '']]), theirsNamed = await asOwner(['docs', 'set', '-', 'Pass', 'atm pin'], [['ATM PIN (added by an agent, not by you) of Pass (Enter to skip): ', '']]), accent = await asOwner(['docs', 'set', '-', 'Pass', 'étage'], [['Étage of Pass (Enter to skip): ', '3']]);
  check('the owner\'s prompt does not ask for a field an agent added unless the owner names it, and then says who added it; it names them at the end; a field name with an accented capital is found, and a field named like something every object has is not taken for saved', skipsTheirs.code === 0 && skipsTheirs.unasked === 0 && !/ATM PIN of|net banking password of/.test(skipsTheirs.out) && /Not asked for: ATM PIN, net banking password, constructor\. An agent added those fields to the category, not you/.test(skipsTheirs.out.replace(/\r/g, ''))
    && theirsNamed.code === 0 && theirsNamed.unasked === 0 && accent.code === 0 && accent.unasked === 0 && opened('Pass')['Étage'] === '3' && opened('Pass')['member no'] === '77120' && opened('Pass')['ATM PIN'] === undefined && (await listed('Pass')).fields_saved.join() === 'member no,Étage' && (await listed('Pass')).fields_missing.join() === 'ATM PIN,net banking password,constructor' /* a field is saved when the item itself holds it: every object has a "constructor" */, `${skipsTheirs.code} ${theirsNamed.code}/${theirsNamed.unasked} ${accent.code}/${accent.unasked}: ${skipsTheirs.out.replace(/\s+/g, ' ').slice(-150)}`);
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
    && /(^|\n)Card  \(can pay\)  \d+ saved\n    number \(number, hidden\), expiry \(month\), security code \(number, hidden\), name on card\n/.test(shownCats) && /(^|\n)Loyalty card  2 saved\n/.test(shownCats) && /(^|\n)Store card  \(added by an agent\)  2 saved\n/.test(shownCats) && /(^|\n)Gift card  \(can pay\)  \(added by an agent\)  0 saved\n/.test(shownCats) && /(^|\n)Amex  \(Card\)/.test(asDocs) && /vault docs open/.test(asDocs) && /vault items open/.test(shownList)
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

  check('as= takes each of day, month and year once, and a space on either side of the mark between them; a field called "number" is always a number; a month alone carries its place in the year for a dropdown', types('date', '2009-08-07', 'MMM').error !== undefined && types('date', '2009-08-07', 'DDD').error !== undefined && types('month', '2031-08', 'YYYY-YY').error !== undefined && types('month', '2031-08', 'MM / YY').s === '08 / 31' && types('month', '2031-08', 'MMYY').s === '0831' && types('month', '2031-08', 'MM  /YY').error !== undefined
    && aug.month === 8 && types('month', '2031-08', 'M').how.month === 8 && types('month', '2031-08', 'YY').how.month === undefined && whole.how.month === undefined && fieldSpec('number:month', () => true).error !== undefined && fieldSpec('Number', () => true).type === 'number' && fieldSpec('number:number:hidden', () => true).hidden === true && fieldSpec('off', () => true).error !== undefined);

  // 14. At most so many values an hour (100 on a real vault; this run was given more room).
  [view, city] = await at(t, A.origin + '/address', box('City'));
  const spent = replies.filter(x => /"result":"(filled|not_taken)"/.test(x) && !/marks for something else/.test(x)).length; let n = spent, last;   // (a box the page marks for something else costs nothing: the value never left the vault)
  for (; n < CAP + 10; n++) { last = await fill(t, city, 'Home', 'city'); if (last.result !== 'filled') break; }
  await fill(t, city, undefined, undefined, { clear: 'yes' }); const capped = await fill(t, city, 'Home', 'city');
  check('at most so many saved values an hour are typed (100, unless a test says otherwise); after that nothing is', spent < CAP && n === CAP && last.result === 'capped' && new RegExp(`at most ${CAP} saved values an hour`).test(last.why) && /\|\| 100;/.test(readFileSync(join(ROOT, 'gateway/server.mjs'), 'utf8').split('\n').find(l => l.startsWith('const NUMBERS_PER_HOUR')) || '') && capped.result === 'capped' && await held(A, '/address city') === '', `${spent} before, capped at ${n}: ${last?.why}`);

  // 15. The agent never got a value: not in any reply, the log, or what the gateway printed. The log names the item and the field.
  const log = readFileSync(join(DIR, 'log.jsonl'), 'utf8'), all = [...replies, log, gwOut], long = [...LONG(), NUM2, CVC2, NAME2, CVC3, P_NUM, TEST_CARD, TEST_CARD.replace(/ /g, '')], short = SHORT();
  const leaks = all.filter(x => long.some(s => x.includes(s)) || short.some(s => scrub(x).includes(s))), lines = log.split('\n').filter(l => l.includes('"cmd":"fill"')).map(l => JSON.parse(l));
  check('no reply, log line or gateway output ever holds a value, or how long one is', leaks.length === 0 && !all.some(x => /"(length|digits|characters)":\s*\d/.test(x)) && A.saw.size > 20 && replies.length > 150, `leaks ${leaks.length}${leaks.length ? ': ' + leaks[0].slice(0, 160).replace(/\d{5,}/g, '<...>') : ''}`);
  check('the log has a line for each try, with the item, the field, the site, the tab and who asked', lines.some(l => l.result === 'filled' && l.doc === 'main CARD' && l.field === 'EXPIRY' && l.origin === A.origin && l.tab === t && l.caller === 'test') && lines.some(l => l.result === 'not_allowed' && l.field === 'expiry') && lines.some(l => l.result === 'not_taken') && lines.some(l => l.result === 'no_field')
    && log.split('\n').some(l => l.includes('"cmd":"docs set"') && l.includes('"doc":"Travel card"') && l.includes('"field":"name on card"') && l.includes('"result":"ok"')) && log.split('\n').some(l => l.includes('"cmd":"categories add"') && l.includes('"doc":"Loyalty card"')) && log.split('\n').some(l => l.includes('"cmd":"admin docs set"') && l.includes('"field":"expiry"')), `${lines.length} lines`);
} catch (e) { check('the checks ran to the end', false, e.stack || String(e)); }

const failed = results.filter(x => !x.pass).length;
console.log(`${results.length - failed} of ${results.length} passed`);
if (failed) console.log(gwOut.split('\n').slice(-15).join('\n'));
await done(failed ? 1 : 0);
