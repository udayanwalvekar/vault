#!/usr/bin/env node
// The owner's tool, never for agents. It talks to the gateway's owner channel, inside the vault folder that only
// the vault account (and root) can enter. You don't run it directly: `vault add`, `vault import`, `vault 2fa`,
// `vault list`, `vault remove` and `vault unlock` run it for you as the vault account, after your Mac password or Touch ID.
//   import                              JSON lines on stdin: { origin, username, secret[, tag] }
//   add <origin> <username> [label]     the secret on stdin, never as an argument
//   same <origin> <saved origin>        the logins saved for one address of a site go in for another address of it too
//   how [<site> <way> <account|-> ...]  how the owner signs in to sites with no password to save; no arguments lists them
//   2fa <origin> <username> [off]       the authenticator key on stdin (or off: forget it)
//   codes [serve <host> <name> | from <host> <name> | stop]   authenticator codes between your Macs (from: pairing code on stdin)
//   share <origin> <port> | share <origin> off   a site the vault may hand, signed in, to your browser on that port
//   browser <port|chrome> [off]         a browser of yours the vault may sign in to directly
//   docs add <name> <whose> <until>     the number (one line), then the files as JSON from docs-files.mjs, on stdin
//   docs open|remove <name> <whose>     open: the document as JSON on stdout, for docs-files.mjs (never a terminal)
//   docs number <name> <whose>          the number on stdin, never as an argument
//   docs unnumbered [whose]             the documents with no number saved (of that owner), one a line: name, a tab, whose
//   docs add <name> <whose> <until> <category>   the same for any other item (a card, an address): it may have no files
//   docs set <name> <whose> <field>     one field of an item, on stdin, never as an argument
//   docs fields <name> <whose>          an item's fields, one a line: name, kind, hidden (0 or 1), saved (0 or 1), with tabs between
//   categories add <pays|plain> <name> <field>... | categories remove <name>
//   docs names                          every item's name, one a line; docs import: JSON lines from import-details.mjs on stdin
//   frames add|remove <https://host>    a payment company's form frame the vault may type into, in the owner's Chrome
//   remove <origin> <username> | list | unlock | status
import net from 'node:net';
import { join } from 'node:path';

const [cmd, origin, username, tag] = process.argv.slice(2);
const off = cmd === '2fa' && tag === 'off';
const DIR = process.env.VAULT_DIR;
if (!DIR) { console.error('set VAULT_DIR (no default, so nothing is sent to the wrong vault)'); process.exit(1); }
if (!['import', 'add', 'same', 'how', '2fa', 'codes', 'share', 'browser', 'docs', 'categories', 'frames', 'remove', 'list', 'unlock', 'status'].includes(cmd)) { console.log('usage: vault-admin import | add <origin> <username> [label] | same <origin> <saved origin> | how [<site> <way> <account|-> ...] | 2fa <origin> <username> [off] | codes [serve <host> <name> | from <host> <name> | stop] | share <origin> <port|off> | browser <port|chrome> [off] | docs add|open|remove|number <name> <whose> [until] | docs unnumbered | docs allow|allow-check <site> <whose> <name>...|off | docs set <name> <whose> <field> | docs fields <name> <whose> | categories add <pays|plain> <name> <field>... | categories remove <name> | frames add|remove <https://frame> <https://shop|-> | remove <origin> <username> | list | unlock | status'); process.exit(1); }
const [action, a1, a2, a3, a4] = ['codes', 'docs', 'categories', 'frames'].includes(cmd) ? process.argv.slice(3) : [];

// Names come from Chrome's files, the command line and agents: nothing that moves the cursor, breaks a line, reorders
// text, shows as blank or can't be seen reaches your terminal, or the window Vault shows you. The same characters the
// vault refuses in a new document's name (UNSEEN in gateway/server.mjs), each shown as a question mark.
const clean = t => String(t ?? '').replace(/[\p{Cc}\p{Cf}\p{Cn}\p{Co}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800\ufffc]|(?! )\p{Zs}/gu, '?');
const day = iso => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const c = net.createConnection(join(DIR, 'admin.sock'));
c.on('error', e => { console.error('cannot reach the vault gateway: ' + e.message); process.exit(2); });
const chunks = []; c.on('data', d => chunks.push(d));   // raw bytes, decoded once: a name can span two chunks
c.on('end', () => {
  const out = Buffer.concat(chunks).toString('utf8');
  let r; try { r = JSON.parse(out); } catch { console.error('vault: no answer from the gateway'); process.exit(1); }
  if (r.error) { console.error('vault: ' + clean(r.error)); process.exit(1); }
  const n = (k, one) => `${k} ${one}${k === 1 ? '' : 's'}`;
  if (cmd === 'list') {
    if (!r.logins.length) console.log('No saved logins yet. vault add or vault import puts some in.');
    const logins = r.logins.filter(e => !e.keyOnly), keys = r.logins.filter(e => e.shared);
    for (const e of logins.sort((a, b) => a.site.localeCompare(b.site))) console.log(`${clean(e.site)}  ${clean(e.username)}${e.label ? '  [' + clean(e.label) + ']' : ''}${e.twoStep ? '  + authenticator code' : e.fromOther ? '  + authenticator code from ' + clean(e.fromOther) : ''}`);
    if (logins.length) console.log(`\n${n(logins.length, 'login')}. Passwords are never shown.`);
    if (keys.length) {
      console.log(`\nAuthenticator keys this Mac shares with your other Macs:`);
      for (const e of keys.sort((a, b) => a.site.localeCompare(b.site))) console.log(`${clean(e.site)}  ${clean(e.username)}`);
    }
  }
  else if (cmd === 'import') console.log(`Saved ${n(r.imported, 'login')} from ${n(r.sites, 'site')}${r.skipped ? ` (${r.skipped} skipped)` : ''}.`);
  else if (cmd === 'add') console.log(r.imported === 1 ? `Saved. Agents can now sign in to ${clean(origin)} as ${clean(username)}.` : 'Not saved: give the site as https://host, and a username.');
  else if (cmd === 'same') console.log(`Copied ${n(r.copied, 'login')} from ${clean(r.from)} to ${clean(r.to)}: agents can now sign in on ${clean(r.to)} too. An authenticator key stays with the address it was saved for (vault 2fa adds it here).`);
  else if (cmd === 'how' && r.how) {
    if (!r.how.length) console.log('Nothing yet. Tell Vault how you sign in to a site that has no password to save:\n  vault how https://site.example google you@example.com\nThe ways: password, google, github, apple, microsoft, email, phone, owner (only you can), none (no account there).');
    for (const h of r.how.sort((a, b) => a.origin.localeCompare(b.origin))) console.log(`${clean(h.origin)}  ${clean(h.how)}${h.account ? '  ' + clean(h.account) : ''}${h.by === 'agent' ? `   (an agent's note, ${day(h.set)}: not confirmed by you)` : ''}`);
    if (r.how.length) console.log(`\n${n(r.how.length, 'site')}. Your agents hear this when they run vault login there. To confirm or correct an agent's note, say it yourself: vault how <site> <way> [account]. Forget one with: vault how <site> off`);
  }
  else if (cmd === 'how') console.log([r.saved ? `Saved how you sign in to ${n(r.saved, 'site')}: your agents hear it when they run vault login there.` : '', r.forgotten ? `Forgot ${n(r.forgotten, 'site')}.` : ''].filter(Boolean).join(' ') || 'Nothing changed.');
  else if (cmd === 'remove') console.log(r.removed ? `Removed ${clean(username)} on ${clean(origin)}.` : `No saved login for ${clean(username)} on ${clean(origin)}.`);
  else if (cmd === '2fa' && off) console.log(r.removed ? `Vault no longer types authenticator codes for ${clean(username)} on ${clean(origin)}.` : `No authenticator key was saved for ${clean(username)} on ${clean(origin)}.`);
  else if (cmd === '2fa') console.log((r.shared ? `Saved here, for your other Macs: when ${clean(origin)} asks ${clean(username)} for a code there, Vault gets it from this Mac.\n`
    : `Saved. When ${clean(origin)} asks ${clean(username)} for a code, Vault types it.\n`)
    + `If the site asks for a code to finish turning it on, type ${r.code.replace(/^(\d{3})(\d+)$/, '$1 $2')} (good for ${r.left} more seconds).`);
  else if (cmd === 'share' && username === 'off') console.log(r.stopped ? `Vault no longer hands ${clean(r.origin)} to another browser. What it handed over before stays signed in there: sign out in that browser to end it.` : `${clean(r.origin)} was not shared.`);
  else if (cmd === 'share') console.log(`Vault can now hand ${clean(r.allowed)}, signed in, to your browser on port ${r.port}. Its sub-sites may come along. Anything that can drive that browser is then signed in there as you. Stop it with: vault share ${clean(r.allowed)} off`);
  else if (cmd === 'browser' && origin === 'chrome' && username === 'off') console.log(r.stopped ? 'Vault no longer signs in inside your Chrome. You can remove the add-on at chrome://extensions. Sites already signed in there stay signed in.' : 'Your Chrome was not connected.');
  else if (cmd === 'browser' && origin === 'chrome') console.log(['Connect your Chrome to Vault (once):',
    '  1. In Chrome, open chrome://extensions and switch on Developer mode (top right).',
    `  2. Press Load unpacked and choose this folder: ${join(process.env.VAULT_APP || join(import.meta.dirname, '..'), 'addon')}`,
    `  3. Type this code on the page that opens (good for 10 minutes): ${r.pairing}`,
    '', 'After that Vault can sign in inside your Chrome when an agent asks. A program or add-on that can read your Chrome pages could read a password while Vault types it there. Google, money, government and email or cloud accounts never go there, and neither does a password Vault also holds for one of them. Stop it with: vault browser chrome off'].join('\n'));
  else if (cmd === 'browser' && username === 'off') console.log(r.stopped ? `Vault no longer signs in inside your browser on port ${clean(r.port)}. Sites already signed in there stay signed in.` : `Port ${clean(r.port)} was not allowed.`);
  else if (cmd === 'browser') console.log(`Vault can now sign in inside your browser on port ${r.allowed}, when an agent asks. Anything that can drive that browser could read a password while Vault types it there. Google, money, government and email or cloud accounts never go there, and neither does a password Vault also holds for one of them. Stop it with: vault browser ${r.allowed} off`);
  else if (cmd === 'unlock') console.log('The vault is open again.');
  else if (cmd === 'codes') console.log(codesText(r));
  else if (cmd === 'docs' && action === 'open') return process.stdout.write(out, () => process.exit(0));   // to docs-files.mjs (a pipe: wait until it is all out)
  else if (cmd === 'docs' && action === 'add' && r.kept) console.log(`${clean(a1)} (${clean(r.category)}) is in Vault already and stays as it is${r.files ? `, with its ${n(r.files, 'file')}` : ''}.`)
  else if (cmd === 'docs' && action === 'add' && r.category !== 'Document') console.log(`${r.replaced ? 'Replaced' : 'Saved'} ${clean(a1)}${a2 && a2 !== 'me' && a2 !== '-' ? ' for ' + clean(a2) : ''} (${clean(r.category)})${r.files ? `, with ${n(r.files, 'file')}` : ''}, sealed in the vault.`)
  else if (cmd === 'docs' && action === 'set') console.log(`${r.changed ? 'Changed' : 'Saved'} the ${clean(r.field)} of ${clean(r.name)}${r.whose ? ' for ' + clean(r.whose) : ''}.`)
  // One a line, for vault-root.sh to read: a name holds no tab and no line break.
  else if (cmd === 'docs' && action === 'names') { if (r.names.length) console.log(r.names.join('\n')); }
  else if (cmd === 'docs' && action === 'import') console.log([...r.saved.map(x => `Saved ${clean(x.name)} (${clean(x.category)}): ${x.fields.map(clean).join(', ')}${x.left_out.length ? `. Left out, not cut or changed to fit: ${x.left_out.map(clean).join(', ')}` : ''}.`),
    ...r.skipped.map(x => `Not saved: "${clean(x.name)}": ${clean(x.why)}.`),
    r.saved.length ? `\nSealed in the vault. Your agents see only these names. Vault types one into a form on a site you allowed it on: vault items allow https://site.example "${clean(r.saved[0].name)}"\nvault items open "<name>" shows you what was saved; vault items set "<name>" "<field>" changes one.`
      // Chrome keeps its own copies, as open to any program there as they were before.
      + (a1 === 'cards' ? '\nChrome still has its own copies of your cards, no safer there than before. To take them out of Chrome: open chrome://settings/payments there and delete them.' : '') : 'Nothing was brought in.'].join('\n'));
  // propose-check: for vault-root.sh, to show the owner in Vault's window (every value in full: the one place one is
  // shown, on their own screen). The seconds the window may stay up, then one line each; nothing else reads this.
  else if (cmd === 'docs' && action === 'propose-check') console.log([r.left, ...r.lines.map(clean)].join('\n'));
  else if (cmd === 'docs' && action === 'propose-drop') console.log(`Nothing was saved: ${clean(r.name)} is not in Vault.`);
  else if (cmd === 'docs' && action === 'propose') console.log(`Saved ${clean(r.name)} (${clean(r.category)}${r.whose ? ', ' + clean(r.whose) + "'s" : ''}): ${r.fields.map(clean).join(', ')}. Proposed by an agent, confirmed by you.`
    + (r.allowed ? `\nVault can now type it into forms on ${clean(r.allowed)} when an agent asks. Stop that with: vault items allow ${clean(r.allowed)} off` : `\nNothing types it anywhere yet: vault items allow https://site.example "${clean(r.name)}" says where.`)
    + (r.pays ? `\nIt counts as something that can pay (somebody else's account is where money is sent): in Vault's own browser an agent is stopped before any button is pressed on a site after it was typed.` : ''));
  else if (cmd === 'docs' && action === 'fields') console.log(r.fields.map(f => `${f.name}\t${f.type}\t${f.hidden ? 1 : 0}\t${f.saved ? 1 : 0}\t${f.byAgent ? 1 : 0}`).join('\n'));
  else if (cmd === 'categories' && action === 'add') console.log((r.created ? `Added the category ${clean(r.category)}: ${r.fields.map(clean).join(', ')}.` : r.added.length ? `Added to ${clean(r.category)}: ${r.added.map(clean).join(', ')}. Its fields now: ${r.fields.map(clean).join(', ')}.` : `${clean(r.category)}: no new field (its fields: ${r.fields.map(clean).join(', ')}).`)
    + (r.said === false ? `\nIts items cannot pay: no stop before a press, and in your Chrome they are typed for as long as you allow them.`
      : r.can_pay ? `\nIts items can pay${r.by_agent && r.said !== true ? ' (an agent added this category, so Vault counts it so until you say it cannot: vault categories add "' + clean(r.category) + '" --cannot-pay)' : ''}. In Vault's own browser an agent is stopped before a button is pressed on a site where one of them was just typed; in your own Chrome one is typed only within 15 minutes of your own Allow.` : '') + `\nSave something in it with: vault items add "<a name for it>" --category "${clean(r.category)}"`);
  // add-check: for vault-root.sh, to show the owner in Vault's window: the shop, then the frame's address. Or "known".
  else if (cmd === 'frames' && action === 'add-check') console.log(r.known ? 'known' : `${clean(r.on)}\n${clean(r.frame)}`);
  else if (cmd === 'frames') console.log(r.known ? `${clean(r.frame)} already counts on ${clean(r.on)}.` : r.added ? `Added ${clean(r.frame)} for ${clean(r.on)}. In your Chrome, Vault now types what you allowed on ${clean(r.on)} also into a box inside a frame from that address, when the frame sits directly below that shop's page. Whoever runs that address gets what is typed there. On other shops it counts for nothing. Take it back with: vault frames remove ${clean(r.frame)}`
    : r.removed ? `Removed ${clean(r.frame)}${r.on ? ' for ' + clean(r.on) : ''}: Vault types into no frame from that address there any more.` : `${clean(r.frame)} was not one you added.`);
  else if (cmd === 'categories') console.log(`Removed the category ${clean(r.removed)}${r.kept ? ` as far as it was yours: Vault starts with it, and ${r.kept} stay` : ''}.`);
  else if (cmd === 'docs' && action === 'add') console.log(`${r.replaced ? 'Replaced' : 'Saved'} ${clean(a1)}${a2 && a2 !== 'me' && a2 !== '-' ? ' for ' + clean(a2) : ''}: ${n(r.files, 'file')}${r.number ? ' and its number' : ''}, sealed in the vault. Open it with: vault docs open "${clean(a1)}"${a2 && a2 !== 'me' && a2 !== '-' ? ' --for "' + clean(a2) + '"' : ''}${r.kept_number ? `\nIt keeps the number saved for it before. If the number is new too: vault docs number "${clean(a1)}"${a2 && a2 !== 'me' && a2 !== '-' ? ' --for "' + clean(a2) + '"' : ''}` : ''}`);   // a command ends its line: a full stop after it would be copied into the name
  else if (cmd === 'docs' && action === 'number') console.log(`${r.changed ? 'Changed' : 'Saved'} the number on ${clean(r.name)}${r.whose ? ' for ' + clean(r.whose) : ''}, sealed in the vault. Agents never get it from Vault: it types the number into a form for them, on a site you allowed for this document. `
    + (r.sites.length ? `Allowed now: ${r.sites.map(clean).join(', ')}` : `None is allowed yet: vault docs allow https://site.example "${clean(r.name)}"`))
  // One a line, for vault-root.sh to read: a name holds no tab and no line break.
  else if (cmd === 'docs' && action === 'unnumbered') { if (r.documents.length) console.log(r.documents.map(d => `${d.name}\t${d.whose || 'me'}`).join('\n')); }
  // For vault-root.sh, to show the owner: the site, then each document as it would be saved, with whose it is. One a line.
  // For vault-root.sh, to show the owner: the site; then what the window has to say about it in Vault's own words (pays:
  // one of the items can pay; shared: the site is a checkout every shop of a payment company uses; plain: neither); then
  // each item as it would be saved, with its category and whose it is. One a line.
  else if (cmd === 'docs' && action === 'allow-check') console.log([r.allowed, [r.pays && 'pays', r.shared && 'shared'].filter(Boolean).join(' ') || 'plain', ...r.lines.map(clean)].join('\n'));
  else if (cmd === 'docs' && action === 'allow' && r.documents && r.kinds.some(k => k !== 'Document')) console.log(
    `Vault can now type what is saved under ${r.documents.map(d => '"' + clean(d) + '"').join(', ')} into forms on ${clean(r.allowed)} when an agent asks, and upload ${r.documents.length > 1 ? 'their' : 'its'} scans there. Agents never get any of it from Vault. What that site shows back afterwards, an agent on it can read. Stop it with: vault items allow ${clean(r.allowed)} off`
      + (r.shared ? `\n${clean(r.allowed)} is a checkout that every shop of that payment company uses: this allows them all.` : '')
      + (r.pays ? `\nOne of these can pay. In your Chrome it can be typed for the next ${r.chrome_minutes} minutes; after that Vault asks you again there. In Vault's own browser it can be typed until you take this back, and an agent is stopped before any button is pressed on that site after it was typed, and has to say you asked for that purchase.` : '')
      + (r.no_number?.length ? `\nNo number is saved yet for ${r.no_number.map(d => '"' + clean(d) + '"').join(', ')}. Save ${r.no_number.length > 1 ? 'them' : 'it'} with: vault items set "<name>"` : '')
      + ([...r.number_by_agent, ...r.fields_by_agent].length ? `\nSome of what is saved under ${[...new Set([...r.number_by_agent, ...r.fields_by_agent])].map(d => '"' + clean(d) + '"').join(', ')} was saved by an agent, not typed by you. Check it with vault items open "<name>", or type it yourself with vault items set "<name>" "<field>"` : ''));
  else if (cmd === 'docs' && action === 'allow') console.log(r.documents
    ? `Agents can now upload ${r.documents.map(d => '"' + clean(d) + '"').join(', ')} on ${clean(r.allowed)}, and have Vault type ${r.documents.length > 1 ? 'their numbers' : 'its number'} into a form there. They never get the file or the number from Vault. What that site shows back afterwards, an agent on it can read. Stop it with: vault docs allow ${clean(r.allowed)} off`
      + (r.no_number?.length ? `\nNo number is saved yet for ${r.no_number.map(d => '"' + clean(d) + '"').join(', ')}. Save ${r.no_number.length > 1 ? 'them' : 'it'} with: vault docs number` : '')
      + (r.number_by_agent?.length ? `\nThe number on ${r.number_by_agent.map(d => '"' + clean(d) + '"').join(', ')} was saved by an agent, not typed by you. Check it with vault docs open, or type it yourself with vault docs number "<name>"` : '')
      + (r.fields_by_agent?.length ? `\nSome of what is saved under ${r.fields_by_agent.map(d => '"' + clean(d) + '"').join(', ')} was saved by an agent, not typed by you. Check it with vault items open "<name>"` : '')
    : r.stopped ? `No document goes to ${clean(r.origin)} any more (${n(r.stopped, 'document')} stopped).` : `No document was allowed on ${clean(r.origin)}.`);
  else if (cmd === 'docs' && action === 'remove') console.log(`Removed ${clean(r.name)}${r.whose ? ' for ' + clean(r.whose) : ''} from the vault.`);
  else console.log(out.trim());
  process.exit(0);
});
c.on('connect', async () => {
  const rest = process.argv.slice(3);   // vault how: site, way, account (or -), again and again
  c.write(JSON.stringify(cmd === 'remove' ? { cmd, origin, username } : cmd === 'same' ? { cmd, origin, from: username }
    : cmd === 'how' ? (rest.length ? { cmd, entries: Array.from({ length: Math.ceil(rest.length / 3) }, (_, i) => ({ site: rest[3 * i], how: rest[3 * i + 1], account: rest[3 * i + 2] })) } : { cmd }) : cmd === '2fa' ? { cmd, origin, username, off }
    : cmd === 'share' ? (username === 'off' ? { cmd, origin, off: true } : { cmd, origin, port: username })
    : cmd === 'browser' ? { cmd, where: origin, off: username === 'off' }
    : cmd === 'codes' ? (['serve', 'from'].includes(action) ? { cmd, action, host: a1, name: a2 } : { cmd, action })
    : cmd === 'docs' && ['allow', 'allow-check'].includes(action) ? { asked: process.env.VAULT_ASKED === '1' || undefined, ...(a3 === 'off' && process.argv.length === 7 ? { cmd, action, site: a1, off: true } : { cmd, action, site: a1, whose: a2, names: process.argv.slice(6) }) }
    : cmd === 'docs' && action === 'unnumbered' ? { cmd, action, whose: a1 }
    : cmd === 'docs' && action === 'set' ? { cmd, action, name: a1, whose: a2, field: a3 }
    : cmd === 'frames' ? { cmd, action, site: a1, on: a2 }
    : cmd === 'categories' ? (action === 'add' ? { cmd, action, pays: a1, name: a2, specs: process.argv.slice(6) } : { cmd, action, name: a1 })
    : cmd === 'docs' && action === 'fields' ? { cmd, action, name: a1, whose: a2, field: a3 || undefined }
    : cmd === 'docs' && ['propose', 'propose-check', 'propose-drop'].includes(action) ? { cmd, action, id: a1, asked: process.env.VAULT_ASKED === '1' || undefined }
    : cmd === 'docs' && action === 'import' ? { cmd, action }   // (what follows "import" is only for the closing words here: cards or addresses)
    : cmd === 'docs' ? { cmd, action, name: a1, whose: a2, until: a3 && a3 !== '-' ? a3 : '', kind: a4, mode: process.argv[8] }
    : { cmd: cmd === 'add' ? 'import' : cmd }) + '\n');
  if (cmd === 'import') { for await (const chunk of process.stdin) c.write(chunk); }
  if (cmd === 'add') {
    let ok = false; try { ok = new URL(origin).origin === origin; } catch {}
    if (!ok || !username) { console.error('add <site exactly as https://host[:port]> <username> [label]'); process.exit(1); }
    let secret = ''; for await (const chunk of process.stdin) secret += chunk;
    if (!secret) { console.error('no password given'); process.exit(1); }
    c.write(JSON.stringify({ origin, username, tag, secret }) + '\n');
  }
  if (cmd === 'docs' && action === 'add') {
    // First line: the number (or an empty line). The rest: { files } from docs-files.mjs read, as the owner.
    const chunks = []; for await (const chunk of process.stdin) chunks.push(chunk);
    const all = Buffer.concat(chunks).toString('utf8'); const nl = all.indexOf('\n');
    let files = null; try { files = JSON.parse(all.slice(nl + 1)).files; } catch {}
    if (nl < 0 || !Array.isArray(files)) { console.error('vault: no files came through, so nothing was saved'); process.exit(1); }
    c.write(JSON.stringify({ number: all.slice(0, nl).trim(), files }) + '\n');
  }
  if (cmd === 'docs' && action === 'number') {
    let number = ''; for await (const chunk of process.stdin) number += chunk;
    c.write(JSON.stringify({ number: number.trim() }) + '\n');
  }
  if (cmd === 'docs' && action === 'import') { for await (const chunk of process.stdin) c.write(chunk); c.write('\n'); }
  if (cmd === 'docs' && action === 'set') {
    let value = ''; for await (const chunk of process.stdin) value += chunk;
    c.write(JSON.stringify({ value: value.trim() }) + '\n');
  }
  if (cmd === 'codes' && action === 'from') {
    let code = ''; for await (const chunk of process.stdin) code += chunk;
    c.write(JSON.stringify({ code: code.trim() }) + '\n');
  }
  if (cmd === '2fa' && !off) {
    let key = ''; for await (const chunk of process.stdin) key += chunk;
    if (!key.trim()) { console.error('no key given'); process.exit(1); }
    c.write(JSON.stringify({ key }) + '\n');
  }
  c.end();
});

// What `vault codes` says, for each of its four forms.
function codesText(r) {
  const time = iso => { try { return new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); } catch { return '?'; } };
  if (action === 'serve') return [
    'This Mac now keeps authenticator keys for your other Macs, over Tailscale.',
    '', 'On the Mac your agents use, run:', `  vault codes from ${clean(r.host)}`,
    'and type this pairing code when it asks (it works once, in the next 10 minutes):', `  ${clean(r.pairing)}`,
    '', r.keys ? `This Mac already shares ${r.keys} key${r.keys === 1 ? '' : 's'}. Add more with:` : 'Then save each site\'s key on this Mac:',
    '  vault 2fa https://site.example you@example.com',
    'Keys you save here from now on are the ones your other Macs can get codes for.'].join('\n');
  if (action === 'from') return `Paired with ${clean(r.paired)}. ` + (r.error ? `It did not answer yet: ${clean(r.error)}`
    : `It keeps ${r.keys} authenticator key${r.keys === 1 ? '' : 's'} for this Mac: when one of those sites asks for a code, Vault gets it from there.`)
    + '\nStop it any time with: vault codes stop (here, or on the other Mac).';
  if (action === 'stop') {
    const out = [];
    if (r.served) out.push(r.kept_for.length ? `This Mac no longer gives codes to ${r.kept_for.map(clean).join(', ')}.` : 'This Mac no longer keeps keys for another Mac.',
      'The keys saved here stay; vault 2fa <site> <you@…> off removes one.');
    if (r.from) out.push(`This Mac no longer gets codes from ${clean(r.from)}.`);
    return out.length ? out.join('\n') : 'Codes between your Macs were already off.';
  }
  const out = [];
  if (r.keeps) {
    const k = r.keeps;
    out.push(`This Mac shares ${k.keys} authenticator key${k.keys === 1 ? '' : 's'} with ${k.macs.length ? k.macs.map(m => `${clean(m.name)} (${clean(m.ip)}, paired ${day(m.added)}, ${m.codes_today} code${m.codes_today === 1 ? '' : 's'} given today)`).join(', ') : 'no Mac yet'}.`);
    if (k.pairing_open_minutes) out.push(`A pairing code is open for ${k.pairing_open_minutes} more minute${k.pairing_open_minutes === 1 ? '' : 's'}.`);
    if (!k.listening) out.push(`It is not reachable right now (${clean(k.host)}): is Tailscale on?`);
  }
  if (r.from) out.push(`This Mac gets codes from ${clean(r.from.name)} (${clean(r.from.host)}): ${r.from.keys} key${r.from.keys === 1 ? '' : 's'}` + (r.from.error ? `. Not answering: ${clean(r.from.error)}` : `, checked ${time(r.from.synced)}.`));
  return out.length ? out.join('\n') : 'Codes between your Macs are off.\nOn the Mac that should keep the keys: vault codes serve';
}
