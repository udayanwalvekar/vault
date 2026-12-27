// What makes the owner's agents use Vault by themselves (cli/agents.mjs, cli/hook.mjs): the note, the two checks, and
// that they go in and come out of the owner's own files without touching anything the owner wrote.
//   node test/agents.mjs      needs no gateway. Exits non-zero if any check fails.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NOTE, sync, nudges, withBlock, withHooks } from '../cli/agents.mjs';
import { asksOwner, flat, hook, wall } from '../cli/hook.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const results = [];
const check = (name, pass, detail = '') => { results.push(!!pass); console.log((pass ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')); };
const TMP = mkdtempSync(join(tmpdir(), 'vault-agents-'));
const home = n => { const h = join(TMP, n); mkdirSync(h, { recursive: true }); return h; };
const read = f => { try { return readFileSync(f, 'utf8'); } catch { return null; } };

try {
  // 1. What counts as a sign-in wall: what tools really print at one, and what they print when there is none.
  const walls = [
    ['a page with a password box, as a browser tool lists it', 'heading "Sign in to Acme"\ntextbox "Email"\ntextbox "Password"\nbutton "Sign in"'],
    ['the page\'s own HTML', '<form action="/session"><input name="email"><input type="password" name="pw"></form>'],
    ['a page that says the session ended', 'Your session has expired. Please sign in again to continue.'],
    ['a fetch that was sent to the login page', 'HTTP/2 302\nlocation: https://app.acme.example/login?next=%2Forders'],
    ['a browser tool reporting where it landed', '{"url":"https://accounts.google.com/v3/signin/identifier?continue=x","title":"Sign in"}'],
    ['a command-line tool that wants a browser sign-in', 'Error: not logged in.\nOpen this link in your browser to sign in: https://acme.example/device?code=ABCD-1234'],
    ['a tool naming its own login command', 'You are not authenticated. Run `acme auth login` first.'],
    ['a site that says you must be logged in', 'You must be logged in to view this page.'],
    ['a fetch sent to the login page of the same site', 'HTTP/1.1 302 Found\nLocation: /login?next=%2Faccount%2Forders\nContent-Length: 0'],
  ];
  const quiet = [
    ['a public page with a Sign in link in its menu', 'link "Home"\nlink "Pricing"\nlink "Sign in"\nheading "Welcome to Acme"\nlink "Log in"'],
    ['an article that links to a login page', 'Read more at https://acme.example/blog/why-we-built-login or https://acme.example/login'],
    ['ordinary command output', 'Compiled successfully in 2.1s\n12 passing'],
    ['an API saying no', 'HTTP/1.1 401 Unauthorized\n{"error":"invalid_token"}'],
    ['a signed-in page', 'heading "Orders"\nlink "Sign out"\nYour last order: #1182'],
  ];
  const missed = walls.filter(([, t]) => !wall(t)).map(([n]) => n), wrong = quiet.filter(([, t]) => wall(t)).map(([n]) => n);
  check('sign-in walls are seen, and pages that only mention signing in are not', !missed.length && !wrong.length, `missed: ${missed.join('; ') || 'none'}. wrongly seen: ${wrong.join('; ') || 'none'}`);
  check('the site is read from where the page went, or from the link a tool printed', wall(walls[3][1]).site === 'https://app.acme.example' && wall(walls[5][1]).site === 'https://acme.example' && wall(walls[0][1], 'https://acme.example/orders').site === 'https://acme.example');

  // 2. What counts as asking the owner to sign in.
  const asks = ['I can\'t sign in to Acme without your credentials.', 'I was unable to log in to the dashboard, so I could not read the orders.', 'I don\'t have access to your account behind the login.'];
  const afterWall = ['Please log in to Acme in your browser and tell me when you are done.', 'You\'ll need to sign in first; then I can continue.', 'Could you share your password for the portal?', 'Paste the verification code here once it arrives.'];
  const fine = ['Done. The orders page shows a total of ₹4,200.', 'Here is the email draft: "Please log in to your account to see your invoice."', 'The login page now has a password box and a submit button; tests pass.'];
  check('asking the owner to sign in is seen; a finished job or a drafted email is not', asks.every(t => asksOwner(t)) && afterWall.every(t => asksOwner(t, true)) && afterWall.every(t => !asksOwner(t, false) || /can't|unable/.test(t)) && fine.every(t => !asksOwner(t, false)) && !asksOwner(fine[0], true) && !asksOwner(fine[2], true),
    [...asks.filter(t => !asksOwner(t)), ...afterWall.filter(t => !asksOwner(t, true)), ...fine.filter(t => asksOwner(t, false))].join(' | '));

  // 3. The check after a tool call: speaks once per site and chat, and not at all once the agent has used Vault.
  const H = home('hooks'), post = (id, tool_name, tool_input, tool_response) => hook('post', { session_id: id, tool_name, tool_input, tool_response }, { home: H });
  const first = post('chat1', 'mcp__claude-in-chrome__read_page', { url: 'https://acme.example/orders' }, [{ type: 'text', text: walls[0][1] }]);
  const again = post('chat1', 'mcp__claude-in-chrome__read_page', { url: 'https://acme.example/orders' }, walls[0][1]);
  const other = post('chat1', 'Bash', { command: 'acme orders' }, { stdout: walls[5][1].replace('acme.example', 'other.example') });
  const reading = post('chat2', 'Bash', { command: 'grep -rn password src/' }, { stdout: walls[1][1] });
  const nothing = post('chat2', 'WebFetch', { url: 'https://acme.example' }, quiet[0][1]);
  post('chat3', 'Bash', { command: 'vault open url=https://acme.example/login' }, { stdout: '{"tab":1}' });
  const knows = post('chat3', 'WebFetch', { url: 'https://acme.example/x' }, walls[2][1]);
  const text = first?.hookSpecificOutput?.additionalContext || '';
  check('at a sign-in wall the agent is told once, per site and chat, that Vault can sign in', first?.hookSpecificOutput?.hookEventName === 'PostToolUse' && /https:\/\/acme\.example/.test(text) && /vault open url=/.test(text) && /vault login/.test(text) && again === null && /other\.example/.test(other?.hookSpecificOutput?.additionalContext || ''), text.slice(0, 90));
  check('reading files, a page with no wall, and a chat that already used Vault get no word', reading === null && nothing === null && knows === null);
  check('the words never carry what the page held', !text.includes('Email') && text.length < 700, String(text.length));

  // 4. The check at the end of a turn: sends the agent back once, to try Vault first.
  const stop = (id, last_assistant_message, more = {}) => hook('stop', { session_id: id, last_assistant_message, ...more }, { home: H });
  const back = stop('chat1', afterWall[0]), second = stop('chat1', afterWall[0]);
  const noWall = stop('chat4', afterWall[0]), cant = stop('chat4', asks[0]), active = stop('chat5', asks[0], { stop_hook_active: true });
  const usedVault = stop('chat3', asks[0]), says = stop('chat6', 'Vault answered needs_tap: I can\'t sign in until you approve the prompt on your phone.'), done = stop('chat7', fine[0]);
  check('an agent about to ask the owner to sign in is sent back once to try Vault', back?.decision === 'block' && /vault login/.test(back.reason) && second === null && noWall === null && cant?.decision === 'block', JSON.stringify([!!back, !!second, !!noWall, !!cant]));
  check('it is left alone when it already tried Vault, reports what Vault said, was sent back before, or is simply done', active === null && usedVault === null && says === null && done === null);
  check('a broken or empty question gets silence', hook('post', null, { home: H }) === null && hook('post', { session_id: '../../x', tool_response: walls[0][1] }, { home: H })?.hookSpecificOutput && hook('stop', {}, { home: H }) === null && flat({ a: [1, 'x', { b: 'y' }] }) === 'x\ny');

  // 5. As Claude Code calls it: the command answers on stdout and always ends well.
  const cli = (args, input) => { try { return { out: execFileSync('node', [join(ROOT, 'cli/vault.mjs'), ...args], { input, env: { ...process.env, HOME: home('cli'), VAULT_APP: '' } }).toString(), code: 0 }; } catch (e) { return { out: String(e.stdout || ''), code: e.status }; } };
  const viaCli = cli(['hook', 'post'], JSON.stringify({ session_id: 'c1', tool_name: 'WebFetch', tool_input: { url: 'https://acme.example/a' }, tool_response: walls[2][1] }));
  const garbage = cli(['hook', 'post'], 'not json'), unknown = cli(['hook', 'whatever'], '{}');
  check('the command answers Claude Code in its own form, and ends well on anything', viaCli.code === 0 && JSON.parse(viaCli.out).hookSpecificOutput.hookEventName === 'PostToolUse' && garbage.code === 0 && garbage.out === '' && unknown.code === 0 && unknown.out === '');

  // 6. Going in: only where Claude Code or Codex lives, beside what the owner has, never over it.
  const A = home('owner'), CMD = '/Library/AgentVault/bin/vault';
  mkdirSync(join(A, '.claude/skills/vault'), { recursive: true }); mkdirSync(join(A, '.codex/skills/vault'), { recursive: true });
  writeFileSync(join(A, '.claude/skills/vault/.from-vault'), ''); writeFileSync(join(A, '.claude/skills/vault/SKILL.md'), 'old skill');
  writeFileSync(join(A, '.codex/skills/vault/SKILL.md'), 'the owner\'s own skill');   // no marker: theirs
  const OWN = '{\n    "model": "opus",\n    "hooks": {\n        "Stop": [{ "hooks": [{ "type": "command", "command": "my-own-check" }] }],\n        "PreToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "guard.py" }] }]\n    }\n}\n';
  writeFileSync(join(A, '.claude/settings.json'), OWN);
  const MINE = '# My rules\n\nAlways answer in French.\n';
  writeFileSync(join(A, '.codex/AGENTS.md'), MINE);
  const did = sync({ home: A, cmd: CMD, skill: 'new skill' });
  const set = JSON.parse(read(join(A, '.claude/settings.json'))), rule = read(join(A, '.claude/rules/vault.md')), agentsMd = read(join(A, '.codex/AGENTS.md'));
  check('the skill, the note and the checks go in', did.includes('skill') && did.includes('note for Claude Code') && did.includes('checks for Claude Code') && did.includes('note for Codex')
    && read(join(A, '.claude/skills/vault/SKILL.md')) === 'new skill' && rule.includes(NOTE) && agentsMd.includes(NOTE.trim())
    && set.hooks.PostToolUse[0].hooks[0].command === CMD + ' hook post' && set.hooks.Stop.length === 2 && set.hooks.SubagentStop[0].hooks[0].command === CMD + ' hook stop', did.join(', '));
  check('what the owner had stays: their settings, their checks, their rules, their own skill', set.model === 'opus' && set.hooks.Stop[0].hooks[0].command === 'my-own-check' && set.hooks.PreToolUse[0].hooks[0].command === 'guard.py'
    && agentsMd.startsWith(MINE) && read(join(A, '.codex/skills/vault/SKILL.md')) === 'the owner\'s own skill');
  const before = read(join(A, '.claude/settings.json')), twice = sync({ home: A, cmd: CMD, skill: 'new skill' });
  const afterTwice = read(join(A, '.claude/settings.json'));
  const moved = sync({ home: A, cmd: '/Library/AgentVault-x/bin/vault', skill: 'new skill' }), set2 = JSON.parse(read(join(A, '.claude/settings.json')));
    check('running it again changes nothing; a new path replaces the old checks instead of adding to them', twice.length === 0 && afterTwice === before && moved.join() === 'checks for Claude Code' && set2.hooks.Stop.length === 2 && set2.hooks.PostToolUse.length === 1
    && (read(join(A, '.codex/AGENTS.md')).match(/vault:start/g) || []).length === 1);

  // 7. Coming out: vault nudges off leaves the owner's files as they were, and keeps the note out.
  const offSaid = nudges('off', { home: A, cmd: CMD, skill: 'new skill' }), afterOff = JSON.parse(read(join(A, '.claude/settings.json')));
  const stays = sync({ home: A, cmd: CMD, skill: 'new skill' });
  check('vault nudges off takes the note and the checks out, leaves the rest, and they stay out', /no longer reminds/.test(offSaid) && !existsSync(join(A, '.claude/rules/vault.md')) && read(join(A, '.codex/AGENTS.md')) === MINE
    && JSON.stringify(afterOff) === JSON.stringify(JSON.parse(OWN)) && stays.length === 0 && read(join(A, '.claude/skills/vault/SKILL.md')) === 'new skill' && hook('post', { session_id: 'z', tool_response: walls[0][1] }, { home: A }) === null, JSON.stringify(afterOff.hooks).slice(0, 80));
  const onSaid = nudges('on', { home: A, cmd: CMD, skill: 'new skill' });
  check('vault nudges on puts them back', /reminded to use Vault again/.test(onSaid) === false ? false : existsSync(join(A, '.claude/rules/vault.md')) && nudges(undefined, { home: A }).startsWith('On') && nudges('maybe', { home: A }) === null);

  // 8. Odd homes: nothing there, settings that are not JSON, a rules file the owner wrote, Codex reading Claude's own file.
  const none = home('none'), nothingDone = sync({ home: none, cmd: CMD, skill: 'x' });
  const B = home('odd'); mkdirSync(join(B, '.claude/rules'), { recursive: true }); mkdirSync(join(B, '.codex'), { recursive: true });
  writeFileSync(join(B, '.claude/settings.json'), '{ // my comment\n "model": "opus" }'); writeFileSync(join(B, '.claude/rules/vault.md'), '# My own notes about HashiCorp Vault\n');
  writeFileSync(join(B, '.claude/CLAUDE.md'), '# Global rules\n'); symlinkSync(join(B, '.claude/CLAUDE.md'), join(B, '.codex/AGENTS.md'));
  const odd = sync({ home: B, cmd: CMD, skill: 'x' });
  check('a home without Claude Code or Codex gets nothing; settings that are not JSON, a rules file of the owner\'s and a linked Codex file are left alone', nothingDone.length === 0 && !existsSync(join(none, '.claude')) && !existsSync(join(none, '.codex'))
    && read(join(B, '.claude/settings.json')).includes('// my comment') && read(join(B, '.claude/rules/vault.md')) === '# My own notes about HashiCorp Vault\n' && read(join(B, '.claude/CLAUDE.md')) === '# Global rules\n' && odd.some(d => /not plain JSON/.test(d)), odd.join(', '));
  check('the helpers hold: a block is replaced, not doubled, and removing it restores the text', withBlock(withBlock('a\n', 'one'), 'two').match(/vault:start/g).length === 1 && withBlock(withBlock('a\n', 'one'), '') === 'a\n' && withBlock(null, '') === '' && withHooks('[1]', CMD) === null && JSON.parse(withHooks(null, CMD)).hooks.Stop.length === 1);
} catch (e) { check('the checks ran to the end', false, e.stack || String(e)); }

rmSync(TMP, { recursive: true, force: true });
const failed = results.filter(x => !x).length;
console.log(`${results.length - failed} of ${results.length} passed`);
process.exit(failed ? 1 : 0);
