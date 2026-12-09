#!/usr/bin/env node
// The owner's tool, never for agents. It talks to the gateway's owner channel, inside the vault folder that only
// the vault account (and root) can enter. You don't run it directly: `vault add`, `vault import`, `vault list`,
// `vault remove` and `vault unlock` run it for you as the vault account, after your Mac password or Touch ID.
//   import                              JSON lines on stdin: { origin, username, secret[, tag] }
//   add <origin> <username> [label]     the secret on stdin, never as an argument
//   remove <origin> <username> | list | unlock | status
import net from 'node:net';
import { join } from 'node:path';

const [cmd, origin, username, tag] = process.argv.slice(2);
const DIR = process.env.VAULT_DIR;
if (!DIR) { console.error('set VAULT_DIR (no default, so nothing is sent to the wrong vault)'); process.exit(1); }
if (!['import', 'add', 'remove', 'list', 'unlock', 'status'].includes(cmd)) { console.log('usage: vault-admin import | add <origin> <username> [label] | remove <origin> <username> | list | unlock | status'); process.exit(1); }

const c = net.createConnection(join(DIR, 'admin.sock'));
c.on('error', e => { console.error('cannot reach the vault gateway: ' + e.message); process.exit(2); });
let out = ''; c.on('data', d => out += d);
c.on('end', () => {
  let r; try { r = JSON.parse(out); } catch { console.error('vault: no answer from the gateway'); process.exit(1); }
  if (r.error) { console.error('vault: ' + r.error); process.exit(1); }
  const n = (k, one) => `${k} ${one}${k === 1 ? '' : 's'}`;
  if (cmd === 'list') {
    if (!r.logins.length) console.log('No saved logins yet. vault add or vault import puts some in.');
    for (const e of r.logins.sort((a, b) => a.site.localeCompare(b.site))) console.log(`${e.site}  ${e.username}${e.label ? '  [' + e.label + ']' : ''}`);
    if (r.logins.length) console.log(`\n${n(r.logins.length, 'login')}. Passwords are never shown.`);
  }
  else if (cmd === 'import') console.log(`Saved ${n(r.imported, 'login')} from ${n(r.sites, 'site')}${r.skipped ? ` (${r.skipped} skipped)` : ''}.`);
  else if (cmd === 'add') console.log(r.imported === 1 ? `Saved. Agents can now sign in to ${origin} as ${username}.` : 'Not saved: give the site as https://host, and a username.');
  else if (cmd === 'remove') console.log(r.removed ? `Removed ${username} on ${origin}.` : `No saved login for ${username} on ${origin}.`);
  else if (cmd === 'unlock') console.log('The vault is open again.');
  else console.log(out.trim());
  process.exit(0);
});
c.on('connect', async () => {
  c.write(JSON.stringify(cmd === 'remove' ? { cmd, origin, username } : { cmd: cmd === 'add' ? 'import' : cmd }) + '\n');
  if (cmd === 'import') { for await (const chunk of process.stdin) c.write(chunk); }
  if (cmd === 'add') {
    let ok = false; try { ok = new URL(origin).origin === origin; } catch {}
    if (!ok || !username) { console.error('add <site exactly as https://host[:port]> <username> [label]'); process.exit(1); }
    let secret = ''; for await (const chunk of process.stdin) secret += chunk;
    if (!secret) { console.error('no password given'); process.exit(1); }
    c.write(JSON.stringify({ origin, username, tag, secret }) + '\n');
  }
  c.end();
});
