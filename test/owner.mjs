// Owner commands never put a Touch ID or password prompt on the owner's screen when no person is at a terminal.
// Every run here is walled off from sudo (macOS sandbox), so even a broken version can't make this Mac ask.
// Also here, with a stand-in for sudo: connecting Chrome never shows an agent the pairing code, and vault uninstall
// leaves the owner's own notes.
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { newPairing } from '../gateway/codes.mjs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir, userInfo } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..'), CLI = join(ROOT, 'cli/vault.mjs');
const T = mkdtempSync(join(tmpdir(), 'vault-owner-')), HOME = join(T, 'home'), APP = join(T, 'app');
mkdirSync(HOME); mkdirSync(APP); writeFileSync(join(APP, 'VERSION'), '0.0.1\n'); writeFileSync(join(T, 'scan.pdf'), '%PDF-1.4\n');
// A made-up Chrome password list, so `vault import --yes` gets as far as asking.
const chrome = join(HOME, 'Library/Application Support/Google/Chrome/Default'); mkdirSync(chrome, { recursive: true });
const db = new DatabaseSync(join(chrome, 'Login Data'));
db.exec("CREATE TABLE logins (origin_url TEXT, action_url TEXT, username_value TEXT, password_value BLOB, signon_realm TEXT, blacklisted_by_user INTEGER, scheme INTEGER, date_created INTEGER, date_last_used INTEGER, date_password_modified INTEGER, times_used INTEGER, federation_url TEXT)");
db.prepare('INSERT INTO logins VALUES (?,?,?,?,?,0,0,1,1,1,1,?)').run('https://site.example/login', 'https://site.example/login', 'you@example.com', Buffer.from('v10xxxx'), 'https://site.example/', '');
db.close();
const NO_SUDO = '(version 1)(allow default)(deny process-exec (literal "/usr/bin/sudo"))';
let bad = 0;
const check = (name, ok, more = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${more ? '  [' + more + ']' : ''}`); if (!ok) bad++; };

// detached: a session of its own, with no terminal, like an agent's shell. person: the same command inside a real one.
function run(args, person, cmd = [process.execPath, CLI, ...args], more = {}) {
  const [bin, ...rest] = person ? ['/usr/bin/script', '-q', '/dev/null', ...cmd] : cmd;
  return new Promise(done => {
    const c = spawn('/usr/bin/sandbox-exec', ['-p', NO_SUDO, bin, ...rest], { detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOME, VAULT_APP: APP, VAULT_SOCK: join(T, 'none.sock'), ...more } });
    let out = ''; c.stdout.on('data', d => out += d); c.stderr.on('data', d => out += d);
    const slow = setTimeout(() => c.kill('SIGKILL'), 40000);
    c.on('close', code => { clearTimeout(slow); done({ code, out: out.trim() }); });
  });
}

// The same in a terminal of its own, with an answer typed once the prompt is up, as a person would. (The shell says when
// the command is over: on a Mac the terminal's other end does not always notice.)
function typed(args, prompt, text) {
  return new Promise(done => {
    const c = spawn('/usr/bin/sandbox-exec', ['-p', NO_SUDO, '/usr/bin/python3', '-c', 'import pty, sys; pty.spawn(sys.argv[1:])', '/bin/sh', '-c', '"$@"; echo "<<ended $?>>"', 'sh', process.execPath, CLI, ...args], { stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOME, VAULT_APP: APP, VAULT_SOCK: join(T, 'none.sock') } });
    let out = '', sent = false; const hear = d => { out += d; if (!sent && out.includes(prompt)) { sent = true; setTimeout(() => c.stdin.write(text + '\n'), 300); } if (/<<ended \d+>>/.test(out)) c.kill('SIGKILL'); };
    c.stdout.on('data', hear); c.stderr.on('data', hear);
    const slow = setTimeout(() => c.kill('SIGKILL'), 20000);
    c.on('close', () => { clearTimeout(slow); done({ code: Number(/<<ended (\d+)>>/.exec(out)?.[1] ?? -1), out: out.replace(/<<ended \d+>>/, '').trim() }); });
  });
}
const SITE = 'https://site.example', ME = 'you@example.com', scan = join(T, 'scan.pdf');
// A list of how the owner signs in, as an agent might prepare it; and one with a line that is no such thing.
const ways = join(T, 'ways.txt'), badWays = join(T, 'bad-ways.txt');
writeFileSync(ways, `# how I think you sign in\n${SITE} google ${ME}\nhttps://other.example owner\n`); writeFileSync(badWays, `${SITE} google ${ME}\nhttps://other.example by magic\n`);
const twice = join(T, 'twice.txt'); writeFileSync(twice, `${SITE}/login google ${ME}\nhttps://other.example owner\n${SITE}/account off\n`);   // two pages of one site: one site, twice
const OWNERS = [['list'], ['add', SITE, ME], ['add', SITE], ['add', SITE, '--same-as', 'https://www.site.example'], ['how', '--from', ways], ['2fa', SITE, ME], ['codes'], ['codes', 'stop'], ['remove', SITE, ME], ['unlock'], ['update'], ['updates', 'off'], ['repair'], ['uninstall'],
  ['browser', '9222'], ['browser', 'chrome'], ['share', SITE, '9222'], ['docs', 'open', 'Passport'], ['docs', 'remove', 'Passport'], ['docs', 'allow', SITE, 'Passport'], ['docs', 'number', 'Passport'], ['docs', 'number'], ['docs', 'add', 'Passport', scan, '--replace'], ['docs', 'add', 'Passport', scan, '--number'], ['import', '--yes'], ['import', '--all', '--yes'],
  ['items', 'open', 'Main card'], ['items', 'remove', 'Main card'], ['items', 'allow', SITE, 'Main card'], ['items', 'set', 'Main card'], ['items', 'set', 'Main card', 'expiry'], ['items', 'add', 'Main card', '--category', 'Card', '--replace'], ['categories', 'remove', 'Loyalty card'], ['categories', 'add', 'Loyalty card', 'tier', '--pays'], ['categories', 'add', 'Loyalty card', '--cannot-pay'], ['frames', 'add', 'https://pay.site.example', '--on', 'https://shop.site.example'], ['frames', 'remove', 'https://pay.site.example']];
// Connecting Chrome is the one an agent may start, when the owner asked: a stand-in for the helper says whether macOS allows it.
const helper = can => { mkdirSync(join(APP, 'cli'), { recursive: true }); writeFileSync(join(APP, 'cli/chrome-setup'), `#!/bin/sh\nexit ${can}\n`, { mode: 0o755 }); };
// Refused means it also stopped there: a command that says no and then goes on reaches sudo, which says so here.
const refusedChrome = r => r.code === 1 && /for the owner to ask for[^]*Nothing was asked/.test(r.out) && !/could not run sudo/.test(r.out);
const refused = r => r.code === 1 && /only in their own Terminal\. Nothing was asked/.test(r.out) && !/could not run sudo/.test(r.out) || refusedChrome(r);
try {
  const alone = await Promise.all(OWNERS.map(a => run(a)));
  const through = OWNERS.filter((_, i) => !refused(alone[i])).map(a => a.join(' '));
  check(`no terminal: all ${OWNERS.length} owner commands refuse before macOS can ask`, through.length === 0, through.join(', '));
  check('no terminal: vault list says what to run instead', /run vault login/.test(alone[0].out));
  // A new item or a new category is not the owner's alone: with no terminal it goes to the vault's own door and asks nothing
  // (here nothing listens there). At a terminal, vault items add --category is the owner filing it and typing its fields.
  const filing = [['items', 'add', 'Main card', '--category', 'Card'], ['categories', 'add', 'Loyalty card', 'tier'], ['items', 'set', 'Main card', 'expiry', '--stdin'], ['items'], ['categories']], filed = await Promise.all(filing.map(a => run(a))), atTerminal = await run(filing[0], true), catAtTerminal = await run(filing[1], true);
  check('no terminal: filing a new item, adding a category, saving a field the owner gave and the two lists ask for nothing and never reach sudo; at a terminal, vault items add --category and vault categories add are the owner\'s own and go on to sudo', filed.every(r => !/sudo|Terminal/.test(r.out) && /gateway not running/.test(r.out)) && /could not run sudo \(EPERM\)/.test(atTerminal.out) && /could not run sudo \(EPERM\)/.test(catAtTerminal.out), filed.map(r => r.out.slice(0, 40)).join(' | ') + ' || ' + atTerminal.out.slice(0, 60));
  check('what an owner command refuses, it refuses under the word that was typed', /"vault items" is the owner's/.test(alone[OWNERS.findIndex(a => a[0] === 'items')].out) && /"vault categories" is the owner's/.test(alone[OWNERS.findIndex(a => a[0] === 'categories')].out) && /"vault docs" is the owner's/.test(alone[OWNERS.findIndex(a => a[0] === 'docs')].out));
  // sudo is walled off here, so getting as far as sudo shows as "could not run sudo (EPERM)".
  // (vault add --same-as asks the person to type yes first: its own check is below.)
  const person = await Promise.all(OWNERS.map(a => run(a, true))), stuck = OWNERS.filter((a, i) => a[2] !== '--same-as' && !/could not run sudo \(EPERM\)/.test(person[i].out)).map(a => a.join(' '));
  check(`a person in a terminal: all ${OWNERS.length - 1} others go on to sudo`, stuck.length === 0, stuck.join(', '));
  // vault add --same-as moves a password to a second address: both addresses are shown, and nothing is asked until yes is typed.
  const sameAs = OWNERS.find(a => a[2] === '--same-as'), yes = await typed(sameAs, 'Type yes to go on: ', 'yes'), no = await typed(sameAs, 'Type yes to go on: ', 'y'), enter = await typed(sameAs, 'Type yes to go on: ', '');
  check('vault add --same-as shows both addresses and goes on to sudo only after yes is typed', /saved for\s+https:\/\/www\.site\.example\s+on this address too:\s+https:\/\/site\.example\s+Do that only if both addresses belong to the same company\. Type yes to go on: /.test(yes.out) && /could not run sudo \(EPERM\)/.test(yes.out)
    && [no, enter].every(r => r.code === 1 && /Nothing was copied and nothing was asked/.test(r.out) && !/sudo/.test(r.out)) && person[OWNERS.indexOf(sameAs)].code === 1 && !/sudo/.test(person[OWNERS.indexOf(sameAs)].out), `${yes.code} ${no.code} ${enter.code}: ${yes.out.slice(-60).replace(/\s+/g, ' ')}`);
  if (existsSync('/Library/AgentVault/config')) {
    const again = ['/bin/bash', join(ROOT, 'install.sh')], [agentAgain, personAgain] = await Promise.all([run([], false, again), run([], true, again)]);
    check('the installer, run again where Vault is: refuses with no terminal, goes on for a person', refused(agentAgain) && !refused(personAgain) && /Setup stopped/.test(personAgain.out), agentAgain.out.slice(-60));
  } else console.log('SKIP  the installer, run again: Vault is not installed on this Mac');
  const connect = ['browser', 'chrome', '--owner-asked'], none = await run(connect); helper(3); const notYet = await run(connect);
  helper(0); const goes = await run(connect), unasked = await run(['browser', 'chrome']);
  const says = (r, words) => r.code === 1 && words.test(r.out) && /Nothing was asked/.test(r.out);
  check('connecting Chrome: an agent is refused before macOS can ask if the job could not be finished', says(none, /Accessibility/) && says(notYet, /Accessibility/) && refusedChrome(unasked));
  // Without Touch ID for sudo there is nothing macOS could show where there is no terminal, so it stops there too.
  const touchId = ['/etc/pam.d/sudo_local', '/etc/pam.d/sudo'].some(f => existsSync(f) && /^\s*auth\s.*pam_tid/m.test(readFileSync(f, 'utf8')));
  // Before that fingerprint, Vault itself tells the owner what is coming (a small window of its own, stood in for here:
  // no test shows one). Only when an agent started it: the owner's own line in their Terminal shows none.
  const noteSpy = join(T, 'notice-spy'), noted = join(T, 'noted'); writeFileSync(noteSpy, `#!/bin/sh\nprintf '%s' "$3" >> '${noted}'\n`, { mode: 0o755 });
  const warned = await run(connect, false, undefined, { VAULT_NOTICE_TEST: noteSpy }), notedText = existsSync(noted) ? readFileSync(noted, 'utf8') : '', own = await run(['browser', 'chrome'], true, undefined, { VAULT_NOTICE_TEST: noteSpy }), notedAfterOwn = existsSync(noted) ? readFileSync(noted, 'utf8') : '';
  check(`connecting Chrome, started by an agent: ${touchId ? 'before the fingerprint Vault itself tells the owner, in its own fixed words; the owner\'s own line shows no such notice' : 'nothing is shown where nothing can be asked (no Touch ID for sudo here)'}`,
    touchId ? notedText === 'Vault: an agent is asking to connect your Chrome to Vault. Your fingerprint is next.' && /could not run sudo \(EPERM\)/.test(warned.out) && notedAfterOwn === notedText && /could not run sudo \(EPERM\)/.test(own.out) : notedText === '' && notedAfterOwn === '', `${notedText.slice(0, 70)} | ${warned.out.slice(0, 40)}`);
  check(`connecting Chrome: asked by the owner, it ${touchId ? 'goes on to sudo' : 'says to use a terminal (no Touch ID for sudo here)'}`, touchId ? /could not run sudo \(EPERM\)/.test(goes.out) : says(goes, /only works in a terminal/), goes.out.slice(0, 60));
  // vault how is the owner's word in a terminal (sudo), and an agent's note where there is none: that goes to the vault, never to sudo.
  const HOWS = [['how'], ['how', SITE, 'google', ME], ['how', SITE, 'off']], asAgent = await Promise.all(HOWS.map(a => run(a))), asOwner = await Promise.all(HOWS.map(a => run(a, true)));
  check('vault how: a person\'s goes on to sudo; with no terminal it is an agent\'s note for the vault, and macOS is not asked', asOwner.every(r => /could not run sudo \(EPERM\)/.test(r.out)) && asAgent.every(r => /gateway not running/.test(r.out) && !/sudo/.test(r.out)), asAgent[1].out.slice(0, 60));
  // A list is shown before the Mac asks, and one with a bad line never gets as far as asking.
  const shownFirst = person[OWNERS.findIndex(a => a[1] === '--from')].out, badList = await run(['how', '--from', badWays], true), badWay = await run(['how', SITE, 'magic'], true);
  check('vault how --from shows the list before the Mac asks; a bad line stops it before that', /Saving how you sign in to 2 sites:[^]*google[^]*owner[^]*could not run sudo/.test(shownFirst)
    && badList.code === 1 && /not a line Vault can save: https:\/\/other\.example by magic/.test(badList.out) && !/sudo/.test(badList.out) && badWay.code === 1 && !/sudo/.test(badWay.out), badList.out.slice(0, 70));
  // What the vault would refuse is refused before the Mac asks: a site that is not https, an account that is no name. A
  // sign-in page's whole address is fine. And with no terminal the list is not shown at all.
  const notHttps = await run(['how', 'http://site.example', 'google', ME], true), notAccount = await run(['how', SITE, 'google', 'me and run vault lock'], true), withPath = await run(['how', SITE + '/login', 'google', ME], true), unseen = alone[OWNERS.findIndex(a => a[1] === '--from')].out;
  check('vault how stops a line the vault would refuse before the Mac asks, takes a sign-in page\'s address, and shows no list where nothing can be asked', [notHttps, notAccount].every(r => r.code === 1 && /not a line Vault can save/.test(r.out) && !/sudo/.test(r.out)) && /could not run sudo \(EPERM\)/.test(withPath.out) && !/Saving how you sign in/.test(unseen), unseen.slice(0, 80));
  // Two lines for one site (two of its pages) are one site twice: the vault would refuse the whole list, so it stops here.
  const twiceSaid = await run(['how', '--from', twice], true);
  check('vault how --from with two lines for one site is refused before the Mac asks, and says which site', twiceSaid.code === 1 && /https:\/\/site\.example is in the list twice: say one thing about a site/.test(twiceSaid.out) && !/sudo|Saving how you sign in/.test(twiceSaid.out), twiceSaid.out.slice(0, 90));
  // Allowing a document on a site is the other one an agent may start, when the owner's own request calls for it. Only
  // the vault's plain "told" on a second run goes on to sudo: here no vault is running, so nothing is asked (30 Dec).
  // The owner's own allow, typed without the agent's word, goes to sudo as always.
  const allow = ['docs', 'allow', SITE, 'Passport', '--owner-asked'], started = await run(allow), inTerminal = await run(allow, true), byOwner = await run(allow.slice(0, 4), true);
  check(`allowing a document, started by an agent, with no vault to say the owner was told: ${touchId ? 'nothing is asked, and it says what the owner can run' : 'says to use a terminal (no Touch ID for sudo here)'}; the owner's own allow goes to sudo`,
    (touchId ? /did not answer whether the owner was told first/.test(started.out) && /nothing was asked of them/.test(started.out) && !/sudo/.test(started.out) : says(started, /only works in a terminal/)) && /in their own Terminal: vault docs allow https:\/\/site\.example "Passport"$/.test(started.out)
    && /did not answer whether the owner was told first/.test(inTerminal.out) && !/sudo/.test(inTerminal.out) && /could not run sudo \(EPERM\)/.test(byOwner.out), `${started.out.slice(0, 80)} | ${byOwner.out.slice(0, 40)}`);
  // Saving a number the owner gave the agent goes to the vault itself, never to sudo.
  const viaStdin = await run(['docs', 'number', 'Passport', '--stdin']), asArg = await run(['docs', 'number', 'Passport', '12345']);
  check('saving a number from standard input asks nobody; a number given as an argument is turned away', /gateway not running/.test(viaStdin.out) && !refused(viaStdin) && !/sudo/.test(viaStdin.out) && asArg.code === 1 && /number takes one name/.test(asArg.out), viaStdin.out.slice(0, 60));
  // Connecting Chrome needs a pairing code: whoever has it can take the add-on's place and be handed passwords to type.
  // So it goes from the vault to Vault's own helper and never into what an agent's shell is shown. Here the real
  // vault-root.sh and vault-admin.mjs run (sudo and "am I root" stood in for, as in test/numbers.mjs), a stand-in vault
  // hands out a known code, and a stand-in helper says what it was given. No real Chrome is touched.
  const CODE = newPairing() /* a code as the vault really makes them */, got = join(T, 'helper-got'), asAgentsDo = join(T, 'agents.sock'), sudo = join(T, 'sudo');
  const vaultSide = net.createServer(c => { c.on('error', () => {}); c.once('data', () => c.end(JSON.stringify({ pairing: CODE }))); }).listen(join(T, 'admin.sock'));
  // What agents ask: is Chrome connected? Not before the helper has run; after it, as the test says (CONNECTS).
  let connects = false; const agentSide = net.createServer(c => { c.on('error', () => {}); c.once('data', () => c.end(JSON.stringify({ browsers: connects && existsSync(got) ? [{ in: 'chrome', open: true }] : [] }))); }).listen(asAgentsDo);
  mkdirSync(join(APP, 'bin'), { recursive: true }); copyFileSync(join(ROOT, 'setup/vault-root.sh'), join(APP, 'bin/vault-root')); symlinkSync(process.execPath, join(APP, 'node')); symlinkSync(join(ROOT, 'cli/vault-admin.mjs'), join(APP, 'cli/vault-admin.mjs'));
  writeFileSync(join(APP, 'config'), `ACCT=nobody\nDATA='${T}'\nOWNER='${userInfo().username}'\nINST=''\nSTATE='${T}/state'\nRUN='${T}'\nLABEL=test\n`);
  writeFileSync(sudo, `#!/bin/bash\nid() { echo 0; }; stat() { echo 0; }; sudo() { shift 2; "$@"; }; export -f id stat sudo; exec /bin/bash "$@"\n`, { mode: 0o755 });
  const helperSays = fails => writeFileSync(join(APP, 'cli/chrome-setup'), `#!/bin/sh\n[ "$1" = add ] || exit 0\ncat > '${got}'\n${fails ? 'echo "the Extensions page did not open" >&2; exit 1' : 'exit 0'}\n`, { mode: 0o755 });
  const connectAs = async (person, fails) => { rmSync(got, { force: true }); helperSays(fails); connects = !fails; const r = await run(person ? ['browser', 'chrome'] : connect, person, undefined, { VAULT_SUDO_TEST: sudo, VAULT_SOCK: asAgentsDo }); return { ...r, helper: existsSync(got) ? readFileSync(got, 'utf8').trim() : null }; };
  const anyCode = /[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/, stuckOwner = await connectAs(true, true), stuckAgent = await connectAs(false, true), doneAgent = await connectAs(false, false);
  vaultSide.close(); agentSide.close();
  check('connecting Chrome, the helper could not finish, the owner in a terminal: the steps by hand, with the pairing code (so the code is there to be shown)', stuckOwner.code === 1 && stuckOwner.helper === CODE && /By hand:[^]*Type this code on the page that opens/.test(stuckOwner.out) && stuckOwner.out.includes(CODE), stuckOwner.out.slice(0, 80));
  // The command keeps the code from an agent only if it recognises it in what the owner side printed. So the shape it
  // looks for and the shape the vault makes are held together here: a change to one without the other fails.
  const looksFor = new RegExp(/const code = r\.out\?\.match\(\/(.+?)\/\)/.exec(readFileSync(CLI, 'utf8'))?.[1] || '$never^'), made = Array.from({ length: 300 }, newPairing), missed = made.filter(c => looksFor.exec(`  3. Type this code on the page that opens (good for 10 minutes): ${c}\n`)?.[0] !== c);
  check('every pairing code the vault makes is one the command recognises in the owner side\'s words (300 made)', missed.length === 0 && new Set(made).size === 300, `not recognised: ${missed.length}`);
  if (touchId) {
    check('connecting Chrome, started by an agent, the helper could not finish: the code went to the helper and is in nothing the agent is shown', stuckAgent.code === 1 && stuckAgent.helper === CODE && !anyCode.test(stuckAgent.out) && !stuckAgent.out.includes(CODE) && /Nothing is connected\. The owner can finish it by hand: they run vault browser chrome in their own Terminal/.test(stuckAgent.out), stuckAgent.out.slice(-120));
    check('connecting Chrome, started by an agent, and it worked: it says so, and the code is in nothing the agent is shown', doneAgent.code === 0 && doneAgent.helper === CODE && !anyCode.test(doneAgent.out) && !doneAgent.out.includes(CODE) && /^Adding Vault to your Chrome\.[^]*\nYour Chrome is connected to Vault\./.test(doneAgent.out), doneAgent.out.slice(0, 80));
  } else console.log('SKIP  connecting Chrome, started by an agent: this Mac has no Touch ID for sudo, so the command stops before the vault is asked for a code and the two checks have nothing to look at');

  // vault uninstall, once the Mac has removed Vault: what Vault kept in the owner's home goes; the owner's own notes
  // for their agents (notes.md) stay, byte for byte, and so does a guide folder Vault did not put there.
  const conf = join(HOME, '.config/vault'), NOTES = 'My bank asks for a tap on my phone.\n\u2713 Work mail: the second account.\n', sudoYes = join(T, 'sudo-yes'), sudoNo = join(T, 'sudo-no');
  writeFileSync(sudoYes, '#!/bin/sh\nexit 0\n', { mode: 0o755 }); writeFileSync(sudoNo, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const home = notes => {
    rmSync(conf, { recursive: true, force: true }); mkdirSync(join(conf, 'chats'), { recursive: true });
    for (const f of ['seen-version', 'nudges-off', 'chats/one']) writeFileSync(join(conf, f), 'x'); if (notes) writeFileSync(join(conf, 'notes.md'), NOTES);
    for (const [base, own] of [['.claude/skills/vault', false], ['.codex/skills/vault', true]]) { rmSync(join(HOME, base), { recursive: true, force: true }); mkdirSync(join(HOME, base), { recursive: true }); writeFileSync(join(HOME, base, own ? 'SKILL.md' : '.from-vault'), 'x'); }
  };
  const kept = () => ['seen-version', 'nudges-off', 'chats'].filter(f => existsSync(join(conf, f)));
  home(true); const cancelled = await run(['uninstall'], true, undefined, { VAULT_SUDO_TEST: sudoNo }), untouched = kept().length === 3 && existsSync(join(HOME, '.claude/skills/vault/.from-vault'));
  const removed = await run(['uninstall'], true, undefined, { VAULT_SUDO_TEST: sudoYes });
  check('vault uninstall: the owner\'s own notes.md is left as it was, byte for byte; what Vault kept beside it and the guide Vault installed go; a guide folder that is not Vault\'s stays; and nothing goes if the Mac\'s part did not happen',
    cancelled.code === 1 && untouched && removed.code === 0 && existsSync(join(conf, 'notes.md')) && readFileSync(join(conf, 'notes.md'), 'utf8') === NOTES && readdirSync(conf).join() === 'notes.md' && !existsSync(join(HOME, '.claude/skills/vault')) && existsSync(join(HOME, '.codex/skills/vault/SKILL.md')),
    `cancelled ${cancelled.code}, untouched ${untouched}, removed ${removed.code}, left: ${existsSync(conf) ? readdirSync(conf).join() : 'no folder'}`);
  // The Mac's part of an uninstall is stood in for above (it needs root). Read instead: it deletes Vault's own four
  // folders, its two start-up files and its own command link, and names nothing in the owner's home.
  const rootSide = /\n  uninstall\)\n([^]*?)\n    ;;/.exec(readFileSync(join(ROOT, 'setup/vault-root.sh'), 'utf8'))?.[1] || '';
  const removes = [...rootSide.matchAll(/\brm -r?f ([^;\n]+)/g)].flatMap(m => m[1].trim().split(/\s+/)).sort().join(' ');
  check('the Mac\'s part of vault uninstall removes only Vault\'s own folders, start-up files and command link, and names nothing in the owner\'s home',
    removes === '"$APP" "$DATA" "$L" "$RUN" "$STATE" "/Library/LaunchDaemons/$LABEL.plist" "/Library/LaunchDaemons/$LABEL.update.plist"' && /\[ -L "\$L" \] && \[ "\$\(readlink "\$L"\)" = "\$APP\/bin\/vault" \]; then rm -f "\$L"/.test(rootSide) && !/HOME|~|\.config|\.claude|\.codex/.test(rootSide), removes);
  home(false); const bare = await run(['uninstall'], true, undefined, { VAULT_SUDO_TEST: sudoYes });
  check('vault uninstall, the owner kept no notes: the folder goes too', bare.code === 0 && !existsSync(conf), existsSync(conf) ? readdirSync(conf).join() : '');
  const help = await run(['help']), agent = await run(['status']);
  check('no terminal: help and agent commands still run', help.code === 0 && /not running/.test(agent.out) && !refused(agent), agent.out.slice(0, 50));
} finally { rmSync(T, { recursive: true, force: true }); }
process.exit(bad ? 1 : 0);
