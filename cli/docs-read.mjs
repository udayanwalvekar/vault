// Reads the files of a document as whoever runs it (you, or an agent running as you), checks each is a PDF or a
// picture of at most 20 MB, and returns them ready for the vault. Used by `vault docs add` and by docs-files.mjs.
import { openSync, readSync, fstatSync, closeSync, constants } from 'node:fs';
import { basename, extname } from 'node:path';

export const TYPES = { '.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.heic': 'image/heic',
  '.webp': 'image/webp', '.tif': 'image/tiff', '.tiff': 'image/tiff', '.gif': 'image/gif' };
const MAX_FILE = 20 << 20, MAX_ALL = 60 << 20, MAX_FILES = 10;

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

// -> [{ type, b64 }], or throws an Error whose message says what is wrong, in plain words.
export function readDocFiles(paths) {
  const no = m => { throw new Error(m); };
  if (!paths.length) no('give at least one file');
  if (paths.length > MAX_FILES) no(`at most ${MAX_FILES} files for one document`);
  let all = 0; const files = [];
  for (const p of paths) {
    const type = TYPES[extname(p).toLowerCase()];
    if (!type) no(`${basename(p)}: only PDFs and pictures (jpg, png, heic, webp, tiff, gif) can be saved`);
    // Opened once and read at most 20 MB from that one handle, so a file swapped in after the check is never read.
    let fd; try { fd = openSync(p, constants.O_RDONLY | constants.O_NONBLOCK); } catch { no(`can't read ${p}`); }
    try {
      if (!fstatSync(fd).isFile()) no(`${p} is not a file`);
      const buf = Buffer.alloc(MAX_FILE + 1); let n = 0, k;
      while (n < buf.length && (k = readSync(fd, buf, n, buf.length - n, null)) > 0) n += k;
      if (!n) no(`${basename(p)} is empty`);
      if (n > MAX_FILE) no(`${basename(p)} is over 20 MB`);
      all += n; if (all > MAX_ALL) no('at most 60 MB in all for one document');
      const data = buf.subarray(0, n);
      if (!looksLike(type, data)) no(`${basename(p)} does not look like a ${extname(p).slice(1).toUpperCase()} file`);
      files.push({ type, b64: data.toString('base64') });
    } finally { closeSync(fd); }
  }
  return files;
}
