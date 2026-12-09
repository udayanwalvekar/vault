#!/usr/bin/env node
// Step 2 of `vault import`, run as the owner: reads JSON lines with Chrome's encrypted values on stdin, asks macOS
// once for the "Chrome Safe Storage" key (a prompt on the owner's screen), decrypts each value in memory, and
// writes JSON lines with the secret to stdout, which must be a pipe straight into `vault-admin import`.
// Chrome on macOS: "v10" + AES-128-CBC, key = PBKDF2-SHA1(safe-storage password, "saltysalt", 1003, 16), IV = 16 spaces.
import { execFile } from 'node:child_process';
import { createDecipheriv, pbkdf2Sync } from 'node:crypto';
import { fstatSync } from 'node:fs';
import readline from 'node:readline';

if (!fstatSync(1).isFIFO()) { console.error('stdout must be a pipe into vault-admin import, never a terminal or a file'); process.exit(1); }
const pass = process.env.CHROME_SAFE_STORAGE_TEST ?? await new Promise((resolve, reject) =>
  execFile('/usr/bin/security', ['find-generic-password', '-w', '-s', 'Chrome Safe Storage'], (e, out) => e ? reject(new Error('macOS did not give the Chrome key (was the prompt allowed?)')) : resolve(out.replace(/\n$/, ''))));
const key = pbkdf2Sync(pass, 'saltysalt', 1003, 16, 'sha1');
const iv = Buffer.alloc(16, 0x20);
let ok = 0, bad = 0;
for await (const line of readline.createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const { origin, username, blob } = JSON.parse(line);
  const raw = Buffer.from(blob, 'base64');
  if (raw.subarray(0, 3).toString() !== 'v10') { bad++; continue; }
  try {
    const d = createDecipheriv('aes-128-cbc', key, iv);
    const secret = Buffer.concat([d.update(raw.subarray(3)), d.final()]).toString('utf8');
    if (!secret) { bad++; continue; }
    process.stdout.write(JSON.stringify({ origin, username, secret }) + '\n'); ok++;
  } catch { bad++; }
}
console.error(`decrypted ${ok}, skipped ${bad}`);
