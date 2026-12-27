// How the owner's agents come to use Vault by themselves. A skill alone waits to be thought of, and an agent that meets
// a login page in the middle of another job mostly doesn't think of it: it asks the owner to sign in. So Vault also puts
//   1. a short note that is in front of every Claude Code and Codex chat (when a sign-in is in the way: Vault first), and
//   2. one small check in Claude Code, which speaks up when a tool's result looks like a sign-in wall.
// Everything here is the owner's own files, written as the owner, and only where Claude Code or Codex already lives.
// Nothing an owner wrote is replaced. `vault nudges off` takes all of it out again and keeps it out: their own words and
// settings stay, and a file Vault made itself is removed rather than left empty.
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const MARK = '<!-- From Vault (vault nudges off removes it). Edits here are replaced when Vault updates. -->';
const START = '<!-- vault:start (from Vault; vault nudges off removes this block) -->', END = '<!-- vault:end -->';

// The note. Written as a case: when it applies, what to do, and why, so an agent can tell if it fits the moment.
export const note = (cmd = '/usr/local/bin/vault') => `# Vault: sign-ins and the owner's documents on this Mac

Vault is installed on this Mac. It signs you in to websites with the owner's saved passwords and authenticator codes, and you never see them. Use it by yourself, before you ask the owner for anything.

When: a website, an expired session or a command-line tool wants a sign-in before you can go on (a login page, "please log in", "session expired", an "open this link to sign in" line), or you are about to ask the owner for a password, a code, or to sign in themselves. Also when a form wants one of the owner's documents uploaded (a passport, an ID or tax card, a company paper).

Do: load the \`vault\` skill and follow it. In short: \`vault open url=<the sign-in page>\`, then \`vault login tab=N\`, and carry on in that tab with \`vault see\`, \`click\` and \`type\`. For a job that has to stay in another browser: \`vault login in=<its debugging port, or chrome> url=<the sign-in page>\`. For a document: \`vault attach\`.

Why: the owner put their logins in Vault so that you don't stop and wait for them. Asking for a password in chat is what Vault is there to end.

Go to the owner only after Vault answered that it can't (\`no_login\`, \`needs_tap\`, a code sent by text, \`not_allowed\`): tell them the site and what Vault said. Don't skip the part that needs the sign-in, or go round it another way, before Vault has had its try.

If a shell says \`vault\` is not found, run it by its full path: \`${cmd}\`.
`;
export const NOTE = note();

const read = f => { try { return readFileSync(f, 'utf8'); } catch { return null; } };
const same = (a, b) => { try { return realpathSync(a) === realpathSync(b); } catch { return false; } };
// Written beside the file, then swapped in, through a link if the file is one (dotfiles are often linked). If it can't
// be done, nothing is left behind.
function write(file, text) {
  let real = file; try { real = realpathSync(file); } catch {}
  const tmp = real + '.vault-new';
  let mode = 0o644; try { mode = statSync(real).mode & 0o777; } catch {}
  try { writeFileSync(tmp, text, { mode }); renameSync(tmp, real); } catch (e) { rmSync(tmp, { force: true }); throw e; }
}
// Something other than a plain file sits where the file should be (a folder, say): left alone.
const odd = f => { try { return !statSync(f).isFile(); } catch { return false; } };
// Which files Vault itself made, so that taking its part out again can remove a file that would otherwise be left empty.
const madeFile = home => join(home, '.config/vault/made.json');
const made = home => { try { const m = JSON.parse(readFileSync(madeFile(home), 'utf8')); return m && typeof m === 'object' ? m : {}; } catch { return {}; } };
const setMade = (home, k, v) => { const m = made(home); if (!!m[k] === v) return; if (v) m[k] = true; else delete m[k]; mkdirSync(dirname(madeFile(home)), { recursive: true }); writeFileSync(madeFile(home), JSON.stringify(m)); };

// The check, as Claude Code's settings.json takes it. `cmd` is Vault's own command, in its root-owned folder.
// Only browser-like tools, web fetches and the shell are looked at: that is where sign-in walls turn up.
const TOOLS = 'Bash|WebFetch|mcp__.*(chrome|brows|playwright|puppeteer|devtools|computer|navigate|snapshot|page|fetch).*';
const ours = h => typeof h?.command === 'string' && /\/bin\/vault(-[a-z0-9]+)? hook (post|stop)\b/.test(h.command);
function hooksFor(cmd) {
  return {
    PostToolUse: { matcher: TOOLS, hooks: [{ type: 'command', command: `${cmd} hook post`, timeout: 5 }] },
    // A tool call that ends badly is a different event, and a tool that says "not logged in" usually ends badly.
    PostToolUseFailure: { matcher: TOOLS, hooks: [{ type: 'command', command: `${cmd} hook post`, timeout: 5 }] },
  };
}
// The owner's settings with Vault's check taken out (and put in again, if `cmd` is given), in the owner's own indent.
// null: it can't be read as JSON, or has a shape Vault doesn't know, and is left as it is.
export function withHooks(text, cmd) {
  let s; try { s = text === null || !text.trim() ? {} : JSON.parse(text); } catch { return null; }
  if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
  if (s.hooks !== undefined && (!s.hooks || typeof s.hooks !== 'object' || Array.isArray(s.hooks))) return null;
  const hooks = s.hooks || {};
  for (const ev of Object.keys(hooks)) {
    if (!Array.isArray(hooks[ev])) continue;
    hooks[ev] = hooks[ev].map(g => g && Array.isArray(g.hooks) ? { ...g, hooks: g.hooks.filter(h => !ours(h)) } : g).filter(g => !(g && Array.isArray(g.hooks) && !g.hooks.length));
    if (!hooks[ev].length) delete hooks[ev];
  }
  if (cmd) for (const [ev, g] of Object.entries(hooksFor(cmd))) { if (hooks[ev] !== undefined && !Array.isArray(hooks[ev])) return null; hooks[ev] = [...(hooks[ev] || []), g]; }
  if (Object.keys(hooks).length) s.hooks = hooks; else delete s.hooks;
  const indent = text ? (/^([ \t]+)"/m.exec(text) || [])[1] ?? 2 : 2;
  return JSON.stringify(s, null, indent) + (text === null || !text.trim() || text.endsWith('\n') ? '\n' : '');
}

// A block of Vault's own inside a file the owner writes (Codex reads one file, AGENTS.md).
export function withBlock(text, block) {
  const t = text ?? '', a = t.indexOf(START), b = t.indexOf(END);
  let rest = t;
  if (a >= 0 && b > a) {   // the block out, and the blank lines that set it apart with it
    const head = t.slice(0, a).replace(/\n+$/, ''), tail = t.slice(b + END.length).replace(/^\n+/, '');
    rest = head && tail ? head + '\n\n' + tail : head ? head + '\n' : tail;
  }
  if (!block) return rest;
  return (rest.trim() ? rest.replace(/\n*$/, '\n\n') : '') + START + '\n' + block.trim() + '\n' + END + '\n';
}

export const off = home => existsSync(join(home, '.config/vault/nudges-off'));

// Brings the owner's agents up to this version: the skill, the note and the check. Returns what it changed, in words.
// app: the installed program's folder ('' in tests); cmd: its command, as the check will call it.
export function sync({ home = homedir(), app = '', cmd = app ? join(app, 'bin/vault') : '', skill = read(join(app || join(HERE, '..'), 'skill/SKILL.md')), nudges = !off(home) } = {}) {
  const did = [], claude = join(home, '.claude'), codex = join(home, '.codex');
  // 1. The skill: only a copy Vault put there, never one the owner wrote.
  if (skill) for (const base of [claude, codex]) {
    const dir = join(base, 'skills/vault'); if (!existsSync(join(dir, '.from-vault'))) continue;
    if (read(join(dir, 'SKILL.md')) !== skill) { writeFileSync(join(dir, 'SKILL.md'), skill); did.push('skill'); }
  }
  // Each file by itself: one that can't be written must not stop the others.
  const each = (what, f) => { try { f(); } catch (e) { did.push(`${what} could not be written (${e.code || e.message})`); } };
  // 2. Claude Code: the note as a rules file of Vault's own, and the check in settings.json.
  if (existsSync(claude)) {
    each('the note for Claude Code', () => {
      const rule = join(claude, 'rules/vault.md'), have = read(rule), want = nudges ? MARK + '\n\n' + note(cmd || undefined) : null;
      if (odd(rule) || !(have === null || have.startsWith(MARK))) return;   // the owner's own file of that name stays
      if (want && have !== want) { if (!existsSync(dirname(rule))) { mkdirSync(dirname(rule), { recursive: true }); setMade(home, 'rules', true); } write(rule, want); did.push('note for Claude Code'); }
      if (!want && have !== null) {
        rmSync(rule, { force: true }); did.push('note for Claude Code removed');
        if (made(home).rules) { try { if (!readdirSync(dirname(rule)).length) rmdirSync(dirname(rule)); } catch {} setMade(home, 'rules', false); }
      }
    });
    each('the check for Claude Code', () => {
      const file = join(claude, 'settings.json'), now = read(file), on = nudges && !!cmd, next = withHooks(now, on ? cmd : '');
      if (odd(file) || next === null) { did.push('settings.json is not plain JSON, so the check was left as it is'); return; }
      // Written only when something of Vault's changes; then in the owner's own indent, though not always byte for byte.
      const unchanged = now !== null && JSON.stringify(JSON.parse(now)) === JSON.stringify(JSON.parse(next));
      if (unchanged || (now === null && !on)) return;
      if (!on && made(home).settings && next.trim() === '{}') { rmSync(file, { force: true }); setMade(home, 'settings', false); did.push('check for Claude Code removed'); return; }
      if (now === null) setMade(home, 'settings', true);
      write(file, next); did.push(on ? 'check for Claude Code' : 'check for Claude Code removed');
    });
  }
  // 3. Codex: the same note, as a marked block in its one instructions file. Not when that file is Claude's own file
  // under another name (some people link the two), since Claude already has the note.
  if (existsSync(codex)) each('the note for Codex', () => {
    const file = join(codex, 'AGENTS.md'), now = read(file);
    if (odd(file) || (now !== null && [join(claude, 'CLAUDE.md'), join(claude, 'rules/vault.md')].some(f => same(f, file)))) return;
    const next = withBlock(now, nudges ? note(cmd || undefined) : '');
    if ((now ?? '') === next) return;
    if (!next.trim() && made(home).agents) { rmSync(file, { force: true }); setMade(home, 'agents', false); did.push('note for Codex removed'); return; }
    if (now === null) setMade(home, 'agents', true);
    write(file, next); did.push(nudges ? 'note for Codex' : 'note for Codex removed');
  });
  return [...new Set(did)];
}

// vault nudges on | off | (nothing: say which). The owner's own switch; no password, since these are the owner's files.
export function nudges(arg, { home = homedir(), app = '', ...more } = {}) {
  const flag = join(home, '.config/vault/nudges-off');
  if (arg === 'off') { mkdirSync(dirname(flag), { recursive: true }); writeFileSync(flag, new Date().toISOString() + '\n'); sync({ home, app, ...more, nudges: false }); return 'Vault no longer reminds your agents to use it: its note and its check are out of Claude Code and Codex. The skill stays. vault nudges on puts them back.'; }
  if (arg === 'on') { rmSync(flag, { force: true }); sync({ home, app, ...more, nudges: true }); return 'Your agents are reminded to use Vault again: a note in front of every Claude Code and Codex chat, and a check in Claude Code. They take effect in chats you start from now on.'; }
  if (arg === undefined) return off(home) ? 'Off: Vault does not remind your agents to use it. vault nudges on turns it on.' : 'On: a note in front of every Claude Code and Codex chat says to use Vault when a sign-in is in the way, and a check in Claude Code speaks up at a login page. vault nudges off takes them out.';
  return null;
}

// Run by the installer and after each update, as the owner: node agents.mjs sync | remove
if (process.argv[1] && same(process.argv[1], fileURLToPath(import.meta.url))) {
  const app = process.env.VAULT_APP || '';
  if (typeof process.getuid === 'function' && process.getuid() === 0) process.exit(0);   // never as root: these are the owner's files
  try {
    if (process.argv[2] === 'sync') { const did = sync({ app }); if (did.length && process.argv[3] !== '--quiet') console.log('For your agents: ' + did.join(', ') + '.'); }
    else if (process.argv[2] === 'remove') sync({ app, nudges: false });
  } catch (e) { if (process.argv[3] !== '--quiet') console.error('vault: could not set up your agents: ' + e.message); }
}
