// Vault's check in Claude Code (vault hook post), set up by cli/agents.mjs. It runs after a tool call. If the result
// looks like a sign-in wall, the agent is told, once per site and chat, that Vault can sign in: agents meet login pages
// in the middle of other jobs and don't think of a skill by themselves. It also says where Vault's command is when a
// shell could not find it.
// It only adds words for the agent. It never sees a password, never runs a vault command, and never fails a tool call:
// whatever goes wrong here, the answer is silence.
//
// How it was tuned (Dec 2026), so nobody re-adds what failed: replayed over the owner's own chats, on 51 real sign-ins
// that Vault could have done and the agent didn't try, and 600 ordinary chats.
//   - As it is: speaks at about half of the missed sign-ins (27 of 51), and in 3 to 4 ordinary chats in 100.
//   - Counting every shell command: 35 of 51, but 13 ordinary chats in 100, nearly all of them the owner's own notes and
//     guides, which talk about signing in all the time. Hence the rule about commands that print files, below.
//   - A second check at the end of a turn ("you are asking the owner to sign in: try Vault first") caught 2 of 51 and
//     sent agents back for nothing just as often. Agents rarely ask outright: they write "the browser is signed out, so
//     I skipped that part". It was removed.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// A page or a tool that wants a sign-in before it goes on. Strong signs only: a "Sign in" link in a page's menu is not one.
const PASSWORD_BOX = [/<input\b[^>]{0,300}\btype\s*=\s*["']?password/i, /\btextbox\b[^\n]{0,40}\bpass(word|code)\b/i, /\[type=["']?password/i, /\benter (your |the )?password\b/i];
const WALL_WORDS = [/\b(your )?session (has |is )?(expired|timed out|ended)\b/i, /\bplease (sign|log) ?in\b/i, /\byou (must|need to|have to|should) (be )?(sign|log)(ged)? ?in\b/i,
  /\b(sign|log) ?-?in (is )?required\b/i, /\b(sign|log) ?in to (continue|your account|view|access|see)\b/i, /\bnot (currently |yet )?(logged|signed) ?in\b/i, /\byou are (signed|logged) out\b/i];
const LOGIN_PATH = String.raw`(?:login|log-in|log_in|signin|sign-in|sign_in|sso|session\/new|oauth2?\/(?:v\d\/)?auth(?:orize)?|auth\/login|ServiceLogin|identifier)`;
// Where a fetch or a browser ended up: a sign-in address, whole or as a path on the same site ("location: /login?next=...").
// Every run of characters below has a length limit: what a page prints is not to be trusted, and a pattern with no
// limits could be made to take seconds on a page built for it (found in review: 18 s on 280 KB of "url/url/url/...").
const MOVED_TO_LOGIN = new RegExp(String.raw`(?:location|redirect(?:ed|ing)?(?: to)?|navigated to|page url|current url|url|landed on)["']?\s{0,4}[:=]?\s{0,4}["']?((?:https?:\/\/[^\s"'<>\/]{1,255})?(?:\/[^\s"'<>]{0,300})?\/${LOGIN_PATH}\b[^\s"'<>]{0,300})`, 'i');
// A sign-in address that carries where to go back to afterwards: the mark of having been sent there, wherever it is printed.
const BACK_PARAM = String.raw`(?:next|redirect|redirect_uri|redirect_url|redirectTo|return_to|returnTo|return|continue|callbackUrl|callback|destination|ReturnUrl|from|rd|client_id)`;
const SENT_TO_LOGIN = [new RegExp(String.raw`(https?:\/\/[^\s"'<>]{0,300}\/${LOGIN_PATH}\b[^\s"'<>]{0,300}[?&]${BACK_PARAM}=[^\s"'<>&]{2})`, 'i'),
  new RegExp(String.raw`(https?:\/\/(?:login|accounts?|auth|signin|sso|id)\.[^\s"'<>\/]{1,255}\/[^\s"'<>]{0,300}[?&]${BACK_PARAM}=[^\s"'<>&]{2})`, 'i')];
// A page whose own title says it is the sign-in page.
const LOGIN_TITLE = /(?:title|"t")["']?\s{0,4}[:=]\s{0,4}["']?(?:sign in|log in|login|sign-in)\b/i;
const CLI_LOGIN = [/\b(?:run|use|try)\s{1,4}[`'"]?[\w./-]{1,80}(?: auth)? login\b/i, /\bopen (?:this|the following|the) (?:url|link|page) in (?:your|a) (?:web )?browser\b/i,
  /\bto (?:authenticate|log ?in|sign ?in|authorize)[^.\n]{0,40}\b(?:visit|open|go to|browse to)\b/i, /\b(?:visit|open|go to)\b[^\n]{0,60}https?:\/\/[^\s]{1,300}[^\n]{0,60}\b(?:to (?:log ?in|sign ?in|authenticate|authorize)|enter (?:the|this) code)\b/i];
const ANY_URL = /https?:\/\/[^\s"'<>)\]]{1,2000}/i;
const originOf = u => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.origin : null; } catch { return null; } };

// Everything a tool answered, as one text (answers come as text, lists or objects).
export function flat(v, max = 300000) {
  const out = []; let n = 0;
  const walk = x => { if (n > max || x === null || x === undefined) return; if (typeof x === 'string') { out.push(x); n += x.length; } else if (Array.isArray(x)) x.forEach(walk); else if (typeof x === 'object') Object.values(x).forEach(walk); };
  walk(v); return out.join('\n').slice(0, max);
}

// { kind: 'page' | 'tool', site } if the text shows a sign-in wall, else null. `asked` is the address the agent asked for.
// sureOnly: the text may be the owner's own files. Only an address that was plainly sent to a sign-in page counts there.
const LOOK = 64000;   // a wall shows at the top of what a tool printed, or at the very end
export function wall(text, asked = '', sureOnly = false) {
  if (!text) return null;
  if (text.length > LOOK) text = text.slice(0, LOOK * 3 / 4) + '\n' + text.slice(-LOOK / 4);
  for (const r of SENT_TO_LOGIN) { const m = r.exec(text); if (m) return { kind: 'page', site: originOf(m[1]) }; }   // the sign-in page's own site, never one it names
  if (sureOnly) return null;
  const moved = MOVED_TO_LOGIN.exec(text);
  if (moved) return { kind: 'page', site: originOf(moved[1]) || originOf(asked) };
  if (LOGIN_TITLE.test(text)) return { kind: 'page', site: originOf(asked) };
  // A command-line tool that prints the link to sign in at: that link's site is the one to sign in to.
  for (const r of CLI_LOGIN) { const m = r.exec(text); if (m) { const u = ANY_URL.exec(text.slice(Math.max(0, m.index - 200), m.index + 400)); return { kind: 'tool', site: u ? originOf(u[0]) : originOf(asked) }; } }
  if (PASSWORD_BOX.some(r => r.test(text)) || WALL_WORDS.some(r => r.test(text))) return { kind: 'page', site: originOf(asked) };
  return null;
}

// The shell prints two kinds of thing: what a site or a tool answered, and the owner's own files. A command that prints
// a file is held to the surest sign only. A filter after a pipe ("curl ... | head") is not printing a file, and neither
// is writing one ("cat > run.mjs <<EOF").
const READER = /^(?:cat|bat|less|more|head|tail|grep|rg|ag|sed|awk|ls|find|fd|git|diff|wc|jq|yq|tree|stat|file|sort|uniq|cut|xxd|strings|open|code|sqlite3)\b(?!\s*(?:>|<<))/;
export const printsFile = command => command.split(/&&|\|\||;|\n/).map(p => p.trim().replace(/^(?:\(|\{|then|do|else)\s*/, '')).some(p => READER.test(p));
const VAULT_CMD = /(?:^|[;&|(]\s*|\/)vault(?:-[a-z0-9]+)?\s+(?:open|login|see|click|type|press|tick|goto|attach|share|download|tabs|docs|status)\b/;
const NOT_FOUND = /(?:command not found: vault\b|\bvault: (?:command )?not found\b)/;

const WAYS = 'load the `vault` skill, then `vault open url=<the sign-in page>` and `vault login tab=N`, and carry on in that tab (or `vault login in=<its debugging port, or chrome> url=<the sign-in page>` when the job has to stay in another browser)';
const said = w => `Vault: this looks like a sign-in wall${w.site ? ' at ' + w.site : ''}. Vault is installed on this Mac and signs in with the owner's saved logins, without showing you a password. Before you ask the owner, skip this part or go another way round, ${WAYS}. If nothing here wants a sign-in from you, ignore this.`;

// What Vault remembers about one chat, so it speaks once: the sites it spoke up about, and whether Vault was used.
// Kept for two days. Only addresses of sites, never anything a page held.
const stateDir = home => join(home, '.config/vault/chats');
function load(home, id) { try { return JSON.parse(readFileSync(join(stateDir(home), id + '.json'), 'utf8')); } catch { return { walls: [], used: false }; } }
function save(home, id, s) {
  const dir = stateDir(home); mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, id + '.json'), JSON.stringify(s), { mode: 0o600 });
  if (Math.random() < 0.05) { try { for (const f of readdirSync(dir)) if (Date.now() - statSync(join(dir, f)).mtimeMs > 2 * 86400e3) rmSync(join(dir, f), { force: true }); } catch {} }
}

// One call of the check: `input` is what Claude Code sent; the result is what to answer (null: nothing).
// app: the installed program's folder, to say where the command is when a shell can't find it.
export function hook(kind, input, { home = homedir(), app = process.env.VAULT_APP || '' } = {}) {
  if (kind !== 'post' || !input || typeof input !== 'object' || existsSync(join(home, '.config/vault/nudges-off'))) return null;
  const id = String(input.session_id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80); if (!id) return null;
  const s = load(home, id), tool = String(input.tool_name || ''), ti = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {};
  // A command that ends badly (a tool saying "not logged in" usually does) comes as a failure, with its words in `error`.
  const command = tool === 'Bash' ? String(ti.command || '') : '', text = flat([input.tool_response, input.error]);
  const add = words => ({ hookSpecificOutput: { hookEventName: input.hook_event_name === 'PostToolUseFailure' ? 'PostToolUseFailure' : 'PostToolUse', additionalContext: words } });
  if (command && VAULT_CMD.test(command)) {
    // The agent tried Vault and its shell has no such command (a job started with a short PATH): say where it is, once.
    if (NOT_FOUND.test(text) && app && !s.lost) { s.lost = true; save(home, id, s); return add(`Vault: this shell does not have the vault command on its PATH. It is installed at ${join(app, 'bin/vault')}: run that full path instead.`); }
    if (!s.used && !NOT_FOUND.test(text)) { s.used = true; save(home, id, s); }
    return null;
  }
  if (s.used) return null;                                        // an agent that has used Vault in this chat knows it is there
  const w = wall(text, String(ti.url || (ANY_URL.exec(command) || [''])[0]), !!command && printsFile(command));
  if (!w) return null;
  const key = w.site || 'somewhere';
  if (s.walls.includes(key) || s.walls.length >= 5) return null;
  s.walls.push(key); save(home, id, s);
  return add(said(w));
}

// vault hook post: Claude Code's question on stdin, the answer (if any) on stdout. Always ends well.
export async function run(kind) {
  try {
    const chunks = []; let n = 0;
    for await (const c of process.stdin) { chunks.push(c); n += c.length; if (n > 8 << 20) return; }
    const out = hook(kind, JSON.parse(Buffer.concat(chunks).toString('utf8')));
    if (out) process.stdout.write(JSON.stringify(out) + '\n');
  } catch {}
}
