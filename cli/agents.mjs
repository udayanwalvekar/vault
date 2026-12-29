// How the owner's agents come to use Vault by themselves. A skill alone waits to be thought of, and an agent that meets
// a login page in the middle of another job mostly doesn't think of it: it asks the owner to sign in. So Vault also puts
//   1. a short note that is in front of every Claude Code and Codex chat (when a sign-in is in the way: Vault first), and
//   2. one small check in Claude Code, which speaks up when a tool's result looks like a sign-in wall.
// Everything here is the owner's own files, written as the owner, and only where Claude Code or Codex already lives.
// Nothing an owner wrote is replaced. `vault nudges off` takes all of it out again and keeps it out: their own words and
// settings stay, and a file that is left with nothing in it is removed rather than left empty.
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BROWSERS } from './hook.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const MARK = '<!-- From Vault (vault nudges off removes it). Edits here are replaced when Vault updates. -->';
const START = '<!-- vault:start (from Vault; vault nudges off removes this block) -->', END = '<!-- vault:end -->';

// The note. Written as a case: when it applies, what to do, and why, so an agent can tell if it fits the moment.
export const note = (cmd = '/usr/local/bin/vault') => `# Vault: sign-ins and the owner's documents on this Mac

Vault is installed on this Mac. It signs you in to websites with the owner's saved passwords and authenticator codes, and you never see them. Use it by yourself, before you ask the owner for anything.

When: a website, an expired session or a command-line tool wants a sign-in before you can go on (a login page, "please log in", "session expired", an "open this link to sign in" line), or you are about to ask the owner for a password, a code, or to sign in themselves. A tool that only says to run its login command, and a connector (an MCP server) that signed out, whose own \`authenticate\` tool gives you its link, are sign-ins too. Also when a form the owner asked you to fill wants one of the owner's documents uploaded (a passport, an ID or tax card, a company paper), or its number typed (a PAN, an Aadhaar, passport or licence number), or a card, an address or another detail the owner saved in Vault (\`vault items\` lists them, by name only). Vault types it: you never type it, look for it or ask for it in chat.

Do: load the \`vault\` skill and follow it. In short: \`vault open url=<the sign-in page>\`, then \`vault login tab=N\`, and carry on in that tab with \`vault see\`, \`click\` and \`type\`. For a job that has to stay in another browser: \`vault login in=<its debugging port, or chrome> url=<the sign-in page>\`. For a document: \`vault attach\`; for its number, a card or an address: \`vault fill\`, in Vault's browser or in the owner's own Chrome. Paying with a card still waits for the owner's word.

Why: the owner put their logins in Vault so that you don't stop and wait for them. Asking for a password in chat is what Vault is there to end.

Go to the owner only when the guide's part for Vault's answer says so, and then tell them the site and what Vault said. Several answers come with something for you to try first: \`no_login\` (a button the page offers, or another address of the site), \`not_allowed\` for a document (starting the owner's allow yourself, when their own request calls for it), a code that went by email (the mail the site just sent to their inbox). What stays theirs: a tap on their phone (\`needs_tap\`), a code sent by text, a sign-in they kept for themselves (\`owner_only\`). Don't skip the part that needs the sign-in, or go round it another way, before Vault has had its try.

If a shell says \`vault\` is not found, run it by its full path: \`${cmd}\`.
`;

// null: there is no such file. One that is there and can't be read is an error, never taken for missing and written over.
const read = f => { try { return readFileSync(f, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
const same = (a, b) => { try { return realpathSync(a) === realpathSync(b); } catch { return false; } };
// Written beside the file, then swapped in, through a link if the file is one (dotfiles are often linked). If it can't
// be done, nothing is left behind.
function write(file, text) {
  let real = file; try { real = realpathSync(file); } catch {}
  const tmp = real + '.vault-new';
  let mode = 0o644; try { mode = statSync(real).mode & 0o777; } catch {}
  try { writeFileSync(tmp, text, { mode }); renameSync(tmp, real); } catch (e) { rmSync(tmp, { force: true }); throw e; }
}
// A link to a file kept somewhere else (dotfiles often are): written through, never removed.
const linked = f => { try { return lstatSync(f).isSymbolicLink(); } catch { return false; } };
// Something other than a plain file sits where the file should be (a folder, say): left alone.
const odd = f => { try { return !statSync(f).isFile(); } catch { return false; } };

// The check, as Claude Code's settings.json takes it. `cmd` is Vault's own command, in its root-owned folder.
// Only browser-like tools, web fetches and the shell are looked at: that is where sign-in walls turn up.
// Connectors (MCP servers) sign out too, but their answers hold the owner's mail and files. So of those only two things
// are looked at: a call that failed, and the tools that start a sign-in (`authenticate`, Composio's connections tool).
// A connector is a browser by its server's name (the part before the second "__"), never by the name of one of its tools.
const TOOLS = `Bash|WebFetch|mcp__(?:_?[^_])*_?(?:${BROWSERS})(?:_?[^_])*__.*`;
const WATCH = { PostToolUse: TOOLS + '|mcp__.*(__authenticate|MANAGE_CONNECTIONS)$', PostToolUseFailure: 'Bash|WebFetch|mcp__.*' };
const ours = h => typeof h?.command === 'string' && /^\S+\/bin\/vault hook post$/.test(h.command);   // the whole command, so nothing of the owner's that mentions it
// A tool call that ends badly is a different event, and a tool that says "not logged in" usually ends badly.
const EVENTS = Object.keys(WATCH);
// The owner's settings with Vault's check taken out (and put in again, if `cmd` is given), in the owner's own indent.
// null: it can't be read as JSON, or has a shape Vault doesn't know, and is left as it is.
export function withHooks(text, cmd) {
  let s; try { s = text === null || !text.trim() ? {} : JSON.parse(text); } catch { return null; }
  if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
  if (s.hooks !== undefined && (!s.hooks || typeof s.hooks !== 'object' || Array.isArray(s.hooks))) return null;
  const hooks = s.hooks || {};
  for (const ev of Object.keys(hooks)) {
    if (!Array.isArray(hooks[ev])) continue;
    const had = hooks[ev].length;   // only what Vault's leaving empties goes: a group or a list the owner keeps empty stays
    hooks[ev] = hooks[ev].flatMap(g => { if (!g || !Array.isArray(g.hooks)) return [g]; const kept = g.hooks.filter(h => !ours(h)); return kept.length === g.hooks.length ? [g] : kept.length ? [{ ...g, hooks: kept }] : []; });
    if (had && !hooks[ev].length) delete hooks[ev];
  }
  if (cmd) for (const ev of EVENTS) { if (hooks[ev] !== undefined && !Array.isArray(hooks[ev])) return null; hooks[ev] = [...(hooks[ev] || []), { matcher: WATCH[ev], hooks: [{ type: 'command', command: `${cmd} hook post`, timeout: 5 }] }]; }
  if (Object.keys(hooks).length) s.hooks = hooks; else delete s.hooks;
  const indent = text ? (/^([ \t]+)"/m.exec(text) || [])[1] ?? 2 : 2;
  return JSON.stringify(s, null, indent) + (text === null || !text.trim() || text.endsWith('\n') ? '\n' : '');
}

// A block of Vault's own inside a file the owner writes (Codex reads one file, AGENTS.md).
export function withBlock(text, block) {
  const t = text ?? '', a = t.indexOf(START), b = t.indexOf(END);
  if ((a >= 0) !== (b > a)) return t;   // a block someone cut in half is left as it is, with whatever they wrote in it
  let rest = t;
  if (a >= 0) {   // the block out, and the blank lines that set it apart with it
    const head = t.slice(0, a).replace(/\n+$/, ''), tail = t.slice(b + END.length).replace(/^\n+/, '');
    rest = head && tail ? head + '\n\n' + tail : head ? head + '\n' : tail;
  }
  if (!block) return rest;
  return (rest.trim() ? rest.replace(/\n*$/, '\n\n') : '') + START + '\n' + block.trim() + '\n' + END + '\n';
}

const off = home => existsSync(join(home, '.config/vault/nudges-off'));

// Brings the owner's agents up to this version: the skill, the note and the check. Returns what it changed, in words.
// app: the installed program's folder ('' in tests); cmd: its command, as the check will call it.
export function sync({ home = homedir(), app = '', cmd = app ? join(app, 'bin/vault') : '', skill = read(join(app || join(HERE, '..'), 'skill/SKILL.md')), nudges = !off(home) } = {}) {
  const did = [], claude = join(home, '.claude'), codex = join(home, '.codex');
  // Each file by itself: one that can't be read or written must not stop the others.
  const each = (what, f) => { try { f(); } catch (e) { did.push(`${what} could not be changed (${e.code || e.message})`); } };
  // 1. The skill: only a copy Vault put there, never one the owner wrote.
  if (skill) for (const base of [claude, codex]) each('the skill', () => {
    const dir = join(base, 'skills/vault'); if (!existsSync(join(dir, '.from-vault'))) return;
    if (read(join(dir, 'SKILL.md')) !== skill) { writeFileSync(join(dir, 'SKILL.md'), skill); did.push('skill'); }
  });
  // 2. Claude Code: the note as a rules file of Vault's own, and the check in settings.json.
  if (existsSync(claude)) {
    each('the note for Claude Code', () => {
      const rule = join(claude, 'rules/vault.md'); if (odd(rule)) return;
      const have = read(rule), want = nudges ? MARK + '\n\n' + note(cmd || undefined) : null;
      if (!(have === null || have.startsWith(MARK))) return;   // the owner's own file of that name stays
      if (want && have !== want) { mkdirSync(dirname(rule), { recursive: true }); write(rule, want); did.push('note for Claude Code'); }
      if (!want && have !== null) {
        rmSync(rule, { force: true }); did.push('note for Claude Code removed');
        try { rmdirSync(dirname(rule)); } catch {}   // only if nothing else is in it
      }
    });
    each('the check for Claude Code', () => {
      const file = join(claude, 'settings.json'), on = nudges && !!cmd, now = odd(file) ? undefined : read(file), next = now === undefined ? null : withHooks(now, on ? cmd : '');
      if (next === null) { did.push('settings.json is not plain JSON, so the check was left as it is'); return; }
      // Written only when something of Vault's changes; then in the owner's own indent, though not always byte for byte.
      const unchanged = now !== null && JSON.stringify(JSON.parse(now.trim() || '{}')) === JSON.stringify(JSON.parse(next));
      if (unchanged || (now === null && !on)) return;
      if (!on && next.trim() === '{}' && !linked(file)) { rmSync(file, { force: true }); did.push('check for Claude Code removed'); return; }
      write(file, next); did.push(on ? 'check for Claude Code' : 'check for Claude Code removed');
    });
  }
  // 3. Codex: the same note, as a marked block in its one instructions file. Not when that file is Claude's own file
  // under another name (some people link the two), since Claude already has the note.
  if (existsSync(codex)) each('the note for Codex', () => {
    const file = join(codex, 'AGENTS.md'); if (odd(file)) return;
    const now = read(file);
    if (now !== null && [join(claude, 'CLAUDE.md'), join(claude, 'rules/vault.md')].some(f => same(f, file))) return;
    const next = withBlock(now, nudges ? note(cmd || undefined) : '');
    if ((now ?? '') === next) return;
    if (!next.trim() && !linked(file)) { rmSync(file, { force: true }); did.push('note for Codex removed'); return; }
    write(file, next); did.push(nudges ? 'note for Codex' : 'note for Codex removed');
  });
  return [...new Set(did)];
}

const stuck = did => did.filter(d => /could not be changed|not plain JSON/.test(d)).join('; ');
// vault nudges on | off | (nothing: say which). The owner's own switch; no password, since these are the owner's files.
export function nudges(arg, { home = homedir(), app = '', ...more } = {}) {
  const flag = join(home, '.config/vault/nudges-off');
  if (arg === 'off') { mkdirSync(dirname(flag), { recursive: true }); writeFileSync(flag, new Date().toISOString() + '\n'); const left = stuck(sync({ home, app, ...more, nudges: false })); return left ? `Not all of it came out: ${left}. Take Vault's lines out of that file by hand, or fix it and run vault nudges off again.` : 'Vault no longer reminds your agents to use it: its note and its check are out of Claude Code and Codex. The skill stays. vault nudges on puts them back.'; }
  if (arg === 'on') { rmSync(flag, { force: true }); const left = stuck(sync({ home, app, ...more, nudges: true })); return left ? `Not all of it went in: ${left}.` : 'Your agents are reminded to use Vault again: a note in front of every Claude Code and Codex chat, and a check in Claude Code. They take effect in chats you start from now on.'; }
  return off(home) ? 'Off: Vault does not remind your agents to use it. vault nudges on turns it on.' : 'On: a note in front of every Claude Code and Codex chat says to use Vault when a sign-in is in the way, and a check in Claude Code speaks up at a login page. vault nudges off takes them out.';
}

// Run by the installer and after each update, as the owner: node agents.mjs sync [--quiet]
if (process.argv[1] && same(process.argv[1], fileURLToPath(import.meta.url))) {
  const app = process.env.VAULT_APP || '';
  if (typeof process.getuid === 'function' && process.getuid() === 0) process.exit(0);   // never as root: these are the owner's files
  try {
    if (process.argv[2] === 'sync') { const did = sync({ app }); if (did.length && process.argv[3] !== '--quiet') console.log('For your agents: ' + did.join(', ') + '.'); }
  } catch (e) { if (process.argv[3] !== '--quiet') console.error('vault: could not set up your agents: ' + e.message); }
}
