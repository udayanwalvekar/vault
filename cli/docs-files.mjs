#!/usr/bin/env node
// Your side of `vault docs`. It runs as you (never as root or the vault account), so it reads only files you can read,
// and the copies it opens are yours. You don't run it directly: vault docs add and vault docs open do.
//   read <file>...   check each file (a PDF or a picture, 20 MB at most) and hand it to the vault as JSON on stdout
//   write            take an opened document from the vault (JSON on stdin), put it in a private folder, open it in
//                    Preview, and delete that folder after 30 minutes
import { writeFileSync, mkdtempSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { readDocFiles } from './docs-read.mjs';
import { spawn, spawnSync } from 'node:child_process';

const EXT = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/heic': '.heic', 'image/webp': '.webp', 'image/tiff': '.tiff', 'image/gif': '.gif' };
const MINUTES = Number(process.env.VAULT_DOCS_MINUTES) || 30;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
const fail = m => { console.error('vault: ' + m); process.exit(1); };

const [mode, ...paths] = process.argv.slice(2);

if (mode === 'read') {
  let files; try { files = readDocFiles(paths); } catch (e) { fail(e.message); }
  process.stdout.write(JSON.stringify({ files }) + '\n');
}
else if (mode === 'write') {
  const chunks = []; for await (const c of process.stdin) chunks.push(c);
  let d; try { d = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { process.exit(1); }   // the vault already said why
  if (!d || !Array.isArray(d.files) || !d.files.length) process.exit(1);
  const clean = t => String(t ?? '').replace(CONTROL, '?');
  // A private folder only you can open, named so you can find it in Preview's title bar.
  const dir = mkdtempSync('/tmp/vault-docs-'); chmodSync(dir, 0o700);
  const base = clean(d.name).replace(/[/:]/g, '-').trim() || 'document';
  const out = d.files.map((f, i) => {
    const file = join(dir, `${base}${d.files.length > 1 ? ' ' + (i + 1) : ''}${EXT[f.type] || ''}`);
    writeFileSync(file, Buffer.from(String(f.b64), 'base64'), { mode: 0o600 });
    return file;
  });
  if (process.env.VAULT_DOCS_TEST === '1') console.log('Folder: ' + dir);   // tests: nothing pops up on the screen
  else spawnSync('/usr/bin/open', out, { stdio: 'ignore' });
  // Deleted by itself, even if this terminal closes. It watches the clock, not a timer, so a closed lid doesn't stretch
  // the 30 minutes. A restart empties /tmp anyway.
  spawn('/bin/sh', ['-c', 'end=$(( $(date +%s) + $1 )); while [ "$(date +%s)" -lt "$end" ]; do sleep 2; done; rm -rf "$0"', dir, String(Math.round(MINUTES * 60))],
    { detached: true, stdio: 'ignore' }).unref();
  console.log(`Opened ${clean(d.name)}${d.whose ? ' for ' + clean(d.whose) : ''}: ${out.length} file${out.length === 1 ? '' : 's'}.`);
  // The number goes to your screen only, never to the command's output, where a program that ran it could read it.
  if (d.number) {
    if (process.env.VAULT_DOCS_TEST === '1') console.log(`Number: ${clean(d.number)}`);
    else { try { writeFileSync('/dev/tty', `Number: ${clean(d.number)}\n`); } catch { console.log('Its number is saved; run this in your own Terminal to see it.'); } }
  }
  if (d.until) console.log(`Valid until ${clean(d.until)}.`);
  console.log(`The copies delete themselves in ${MINUTES} minutes. To keep one, use File > Export in Preview.`);
}
else fail('docs-files: read <file>... | write');
