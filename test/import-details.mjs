// vault import cards and vault import addresses: bringing in what Google Chrome saved besides passwords. The proof is
// Chrome's own writing: a real Chrome, hidden, with a throwaway profile and a stand-in keychain, saves a made-up card
// with its security code, a second card without one, and a made-up address, through its own settings page. Then the
// owner's command, as their Terminal runs it (setup/vault-root.sh in a terminal of its own, sudo stood in for), reads
// that profile's file from a made-up home folder. It never looks at the real home folder of whoever runs this.
// Exits non-zero if any check fails.
//   TEST_DIR=<empty scratch folder> node test/import-details.mjs
import { spawn, execFileSync } from 'node:child_process';
import { createCipheriv, randomInt } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findChrome } from '../gateway/browser.mjs';
import { DatabaseSync } from 'node:sqlite';
import { cardNumber, network, unlock, chromeKey, phoneOf } from '../cli/import-details.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = process.env.TEST_DIR; if (!DIR) { console.error('set TEST_DIR'); process.exit(2); }
const SOCK = join(homedir(), `.avtd-${process.pid}.sock`), FILES = DIR.replace(/\/?$/, '') + '-files', HOME = join(FILES, 'home');
const results = [], replies = [];
const check = (name, pass, detail = '') => { results.push({ name, pass }); console.log((pass ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise(done => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => done(p)); }); });
const digits = n => Array.from({ length: n }, () => randomInt(10)).join(''), letters = n => Array.from({ length: n }, () => 'abcdefghjklmnpqrstuvwxyz'[randomInt(24)]).join('');
// Made-up card numbers that carry a right check sum, as every card number does: fifteen digits, then the digit that makes it so.
const withCheck = d => { let sum = 0; for (let i = 0; i < d.length; i++) { let n = +d[d.length - 1 - i]; if (i % 2 === 0) { n *= 2; if (n > 9) n -= 9; } sum += n; } return d + (10 - sum % 10) % 10; };
const CARD1 = withCheck('4' + digits(14)), CARD2 = withCheck('52' + digits(13)), CVC = '7' + digits(2), HOLDER = 'Asha ' + letters(7), HOLDER2 = 'Ravi ' + letters(7);
const STREET = [`${1 + randomInt(98)} ${letters(6)} Lake Road`, `Flat ${1 + randomInt(40)}, ${letters(5)} Towers`, 'Near the old bridge'], CITY = 'Zed' + letters(6), PIN = '4' + digits(5), PHONE = '9' + digits(9), FULL = 'Meera ' + letters(8);
const SECRETS = [CARD1, CARD2, STREET[0], STREET[1], PHONE, FULL, HOLDER2, '2125550100'];   // never in a reply, the log or the gateway's output (the holder of card one is typed as a NAME on purpose, below)

mkdirSync(DIR, { recursive: true, mode: 0o700 }); mkdirSync(FILES, { recursive: true, mode: 0o700 });
let gw = null, gwOut = '', br = null;
const done = async code => { br?.kill('SIGKILL'); gw?.kill('SIGTERM'); await sleep(1500); rmSync(DIR, { recursive: true, force: true }); rmSync(FILES, { recursive: true, force: true }); rmSync(SOCK, { force: true }); process.exit(code); };

try {
  // 1. The small parts on their own: a card number is one by its check sum, and Chrome's lock opens with Chrome's key only.
  const lock = (text, pass, tag = 'v10') => { const c = createCipheriv('aes-128-cbc', chromeKey(pass), Buffer.alloc(16, 0x20)); return Buffer.concat([Buffer.from(tag), c.update(text, 'utf8'), c.final()]); };
  check('a card number is 12 to 19 digits with a right check sum; anything else is none', cardNumber(CARD1) === CARD1 && cardNumber(CARD1.replace(/(.{4})/g, '$1 ')) === CARD1 && cardNumber(CARD1.slice(0, 15) + (+CARD1[15] + 1) % 10) === null && cardNumber('4111') === null && cardNumber('') === null && cardNumber('abcd' + digits(12)) === null && network(CARD1) === 'Visa' && network(CARD2) === 'Mastercard');
  // Whose card, by how its number begins: the exact beginnings first, and just "Card" where the beginning says nothing
  // sure (a broad "60" once made a Discover card a RuPay). And a phone number that is more than a number is none.
  check('a card is named by the exact beginning of its number, and is just a "Card" where that is not sure; a phone number with an extension or letters is left out, never run together', network('6011000000000004') === 'Discover' && network('6521500000000000') === 'RuPay' && network('6080010000000000') === 'RuPay' && network('6500000000000002') === 'Discover' && network('6099990000000000') === 'Card'
    && network('8199990000000000') === 'RuPay' && network('8300000000000000') === 'Card' && network('378282246310005') === 'American Express' && network('3566002020360505') === 'JCB' && network('2223003122003222') === 'Mastercard' && network('6200000000000005') === 'UnionPay'
    && phoneOf('+1 (212) 555-0100 ext. 42') === null && phoneOf('212-555-0100 x42') === null && phoneOf('+91 98765 43210') === '9876543210' && phoneOf('+44 20 7946 0958') === '442079460958' && phoneOf('') === '');
  check('Chrome\'s lock on a value opens with Chrome\'s key, and with no other key and no other tag', unlock(lock(CARD1, 'the key'), chromeKey('the key')) === CARD1 && unlock(lock(CARD1, 'the key'), chromeKey('another key')) === null && unlock(lock(CARD1, 'the key', 'v11'), chromeKey('the key')) === null && unlock(null, chromeKey('the key')) === null);

  // 2. A real Chrome saves them itself. Hidden, a profile of its own, a stand-in keychain (its key is then "mock_password").
  // One switch: a profile outside Chrome's usual folder is otherwise locked with a different salt ("v11"); with it off,
  // Chrome locks this profile exactly as it locks an everyday one ("v10"), which is what the import has to read.
  const GC = process.env.CHROME || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync) || findChrome(), profile = join(FILES, 'chrome'), PORT = await freePort();
  br = spawn(GC, [`--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`, '--headless', '--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check', '--disable-features=KeychainKeyProviderUserDataDirProtection', 'about:blank'], { stdio: 'ignore' });
  const local = (p, method = 'GET') => fetch(`http://127.0.0.1:${PORT}${p}`, { method });
  let version = ''; for (let i = 0; i < 80 && !version; i++) { try { version = (await (await local('/json/version')).json()).Browser; } catch { await sleep(250); } }
  const page = await (await local('/json/new?' + encodeURIComponent('chrome://settings/payments'), 'PUT')).json(), ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((y, n) => { ws.onopen = y; ws.onerror = n; });
  let id = 0; const waits = new Map(); ws.onmessage = e => { const m = JSON.parse(e.data); waits.get(m.id)?.(m); waits.delete(m.id); };
  const js = async expr => { const r = await new Promise(y => { const i = ++id; waits.set(i, y); ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } })); }); return r.result?.result?.value; };
  for (let i = 0; i < 40 && await js('typeof chrome.autofillPrivate?.saveCreditCard') !== 'function'; i++) await sleep(250);
  // Chrome writes them a moment later, and on a busy Mac it can be a long moment or not at all the first time (in the
  // full suite the lists were once read 1.5 seconds later, both empty). So: wait for Chrome's own lists to show them,
  // and only when one is still empty after eight seconds ask Chrome again for that one.
  const saving = await js(`(async () => { try {
    const lists = async () => [(await chrome.autofillPrivate.getCreditCardList()).length, (await chrome.autofillPrivate.getAddressList()).length]; let n = await lists();
    for (let again = 0; again < 3 && !(n[0] === 2 && n[1] === 1); again++) {
      if (!n[0]) { await chrome.autofillPrivate.saveCreditCard({ name: ${JSON.stringify(HOLDER)}, cardNumber: ${JSON.stringify(CARD1)}, expirationMonth: '08', expirationYear: '2031', cvc: ${JSON.stringify(CVC)}, nickname: '' });
        await chrome.autofillPrivate.saveCreditCard({ name: ${JSON.stringify(HOLDER2)}, cardNumber: ${JSON.stringify(CARD2)}, expirationMonth: '11', expirationYear: '2033', nickname: '' }); }
      if (!n[1]) await chrome.autofillPrivate.saveAddress({ fields: [{ type: 'NAME_FULL', value: ${JSON.stringify(FULL)} }, { type: 'ADDRESS_HOME_STREET_ADDRESS', value: ${JSON.stringify(STREET.join('\n'))} }, { type: 'ADDRESS_HOME_CITY', value: ${JSON.stringify(CITY)} },
        { type: 'ADDRESS_HOME_STATE', value: 'Maharashtra' }, { type: 'ADDRESS_HOME_ZIP', value: ${JSON.stringify(PIN)} }, { type: 'ADDRESS_HOME_COUNTRY', value: 'IN' }, { type: 'PHONE_HOME_WHOLE_NUMBER', value: ${JSON.stringify('+91 ' + PHONE)} }], languageCode: 'en' });
      for (let i = 0; i < 32 && !(n[0] === 2 && n[1] === 1); i++) { await new Promise(y => setTimeout(y, 250)); n = await lists(); }
    }
    await new Promise(y => setTimeout(y, 1500));
    return JSON.stringify(n); } catch (e) { return 'ERR ' + e.message; } })()`);
  ws.close(); br.kill('SIGTERM'); for (let i = 0; i < 40 && br.exitCode === null && br.signalCode === null; i++) await sleep(250); br = null;
  const webData = join(profile, 'Default/Web Data'), blob = existsSync(webData) ? readFileSync(webData) : Buffer.alloc(0);
  check(`a real Chrome (${version}), hidden and with a profile of its own, saved two cards and an address by itself, and none of the card numbers is in its file in plain`, saving === '[2,1]' && blob.length > 0 && !blob.includes(CARD1) && !blob.includes(CARD2) && blob.includes(CITY), `${saving}; ${blob.length} bytes`);
  // That file, where the import looks for Chrome's: in a made-up home folder.
  const chromeHome = join(HOME, 'Library/Application Support/Google/Chrome/Default'); mkdirSync(chromeHome, { recursive: true }); copyFileSync(webData, join(chromeHome, 'Web Data'));

  // 3. A gateway of its own, and the owner's command as their Terminal runs it.
  const env = { ...process.env, VAULT_DIR: DIR, VAULT_SOCK: SOCK, VAULT_ALLOW_HTTP_LOCAL: '1', VAULT_CALLER: 'test', VAULT_CODES_PORT: String(await freePort()), VAULT_CHROME_PORT: String(await freePort()) };
  gw = spawn('node', [join(ROOT, 'gateway/server.mjs')], { env }); gw.stdout.on('data', d => gwOut += d); gw.stderr.on('data', d => gwOut += d);
  for (let i = 0; i < 360 && !gwOut.includes('gateway ready') && gw.exitCode === null; i++) await sleep(250);
  if (!gwOut.includes('gateway ready')) throw new Error('gateway did not start:\n' + gwOut);
  const call = (cmd, args = {}) => new Promise((resolve, reject) => { const c = net.createConnection(SOCK, () => c.write(JSON.stringify({ cmd, caller: 'test', ...args }) + '\n')); let out = ''; c.on('data', d => out += d); c.on('end', () => { replies.push(out); try { resolve(JSON.parse(out)); } catch (e) { reject(e); } }); c.on('error', reject); });
  const admin = (args, input) => { try { return execFileSync('node', [join(ROOT, 'cli/vault-admin.mjs'), ...args], { env, input: input ?? '', maxBuffer: 64 << 20, stdio: ['pipe', 'pipe', 'pipe'] }).toString(); } catch (e) { return 'ERR ' + String(e.stderr || e.message); } };
  const opened = name => { try { const o = JSON.parse(admin(['docs', 'open', name, 'me'])); return { number: o.number, ...Object.fromEntries(o.fields.map(f => [f.name, f.value])), by: o.fields.map(f => f.by).filter(Boolean).join() }; } catch { return null; } };
  const APP = join(FILES, 'app'); mkdirSync(join(APP, 'bin'), { recursive: true }); copyFileSync(join(ROOT, 'setup/vault-root.sh'), join(APP, 'bin/vault-root'));
  symlinkSync(process.execPath, join(APP, 'node')); symlinkSync(join(ROOT, 'cli'), join(APP, 'cli'));
  writeFileSync(join(APP, 'config'), `ACCT=nobody\nDATA='${DIR}'\nOWNER='${userInfo().username}'\nINST=''\nSTATE='${FILES}/state'\nRUN='${DIR}'\nLABEL=test\n`);
  // name(shown): what "the owner" types when they are shown that card or address ('' = Enter). The home folder the
  // command asks macOS for is stood in for too: the made-up one, never the real one of whoever runs this test.
  const asOwner = (args, name, { terminal = true, key = 'mock_password' } = {}) => new Promise(fin => {
    const shim = `id() { echo 0; }; stat() { echo 0; }; sudo() { shift 2; "$@"; }; dscl() { echo "NFSHomeDirectory: ${HOME}"; }
      export -f id stat sudo dscl; /bin/bash "$0" "$@"; echo "<<ended $?>>"`, run = ['/bin/bash', '-c', shim, join(APP, 'bin/vault-root'), ...args];
    const as = { PATH: process.env.PATH, SUDO_USER: userInfo().username, CHROME_SAFE_STORAGE_TEST: key };
    const p = terminal ? spawn('/usr/bin/python3', ['-c', 'import pty, sys; pty.spawn(sys.argv[1:])', ...run], { env: as, cwd: FILES }) : spawn(run[0], run.slice(1), { env: as, cwd: FILES, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', seen = 0; const late = setTimeout(() => p.kill('SIGKILL'), 60000), ASK = /([^\n]*)\r?\n {2}Name for this (?:card|address) \(Enter skips it\): $/;
    const hear = d => { out += d; const m = ASK.exec(out.slice(seen)); if (m) { seen = out.length; setTimeout(() => p.stdin.write(name(m[1].trim(), out) + '\n'), 300); } if (/<<ended \d+>>/.test(out)) p.kill('SIGKILL'); };
    p.stdout.on('data', hear); p.stderr.on('data', hear);
    p.on('close', () => { clearTimeout(late); fin({ code: Number(/<<ended (\d+)>>/.exec(out)?.[1] ?? -1), out: out.replace(/\r/g, '') }); });
  });

  // 4. Cards. Each is shown by its network, its last four digits and the name on it, never its number; the owner names
  // one and skips none here. The first try at a name is one that is in Vault already.
  admin(['docs', 'add', 'Old card', 'me', '-', 'Card'], '\n{"files":[]}\n');
  let tries = 0; const cardsIn = await asOwner(['import', 'cards'], shown => shown.includes(CARD1.slice(-4)) ? (tries++ ? 'Travel card' : 'old CARD') : shown.includes(CARD2.slice(-4)) ? 'Second card' : 'unexpected');
  const c1 = opened('Travel card'), c2 = opened('Second card'), listedCards = (await call('docs', { as: 'items' })).items;
  check('vault import cards brings in what Chrome saved: number, expiry, the security code where Chrome has one, the name on the card, each as the owner\'s own', cardsIn.code === 0 && c1?.number === CARD1 && c1.expiry === '2031-08' && c1['security code'] === CVC && c1['name on card'] === HOLDER && c1.by === '' && c2?.number === CARD2 && c2.expiry === '2033-11' && c2['security code'] === undefined && c2['name on card'] === HOLDER2
    && listedCards.find(d => d.name === 'Travel card')?.category === 'Card' && listedCards.find(d => d.name === 'Second card')?.fields_missing.join() === 'security code' && listedCards.find(d => d.name === 'Travel card').fields_saved_by_agent === undefined, `exit ${cardsIn.code}: ${cardsIn.out.replace(/\s+/g, ' ').slice(-200)}`);
  check('the owner is shown each card by its network and last four digits, never its number or its security code; a name that is taken is said and asked for again, and nothing there is replaced', new RegExp(`Visa ending ${CARD1.slice(-4)}, ${HOLDER}, expires 08/2031, with its security code\\n`).test(cardsIn.out) && new RegExp(`Mastercard ending ${CARD2.slice(-4)}, ${HOLDER2}, expires 11/2033, no security code in Chrome\\n`).test(cardsIn.out)
    && ![CARD1, CARD2, CVC].some(x => cardsIn.out.includes(x)) && /"old CARD" is in Vault already, and nothing there is replaced/.test(cardsIn.out) && tries === 2 && opened('Old card')?.number === '' && /Saved Travel card \(Card\): number, expiry, security code, name on card\./.test(cardsIn.out), cardsIn.out.split('\n').filter(l => /ending|already/.test(l)).join(' | ').replace(/\d{12,}/g, '<a number>'));
  // Enter skips one; with the wrong key nothing can be read, and nothing is saved; with no terminal nothing is asked.
  const before = (await call('docs')).documents.length, skipped = await asOwner(['import', 'cards'], () => ''), wrongKey = await asOwner(['import', 'cards'], () => 'Never', { key: 'not the key' }), blind = await asOwner(['import', 'cards'], () => 'Never', { terminal: false });
  check('Enter leaves a card out; a card Chrome\'s key does not open is said and left out; with no terminal nothing is asked or saved', skipped.code === 0 && /Nothing was named, so nothing was brought in/.test(skipped.out) && (wrongKey.out.match(/Chrome's copy of its number could not be read, so it is left out/g) || []).length === 2 && !/Name for this card/.test(wrongKey.out)
    && blind.code === 1 && /run vault import cards in your own Terminal/.test(blind.out) && (await call('docs')).documents.length === before && !opened('Never'), `${skipped.code} ${wrongKey.code} ${blind.code}`);

  // 5. Addresses: the street's first line, the rest in the second, the country by its name, the phone without India's code.
  const addrIn = await asOwner(['import', 'addresses'], shown => shown.includes(CITY) ? 'Home address' : 'unexpected'), home = opened('Home address');
  check('vault import addresses brings in an address as Chrome saved it: the first line of the street, the rest in the second line, city, state, PIN code, the country by its name, the phone number without the country\'s code', addrIn.code === 0 && home?.['full name'] === FULL && home['line 1'] === STREET[0] && home['line 2'] === `${STREET[1]}, ${STREET[2]}` && home.city === CITY && home.state === 'Maharashtra' && home['PIN code'] === PIN && home.country === 'India' && home.phone === PHONE
    && new RegExp(`\\n${STREET[0]}, ${CITY} \\(${FULL}\\)\\n`).test('\n' + addrIn.out) && /Saved Home address \(Address\): full name, phone, line 1, line 2, city, state, PIN code, country\./.test(addrIn.out) && !/macOS will ask/.test(addrIn.out) && /macOS will ask once to let Vault read the cards Chrome saved/.test(cardsIn.out), `exit ${addrIn.code}: ${JSON.stringify(home).slice(0, 80)}`);
  // 6. What does not fit, and what can't be read, is said and never changed or passed over in silence. Two more Chrome
  // profiles, made from the real Chrome's own file above (so they are laid out as Chrome lays them out), then altered
  // as real ones go wrong: in one, Chrome keeps its cards and addresses another way than this program knows (a column
  // and a table under other names); in the other, an address has a phone number with an extension and a first line
  // longer than Vault keeps, and a card's security code is locked with something this key does not open.
  const prof = n => { const d = join(HOME, 'Library/Application Support/Google/Chrome', n); mkdirSync(d, { recursive: true }); copyFileSync(webData, join(d, 'Web Data')); return new DatabaseSync(join(d, 'Web Data')); };
  const p1 = prof('Profile 1'); p1.exec('alter table credit_cards rename column card_number_encrypted to card_number_kept_otherwise; alter table addresses rename to addresses_kept_otherwise'); p1.close();
  const LONG_LINE = ('Plot ' + digits(3) + ', ' + letters(20) + ' ').repeat(8).slice(0, 230), p2 = prof('Profile 2');
  p2.prepare("update address_type_tokens set value = ? where type = 14").run('+1 (212) 555-0100 ext. 42'); p2.prepare("update address_type_tokens set value = ? where type = 77").run(LONG_LINE + '\nSecond line');
  p2.prepare('update local_stored_cvc set value_encrypted = ?').run(Buffer.from('v10 not what this key opens')); p2.prepare('delete from credit_cards where guid not in (select guid from local_stored_cvc)').run(); p2.close();
  // A third: an address with a name and a phone number only (no street, no city), the phone with an extension.
  const p3 = prof('Profile 3'); p3.prepare("update address_type_tokens set value = ? where type = 14").run('+1 (212) 555-0100 ext. 42'); p3.prepare('delete from address_type_tokens where type in (77, 33)').run(); p3.exec('delete from credit_cards'); p3.close();
  const odd = await asOwner(['import', 'cards'], shown => /Left out, not changed to fit: security code/.test(shown) ? 'Odd card' : ''), oddCard = opened('Odd card');
  check('a Chrome profile whose cards can\'t be read is said by its name, not shown as "nothing saved"; a security code this key does not open is said as that, and left out', odd.code === 0 && /Chrome's saved cards in its profile "Profile 1" could not be read/.test(odd.out) && new RegExp(`Visa ending ${CARD1.slice(-4)}, ${HOLDER}, expires 08/2031, its security code could not be read\\n  Left out, not changed to fit: security code: Chrome's copy of it could not be read\\.`).test(odd.out)
    && oddCard?.number === CARD1 && oddCard['security code'] === undefined && /Saved Odd card \(Card\): number, expiry, name on card\. Left out, not cut or changed to fit: security code\./.test(odd.out) && ![CARD1, CVC].some(x => odd.out.includes(x)), odd.out.split('\n').filter(l => /could not be read|Left out/.test(l)).join(' | ').slice(0, 300));
  const oddAddr = await asOwner(['import', 'addresses'], (shown, out) => /Left out, not changed to fit: phone/.test(out.slice(-400)) || !shown.includes(STREET[0]) ? 'Long address' : ''), long = opened('Long address');
  check('an address part that would not fit as it is (a phone number with an extension, a line over 200 characters) is left out and said, never cut or run together; an address left out whole says the real reason; a profile whose addresses can\'t be read is said by name', oddAddr.code === 0 && /Chrome's saved addresses in its profile "Profile 1" could not be read/.test(oddAddr.out) && /Left out, not changed to fit: phone: it has an extension or letters/.test(oddAddr.out) && /Left out, not changed to fit: line 1: longer than 200 characters/.test(oddAddr.out)
    && long?.city === CITY && long['line 1'] === undefined && long.phone === undefined && long['line 2'] === 'Second line' && !oddAddr.out.includes(LONG_LINE.slice(0, 200)) && !oddAddr.out.includes('121255501')
    && new RegExp(`An address of ${FULL}: it has no first line and no city \\(left out of it: phone: it has an extension or letters, which a phone box does not take\\), so it is left out\\.`).test(oddAddr.out), `exit ${oddAddr.code}: ${JSON.stringify(long).slice(0, 120)}`);
  // 7. Everything the owner named is saved or named as not saved: more than a hundred at once, and a line that did not arrive whole.
  const many = Array.from({ length: 103 }, (_, i) => JSON.stringify({ name: `Bulk ${i + 1}`, kind: 'Address', fields: { city: 'Bulkpur' } })).join('\n') + '\n{"name":"Broken","kind":"Addr\n', bulk = admin(['docs', 'import'], many), bulkList = (await call('docs', { as: 'items' })).items.filter(d => d.name.startsWith('Bulk '));
  check('more than a hundred named at once are all saved, none cut off in silence; a line that did not arrive whole is said', (bulk.match(/^Saved Bulk \d+ \(Address\): city\.$/gm) || []).length === 103 && bulkList.length === 103 && /Not saved: "\(line 104\)": it did not arrive whole\./.test(bulk), `${(bulk.match(/^Saved Bulk/gm) || []).length} saved lines, ${bulkList.length} listed`);
  // 7b. When the vault can't write (here: its store folder is made read-only for a moment, a real failure and not a
  // stand-in), each row is said as not saved, nothing of it is listed, and the rows after it are still gone through.
  const storeDir = join(DIR, 'store'), rows3 = ['Stuck 1', 'Stuck 2', 'Stuck 3'].map(n => JSON.stringify({ name: n, kind: 'Address', fields: { city: 'Stuckpur' } })).join('\n') + '\n';
  chmodSync(storeDir, 0o500); const stuck = admin(['docs', 'import'], rows3); chmodSync(storeDir, 0o700); const afterStuck = (await call('docs', { as: 'items' })).items.filter(d => d.name.startsWith('Stuck ')).length, retried = admin(['docs', 'import'], rows3);
  check('when the vault can\'t write, every row is said as not saved and nothing of it is in the list; the import goes through all rows, and works again afterwards', (stuck.match(/^Not saved: "Stuck \d": the vault could not save it just now, so it is not in Vault's list\. Run the import again for this one\.$/gm) || []).length === 3 && afterStuck === 0 && (retried.match(/^Saved Stuck \d \(Address\): city\.$/gm) || []).length === 3, `${(stuck.match(/^Not saved/gm) || []).length} said, ${afterStuck} listed; then ${(retried.match(/^Saved Stuck/gm) || []).length} saved`);
  // 8. What the owner is told around the prompt for Chrome's key, and afterwards.
  check('before macOS asks for Chrome\'s key the owner is told to press Allow and never Always Allow; afterwards, that Chrome still has its own copies and where to delete them; an address import says neither', /type your Mac password, then press Allow\. Never press Always Allow: any program on this Mac could then read those cards without asking you\./.test(cardsIn.out)
    && /Chrome still has its own copies of your cards, no safer there than before\. To take them out of Chrome: open chrome:\/\/settings\/payments there and delete them\./.test(cardsIn.out) && !/Always Allow|own copies/.test(addrIn.out));
  // What came in is typed like anything else the owner saved, and an agent never got it.
  const log = readFileSync(join(DIR, 'log.jsonl'), 'utf8'), all = [...replies, log, gwOut];
  check('nothing that came in is in a reply, the log or the gateway\'s output; the log names what was brought in', !all.some(x => SECRETS.some(s => x.includes(s))) && log.split('\n').some(l => l.includes('"cmd":"admin docs import"') && l.includes('Travel card')) && !/admin docs names/.test(log), `${all.filter(x => SECRETS.some(s => x.includes(s))).length} leaks`);
} catch (e) { check('the checks ran to the end', false, e.stack || String(e)); }

const failed = results.filter(x => !x.pass).length;
console.log(`${results.length - failed} of ${results.length} passed`);
if (failed) console.log(gwOut.split('\n').slice(-10).join('\n'));
await done(failed ? 1 : 0);
