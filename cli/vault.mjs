#!/usr/bin/env node
// `vault`: what agents run to use websites with your saved logins, and what you run to look after the vault.
// Agent commands go to the gateway over its private socket; owner commands ask for your Mac password or Touch ID.
import net from 'node:net';
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync, writeSync, rmdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const APP = process.env.VAULT_APP || '';
const SOCK = process.env.VAULT_SOCK || join(process.env.VAULT_DIR || join(homedir(), '.agent-vault'), 'gateway.sock');
const AGENT = ['open', 'goto', 'see', 'click', 'type', 'choose', 'press', 'login', 'tick', 'tabs', 'close', 'status', 'lock', 'log', 'missing', 'how', 'docs', 'items', 'categories', 'frames', 'attach', 'fill', 'download', 'downloads', 'share', 'browser'];
const OWNER = ['add', 'how', '2fa', 'codes', 'import', 'list', 'remove', 'unlock', 'update', 'updates', 'repair', 'uninstall'];
const VERSION = (() => { try { return readFileSync(join(APP, 'VERSION'), 'utf8').trim(); } catch { return 'dev'; } })();

const HELP = `Vault ${VERSION}: your agents sign in to websites and download files there with your saved
passwords and authenticator codes, without ever seeing them. Your important documents live in Vault too, sealed,
and so do your cards, addresses and any other details you save, in categories you can add to. Vault puts a scan
into a site's upload box, or types a saved detail into its form, only where you allowed it.

For agents (the skill explains each step):
  vault open url=https://site.example/login     open a page in the vault's own browser -> {"tab":N}
  vault see tab=N                               the page as roles and names, each with a [ref]
  vault click tab=N ref=R | type tab=N ref=R text="..." | press tab=N key=Enter|Tab|Escape
  vault click tab=N ref=R sure=my-tool|my-connector|no-access   after gives_access: a button that lets an app or a tool into the account
  vault choose tab=N ref=R option="Karnataka"   pick one choice in a dropdown (vault see lists its choices)
  vault login tab=N [account=<email|label|domain>]   the vault types the password (and an authenticator code) itself
  vault login in=9222 url=https://site.example/login [account=...]   the same, inside another browser the owner allowed
  vault tick tab=N                              tick a "verify you are human" box once
  vault share [tab=N]                           hand this tab's site, signed in, to the browser the owner named for it
  vault goto tab=N url=... | tabs | close tab=N | status | log [lines=50] | lock
  vault missing                                 sites agents asked for in the last 30 days that Vault could not sign in to
  vault how https://site.example google you@example.com   note how you just got in where no password is saved (an agent's note)
  vault download tab=N ref=R | url=https://...  download a file in the vault's browser (signed in as the owner)
  vault downloads [clear=ID]                    downloads and where each finished file is; clear= deletes one
  vault docs                                    the owner's documents, by name only (never a file or a number)
  vault attach tab=N ref=R doc="Passport" [page=1]   put a document into an upload box, on a site the owner allowed
  vault fill tab=N ref=R doc="PAN card"         the vault types that document's number into a text box, on such a site
  vault fill in=chrome url=<the page> doc="PAN card"   the same in the owner's Chrome, into the box that has the cursor
  vault docs add "Passport" scan.pdf [--for <company>] [--until YYYY-MM-DD]   file a new document (no Touch ID)
  printf '%s' '<number>' | vault docs number "Passport" --stdin   save the number the owner gave you: only where none is saved AND the document is allowed on no site yet
  vault docs allow https://site.example "Passport" --owner-asked   when the owner's request calls for it. Run it twice: the
                                                first run only answers what to tell them (tell_first), the same
                                                line again brings up their fingerprint and Vault's window
  vault items                                   everything the owner saved that is not a login: documents, cards,
                                                addresses..., each with its category and the names of its fields
  vault categories                              the categories, and what kind each field is
  vault fill tab=N ref=R item="Main card" field="expiry" [as=MM/YY]   the vault types that one field into a box (or
                                                picks it in a dropdown), on a site the owner allowed for that item
  vault fill in=chrome url=<the page> item="Home address" field="city"   the same in the owner's Chrome; also when the
                                                box sits in a payment company's frame on that page (url= the shop's page).
                                                Click the box right before each fill. A card: only within 15 minutes of
                                                the owner's own Allow for it on that site
  vault frames                                  the payment companies' form frames the vault types into there
  vault click tab=N ref=R sure=owner-asked-to-pay|not-paying   after spends_money: a press on a site where the vault
                                                typed a card in the last half hour (also: press, choose, attach, login)
  vault items add "Home address" --category Address   where there is no terminal: a new item, with nothing in its
                                                fields yet (no Touch ID); never one under a name that is there. In an
                                                installed Terminal the same line is the owner's: Touch ID, then its prompts
  printf '%s' '<value>' | vault items set "Home address" "city" --stdin   one field the owner gave you: only where
                                                none is saved AND the item is allowed on no site yet (both; else the owner's)
  printf 'account number\\t<n>\\nIFSC\\t<code>\\n' | vault items add "Acme account" --category "Bank account" --for Acme
      --owner-asked [--on https://bank.example] [--from "<where you took them>"]   somebody else's details, or
                                                anything the owner did not tell you themselves: a whole new item, one
                                                field a line (name, tab, value). It saves nothing and answers
                                                needs_owner: tell them the say_first line, then run its start line
                                                (vault items confirm <word>), which brings their fingerprint and
                                                Vault's window with every value. Saved only if they press Save there
  vault categories add "Loyalty card" "number:number:hidden" "member since:date" "tier"   a new category, or new
                                                fields on one (a field: name, then :number, :date or :month, and :hidden).
                                                Where there is no terminal it needs no Touch ID, and is marked as added
                                                by an agent: it counts as one that can pay until the owner says not

For you, in your own Terminal (each asks for your Mac password or Touch ID):
  vault add https://site.example you@example.com [label]   save one login (typed, never shown)
  vault add https://new.site.example --same-as https://old.site.example   use the logins saved for one address of a
                               site on another address of it too (nothing to type)
  vault how https://site.example google you@example.com   say how you sign in where there is no password to save:
                               password, google, github, apple, microsoft, email, phone, owner (only you can), none
  vault how [--from <file>]    what you told Vault and what agents noted; or save a list (one "site way [account]" a line)
  vault 2fa https://site.example you@example.com [off]     save its authenticator key: Vault types the codes itself
  vault codes serve            keep the authenticator keys on this Mac, for another Mac of yours (over Tailscale)
  vault codes from <Mac>       get authenticator codes from that Mac instead of keeping keys here
  vault codes [stop]           show, or stop, codes between your Macs
  vault browser 9222           let Vault sign in directly inside your browser on that debugging port, for your agents
  vault browser chrome         the same in your everyday Chrome: puts Vault's add-on in for you, or shows how
  vault browser 9222 off       stop that (or: chrome off)
  vault share https://site.example 9222   let agents have this site, signed in, in your browser on that debugging port
  vault share https://site.example off    stop that
  vault import [--list]        bring in your saved Chrome passwords; risky kinds of site stay out
  vault import --all           bring in every saved Chrome password, banks, email and social included
  vault import cards           bring in the cards Chrome saved on this Mac (with their security codes, where Chrome
                               has them): it shows you each one by its last four digits and you give it a name, or
                               skip it. At macOS's prompt press Allow, never Always Allow
  vault import addresses       the same for the addresses Chrome saved
  vault list                   every saved login: site and username, never the password
  vault remove https://site.example you@example.com
  vault docs add "PAN card" scan.pdf [more files] [--for <company>] [--until YYYY-MM-DD] --number | --replace
                               save its number too, or replace one already there (a new one needs no Touch ID)
  vault docs open "PAN card" [--for <company>]   open it in Preview; the copies delete themselves in 30 minutes
  vault docs number "PAN card" [--for <company>]   save or change its number (typed twice, never shown)
  vault docs number            the same for every document that has no number yet, one after the other
  vault docs allow https://site.example "PAN card" ["Passport" ...]   let agents upload those there, and have
                               Vault type their numbers into its forms
  vault docs allow https://site.example off      stop that: no document goes to that site any more
  vault docs remove "PAN card" [--for <company>]
  vault items add "Main card" --category Card   save a card, an address or anything else in a category: it asks for
                               each field in turn (Enter skips one); vault items lists what you have. A name
                               that is there is kept as it is; --replace files it again with new scans
  vault items set "Main card" [field]   type one field again, or every field that has nothing saved yet
  vault items open | allow | remove   as for documents: vault items allow https://shop.example "Main card"
  vault categories add "Loyalty card" "number:number:hidden" "tier" [--pays | --cannot-pay]   a category of your
                               own (your agents can add one for you too: theirs counts as able to pay until you
                               say --cannot-pay); --pays: its items can pay, so Vault looks twice before a button is
                               pressed after one was typed, and types one in your Chrome only after your fresh Allow
  vault categories remove "Loyalty card"   only while nothing is saved in it
  vault frames add https://pay.example --on https://shop.example   a payment company's form frame Vault may type
                               into in your Chrome, on that one shop (Vault's window shows both addresses first);
                               vault frames lists the ones it knows, vault frames remove takes one of yours back
  vault unlock                 open the vault after someone ran "vault lock"
  vault nudges [on|off]        whether Vault reminds your agents to use it at a login page (no password needed)
  vault update                 update now (it also updates itself once a day)
  vault updates on|off         turn self-updates on or off
  vault repair                 put the installed version back in place (if the vault stops answering)
  vault uninstall              remove Vault and every password in it`;

const [cmd, ...rest] = process.argv.slice(2);
const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;

// Your agents' copy of the skill follows the installed version (only a copy Vault put there, never one you wrote), and
// so do the note and the check that remind them to use Vault (cli/agents.mjs). The first command after an update says
// so once.
async function keepUp() {
  if (asRoot || !APP) return;
  try { (await import('./agents.mjs')).sync({ app: APP }); } catch {}
  try {
    const f = join(homedir(), '.config/vault/seen-version');
    const seen = existsSync(f) ? readFileSync(f, 'utf8').trim() : '';
    if (seen !== VERSION) {
      if (seen) process.stderr.write(`Vault updated to ${VERSION}.\n`);
      mkdirSync(join(homedir(), '.config/vault'), { recursive: true }); writeFileSync(f, VERSION + '\n');
    }
  } catch {}
}

// Everything this command prints that came from somewhere else (a name, an address, a line of a file) goes through here:
// nothing that moves the cursor, breaks a line, reorders text, shows as blank or can't be seen reaches the terminal. The
// same characters the vault refuses in a new document's name (UNSEEN in gateway/server.mjs), each shown as a question
// mark. only: where a narrower set is right (an address is plain ASCII), everything outside it.
const UNSEEN = /[\p{Cc}\p{Cf}\p{Cn}\p{Co}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800\ufffc]|(?! )\p{Zs}/gu;
const clean = (t, only) => String(t ?? '').replace(only || UNSEEN, '?');

// Owner commands put a Touch ID or password prompt on the owner's screen, so they run only where a person is: in a
// terminal. An agent's usual shell has none, and used to make the Mac ask out of nowhere. A program can fake a terminal,
// so this only stops accidents: the prompt is still what decides.
function inTerminal() { try { closeSync(openSync('/dev/tty', 'r+')); return true; } catch { return false; } }

// May this owner command go on to the prompt? No, and it says why, where there is no terminal.
function mayAsk(args, asked = false, word = args[0]) {   // word: the command as it was typed (vault items is vault docs underneath)
  if (!APP) { console.error('vault: owner commands work on an installed vault only'); process.exit(1); }
  if (asked || inTerminal()) return true;
  console.error(`vault: "vault ${word}" is the owner's: it asks for their Mac password or Touch ID, so it runs only in their own Terminal. Nothing was asked and nothing changed.`
    + (args[0] === 'list' ? '\nTo find out if a site is saved, run vault login on its sign-in page: it signs in, or says why not (no_login, which_account, other_way, owner_only).' : '')
    + (args[0] === 'docs' && args[1] === 'number' ? '\nIf the owner gave you, in this chat, the number of a document that has none saved yet and is allowed on no site yet (they typed it, or pointed you to a file of their own for it, such as its scan; not a paper someone else sent them): printf \'%s\' \'<the number>\' | vault docs number "<name>" --stdin' : '')
    + (args[0] === 'docs' && ['set', 'new'].includes(args[1]) ? '\nIf the owner gave you, in this chat, a value for a field that has nothing saved yet, of an item that is allowed on no site yet (they typed it, or pointed you to a file of their own that holds it): printf \'%s\' \'<the value>\' | vault items set "<name>" "<field>" --stdin' : '')
    + (args[0] === 'frames' ? '\nAn agent never adds a frame. Give the owner the reply line of the answer that named the frame, as it is, and let them decide whether that address is their shop\'s payment company.' : '')
    + (args[0] === 'categories' ? '\nAn agent adds a category, or fields to one, with no Touch ID: vault categories add "<name>" "<field>" ... (without --pays; it is then marked as added by an agent, and counts as one that can pay until the owner says it cannot). Saying that one can pay or cannot, and removing one, are the owner\'s.' : '')
    + (args[0] === 'docs' && args[1] === 'allow' ? '\nIf the owner\'s own request calls for that document on that site: add --owner-asked and run the line twice. The first run only answers what to tell them (tell_first) and shows nothing; the same line again brings up their fingerprint and Vault\'s window.' : ''));
  return false;
}

// VAULT_SUDO_TEST is for the tests: a stand-in for sudo. It counts only where the program's folder is not root's, and an
// installed vault's always is, so on a real install nothing can put another program in sudo's place this way.
const SUDO = process.env.VAULT_SUDO_TEST && (() => { try { return statSync(APP).uid !== 0; } catch { return false; } })() ? process.env.VAULT_SUDO_TEST : '/usr/bin/sudo';
// Before a fingerprint that an agent started, Vault itself tells the owner what is coming: a small window in Vault's
// name, in Vault's own words (the vault made them; nothing an agent passes in), that closes by itself, and three
// seconds before the Mac asks. Real agents did not reliably write to the owner first, whatever the guide and the
// answers said (30 Dec), so their warning no longer rests on that. It is a courtesy, not a guard: any program
// running as the owner could show such a window. The fingerprint and Vault's window after it are the guard.
// A plain dialog and not a notification banner: a banner is shown in another app's name, can be switched off or
// asked about by macOS the first time; a window like Vault's other ones needs nothing allowed. When it can't be
// shown (no screen), the fingerprint is asked all the same. Shown for real only by an installed vault (its folder
// is root's); anywhere else only a test's stand-in is run, so no test can put one on the owner's screen.
const NOTICE = 'on run argv\n\tdisplay dialog (item 1 of argv) with title "Vault" buttons {"OK"} default button "OK" giving up after 3 with icon note\nend run';
function warnOwner(text) {
  const real = (() => { try { return statSync(APP).uid === 0; } catch { return false; } })(), prog = real ? '/usr/bin/osascript' : process.env.VAULT_NOTICE_TEST;
  if (!prog) return;
  const t0 = Date.now(), r = spawnSync(prog, ['-e', NOTICE, String(text).slice(0, 300)], { stdio: 'ignore', timeout: 6000 });
  const left = (real ? 3000 : Number(process.env.VAULT_NOTICE_WAIT_TEST) || 0) - (Date.now() - t0);
  if (!r.error && r.status === 0 && left > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, left);
}
function asOwner(args, { asked = false, quiet = false, word, notice } = {}) {
  if (!mayAsk(args, asked, word)) return 1;
  if (asked && notice) warnOwner(notice);
  const r = spawnSync(SUDO, [join(APP, 'bin/vault-root'), ...args], quiet ? { stdio: ['inherit', 'pipe', 'inherit'], encoding: 'utf8' } : { stdio: 'inherit' });
  if (r.error) console.error(`vault: could not run sudo (${r.error.code}). Nothing changed.`);
  return quiet ? { status: r.status ?? 1, out: r.stdout || '' } : r.status ?? 1;
}

if (!cmd || ['help', '--help', '-h'].includes(cmd)) { console.log(HELP); process.exit(cmd ? 0 : 1); }
if (['version', '--version', '-v'].includes(cmd)) { console.log(VERSION); process.exit(0); }
// Claude Code's check (set up by cli/agents.mjs): it answers on stdout and never fails.
if (cmd === 'hook') { if (!asRoot && rest[0] === 'post') await (await import('./hook.mjs')).run(); process.exit(0); }
// vault nudges on | off: whether Vault reminds your agents to use it. Your own files, so no password.
if (cmd === 'nudges') {
  if (asRoot) { console.error('vault: run vault nudges as yourself, not with sudo'); process.exit(1); }
  if (rest.length > 1 || ![undefined, 'on', 'off'].includes(rest[0])) { console.error('usage: vault nudges [on|off]'); process.exit(1); }
  console.log((await import('./agents.mjs')).nudges(rest[0], { app: APP })); process.exit(0);
}
await keepUp();

if (['docs', 'items'].includes(cmd) && rest.length) process.exit(await docsCommand(rest, cmd));
if (cmd === 'categories' && rest.length) process.exit(await categoriesCommand(rest));
// vault frames add | remove <https://host> is the owner's; plain vault frames lists them for anyone.
if (cmd === 'frames' && rest.length) {
  const site = u => { try { const x = new URL(u); return x.protocol === 'https:' || process.env.VAULT_ALLOW_HTTP_LOCAL === '1'; } catch { return false; } };
  const [action, frame, flag, shop] = rest, ok = ['add', 'remove'].includes(action) && site(frame) && (rest.length === 2 ? action === 'remove' : rest.length === 4 && flag === '--on' && site(shop));
  if (!ok) { console.error('usage: vault frames                                              the payment companies\' form frames Vault knows\n       vault frames add https://pay.example --on https://shop.example   (yours) one more, for that one shop: Vault\'s window shows both\n       vault frames remove https://pay.example [--on https://shop.example]   (yours) take one of your own back'); process.exit(1); }
  process.exit(asOwner(['frames', action, frame, shop || '-']));
}
// vault share <site> <port|off> is the owner's; vault share and vault share tab=N are for agents.
if (cmd === 'share' && rest.length && !rest[0].startsWith('tab=')) {
  if (rest.length !== 2) { console.error('usage: vault share https://site.example <debugging port>   (or: off)'); process.exit(1); }
  process.exit(asOwner(['share', ...rest]));
}

// vault browser chrome: one approval, then Vault puts its add-on into the owner's Chrome and connects it by itself, if
// macOS lets this terminal app press buttons (Accessibility). If not, or if a step isn't as expected, the owner gets the
// steps. An agent may run it when the owner asked for it, and says so with --owner-asked: the prompt still decides.
async function connectChrome(asked) {
  const line = async () => (await ask('browser'))?.browsers?.find(b => b.in === 'chrome'), isOpen = async () => !!(await line())?.open;
  const soon = async tries => { for (let i = 0; i < tries; i++) { if (await isOpen()) return true; await new Promise(y => setTimeout(y, 500)); } return false; };
  if (await isOpen()) { console.log('Your Chrome is already connected to Vault.'); return 0; }
  const helper = join(APP, 'cli/chrome-setup'), can = !!APP && existsSync(helper) && spawnSync(helper, ['check'], { env: {} }).status === 0;
  const allow = 'System Settings > Privacy & Security > Accessibility';
  if (!inTerminal()) {
    if (!asked) { console.error('vault: connecting Chrome is for the owner to ask for. If they did, tell them their Mac will ask for their Touch ID or password once, then run: vault browser chrome --owner-asked\nNothing was asked and nothing changed.'); return 1; }
    const own = 'they run vault browser chrome in their own Terminal', no = why => { console.error(`vault: ${why} Nothing was asked and nothing changed.`); return 1; };
    if (!can) return no(`macOS does not let this app control Chrome yet. The owner can either\n  - switch this app on in ${allow}, then you run this again. It lets any program in this app see and control their other apps, so tell them to switch it off afterwards. Or\n  - ${own}, and follow the steps it shows.\n`);
    if (!touchIdForSudo()) return no(`this Mac asks for the owner's password for this, which only works in a terminal. Tell the owner: ${own}. It asks once, then does the rest.`);
  }
  // Connected before, and Chrome is only closed: opening it is enough, with nothing to approve.
  if (await line() && APP && existsSync(helper)) { spawnSync(helper, ['start'], { env: {} }); if (await soon(16)) { console.log('Your Chrome is connected to Vault again.'); return 0; } }
  const r = asOwner(['browser', 'chrome'], { asked, quiet: true, notice: asked ? 'Vault: an agent is asking to connect your Chrome to Vault. Your fingerprint is next.' : undefined });
  const code = r.out?.match(/\b[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}\b/)?.[0];
  if (r.status || !code) { if (r.out) process.stdout.write(r.out); return r.status || 1; }
  if (!can) { process.stdout.write(r.out); console.log(`\nOr have Vault do these steps: switch your terminal app on in ${allow}, then run this again. It lets any program in that app see and control your other apps: switch it off afterwards.`); return 0; }
  console.log('Adding Vault to your Chrome. Leave the mouse and keyboard alone for about ten seconds.');
  const h = spawnSync(helper, ['add'], { env: {}, input: code + '\n', encoding: 'utf8', timeout: 90000 });
  if (await soon(20)) {
    console.log(['Your Chrome is connected to Vault. The add-on updates with Vault: nothing more to do, as long as developer mode stays on at chrome://extensions.',
      `If you switched your terminal app on under Accessibility just for this, switch it off again now: ${allow}.`, '', r.out.trim().split('\n').pop()].join('\n')); return 0;
  }
  const why = `Vault could not finish that by itself${h.stderr?.trim() ? ': ' + h.stderr.trim().split('\n').pop() : ''}.`;
  // Whoever has the code can take the add-on's place, so an agent never gets to see it.
  if (!inTerminal()) { console.error(`${why} Nothing is connected. The owner can finish it by hand: they run vault browser chrome in their own Terminal, and follow the steps it shows.`); return 1; }
  console.log(why + ' By hand:\n'); process.stdout.write(r.out); return 1;
}
// Is Touch ID switched on for sudo here? macOS ships it off, and then sudo can only ask in a terminal.
function touchIdForSudo() { return ['/etc/pam.d/sudo_local', '/etc/pam.d/sudo'].some(f => { try { return /^\s*auth\s+\S+\s+\S*pam_tid/m.test(readFileSync(f, 'utf8')); } catch { return false; } }); }
// One question to the gateway (a command's name, or the whole request); null if it doesn't answer.
function ask(req) {
  return new Promise(done => { const c = net.createConnection(SOCK, () => c.write(JSON.stringify(typeof req === 'string' ? { cmd: req, caller: 'setup' } : req) + '\n')); let o = ''; c.on('data', d => o += d); c.on('end', () => { try { done(JSON.parse(o)); } catch { done(null); } }); c.on('error', () => done(null)); });
}

// vault browser <port|chrome> [off] is the owner's; plain vault browser lists what is allowed.
if (cmd === 'browser' && rest[0] === 'chrome' && (rest.length === 1 || (rest.length === 2 && rest[1] === '--owner-asked'))) process.exit(await connectChrome(rest.length === 2));
if (cmd === 'browser' && rest.length) {
  if (!/^(\d+|chrome)$/.test(rest[0]) || !(rest.length === 1 || (rest.length === 2 && rest[1] === 'off'))) { console.error('usage: vault browser <debugging port, or chrome> [off]'); process.exit(1); }
  process.exit(asOwner(['browser', ...rest]));
}

// vault how where no person is (an agent's shell): a note of how the agent just got in, kept as an agent's note, with no
// Touch ID. In your own Terminal it is your own word, which an agent's note never replaces.
const noting = cmd === 'how' && rest[0] !== '--from' && !inTerminal();
if (OWNER.includes(cmd) && !noting) {
  // vault import cards | addresses: the cards and addresses Chrome saved, each shown to you and named by you. Yours, in your Terminal.
  if (cmd === 'import' && ['cards', 'addresses'].includes(rest[0])) {
    if (rest.length !== 1) { console.error('usage: vault import cards   (or: vault import addresses)'); process.exit(1); }
    process.exit(asOwner(['import', rest[0]]));
  }
  if (cmd === 'import') {
    const { importFlow } = await import('./setup.mjs');
    process.exit(await importFlow({ list: rest.includes('--list'), all: rest.includes('--all'), app: APP, run: asOwner }));
  }
  if (cmd === 'add' && (!rest.length || (rest[1] === '--same-as' && rest.length !== 3))) { console.error('usage: vault add https://site.example [you@example.com] [label]\n       vault add https://new.site.example --same-as https://old.site.example'); process.exit(1); }
  if (cmd === 'how') process.exit(await howCommand(rest));
  // vault add <new> --same-as <saved> is the one command that makes a saved password work on a second address, and an
  // agent may have handed the owner the line. So both addresses are shown and the owner types yes, before the Mac asks.
  if (cmd === 'add' && rest[1] === '--same-as') {
    if (!mayAsk(['add'])) process.exit(1);
    const address = t => clean(t, /[^\x21-\x7e]/g).slice(0, 200), tty = openSync('/dev/tty', 'r+'), said = Buffer.alloc(64);
    writeSync(tty, `Vault will then type the password saved for\n    ${address(rest[2])}\non this address too:\n    ${address(rest[0])}\nDo that only if both addresses belong to the same company. Type yes to go on: `);
    const ok = said.toString('utf8', 0, readSync(tty, said, 0, 64)).trim().toLowerCase() === 'yes'; closeSync(tty);
    if (!ok) { console.error('vault: stopped. Nothing was copied and nothing was asked.'); process.exit(1); }
  }
  if (cmd === '2fa' && !(rest.length === 2 || (rest.length === 3 && rest[2] === 'off'))) { console.error('usage: vault 2fa https://site.example you@example.com [off]'); process.exit(1); }
  if (cmd === 'remove' && rest.length !== 2) { console.error('usage: vault remove https://site.example you@example.com'); process.exit(1); }
  if (cmd === 'updates' && !['on', 'off'].includes(rest[0])) { console.error('usage: vault updates on|off'); process.exit(1); }
  if (cmd === 'codes') process.exit(codesCommand(rest));
  // vault update and vault repair show what the updater is doing as it does it (cli/update.mjs).
  if ((cmd === 'update' || cmd === 'repair') && !rest.length) {
    if (!mayAsk([cmd])) process.exit(1);
    process.exit(await (await import('./update.mjs')).run({ app: APP, cmd, version: VERSION, sudo: SUDO }));
  }
  const agents = cmd === 'uninstall' && !asRoot ? await import('./agents.mjs').catch(() => null) : null;   // loaded now: the program's folder is gone afterwards. Not as root: these are the owner's files
  const code = asOwner([cmd, ...rest]);
  if (cmd === 'uninstall' && code === 0) {
    try { agents.sync({ app: APP, nudges: false }); } catch {}   // its note and check leave Claude Code and Codex
    for (const base of ['.claude/skills', '.codex/skills']) {
      const dir = join(homedir(), base, 'vault'); if (existsSync(join(dir, '.from-vault'))) rmSync(dir, { recursive: true, force: true });
    }
    // What Vault kept for itself there. The owner's own notes.md stays, and so the folder, unless it is empty.
    const conf = join(homedir(), '.config/vault');
    for (const f of ['seen-version', 'nudges-off', 'chats']) rmSync(join(conf, f), { recursive: true, force: true });
    try { rmdirSync(conf); } catch {}
  }
  process.exit(code);
}

// vault how: how you sign in to a site that has no password of yours to save. The list is read here, as you, and shown
// before your Mac asks: an agent may have written the file, and what it says is what your agents will be told.
async function howCommand(rest) {
  const { WAYS } = await import('../gateway/store.mjs'), line = t => clean(t, /[^\x20-\x7e]/g);
  const bad = m => { console.error((m ? 'vault: ' + m + '\n' : '') + `usage: vault how                                      what you told Vault\n       vault how https://site.example <way> [account]    the ways: ${WAYS.join(', ')}\n       vault how https://site.example off                forget one\n       vault how --from <file>                           a list: one "site way [account]" a line`); return 1; };
  if (!rest.length) return asOwner(['how']);
  let entries = [rest];
  if (rest[0] === '--from') {
    if (rest.length !== 2) return bad('');
    let text; try { text = readFileSync(resolve(rest[1]), 'utf8'); } catch { return bad(`no file at ${resolve(rest[1])}`); }
    entries = text.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#')).map(l => l.split(/\s+/));
    if (!entries.length || entries.length > 200) return bad('the file needs 1 to 200 lines like: https://site.example google you@example.com');
  }
  // What the vault would refuse is refused here, before the Mac asks: a site that is not https, a way it has no word for,
  // an account that is not a username or an email address, and a site that is in the list twice (two pages of one site
  // are one site: the vault takes one line a site, and refuses the whole list otherwise).
  const sites = new Set();
  for (const e of entries) {
    let ok = false, site = ''; try { const u = new URL(e[0]); site = u.origin; ok = (u.protocol === 'https:' || process.env.VAULT_ALLOW_HTTP_LOCAL === '1') && !u.username && !u.password; } catch {}
    if (!ok || e.length < 2 || e.length > 3 || ![...WAYS, 'off'].includes(e[1]) || (e[2] !== undefined && e[2] !== '-' && !/^[\w.@+-]{1,80}$/.test(e[2]))) return bad(`not a line Vault can save: ${line(e.join(' ')).slice(0, 120)}`);
    if (sites.has(site)) return bad(`${line(site).slice(0, 120)} is in the list twice: say one thing about a site`);
    sites.add(site);
  }
  if (!mayAsk(['how'])) return 1;   // nothing is shown where nothing can be asked
  if (rest[0] === '--from') console.log(`Saving how you sign in to ${entries.length} site${entries.length === 1 ? '' : 's'}:\n` + entries.map(e => '  ' + line(e.join('  '))).join('\n'));
  return asOwner(['how', ...entries.flatMap(([site, way, account]) => [site, way, account || '-'])]);
}

// vault codes: Tailscale names and addresses are looked up here, as you, before sudo (root has no say in them).
function tailscale(args) {
  // Never from a folder your account can write to (an agent could put a fake there); pairing would fail safely anyway.
  for (const bin of ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/usr/local/bin/tailscale']) {
    if (!existsSync(bin)) continue;
    const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 15000 });
    return r.status === 0 ? r.stdout.trim().split('\n')[0].trim() : '';
  }
  return null;
}
function codesCommand(rest) {
  const [action, ...more] = rest;
  const name = (spawnSync('/usr/sbin/scutil', ['--get', 'ComputerName'], { encoding: 'utf8' }).stdout || '').trim() || 'Mac';
  const noTailscale = 'Tailscale is not running on this Mac. Install it from https://tailscale.com and sign in (both Macs on the same Tailscale account), then run this again.';
  if (!action) return asOwner(['codes']);
  if (action === 'stop' && !more.length) return asOwner(['codes', 'stop']);
  if (action === 'serve' && !more.length) {
    const ip = tailscale(['ip', '-4']);
    if (!ip) { console.error('vault: ' + noTailscale); return 1; }
    return asOwner(['codes', 'serve', ip, name]);
  }
  if (action === 'from' && more.length === 1) {
    const [mac] = more;
    let ip = /^\d+\.\d+\.\d+\.\d+$/.test(mac) ? mac : tailscale(['ip', '-4', mac]);
    if (ip === null) { console.error('vault: ' + noTailscale); return 1; }
    if (!ip) { console.error(`vault: Tailscale does not know a Mac called "${mac}". Run tailscale status to see their names.`); return 1; }
    return asOwner(['codes', 'from', ip, name, mac]);   // the pairing code is typed at the prompt, never on a command line
  }
  console.error('usage: vault codes            show codes between your Macs\n       vault codes serve      on the Mac that keeps the keys\n       vault codes from <Mac>   on the Mac your agents use (it asks for the pairing code)\n       vault codes stop');
  return 1;
}

// vault docs add (a new document): anyone, agents too, no Touch ID: it puts things in and can't read or change them.
// vault docs add --replace | --number, open, remove: yours, through sudo, from your own Terminal.
// Plain `vault docs` (names only) is for anyone.
async function docsCommand([action, ...args], word = 'docs') {
  const owner = (a, o = {}) => asOwner(a, { ...o, word });   // what it refuses, it refuses under the word that was typed
  const usage = word === 'items' ? 'usage: vault items                        everything you saved that is not a login, by name\n'
    + '       vault items add "Main card" --category Card [--for <company>] [--until YYYY-MM-DD] [files...] [--replace]\n'
    + '       vault items set "Main card" [field] [--for <company>]   (no field: every field with nothing saved yet)\n'
    + '       printf \'%s\' \'<value>\' | vault items set "Main card" "name on card" --stdin   (an agent, where none is saved and the item is allowed nowhere yet)\n'
    + '       printf \'<field>\\t<value>\\n...\' | vault items add "Acme account" --category "Bank account" --for Acme --owner-asked [--on https://site] [--from "<where>"]   (an agent: a whole new item for the owner to look at and save in Vault\'s window; it answers needs_owner with a start line)\n'
    + '       vault items confirm <word>   (an agent: the start line of that answer; it brings up the owner\'s fingerprint and the window)\n'
    + '       vault items open "Main card" [--for <company>]\n'
    + '       vault items allow https://site.example "Main card" ["Home address" ...] [--for <company>]   (or: off)\n'
    + '       vault items remove "Main card" [--for <company>]\n'
    + '       vault categories                   the categories and their fields; vault categories add makes a new one'
    : 'usage: vault docs                         your documents, by name\n'
    + '       vault docs add "PAN card" <file> [more files] [--for <company>] [--until YYYY-MM-DD] [--number] [--replace]\n'
    + '       vault docs open "PAN card" [--for <company>]\n'
    + '       vault docs number ["PAN card"] [--for <company>]   (no name: every document that has no number yet)\n'
    + '       printf \'%s\' \'<number>\' | vault docs number "PAN card" --stdin   (an agent, for a document that has none and is allowed on no site yet)\n'
    + '       vault docs allow https://site.example "PAN card" ["Passport" ...] [--for <company>]   (or: off)\n'
    + '       vault docs remove "PAN card" [--for <company>]';
  const bad = m => { console.error((m ? 'vault: ' + m + '\n' : '') + usage); return 1; };
  if (!['add', 'open', 'remove', 'allow', 'number', 'set', ...(word === 'items' ? ['confirm'] : [])].includes(action)) return bad(action ? `no "${word} ${action}"` : '');
  const pos = []; const flags = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--for' || a === '--until' || (['--category', '--on', '--from'].includes(a) && action === 'add')) { if (args[i + 1] === undefined) return bad(`${a} needs a value`); flags[a.slice(2)] = args[++i]; }
    else if (a === '--number' && action === 'add') flags.number = true;
    else if (a === '--replace' && action === 'add') flags.replace = true;
    else if (a === '--stdin' && ['number', 'set'].includes(action)) flags.stdin = true;
    else if (a === '--owner-asked' && ['allow', 'add'].includes(action)) flags.asked = true;
    else if (a.startsWith('--')) return bad(`no option ${a}`);
    else pos.push(a);
  }
  let whose = flags.for === undefined ? (action === 'add' ? 'me' : '-') : flags.for.trim();
  if (flags.for !== undefined && ['-', 'owner'].includes(whose.toLowerCase())) return bad('--for takes a company or person name, or me for yours');
  if (['me', 'mine', 'my', 'you', 'yours', 'self'].includes(whose.toLowerCase())) whose = 'me';
  if (!whose || whose.length > 40) return bad('--for takes a name of up to 40 characters');
  if (action === 'allow') {
    // The site first, then the documents agents may use there (the scan, and the number typed), or off. Yours: it asks for Touch ID.
    const [site, ...names] = pos;
    let ok = false; try { const u = new URL(site); ok = u.protocol === 'https:' || process.env.VAULT_ALLOW_HTTP_LOCAL === '1'; } catch {}
    if (!ok) return bad('give the site as https://host, then the documents');
    if (flags.until !== undefined) return bad('allow takes no --until');
    if (!names.length) return bad('name the documents agents may use there, like "PAN card", or off to stop');
    // An agent may start this when the owner's own request calls for that document on that site (--owner-asked), as with
    // vault browser chrome: it tells them first what the fingerprint is for. The prompt is still what decides.
    const q = s => /^[\w .,()+-]+$/.test(s) ? `"${s}"` : `'${s.replace(/'/g, `'\\''`)}'`;   // a line someone may paste: odd names are quoted whole
    const byHand = `The owner can run it in their own Terminal: vault ${word} allow ${/^[\w.:\/-]+$/.test(site) ? site : q(site)} ${names.map(q).join(' ')}${flags.for === undefined ? '' : ' --for ' + q(flags.for)}`;
    const blind = flags.asked && !inTerminal(); let notice;   // notice: Vault's own words for the owner before their fingerprint, when an agent started this
    if (blind && !touchIdForSudo()) { console.error(`vault: this Mac asks for the owner's password for this, which only works in a terminal. Nothing was asked and nothing changed. ${byHand}`); return 1; }
    // The first run of this line by an agent only answers: what to say to the owner before anything is on their screen.
    // The same line run again within ten minutes goes on to the fingerprint and Vault's window (gateway: docs "asking").
    if (flags.asked && names.join() !== 'off') {
      const t = await ask({ cmd: 'docs', action: 'asking', caller: process.env.VAULT_CALLER || `pid ${process.ppid}`, site, names: names.join('\n'), whose: flags.for });   // one name a line: a request holds plain words only
      if (t && t.told === false) { console.log(JSON.stringify({ result: 'tell_first', say_first: t.say_first, why: 'Nothing was asked of the owner yet, and nothing is on their screen. Write the say_first line to them now, as it is, as a message of your own. Then run this same line once more, within ten minutes: that run brings up their fingerprint prompt and Vault\'s window' })); return 0; }
      // Only a plain "told" from the vault, on the second run, goes on to the fingerprint. No answer, an error, or the
      // answer of a vault from before this rule (it lists the documents instead) ends here, with nothing on their screen.
      if (!t || t.told !== true) { console.error('vault: ' + (t?.error ? clean(t.error) : `the vault did not answer whether the owner was told first (it is not running, or it is an older one that is still updating), so nothing was asked of them and nothing is on their screen. Try again in a minute${APP ? ', or: vault repair' : ''}. ${byHand}`)); return 1; }
      notice = t.notice;
    }
    const code = owner(['docs', 'allow', ...(flags.asked ? ['--owner-asked'] : []), site, whose, ...names], { asked: flags.asked, notice });
    // After the fingerprint, Vault itself shows the owner the document and the site, and waits for their Allow (vault-root.sh).
    // 3: the owner pressed Don't allow. 2: the vault itself refused, and said why (a name it does not have). Anything
    // else: the fingerprint or the window did not come. The words for an agent are said only when an agent started it:
    // the owner who typed the allow and pressed Don't allow has been told that in one line already.
    if (code === 3 && flags.asked) console.error('vault: the owner said no to this. Don\'t start it again unless they tell you to.');
    else if (code && code !== 2 && blind) console.error(`vault: nothing was allowed: the owner's fingerprint, or their Allow in Vault's window, did not come or could not be asked for. ${byHand}`);
    return code;
  }
  // The number of a document that is already there, or of each one that has none yet. Yours: it asks for Touch ID, then
  // for the number, twice, at a prompt that shows nothing.
  if (action === 'number') {
    if (pos.length > 1 || flags.until !== undefined) return bad('number takes one name, or none for every document that has no number yet');
    if (pos.length && (!pos[0].trim() || pos[0].length > 60 || pos[0] === '-')) return bad('give the document\'s name, like "PAN card"');
    if (!flags.stdin) return owner(['docs', 'number', whose, ...pos]);
    // From an agent the owner gave the number to: it comes in on standard input (never as an argument, which other
    // programs can read), goes straight to the vault, and is taken only for a document that has no number yet.
    if (!pos.length) return bad('--stdin needs the document\'s name');
    let number = ''; for await (const chunk of process.stdin) number += chunk;
    const r = await ask({ cmd: 'docs', action: 'number', caller: process.env.VAULT_CALLER || `pid ${process.ppid}`, name: pos[0], whose, number: number.trim() }) || { error: 'vault gateway not running' + (APP ? '. Try: vault repair' : '') };
    if (r.error) { console.error('vault: ' + clean(r.error)); return 1; }
    console.log(`Saved the number on ${clean(r.name)}, sealed in the vault. From here on only the owner can change it.`);
    return 0;
  }
  // One field of an item that is already there (a card's expiry, a line of an address), or each one that has nothing
  // saved yet. Yours: it asks for Touch ID, then for the value (a hidden field twice, at a prompt that shows nothing).
  if (action === 'set') {
    if (!pos.length || pos.length > 2 || flags.until !== undefined) return bad('set takes the item\'s name and one of its fields, or only the name for every field with nothing saved yet');
    if (!pos[0].trim() || pos[0].length > 60 || pos[0] === '-' || (pos[1] !== undefined && (!pos[1].trim() || pos[1].length > 30))) return bad('give the item\'s name, like "Main card", and a field of up to 30 characters');
    if (!flags.stdin) return owner(['docs', 'set', whose, ...pos]);
    // From an agent the owner gave the value to: on standard input, straight to the vault, and only where none is saved.
    if (pos.length !== 2) return bad('--stdin needs the item\'s name and the field');
    let value = ''; for await (const chunk of process.stdin) value += chunk;
    const r = await ask({ cmd: 'docs', action: 'set', caller: process.env.VAULT_CALLER || `pid ${process.ppid}`, name: pos[0], whose, field: pos[1], value: value.trim() }) || { error: 'vault gateway not running' + (APP ? '. Try: vault repair' : '') };
    if (r.error) { console.error('vault: ' + clean(r.error)); return 1; }
    console.log(`Saved the ${clean(r.field)} of ${clean(r.name)}, sealed in the vault. From here on only the owner can change it.`);
    return 0;
  }
  // vault items confirm <word>: the start line of a proposal (the answer to vault items add ... --owner-asked gave it).
  // It brings up the owner's fingerprint and then Vault's window. The word is asked for first, so a wrong or old one
  // costs the owner no prompt.
  if (action === 'confirm') {
    if (pos.length !== 1 || !/^[a-z2-9]{8}$/.test(pos[0]) || Object.keys(flags).length) return bad('vault items confirm <the word from the start line>');
    if (!inTerminal() && !touchIdForSudo()) { console.error('vault: this Mac asks for the owner\'s password for this, which only works in a terminal. Nothing was asked and nothing was saved. The owner can save it in their own Terminal: vault items add "<name>" --category "<category>"'); return 1; }
    const c = await ask({ cmd: 'docs', action: 'confirming', caller: process.env.VAULT_CALLER || `pid ${process.ppid}`, name: pos[0] });
    if (!c || c.waits !== true) { console.error('vault: ' + (c?.error ? clean(c.error) : 'the vault did not answer, so nothing was asked of the owner' + (APP ? '. Try: vault repair' : ''))); return 1; }
    const code = owner(['docs', 'propose', pos[0]], { asked: true, notice: c.notice });
    if (code === 3) console.error('vault: the owner said no to this. Nothing was saved. Don\'t propose it again unless they tell you to.');
    else if (code && code !== 2) console.error('vault: nothing was saved: the owner\'s fingerprint, or their Save in Vault\'s window, did not come or could not be asked for. Tell them, and propose it again when they are at their Mac.');
    return code;
  }
  const [name, ...files] = pos;
  if (!name || !name.trim() || name.length > 60 || name === '-') return bad('give the document a name of up to 60 characters, like "PAN card"');
  if (action !== 'add') return files.length ? bad('open and remove take only the name') : owner(['docs', action, name, whose]);
  const category = flags.category?.trim();
  if (flags.category !== undefined && (!category || category.length > 30 || category === '-')) return bad('--category takes a category\'s name (vault categories lists them)');
  if (!files.length && category === undefined) return bad(word === 'items' ? 'say what it is with --category, like --category Card (vault categories lists them); a document needs its scan: a PDF or a picture' : 'give at least one file: a PDF or a picture');
  if ((flags.on !== undefined || flags.from !== undefined) && !flags.asked) return bad('--on and --from go with --owner-asked (an item you propose to the owner with its values)');
  // vault items add "<name>" --category <c> [--for <whose>] --owner-asked [--on <site>] [--from "<where>"], the fields on
  // standard input as lines of field, a tab, value: an agent proposes a whole new item, values and all (somebody else's
  // bank account that came in a message). Never as arguments, never from a file here, never in the log. It saves
  // nothing and asks the owner nothing: the answer is needs_owner, with the line to say to them and a start line
  // (vault items confirm <word>), as an allow's not_allowed has. The start line is what brings up their fingerprint
  // and Vault's own window, which shows every value in full. Nothing is saved unless they press Save there.
  if (flags.asked) {
    if (category === undefined || files.length || flags.number || flags.replace || flags.until !== undefined) return bad('with --owner-asked: vault items add "<name>" --category <category> [--for <whose>] [--on https://site] [--from "<where you took them from>"], the fields on standard input, one a line: field, a tab, value');
    if (process.stdin.isTTY) return bad('the fields come on standard input, one a line: the field\'s name, a tab, its value');
    let given = ''; for await (const chunk of process.stdin) { given += chunk; if (given.length > 40000) return bad('that is too much for one item'); }
    const p = await ask({ cmd: 'docs', action: 'propose', caller: process.env.VAULT_CALLER || `pid ${process.ppid}`, name, kind: category, whose: whose === 'me' ? undefined : whose, site: flags.on, from: flags.from, fields: given.replace(/\r/g, '') });
    if (!p) { console.error('vault gateway not running' + (APP ? '. Try: vault repair' : '')); return 1; }
    if (p.error) { console.error('vault: ' + clean(p.error)); return 1; }
    console.log(JSON.stringify({ result: 'needs_owner', say_first: p.say_first, start: p.start, why: p.why })); return 0;
  }
  const until = flags.until ?? '-';
  if (until !== '-' && !(/^\d{4}-\d{2}-\d{2}$/.test(until) && !isNaN(Date.parse(until)) && new Date(until).toISOString().slice(0, 10) === until)) return bad('give the date as YYYY-MM-DD');
  const paths = files.map(f => resolve(f));
  for (const p of paths) if (!existsSync(p)) return bad(`no file at ${p}`);
  // With a category, at your own Terminal: the item is made (or replaced), and each of its fields is asked for at once.
  if (category !== undefined && (flags.number || flags.replace || (APP && inTerminal()))) return owner(['docs', 'new', name, whose, until, category, flags.replace ? 'replace' : 'new', ...paths]);
  if (flags.number || flags.replace) return owner(['docs', 'add', name, whose, until, flags.number ? '1' : '0', ...paths]);
  // A new document goes straight to the vault, no Touch ID. So does any other new item, with nothing in its fields yet.
  const { readDocFiles } = await import('./docs-read.mjs');
  let docFiles = []; try { if (paths.length) docFiles = readDocFiles(paths); } catch (e) { console.error('vault: ' + e.message); return 1; }
  const r = await new Promise(done => {
    const c = net.createConnection(SOCK, () => {
      c.write(JSON.stringify({ cmd: 'docs', action: 'add', caller: process.env.VAULT_CALLER || `pid ${process.ppid}`, name, whose, until: until === '-' ? '' : until, kind: category }) + '\n');
      c.write(JSON.stringify({ files: docFiles }) + '\n');
    });
    const chunks = []; c.on('data', d => chunks.push(d));
    c.on('end', () => { try { done(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { done({ error: 'no answer from the vault' }); } });
    c.on('error', e => done({ error: 'vault gateway not running: ' + e.message + (APP ? '. Try: vault repair' : '') }));
  });
  if (r.error) { console.error('vault: ' + clean(r.error)); return 1; }
  const forWhom = whose !== 'me' ? ' --for "' + clean(whose) + '"' : '';
  if (category === undefined) console.log(`Saved ${clean(name)}${whose !== 'me' ? ' for ' + clean(whose) : ''}: ${r.files} file${r.files === 1 ? '' : 's'}, sealed in the vault. Open it with: vault docs open "${clean(name)}"${forWhom}`);
  else console.log(`Saved ${clean(name)}${whose !== 'me' ? ' for ' + clean(whose) : ''} (${clean(r.category)})${r.files ? `, with ${r.files} file${r.files === 1 ? '' : 's'}` : ''}. Nothing is saved in its fields yet (${(r.fields || []).map(f => clean(f)).join(', ')}).\n`
    + (r.window_only ? `The owner types them in their own Terminal: vault items set "${clean(name)}"${forWhom}\nAn agent saves nothing into a ${clean(r.category)} this way, the owner's own included: what you have for it goes in as a whole new item through Vault's window, where the owner sees every value (vault help has the line: vault items add "<a new name>" --category "${clean(r.category)}" --owner-asked, the fields on standard input).` : '')
    + (r.window_only ? '' : `The owner types them in their own Terminal: vault items set "${clean(name)}"${forWhom}\nA value the owner gave you in this chat goes in with: printf '%s' '<the value>' | vault items set "${clean(name)}" "<field>"${forWhom} --stdin\nDetails that came from somebody else (a message, a mail, a file) are never saved that way: remove nothing, and propose them under a new name for the owner to look at, with vault items add "<name>" --category "${clean(r.category)}" --owner-asked (vault help has the line).`));
  return 0;
}

// vault categories add | remove. Adding a category, or fields to one, is for anyone (it holds no value): no Touch ID.
// Saying that one can pay (--pays), and removing one, are yours.
async function categoriesCommand([action, ...args]) {
  const usage = 'usage: vault categories                    the categories and their fields\n'
    + '       vault categories add "Loyalty card" "number:number:hidden" "member since:date" "tier" [--pays | --cannot-pay]\n'
    + '                                           a field is a name, then if needed :number, :date or :month, and :hidden.\n'
    + '                                           On a category that is there, it adds the new fields. --pays and\n'
    + '                                           --cannot-pay are yours (one an agent added counts as able to pay until you say)\n'
    + '       vault categories remove "Loyalty card"   (yours; only while nothing is saved in it)';
  const bad = m => { console.error((m ? 'vault: ' + m + '\n' : '') + usage); return 1; };
  if (!['add', 'remove'].includes(action)) return bad(action ? `no "categories ${action}"` : '');
  const pays = args.includes('--pays'), cannot = args.includes('--cannot-pay'), pos = args.filter(a => a !== '--pays' && a !== '--cannot-pay'), odd = pos.find(a => a.startsWith('--')); if (odd) return bad(`no option ${odd}`);
  if (pays && cannot) return bad('--pays or --cannot-pay, not both');
  const [name, ...specs] = pos;
  if (!name || !name.trim() || name.length > 30) return bad('give the category a name of up to 30 characters, like "Loyalty card"');
  if (action === 'remove') return specs.length || pays || cannot ? bad('remove takes only the name') : asOwner(['categories', 'remove', name]);
  // In the owner's own Terminal it is the owner's category (their fingerprint says so). Anywhere else it is added at
  // the agents' door, with no fingerprint, and marked as added by an agent.
  if (pays || cannot || (APP && inTerminal())) return asOwner(['categories', 'add', pays ? 'pays' : cannot ? 'cannot' : '-', name, ...specs]);
  const r = await ask({ cmd: 'categories', action: 'add', caller: process.env.VAULT_CALLER || `pid ${process.ppid}`, name, fields: specs.join('\n') }) || { error: 'vault gateway not running' + (APP ? '. Try: vault repair' : '') };
  if (r.error) { console.error('vault: ' + clean(r.error)); return 1; }
  console.log(categoryAdded(r));
  return 0;
}
function categoryAdded(r) {
  const all = r.fields.map(f => clean(f)).join(', ');
  return (r.created ? `Added the category ${clean(r.category)}: ${all}.` : r.added.length ? `Added to ${clean(r.category)}: ${r.added.map(f => clean(f)).join(', ')}. Its fields now: ${all}.` : `${clean(r.category)} has ${r.fields.length ? 'those fields' : 'no fields'} already (${all}): nothing was added.`)
    + `\nSave something in it with: vault items add "<a name for it>" --category "${clean(r.category)}"`;
}

if (!AGENT.includes(cmd)) { console.error(`vault: no command "${cmd}". vault help lists them.`); process.exit(1); }
const req = { cmd: cmd === 'items' ? 'docs' : cmd, caller: process.env.VAULT_CALLER || `pid ${process.ppid}` };   // vault items and vault docs are one list
if (cmd === 'items') req.as = 'items';
for (const a of rest) { const i = a.indexOf('='); if (i > 0) req[a.slice(0, i)] = a.slice(i + 1); }
if (noting) [req.site, req.way, req.account] = rest;
const c = net.createConnection(SOCK, () => c.write(JSON.stringify(req) + '\n'));
let out = ''; c.on('data', d => out += d); c.on('end', async () => { process.stdout.write(cmd === 'missing' ? await missingText(out) : ['docs', 'items'].includes(cmd) && process.stdout.isTTY ? docsText(out) : cmd === 'categories' && process.stdout.isTTY ? categoriesText(out) : cmd === 'frames' && process.stdout.isTTY ? framesText(out) : out); });
c.on('error', e => { console.error('vault gateway not running: ' + e.message + (APP ? '. Try: vault repair' : '')); process.exit(2); });

// vault docs and vault items, for a person at a terminal (agents get the JSON). A document reads as it always did; any
// other item says its category, which fields have something saved, and which have not.
function docsText(out) {
  let r; try { r = JSON.parse(out); } catch { return out; }
  if (r.error) return 'vault: ' + clean(r.error) + '\n';
  const list = r.items || r.documents, word = r.items ? 'items' : 'docs';
  if (!list.length) return r.items ? 'Nothing saved yet. Save a card with: vault items add "My card" --category Card   (vault categories lists the categories)\n' : 'No documents yet. Add one with: vault docs add "PAN card" scan.pdf\n';
  const names = l => l.map(f => clean(f)).join(', ');
  const lines = list.sort((a, b) => (a.whose === 'owner' ? '' : a.whose).localeCompare(b.whose === 'owner' ? '' : b.whose) || a.name.localeCompare(b.name)).map(d => {
    const paper = d.category === 'Document', more = (d.fields_saved || []).filter(f => !(paper && f === 'number')), byAgent = (d.fields_saved_by_agent || []).filter(f => !(paper && f === 'number'));
    return `${clean(d.name)}${d.whose === 'owner' ? '' : '  [' + clean(d.whose) + ']'}  ${paper ? `${d.files} file${d.files === 1 ? '' : 's'}${d.number_saved ? d.number_saved_by ? ', number saved by an agent (check it: vault docs open)' : ', number saved' : ''}${more.length ? ', also saved: ' + names(more) : ''}${(d.fields_missing || []).filter(f => f !== 'number').length ? '; not yet: ' + names(d.fields_missing.filter(f => f !== 'number')) : ''}`
      : `(${clean(d.category)})${d.files ? `  ${d.files} file${d.files === 1 ? '' : 's'}` : ''}  ${more.length ? 'saved: ' + names(more) : 'nothing saved yet'}${d.fields_missing?.length ? '; not yet: ' + names(d.fields_missing) : ''}${d.category_missing ? '; its category is not in the list any more, so its fields can\'t be shown (vault categories)' : ''}`}`
      + `${byAgent.length ? `; saved by an agent (check: vault ${word} open): ${names(byAgent)}` : ''}${d.proposed_by_an_agent_confirmed_by_owner ? `; proposed by an agent, confirmed by you, ${clean(d.proposed_by_an_agent_confirmed_by_owner)}` : ''}${d.valid_until ? ', valid until ' + clean(d.valid_until) : ''}${d.use_on ? `\n    ${paper ? 'agents may upload it, or have its number typed, on' : 'Vault may type it into forms on'}: ` + d.use_on.map(clean).join(', ') : ''}`;
  });
  return lines.join('\n') + `\n\nOpen one with: vault ${word} open "<name>" (asks for your Touch ID or password).\n`;
}
// vault categories, for a person at a terminal.
function categoriesText(out) {
  let r; try { r = JSON.parse(out); } catch { return out; }
  if (r.error) return 'vault: ' + clean(r.error) + '\n';
  const lines = r.categories.map(c => `${clean(c.name)}${c.can_pay ? c.can_pay_until_owner_says ? '  (counts as able to pay until you say it cannot)' : '  (can pay)' : ''}${c.added_by ? '  (added by an agent)' : ''}  ${c.items} saved\n    ` + (c.fields.map(f => clean(f.name) + (f.type !== 'text' || f.hidden ? ` (${[f.type !== 'text' && f.type, f.hidden && 'hidden'].filter(Boolean).join(', ')})` : '')).join(', ') || 'no fields yet'));
  return lines.join('\n') + '\n\nA category of your own: vault categories add "Loyalty card" "number:number:hidden" "member since:date" "tier"\nSave something in one: vault items add "<a name for it>" --category "<category>"\n';
}

// vault frames, for a person at a terminal.
function framesText(out) {
  let r; try { r = JSON.parse(out); } catch { return out; }
  if (r.error) return 'vault: ' + clean(r.error) + '\n';
  return 'Payment companies\' form frames Vault types into, in your Chrome, on a shop you allowed an item on:\n' + r.frames.map(f => '  ' + clean(f.frame) + (f.added_by_owner ? `   (added by you, for ${clean(f.only_on)} only)` : '')).join('\n')
    + '\n\nCheckouts that every shop of a payment company shares (allowing an item on one allows them all):\n' + r.shared_checkouts.map(f => '  ' + clean(f)).join('\n') + '\n\nOne more, for one shop: vault frames add https://pay.example --on https://shop.example\n';
}

// vault missing, as a list (agents get the same words). One group is worked out here, as you: Chrome's own list of sites
// (addresses only, no password, no prompt) says which of these Chrome has a login for and Vault does not.
async function missingText(out) {
  let r; try { r = JSON.parse(out); } catch { return out; }
  if (r.error) return 'vault: ' + clean(r.error) + '\n';
  const plain = t => /^[\w.:\/-]+$/.test(t);
  let chrome = new Set(); try { chrome = new Set((await import('./sites.mjs')).sites().map(s => s.origin)); } catch {}   // no Chrome here: no such group
  // Bringing a password in from Chrome fixes only a site that takes a password in a box of its own page.
  const rows = r.sites.map(s => ({ ...s, fix: ['saved', 'account', 'said', 'noted', 'frame', 'other_way'].includes(s.fix) || !chrome.has(s.site) ? s.fix : 'chrome' }));
  if (!rows.length) return `No site your agents asked for in the last ${r.days} days is waiting on a login.\n`;
  const { CALLED: WORD } = await import('../gateway/fill.mjs');   // the vault's own words for each way in
  const day = iso => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }), host = o => { try { return new URL(o).host; } catch { return clean(o); } };
  // Each group: what would fix it. A line to paste under each site, or one note for the whole group.
  const GROUPS = [
    ['chrome', 'Chrome has it, Vault does not (bring them all in: vault import)'],
    ['account', 'A login is saved there, but not under the account your agent asked for', null, 'vault list shows what is saved. If your notes for agents name that account, change the notes; if it is an account of yours that is missing, save it with vault add.'],
    ['sister', 'Saved for another address that looks like the same site (run the line only if both belong to the same company)', s => `vault add ${s.site} --same-as ${s.saved_for[0]}`],
    ['password', 'Has a password box, nothing saved', s => `vault add ${s.site}`],
    ['other_way', 'No password there: signs in another way (nothing to save)', s => `vault how ${s.site} <google|github|apple|microsoft|email|phone|owner|none> [account]`],
    ['frame', 'The sign-in boxes sit in a frame, where Vault never types: yours to sign in', s => `vault how ${s.site} owner`],
    ['unknown', 'Nothing saved, and asked before Vault noted what a page offers', null, 'The next time an agent asks, each of these moves to a group above. With a password there: vault add <site>. Another way in: vault how <site> <way> [account].'],
    ['noted', 'An agent noted how it got in there, not confirmed by you', null, 'To confirm or correct a note, say it yourself: vault how <site> <way> [account]. To remove it: vault how <site> off.'],
    ['said', 'You told Vault how you sign in there (vault how)'],
    ['saved', 'A login is saved there now: nothing to do, unless the agent wanted an account that is still missing (vault list shows what is saved)'],
  ];
  const lines = [`Sites your agents asked for in the last ${r.days} days that Vault could not sign in to`];
  for (const [fix, title, cmd, note] of GROUPS) {
    const mine = rows.filter(s => s.fix === fix); if (!mine.length) continue;
    lines.push('', title);
    for (const s of mine) {
      const offers = (s.offers || []).map(k => WORD[k]).filter(Boolean).join(', ');
      lines.push(`  ${clean(s.site).padEnd(36)} asked ${s.asked} time${s.asked === 1 ? '' : 's'}, last ${day(s.last)}` + (s.saved_for && fix === 'sister' ? `   saved for ${s.saved_for.map(host).join(', ')}` : '')
        + (['said', 'noted'].includes(fix) ? `   ${clean(s.how)}${s.account ? ' ' + clean(s.account) : ''}` : fix === 'account' && s.account ? `   asked for account=${clean(s.account)}` : offers && fix !== 'saved' ? `   offers ${offers}` : ''));
      if (cmd && plain(s.site) && (s.saved_for || []).every(plain)) lines.push('      ' + cmd(s));
    }
    if (note) lines.push('      ' + note);
  }
  return lines.join('\n') + '\n';
}
