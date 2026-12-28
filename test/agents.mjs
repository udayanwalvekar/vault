// What makes the owner's agents use Vault by themselves (cli/agents.mjs, cli/hook.mjs): the note, the check, and
// that they go in and come out of the owner's own files without touching anything the owner wrote.
//   node test/agents.mjs      needs no gateway. Exits non-zero if any check fails.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { note, sync, nudges, withBlock, withHooks } from '../cli/agents.mjs';
import { hook, wall } from '../cli/hook.mjs';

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

  // 3. The check after a tool call: speaks once per site and chat, and not at all once the agent has used Vault.
  const H = home('hooks'), post = (id, tool_name, tool_input, tool_response) => hook({ session_id: id, tool_name, tool_input, tool_response }, { home: H });
  const first = post('chat1', 'mcp__claude-in-chrome__read_page', { url: 'https://acme.example/orders' }, [{ type: 'text', text: walls[0][1] }]);
  const again = post('chat1', 'mcp__claude-in-chrome__read_page', { url: 'https://acme.example/orders' }, walls[0][1]);
  const other = post('chat1', 'Bash', { command: 'acme orders' }, { stdout: walls[5][1].replace('acme.example', 'other.example') });
  const reading = post('chat2', 'Bash', { command: 'cd ~/notes && grep -rn password src/ | head' }, { stdout: walls[1][1] + '\n' + walls[2][1] });
  const sure = post('chat8', 'Bash', { command: 'cat run.log' }, { stdout: 'opened https://app.acme.example/login?next=%2Forders%2F12' }), piped = post('chat9', 'Bash', { command: 'curl -s https://acme.example/x | head -5' }, { stdout: walls[2][1] });
  const nothing = post('chat2', 'WebFetch', { url: 'https://acme.example' }, quiet[0][1]);
  post('chat3', 'Bash', { command: 'vault open url=https://acme.example/login' }, { stdout: '{"tab":1}' });
  const knows = post('chat3', 'WebFetch', { url: 'https://acme.example/x' }, walls[2][1]);
  const text = first?.hookSpecificOutput?.additionalContext || '';
  check('at a sign-in wall the agent is told once, per site and chat, that Vault can sign in', first?.hookSpecificOutput?.hookEventName === 'PostToolUse' && /https:\/\/acme\.example/.test(text) && /vault open url=/.test(text) && /vault login/.test(text) && again === null && /other\.example/.test(other?.hookSpecificOutput?.additionalContext || ''), text.slice(0, 90));
  check('reading files, a page with no wall, and a chat that already used Vault get no word; a plain bounce to a login page counts even in a file, and a filter after a pipe is not a file', reading === null && nothing === null && knows === null && /app\.acme\.example/.test(sure?.hookSpecificOutput?.additionalContext || '') && !!piped);
  check('the words never carry what the page held', !text.includes('Email') && text.length < 700, String(text.length));

  // 4. Odd questions, a tool call that ended badly, and a shell that can't find the command.
  const failed = hook({ session_id: 'f1', hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'acme orders' }, error: walls[5][1] }, { home: H });
  const lost = hook({ session_id: 'f2', tool_name: 'Bash', tool_input: { command: 'vault open url=https://acme.example/login' }, error: 'zsh: command not found: vault' }, { home: H, app: '/Library/AgentVault' });
  const lostAgain = hook({ session_id: 'f2', tool_name: 'Bash', tool_input: { command: 'vault status' }, tool_response: 'bash: vault: command not found' }, { home: H, app: '/Library/AgentVault' });
  const stillTold = hook({ session_id: 'f2', tool_name: 'WebFetch', tool_input: { url: 'https://acme.example/a' }, tool_response: walls[2][1] }, { home: H });
  check('a tool call that ended badly is read too, and answered as that event', failed?.hookSpecificOutput?.hookEventName === 'PostToolUseFailure' && /acme\.example/.test(failed.hookSpecificOutput.additionalContext));
  check('a shell that cannot find vault is told the full path once, and that does not count as having used Vault', /\/Library\/AgentVault\/bin\/vault/.test(lost?.hookSpecificOutput?.additionalContext || '') && lostAgain === null && !!stillTold);
  const sneaky = hook({ session_id: '../../x', tool_response: walls[0][1] }, { home: H }), written = post('chat10', 'Bash', { command: 'cd x && cat > run.mjs <<EOF' }, { stdout: walls[2][1] });
  check('a chat id that is a path stays inside Vault\'s own folder, and writing a file is not reading one', !!sneaky && existsSync(join(H, '.config/vault/chats/x.json')) && !existsSync(join(H, '.config/x.json')) && !!written);

  // 5. As Claude Code calls it: the command answers on stdout and always ends well.
  const cli = (args, input) => { try { return { out: execFileSync('node', [join(ROOT, 'cli/vault.mjs'), ...args], { input, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, HOME: home('cli'), VAULT_APP: '' } }).toString(), code: 0 }; } catch (e) { return { out: String(e.stdout || ''), code: e.status }; } };
  const viaCli = cli(['hook', 'post'], JSON.stringify({ session_id: 'c1', tool_name: 'WebFetch', tool_input: { url: 'https://acme.example/a' }, tool_response: walls[2][1] }));
  const garbage = cli(['hook', 'post'], 'not json'), unknown = cli(['hook', 'whatever'], JSON.stringify({ session_id: 'c2', tool_name: 'WebFetch', tool_input: { url: 'https://acme.example/a' }, tool_response: walls[2][1] }));
  const flagFile = join(home('cli'), '.config/vault/nudges-off'), tooMany = cli(['nudges', 'off', 'extra']), early = existsSync(flagFile), turnedOff = cli(['nudges', 'off']);
  check('vault nudges checks what it was told before it changes anything', tooMany.code === 1 && !early && turnedOff.code === 0 && /no longer reminds/.test(turnedOff.out) && existsSync(flagFile) && cli(['nudges']).out.startsWith('Off'));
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
  check('the skill, the note and the check go in', did.includes('skill') && did.includes('note for Claude Code') && did.includes('check for Claude Code') && did.includes('note for Codex')
    && read(join(A, '.claude/skills/vault/SKILL.md')) === 'new skill' && rule.includes(note(CMD)) && rule.includes(CMD) && agentsMd.includes(note(CMD).trim())
    && set.hooks.PostToolUse[0].hooks[0].command === CMD + ' hook post' && set.hooks.PostToolUseFailure[0].hooks[0].command === CMD + ' hook post' && set.hooks.Stop.length === 1, did.join(', '));
  check('what the owner had stays: their settings, their checks, their rules, their own skill', set.model === 'opus' && set.hooks.Stop[0].hooks[0].command === 'my-own-check' && set.hooks.PreToolUse[0].hooks[0].command === 'guard.py'
    && agentsMd.startsWith(MINE) && read(join(A, '.codex/skills/vault/SKILL.md')) === 'the owner\'s own skill');
  const before = read(join(A, '.claude/settings.json')), twice = sync({ home: A, cmd: CMD, skill: 'new skill' });
  const afterTwice = read(join(A, '.claude/settings.json'));
  const moved = sync({ home: A, cmd: '/Library/AgentVault-x/bin/vault', skill: 'new skill' }), set2 = JSON.parse(read(join(A, '.claude/settings.json')));
    check('running it again changes nothing; a new path replaces the old checks instead of adding to them', twice.length === 0 && afterTwice === before && moved.includes('check for Claude Code') && set2.hooks.Stop.length === 1 && set2.hooks.PostToolUse.length === 1 && set2.hooks.PostToolUse[0].hooks[0].command.startsWith('/Library/AgentVault-x/')
    && (read(join(A, '.codex/AGENTS.md')).match(/vault:start/g) || []).length === 1);

  // 7. Coming out: vault nudges off leaves the owner's files as they were, and keeps the note out.
  const offSaid = nudges('off', { home: A, cmd: CMD, skill: 'new skill' }), afterOff = JSON.parse(read(join(A, '.claude/settings.json')));
  const stays = sync({ home: A, cmd: CMD, skill: 'new skill' });
  check('vault nudges off takes the note and the checks out, leaves the rest, and they stay out', /no longer reminds/.test(offSaid) && !existsSync(join(A, '.claude/rules/vault.md')) && read(join(A, '.codex/AGENTS.md')) === MINE
    && JSON.stringify(afterOff) === JSON.stringify(JSON.parse(OWN)) && stays.length === 0 && read(join(A, '.claude/skills/vault/SKILL.md')) === 'new skill' && hook({ session_id: 'z', tool_response: walls[0][1] }, { home: A }) === null, JSON.stringify(afterOff.hooks).slice(0, 80));
  const onSaid = nudges('on', { home: A, cmd: CMD, skill: 'new skill' });
  check('vault nudges on puts them back', /reminded to use Vault again/.test(onSaid) === false ? false : existsSync(join(A, '.claude/rules/vault.md')) && nudges(undefined, { home: A }).startsWith('On'));

  // 8. Odd homes: nothing there, settings that are not JSON, a rules file the owner wrote, Codex reading Claude's own file.
  const none = home('none'), nothingDone = sync({ home: none, cmd: CMD, skill: 'x' });
  const B = home('odd'); mkdirSync(join(B, '.claude/rules'), { recursive: true }); mkdirSync(join(B, '.codex'), { recursive: true });
  writeFileSync(join(B, '.claude/settings.json'), '{ // my comment\n "model": "opus" }'); writeFileSync(join(B, '.claude/rules/vault.md'), '# My own notes about HashiCorp Vault\n');
  writeFileSync(join(B, '.claude/CLAUDE.md'), '# Global rules\n'); symlinkSync(join(B, '.claude/CLAUDE.md'), join(B, '.codex/AGENTS.md'));
  const odd = sync({ home: B, cmd: CMD, skill: 'x' });
  check('a home without Claude Code or Codex gets nothing; settings that are not JSON, a rules file of the owner\'s and a linked Codex file are left alone', nothingDone.length === 0 && !existsSync(join(none, '.claude')) && !existsSync(join(none, '.codex'))
    && read(join(B, '.claude/settings.json')).includes('// my comment') && read(join(B, '.claude/rules/vault.md')) === '# My own notes about HashiCorp Vault\n' && read(join(B, '.claude/CLAUDE.md')) === '# Global rules\n' && odd.some(d => /not plain JSON/.test(d)), odd.join(', '));
  // 9. What a review found: a page built to make the patterns slow, odd settings, and files left behind.
  const slow = ['url/'.repeat(70000), 'https://'.repeat(35000), 'location: ' + '/a'.repeat(140000), '<input '.repeat(40000), ('visit ' + 'z'.repeat(55) + ' https://a ').repeat(4000)];
  const t0 = Date.now(); for (const t of slow) { wall(t, 'https://a.example'); wall(t, '', true); } const took = Date.now() - t0;
  check('a page built to make the check slow does not (it took 18 seconds before)', took < 1500, took + ' ms for five pages of 280 KB');
  check('the site named is the sign-in page\'s own, never one the page names', wall('https://login.evil.example/?redirect_uri=https%3A%2F%2Faccounts.google.com%2Fx&client_id=abc').site === 'https://login.evil.example');
  const C = home('shapes'); mkdirSync(join(C, '.claude/settings.json'), { recursive: true }); mkdirSync(join(C, '.codex'));   // settings.json is a folder here
  const shapes = sync({ home: C, cmd: CMD, skill: 'x' });
  check('odd settings stop nothing else and leave nothing behind', withHooks('{"hooks":{"PostToolUse":{"a":1}}}', CMD) === null && withHooks('{"hooks":7}', CMD) === null && shapes.includes('note for Claude Code') && shapes.includes('note for Codex')
    && !existsSync(join(C, '.claude/settings.json.vault-new')) && withHooks('{\n\t"model": "opus"\n}', CMD).includes('\n\t"model"') && !withHooks('{"a":1}', '').endsWith('\n'), shapes.join(', '));
  const D = home('made'); mkdirSync(join(D, '.claude')); mkdirSync(join(D, '.codex'));
  writeFileSync(join(D, '.claude/settings.json'), '');   // an empty file is not a broken one
  sync({ home: D, cmd: CMD, skill: 'x' }); const wasMade = JSON.parse(read(join(D, '.claude/settings.json'))).hooks.PostToolUse.length === 1 && existsSync(join(D, '.codex/AGENTS.md')) && existsSync(join(D, '.claude/rules/vault.md'));
  nudges('off', { home: D, cmd: CMD, skill: 'x' });
  check('files left with nothing in them are removed, not left empty', wasMade && !existsSync(join(D, '.claude/settings.json')) && !existsSync(join(D, '.codex/AGENTS.md')) && !existsSync(join(D, '.claude/rules')));
  // 10. What a second review found.
  const theirs = JSON.stringify({ hooks: { PostToolUse: [{ hooks: [{ type: 'command', command: 'echo ' + CMD + ' hook post >> my.log' }] }] } });
  const L = home('linked'); mkdirSync(join(L, '.claude')); mkdirSync(join(L, '.codex')); mkdirSync(join(L, 'dotfiles'));
  for (const [f, to] of [['settings.json', '.claude/settings.json'], ['AGENTS.md', '.codex/AGENTS.md']]) { writeFileSync(join(L, 'dotfiles', f), ''); symlinkSync(join(L, 'dotfiles', f), join(L, to)); }
  sync({ home: L, cmd: CMD, skill: 'x' }); const through = read(join(L, 'dotfiles/settings.json')).includes('hook post') && read(join(L, 'dotfiles/AGENTS.md')).includes('vault:start');
  nudges('off', { home: L, cmd: CMD, skill: 'x' });
  check('files that are links to somewhere else are written through and emptied, never removed', through && lstatSync(join(L, '.claude/settings.json')).isSymbolicLink() && lstatSync(join(L, '.codex/AGENTS.md')).isSymbolicLink()
    && !read(join(L, 'dotfiles/settings.json')).includes('vault') && !read(join(L, 'dotfiles/AGENTS.md')).includes('vault'));
  const cut = withBlock('mine\n', 'one').replace('<!-- vault:end -->\n', 'keep this\n');
  check('a block someone cut in half is left as it is, with what they wrote in it', withBlock(cut, 'two') === cut && withBlock(cut, '') === cut);
  const emptyOnes = JSON.parse(withHooks(JSON.stringify({ hooks: { Stop: [], PreToolUse: [{ matcher: 'Bash', hooks: [] }] } }), '')).hooks;
  check('a check of the owner\'s own that only mentions Vault\'s command stays, and so does what they keep empty', Array.isArray(emptyOnes?.Stop) && emptyOnes.PreToolUse.length === 1 && JSON.parse(withHooks(theirs, '')).hooks?.PostToolUse?.[0].hooks[0].command.startsWith('echo ') && JSON.parse(withHooks(withHooks(theirs, CMD), '')).hooks.PostToolUse.length === 1);
  if (process.getuid() !== 0) {
    const E = home('locked'); mkdirSync(join(E, '.claude'));
    writeFileSync(join(E, '.claude/settings.json'), OWN); chmodSync(join(E, '.claude/settings.json'), 0o000);
    const shut = sync({ home: E, cmd: CMD, skill: 'x' }), saidOff = nudges('off', { home: B, cmd: CMD, skill: 'x' });
    chmodSync(join(E, '.claude/settings.json'), 0o644);
    check('settings that are there but cannot be read are not taken for missing and written over, and the owner is told what was left', read(join(E, '.claude/settings.json')) === OWN && shut.some(d => /check for Claude Code could not be changed/.test(d)) && shut.includes('note for Claude Code') && /Not all of it came out: settings\.json is not plain JSON/.test(saidOff), shut.join(', '));
  }
  const long = hook({ session_id: 'long', tool_name: 'WebFetch', tool_input: { url: 'https://acme.example/a' }, tool_response: 'row of data\n'.repeat(40000) + walls[2][1] }, { home: H });
  check('a very long answer that ends at a sign-in wall is still seen', /acme\.example/.test(long?.hookSpecificOutput?.additionalContext || ''));
} catch (e) { check('the checks ran to the end', false, e.stack || String(e)); }

rmSync(TMP, { recursive: true, force: true });
const failed = results.filter(x => !x).length;
console.log(`${results.length - failed} of ${results.length} passed`);
process.exit(failed ? 1 : 0);
