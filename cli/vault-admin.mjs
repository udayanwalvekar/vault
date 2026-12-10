#!/usr/bin/env node
// The owner's tool, never for agents. It talks to the gateway's owner channel, inside the vault folder that only
// the vault account (and root) can enter. You don't run it directly: `vault add`, `vault import`, `vault 2fa`,
// `vault list`, `vault remove` and `vault unlock` run it for you as the vault account, after your Mac password or Touch ID.
//   import                              JSON lines on stdin: { origin, username, secret[, tag] }
//   add <origin> <username> [label]     the secret on stdin, never as an argument
//   2fa <origin> <username> [off]       the authenticator key on stdin (or off: forget it)
//   remove <origin> <username> | list | unlock | status
import net from 'node:net';
import { join } from 'node:path';

const [cmd, origin, username, tag] = process.argv.slice(2);
const off = cmd === '2fa' && tag === 'off';
const DIR = process.env.VAULT_DIR;
if (!DIR) { console.error('set VAULT_DIR (no default, so nothing is sent to the wrong vault)'); process.exit(1); }
if (!['import', 'add', '2fa', 'remove', 'list', 'unlock', 'status'].includes(cmd)) { console.log('usage: vault-admin import | add <origin> <username> [label] | 2fa <origin> <username> [off] | remove <origin> <username> | list | unlock | status'); process.exit(1); }

const c = net.createConnection(join(DIR, 'admin.sock'));
c.on('error', e => { console.error('cannot reach the vault gateway: ' + e.message); process.exit(2); });
let out = ''; c.on('data', d => out += d);
c.on('end', () => {
  let r; try { r = JSON.parse(out); } catch { console.error('vault: no answer from the gateway'); process.exit(1); }
  if (r.error) { console.error('vault: ' + r.error); process.exit(1); }
  const n = (k, one) => `${k} ${one}${k === 1 ? '' : 's'}`;
  // Names come from Chrome's files and the command line: no control characters reach your terminal.
  const clean = t => String(t ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '?');
  if (cmd === 'list') {
    if (!r.logins.length) console.log('No saved logins yet. vault add or vault import puts some in.');
    for (const e of r.logins.sort((a, b) => a.site.localeCompare(b.site))) console.log(`${clean(e.site)}  ${clean(e.username)}${e.label ? '  [' + clean(e.label) + ']' : ''}${e.twoStep ? '  + authenticator code' : ''}`);
    if (r.logins.length) console.log(`\n${n(r.logins.length, 'login')}. Passwords are never shown.`);
  }
  else if (cmd === 'import') console.log(`Saved ${n(r.imported, 'login')} from ${n(r.sites, 'site')}${r.skipped ? ` (${r.skipped} skipped)` : ''}.`);
  else if (cmd === 'add') console.log(r.imported === 1 ? `Saved. Agents can now sign in to ${clean(origin)} as ${clean(username)}.` : 'Not saved: give the site as https://host, and a username.');
  else if (cmd === 'remove') console.log(r.removed ? `Removed ${clean(username)} on ${clean(origin)}.` : `No saved login for ${clean(username)} on ${clean(origin)}.`);
  else if (cmd === '2fa' && off) console.log(r.removed ? `Vault no longer types authenticator codes for ${clean(username)} on ${clean(origin)}.` : `No authenticator key was saved for ${clean(username)} on ${clean(origin)}.`);
  else if (cmd === '2fa') console.log(`Saved. When ${clean(origin)} asks ${clean(username)} for a code, Vault types it.\n`
    + `If the site asks for a code to finish turning it on, type ${r.code.replace(/^(\d{3})(\d+)$/, '$1 $2')} (good for ${r.left} more seconds).`);
  else if (cmd === 'unlock') console.log('The vault is open again.');
  else console.log(out.trim());
  process.exit(0);
});
c.on('connect', async () => {
  c.write(JSON.stringify(cmd === 'remove' ? { cmd, origin, username } : cmd === '2fa' ? { cmd, origin, username, off } : { cmd: cmd === 'add' ? 'import' : cmd }) + '\n');
  if (cmd === 'import') { for await (const chunk of process.stdin) c.write(chunk); }
  if (cmd === 'add') {
    let ok = false; try { ok = new URL(origin).origin === origin; } catch {}
    if (!ok || !username) { console.error('add <site exactly as https://host[:port]> <username> [label]'); process.exit(1); }
    let secret = ''; for await (const chunk of process.stdin) secret += chunk;
    if (!secret) { console.error('no password given'); process.exit(1); }
    c.write(JSON.stringify({ origin, username, tag, secret }) + '\n');
  }
  if (cmd === '2fa' && !off) {
    let key = ''; for await (const chunk of process.stdin) key += chunk;
    if (!key.trim()) { console.error('no key given'); process.exit(1); }
    c.write(JSON.stringify({ key }) + '\n');
  }
  c.end();
});
