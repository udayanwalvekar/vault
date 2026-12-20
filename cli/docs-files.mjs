#!/usr/bin/env node
// Your side of `vault docs`. It runs as you (never as root or the vault account), so it reads only files you can read,
// and the copies it opens are yours. You don't run it directly: vault docs add and vault docs open do.
//   read <file>...   check each file (a PDF or a picture, 20 MB at most) and hand it to the vault as JSON on stdout
//   write            take an opened document from the vault (JSON on stdin), put it in a private folder, open it in
//                    Preview, and delete that folder after 30 minutes
import { readFileSync, writeFileSync, mkdtempSync, statSync, chmodSync, realpathSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const TYPES = { '.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.heic': 'image/heic',
  '.webp': 'image/webp', '.tif': 'image/tiff', '.tiff': 'image/tiff', '.gif': 'image/gif' };
const EXT = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/heic': '.heic', 'image/webp': '.webp', 'image/tiff': '.tiff', 'image/gif': '.gif' };
const MAX_FILE = 20 << 20, MAX_ALL = 60 << 20, MAX_FILES = 10;
const MINUTES = Number(process.env.VAULT_DOCS_MINUTES) || 30;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
const fail = m => { console.error('vault: ' + m); process.exit(1); };

// What the first bytes say the file is, so a wrong file is caught before it is sealed.
function looksLike(type, b) {
  const at = (i, s) => b.subarray(i, i + s.length).toString('latin1') === s;
  switch (type) {
    case 'application/pdf': return at(0, '%PDF');
    case 'image/jpeg': return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    case 'image/png': return at(0, '\x89PNG');
    case 'image/gif': return at(0, 'GIF8');
    case 'image/webp': return at(0, 'RIFF') && at(8, 'WEBP');
    case 'image/heic': return at(4, 'ftyp');
    case 'image/tiff': return at(0, 'II*\x00') || at(0, 'MM\x00*');
  }
  return false;
}

const [mode, ...paths] = process.argv.slice(2);

if (mode === 'read') {
  if (!paths.length) fail('give at least one file');
  if (paths.length > MAX_FILES) fail(`at most ${MAX_FILES} files for one document`);
  let all = 0; const files = [];
  for (const p of paths) {
    let st; try { st = statSync(p); } catch { fail(`can't read ${p}`); }
    if (!st.isFile()) fail(`${p} is not a file`);
    const type = TYPES[extname(p).toLowerCase()];
    if (!type) fail(`${basename(p)}: only PDFs and pictures (jpg, png, heic, webp, tiff, gif) can be saved`);
    if (!st.size) fail(`${basename(p)} is empty`);
    if (st.size > MAX_FILE) fail(`${basename(p)} is over 20 MB`);
    all += st.size; if (all > MAX_ALL) fail('at most 60 MB in all for one document');
    const data = readFileSync(realpathSync(p));
    if (!looksLike(type, data)) fail(`${basename(p)} does not look like a ${extname(p).slice(1).toUpperCase()} file`);
    files.push({ name: basename(p).replace(CONTROL, '?').slice(0, 120), type, b64: data.toString('base64') });
  }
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
  // Deleted by itself, even if this terminal closes. A restart empties /tmp anyway.
  spawn('/bin/sh', ['-c', `sleep ${MINUTES * 60}; rm -rf "$0"`, dir], { detached: true, stdio: 'ignore' }).unref();
  console.log(`Opened ${clean(d.name)}${d.whose ? ' for ' + clean(d.whose) : ''}: ${out.length} file${out.length === 1 ? '' : 's'}.`);
  if (d.number) console.log(`Number: ${clean(d.number)}`);
  if (d.until) console.log(`Valid until ${clean(d.until)}.`);
  console.log(`The copies delete themselves in ${MINUTES} minutes. To keep one, use File > Export in Preview.`);
}
else fail('docs-files: read <file>... | write');
