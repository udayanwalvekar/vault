// Vault's two checks in Claude Code (vault hook post | stop), set up by cli/agents.mjs.
//   post: after a tool call. If the result looks like a sign-in wall, the agent is told, once per site and chat, that
//         Vault can sign in. Agents meet login pages in the middle of other jobs and don't think of a skill by themselves.
//   stop: when the agent ends its turn. If it is asking the owner to sign in or for a password, without having tried
//         Vault, it is sent back once to try Vault first.
// Both only add words for the agent. They never see a password, never run a vault command, and never fail a tool call:
// whatever goes wrong here, the answer is silence.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// A page or a tool that wants a sign-in before it goes on. Strong signs only: a "Sign in" link in a page's menu is not one.
const PASSWORD_BOX = [/<input\b[^>]{0,300}\btype\s*=\s*["']?password/i, /\b(textbox|input|field|box)\b[^\n]{0,60}\bpass(word|code)\b/i, /\bpass(word|code)\b[^\n]{0,40}\b(textbox|input|field|box)\b/i, /\benter (your |the )?password\b/i];
const WALL_WORDS = [/\b(your )?session (has |is )?(expired|timed out|ended)\b/i, /\bplease (sign|log) ?in\b/i, /\byou (must|need to|have to|should) (be )?(sign|log)(ged)? ?in\b/i,
  /\b(sign|log) ?-?in (is )?required\b/i, /\b(sign|log) ?in to (continue|your account|view|access|see)\b/i, /\bnot (currently |yet )?(logged|signed) ?in\b/i, /\byou are (signed|logged) out\b/i, /\bauthentication (is )?required\b/i];
const LOGIN_PATH = String.raw`(?:login|log-in|log_in|signin|sign-in|sign_in|sso|session\/new|oauth2?\/(?:v\d\/)?auth(?:orize)?|auth\/login|ServiceLogin|identifier)`;
// Where a fetch or a browser ended up: a sign-in address, whole or as a path on the same site ("location: /login?next=...").
const MOVED_TO_LOGIN = new RegExp(String.raw`(?:location|redirect(?:ed|ing)?(?: to)?|navigated to|page url|current url|url|landed on)["']?\s*[:=]?\s*["']?((?:https?:\/\/[^\s"'<>\/]+)?(?:\/[^\s"'<>]*)?\/${LOGIN_PATH}\b[^\s"'<>]*)`, 'i');
const CLI_LOGIN = [/\b(?:run|use|try)\s+[`'"]?[\w./-]+(?: auth)? login\b/i, /\bopen (?:this|the following|the) (?:url|link|page) in (?:your|a) (?:web )?browser\b/i,
  /\bto (?:authenticate|log ?in|sign ?in|authorize)[^.\n]{0,40}\b(?:visit|open|go to|browse to)\b/i, /\b(?:visit|open|go to)\b[^\n]{0,60}https?:\/\/[^\s]+[^\n]{0,60}\b(?:to (?:log ?in|sign ?in|authenticate|authorize)|enter (?:the|this) code)\b/i];
const ANY_URL = /https?:\/\/[^\s"'<>)\]]+/i;
const originOf = u => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.origin : null; } catch { return null; } };

// Everything a tool answered, as one text (answers come as text, lists or objects).
export function flat(v, max = 300000) {
  const out = []; let n = 0;
  const walk = x => { if (n > max || x === null || x === undefined) return; if (typeof x === 'string') { out.push(x); n += x.length; } else if (Array.isArray(x)) x.forEach(walk); else if (typeof x === 'object') Object.values(x).forEach(walk); };
  walk(v); return out.join('\n').slice(0, max);
}

// { kind: 'page' | 'tool', site } if the text shows a sign-in wall, else null. `asked` is the address the agent asked for.
export function wall(text, asked = '') {
  if (!text) return null;
  const moved = MOVED_TO_LOGIN.exec(text);
  if (moved) return { kind: 'page', site: originOf(moved[1]) || originOf(asked) };
  // A command-line tool that prints the link to sign in at: that link's site is the one to sign in to.
  for (const r of CLI_LOGIN) { const m = r.exec(text); if (m) { const u = ANY_URL.exec(text.slice(Math.max(0, m.index - 200), m.index + 400)); return { kind: 'tool', site: u ? originOf(u[0]) : originOf(asked) }; } }
  if (PASSWORD_BOX.some(r => r.test(text)) || WALL_WORDS.some(r => r.test(text))) return { kind: 'page', site: originOf(asked) };
  return null;
}

// Is the agent, in the reply it is about to end on, asking the owner to sign in, or for a password or code? `hit`: it met a
// sign-in wall earlier in this chat. Without one, only "I couldn't sign in" counts, so that a drafted email saying "please
// log in" is left alone.
const ASKS = [/\b(?:please|kindly|could you|can you|would you|you(?:'ll| will)? need to|you(?:'ll| will)? have to|i(?:'ll| will)? need you to|need you to|once you(?:'ve| have)?|after you(?:'ve| have)?|if you (?:can )?)\s+(?:please\s+|first\s+|manually\s+)*(?:log(?:ged)? ?in|sign(?:ed)? ?in|log yourself in|authenticate|re-?authenticate|complete the (?:login|sign-?in))\b/i,
  /\b(?:share|send|give|provide|paste|tell me|enter|type|supply)\b[^.\n]{0,40}\b(?:your|the)\s+(?:password|passcode|login details|credentials|otp|2fa code|verification code|one-time code)\b/i];
const CANT = /\b(?:i (?:can'?t|cannot|could ?n'?t|am unable to|was unable to|am not able to|wasn'?t able to|don'?t have (?:a way|access|the credentials|your credentials|credentials))|unable to)\b[^.\n]{0,100}\b(?:log ?in|sign ?in|authenticat\w*|credentials|password|behind (?:a|the) login)\b/i;
export function asksOwner(text, hit = false) { return !!text && (CANT.test(text) || (hit && ASKS.some(r => r.test(text)))); }

// Shell commands that only read files or history: what they print is the owner's own text, not a wall in the agent's way.
const READS = /^(?:cat|bat|less|more|head|tail|grep|rg|ag|sed|awk|ls|find|fd|git|diff|wc|jq|yq|echo|printf|tree|stat|file|sort|uniq|cut|xxd|strings|cd|pwd|open|code)\b/;
const VAULT_CMD = /(?:^|[;&|(]\s*|\/)vault(?:-[a-z0-9]+)?\s+(?:open|login|see|click|type|press|tick|goto|attach|share|download|tabs|docs)\b/;

const WAYS = 'load the `vault` skill, then `vault open url=<the sign-in page>` and `vault login tab=N`, and carry on in that tab (or `vault login in=<its debugging port, or chrome> url=<the sign-in page>` when the job has to stay in another browser)';
const said = w => `Vault: this looks like a sign-in wall${w.site ? ' at ' + w.site : ''}. Vault is installed on this Mac and signs in with the owner's saved logins, without showing you a password. Before you ask the owner or give up, ${WAYS}. If nothing here wants a sign-in from you, ignore this.`;
const BACK = `Before this goes to the owner: Vault is installed on this Mac and signs in with their saved logins (passwords and authenticator codes), without showing you one. Try it first: ${WAYS}. If Vault answers that it can't (no_login, needs_tap, a code sent by text), tell the owner the site and what Vault said. If no sign-in is in your way, end your reply as it was.`;

// What Vault remembers about one chat, so it speaks once: the sites it spoke up about, whether Vault was used, whether
// the agent was sent back. Kept for two days.
const stateDir = home => join(home, '.config/vault/chats');
function load(home, id) { try { return JSON.parse(readFileSync(join(stateDir(home), id + '.json'), 'utf8')); } catch { return { walls: [], used: false, back: 0 }; } }
function save(home, id, s) {
  const dir = stateDir(home); mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, id + '.json'), JSON.stringify(s), { mode: 0o600 });
  if (Math.random() < 0.05) { try { for (const f of readdirSync(dir)) if (Date.now() - statSync(join(dir, f)).mtimeMs > 2 * 86400e3) rmSync(join(dir, f), { force: true }); } catch {} }
}

// One call of a check: `input` is what Claude Code sent; the result is what to answer (null: nothing).
export function hook(kind, input, { home = homedir() } = {}) {
  if (!input || typeof input !== 'object' || existsSync(join(home, '.config/vault/nudges-off'))) return null;
  const id = String(input.session_id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80); if (!id) return null;
  const s = load(home, id);
  if (kind === 'post') {
    const tool = String(input.tool_name || ''), ti = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {};
    const command = tool === 'Bash' ? String(ti.command || '') : '';
    if (command && VAULT_CMD.test(command)) { if (!s.used) { s.used = true; save(home, id, s); } return null; }
    if (s.used) return null;                                      // an agent that has used Vault in this chat knows it is there
    if (command && READS.test(command.trim())) return null;
    const w = wall(flat(input.tool_response), String(ti.url || (ANY_URL.exec(command) || [''])[0]));
    if (!w) return null;
    const key = w.site || 'somewhere';
    if (s.walls.includes(key) || s.walls.length >= 5) return null;
    s.walls.push(key); save(home, id, s);
    return { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: said(w) } };
  }
  if (kind === 'stop') {
    if (input.stop_hook_active || s.used || s.back >= 1) return null;
    const msg = String(input.last_assistant_message || '');
    if (!asksOwner(msg, s.walls.length > 0) || /\bvault\b/i.test(msg)) return null;
    s.back++; save(home, id, s);
    return { decision: 'block', reason: BACK };
  }
  return null;
}

// vault hook post | stop: Claude Code's question on stdin, the answer (if any) on stdout. Always ends well.
export async function run(kind) {
  try {
    const chunks = []; let n = 0;
    for await (const c of process.stdin) { chunks.push(c); n += c.length; if (n > 8 << 20) return; }
    const out = hook(kind, JSON.parse(Buffer.concat(chunks).toString('utf8')));
    if (out) process.stdout.write(JSON.stringify(out) + '\n');
  } catch {}
}
