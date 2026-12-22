// The first run after install, and `vault import`: what Vault is, whether it's ready, one question (bring in your
// Chrome passwords?), then how to use it. With nobody watching (an agent, a log): plain lines and no question.
import net from 'node:net';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { Ask, line, watching, bar, colour, TEAL, SKY, AMBER, DIM, BOLD } from './ui.mjs';
import { summary, sites, GROUP_INFO, goesIn } from './sites.mjs';

const teal = colour(TEAL), sky = colour(SKY), amber = colour(AMBER);
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

function status(sock) {
  return new Promise(resolve => {
    const c = net.createConnection(sock, () => c.write(JSON.stringify({ cmd: 'status', caller: 'setup' }) + '\n'));
    let out = ''; c.on('data', d => out += d); c.on('end', () => { try { resolve(JSON.parse(out)); } catch { resolve(null); } });
    c.on('error', () => resolve(null)); setTimeout(() => { c.destroy(); resolve(null); }, 5000);
  });
}

// Another program called `vault` that comes first on PATH (HashiCorp Vault is common).
function otherVault(app) {
  for (const dir of (process.env.PATH || '').split(delimiter)) {
    const p = join(dir, 'vault');
    try { if (!statSync(p).isFile()) continue; } catch { continue; }
    let real = p; try { real = realpathSync(p); } catch {}
    return real.startsWith(app + '/') ? null : p;
  }
  return null;
}

const HOW_TO = [
  ['vault add <site> <you@…>', 'save one login by hand (typed, never shown)'],
  ['vault 2fa <site> <you@…>', 'save its authenticator key; Vault types codes'],
  ['vault import', 'bring in your saved Chrome passwords'],
  ['vault list', 'what is saved: sites and usernames, never passwords'],
  ['vault lock', 'stop every sign-in; only you unlock'],
  ['vault uninstall', 'remove Vault and every password in it'],
];

function howTo() {
  line([["  Ask your agent to do something on a site you're signed out of.", '']]);
  line([["  It opens the page in Vault's browser, and Vault signs in.", '']]);
  line([['  The agent never sees the password.', DIM]]);
  line([]);
  for (const [c, what] of HOW_TO) line([['  ', ''], [c.padEnd(26), sky + ';1'], [what, DIM]]);
  line([]);
  line([['  Vault updates itself. vault help shows everything else.', DIM]]);
}

function groupRows(groups) {
  const ids = Object.keys(GROUP_INFO).filter(id => groups[id]);
  return ids.sort((a, b) => (GROUP_INFO[b].goesIn - GROUP_INFO[a].goesIn) || groups[b].sites - groups[a].sites).map(id => {
    const g = groups[id];
    return g.goesIn
      ? [['  ✓ ', teal], [g.name, ''], [`  · ${plural(g.sites, 'site')}, ${plural(g.logins, 'login')} · go in`, DIM]]
      : [['  · ', DIM], [g.name, DIM], [`  · ${plural(g.sites, 'site')} · stay out`, DIM]];
  });
}

// `vault import`: show the groups, ask once, then the root helper brings the everyday ones in.
export async function importFlow({ list = false, all = process.argv.includes('--all'), yes = process.argv.includes('--yes'), app, run, ask = null }) {
  // Straight after an install the approval for Vault still holds, so only Chrome's own prompt is left. Alone, it's both.
  const asks = ask ? 'macOS asks once: your Mac password, then Allow' : 'macOS asks twice: for Vault, then Chrome';
  let groups; try { groups = summary(); } catch (e) { console.error('Could not read Chrome\'s saved passwords: ' + e.message); return 1; }
  if (!Object.keys(groups).length) { line([['  No saved passwords found in Google Chrome on this Mac.', '']]); return 0; }
  if (list) {
    for (const s of sites().sort((a, b) => a.group.localeCompare(b.group) || a.origin.localeCompare(b.origin)))
      console.log(`${goesIn(s.group, all) ? 'in ' : 'out'}  ${s.origin}  (${GROUP_INFO[s.group].name})`);
    return 0;
  }
  if (all) {
    const tot = Object.entries(groups).filter(([id]) => goesIn(id, true)).reduce((a, [, g]) => ({ sites: a.sites + g.sites, logins: a.logins + g.logins }), { sites: 0, logins: 0 });
    if (!tot.sites) { line([['  No saved passwords on secure (https) sites in Google Chrome on this Mac.', '']]); return 0; }
    line([['  Bringing in every saved Chrome password: ', BOLD], [`${plural(tot.logins, 'login')} from ${plural(tot.sites, 'site')}`, ''], [', banks, email, Apple, Google and social included.', DIM]]);
    line([['  Agents still never see a password; Vault types each one only on its own site.', DIM]]);
    line([['  Nothing is held back, so a password planted in Chrome under another site comes in too. vault add skips that risk.', DIM]]);
    let go = yes;
    if (!go) {
      let q = ask; const own = !q && watching();
      if (!q && own) q = new Ask();
      if (!q) { line([['  Run vault import --all in Terminal to choose, or vault import --all --yes there to go ahead.', '']]); return 0; }
      try { go = (await q.choose('Bring in everything?', [['Yes, bring in everything', asks], ['Not now', 'vault import --all any time']])) === 0; }
      finally { if (own) q.close(); }
    }
    if (!go) return 0;
    return run(['import', '--all']);
  }
  const everyday = groups.everyday || { sites: 0, logins: 0 };
  if (!everyday.sites) { line([['  Every site in your Chrome list is a kind that stays out. Add one with vault add.', '']]); return 0; }
  const rows = [[['  Your saved Chrome passwords, sorted', BOLD]], [], ...groupRows(groups), [],
    [['  Risky kinds stay out. vault import --list shows every site,', DIM]], [['  and vault add puts one in by hand.', DIM]], []];
  let go = yes;
  if (!go) {
    let q = ask; const own = !q && watching();
    if (!q && own) q = new Ask();
    if (!q) {
      for (const r of rows) line(r);
      line([['  Run vault import in Terminal to choose, or vault import --yes there to bring them in now.', '']]);
      return 0;
    }
    try {
      q.say(rows);
      const pick = await q.choose(`Bring in ${plural(everyday.logins, 'login')} from ${plural(everyday.sites, 'everyday site')}?`, [
        ['Yes, bring them in', asks],
        ['Not now', 'vault import any time']]);
      go = pick === 0;
    } finally { if (own) q.close(); }
  }
  if (!go) return 0;
  return run(['import']);
}

export async function welcome({ app, sock }) {
  const s = await status(sock);
  const version = s?.version || (() => { try { return readFileSync(join(app, 'VERSION'), 'utf8').trim(); } catch { return ''; } })();
  const other = otherVault(app);
  if (!watching()) {
    console.log(`Vault ${version} is installed${s ? `: ${plural(s.logins, 'saved login')}` : ''}.`);
    if (other) console.log(`Note: "vault" here runs ${other}. Use ${app}/bin/vault, or put /usr/local/bin first on your PATH.`);
    console.log('Bring in your saved Chrome passwords with: vault import (in Terminal).');
    howTo(); return 0;
  }
  const q = new Ask();
  try {
    const w = Math.max(10, Math.min(q.cols() - 4, 58)), rule = [['  ' + '┄'.repeat(w), DIM]];
    q.say([[], [['  ✦ ', teal], ['Vault', teal + ';1'], ['  v' + version, DIM]], rule, [], [['  ', '']].concat(bar(0.62, w)), [],
      [['  Your agents sign in with your saved passwords and authenticator codes,', '']],
      [['  without ever seeing them.', '']],
      [['  Vault types them itself, and only on the exact site they belong to.', DIM]], [], rule, []]);
    const rows = [
      s ? [['  ✓ ', teal], ['Runs in its own hidden Mac account and browser', ''], ['  · agents can\'t read either', DIM]]
        : [['  ! ', amber], ['The vault did not answer', ''], ['  · vault repair', DIM]],
      [['  ✓ ', teal], ['Updates itself once a day', ''], ['  · only releases signed by its maker', DIM]],
    ];
    if (s?.logins) rows.push([['  ✓ ', teal], [plural(s.logins, 'saved login'), '']]);
    if (other) rows.push([['  ! ', amber], [`"vault" here runs ${other}`, ''], [`  · use ${app}/bin/vault`, DIM]]);
    q.say(rows.concat([[]]));
    let chrome = null; try { chrome = summary(); } catch {}
    if (s && s.logins === 0 && chrome?.everyday?.sites) await importFlow({ app, run: args => runOwner(app, args), ask: q });
  } finally { q.close(); }
  line([]); line([['  ✦ ', teal], ['Vault', teal + ';1'], [`  v${version} is ready`, DIM]]); line([]);
  howTo();
  return 0;
}

function runOwner(app, args) { return spawnSync('/usr/bin/sudo', [join(app, 'bin/vault-root'), ...args], { stdio: 'inherit' }).status ?? 1; }

if (process.argv[2] === 'welcome') process.exit(await welcome({ app: process.env.VAULT_APP, sock: process.env.VAULT_SOCK }));
