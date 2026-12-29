#!/usr/bin/env node
// Step 2 of `vault import cards` and `vault import addresses`, run as the owner, in their own Terminal. It reads what
// Google Chrome saved besides passwords (its file "Web Data", opened read-only, as the owner): the cards with their
// security codes, or the addresses. A card's number and code are locked with the same key as Chrome's passwords, which
// macOS hands over after one prompt on the owner's screen. Each one is shown to the owner on their own screen (a card
// as its network, its last four digits and the name on it; an address as its first line and city), and they give it a
// name or skip it. What they named goes down a pipe, one JSON line each, straight into `vault-admin docs import`:
// nothing is written to disk and nothing but those lines to this program's output, which must be a pipe.
//   node cli/import-details.mjs cards|addresses      names that are taken already come in on stdin, one a line
// How Chrome keeps these (its own source, components/autofill and components/os_crypt, read 29 Dec 2026):
//   credit_cards: name_on_card, expiration_month, expiration_year, card_number_encrypted; local_stored_cvc: guid,
//   value_encrypted. Both locked as "v10" + AES-128-CBC, key = PBKDF2-SHA1(the Chrome Safe Storage password,
//   "saltysalt", 1003 rounds, 16 bytes), IV = 16 spaces, the text in UTF-8: as its saved passwords.
//   addresses: one row each; address_type_tokens: one row a part, plain text, `type` a number from field_types.h.
import { execFile } from 'node:child_process';
import { createDecipheriv, pbkdf2Sync } from 'node:crypto';
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync, realpathSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

const CHROME = join(homedir(), 'Library/Application Support/Google/Chrome');
// The parts of an address, by Chrome's own numbers (field_types.h).
const PART = { first: 3, last: 5, full: 7, phone: 14, city: 33, state: 34, zip: 35, country: 36, street: 77 };
const plain = t => String(t ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/ {2,}/g, ' ').trim();

export function files() {
  if (!existsSync(CHROME)) return [];
  return readdirSync(CHROME).filter(d => d === 'Default' || /^Profile \d+$/.test(d)).map(p => join(CHROME, p, 'Web Data')).filter(existsSync);
}
// immutable=1: read as a snapshot without taking Chrome's lock, so Chrome can stay open.
// null when the file could not be read that way (Chrome changed how it keeps these, or the file is damaged): that is
// said for the profile, never taken for "nothing saved". absent: a table that is not there is an empty one (the table of
// security codes is newer than the cards').
const rows = (file, sql, absent = false) => { let db; try { db = new DatabaseSync(new URL(pathToFileURL(file).href + '?immutable=1'), { readOnly: true }); return db.prepare(sql).all(); } catch (e) { return absent && /no such table/i.test(String(e?.message)) ? [] : null; } finally { try { db?.close(); } catch {} } };
const profile = file => basename(dirname(file));

// A card number that is one: 12 to 19 digits whose check sum is right (the Luhn sum every card number carries).
export const cardNumber = s => { const d = String(s).replace(/[ -]/g, ''); if (!/^\d{12,19}$/.test(d)) return null; let sum = 0; for (let i = 0; i < d.length; i++) { let n = +d[d.length - 1 - i]; if (i % 2) { n *= 2; if (n > 9) n -= 9; } sum += n; } return sum % 10 ? null : d; };
// Whose card, by how its number begins, the longest beginning first: only to show the owner which card it is. The
// ranges are Chromium's own (components/autofill/core/common/credit_card_number_validation.cc, read 29 Dec 2026), with
// RuPay's published ranges before them (Chromium knows no RuPay, and would call one beginning 65 a Discover). Where the
// beginning says nothing sure, it is just a "Card": a broad "60" once made a Discover card (6011) a RuPay.
export function network(d) {
  const n = k => Number(String(d).slice(0, k)), six = n(6), four = n(4), three = n(3), two = n(2);
  if ((six >= 508500 && six <= 508999) || (six >= 606985 && six <= 607984) || (six >= 608001 && six <= 608500) || (six >= 652150 && six <= 653149) || (six >= 817200 && six <= 820199)) return 'RuPay';
  if (four >= 2221 && four <= 2720) return 'Mastercard';
  if (four >= 3528 && four <= 3589) return 'JCB';
  if (four === 6011 || (three >= 644 && three <= 649)) return 'Discover';
  if ((three >= 300 && three <= 305) || three === 309 || [36, 38, 39].includes(two)) return 'Diners Club';
  if (two === 34 || two === 37) return 'American Express';
  if (two >= 51 && two <= 55) return 'Mastercard';
  if (two === 62) return 'UnionPay';
  if (two === 65) return 'Discover';
  return String(d)[0] === '4' ? 'Visa' : 'Card';
}
// Chrome's lock on one value, opened: null when it is not Chrome's "v10" or the key does not fit.
export function unlock(blob, key) {
  const raw = Buffer.from(blob || []); if (raw.subarray(0, 3).toString() !== 'v10') return null;
  try { const d = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20)); return Buffer.concat([d.update(raw.subarray(3)), d.final()]).toString('utf8') || null; } catch { return null; }
}
export const chromeKey = pass => pbkdf2Sync(pass, 'saltysalt', 1003, 16, 'sha1');

// Every card in those files: { shown: what the owner is shown, fields, left: what was left out and why } or
// { shown, unreadable: true }. The list's own .failed names the Chrome profiles whose file could not be read.
// Nothing is cut or changed to make it fit: what a field of Vault's would not hold as it is, is left out and said.
export function cards(key, from = files()) {
  const out = []; out.failed = [];
  for (const f of from) {
    const list = rows(f, 'select guid, name_on_card, expiration_month, expiration_year, card_number_encrypted from credit_cards order by use_count desc') ?? rows(f, 'select guid, name_on_card, expiration_month, expiration_year, card_number_encrypted from credit_cards');
    const codeRows = rows(f, 'select guid, value_encrypted from local_stored_cvc', true);
    if (!list) { out.failed.push(profile(f)); continue; }
    const codes = new Map((codeRows || []).map(r => [r.guid, r.value_encrypted]));
    for (const c of list) {
      const number = cardNumber(unlock(c.card_number_encrypted, key) || ''), holder = plain(c.name_on_card), has = codes.has(c.guid), code = unlock(codes.get(c.guid), key), left = [];
      if (!number) { out.push({ shown: `A card${holder ? ' of ' + holder.slice(0, 60) : ''}`, unreadable: true }); continue; }
      const m = Number(c.expiration_month), y = Number(c.expiration_year), okCode = !!code && /^\d{3,4}$/.test(code);
      if (holder.length > 200) left.push('name on card: longer than 200 characters');
      if ((has || codeRows === null) && !okCode) left.push('security code: Chrome\'s copy of it could not be read');
      if (!(m >= 1 && m <= 12 && y >= 2000)) left.push('expiry: Chrome has none that reads as a month and a four-digit year');
      const fields = { number, ...(m >= 1 && m <= 12 && y >= 2000 ? { expiry: `${String(m).padStart(2, '0')}/${y}` } : {}), ...(okCode ? { 'security code': code } : {}), ...(holder && holder.length <= 200 ? { 'name on card': holder } : {}) };
      out.push({ shown: `${network(number)} ending ${number.slice(-4)}${fields['name on card'] ? ', ' + holder : ''}${fields.expiry ? ', expires ' + fields.expiry : ''}${okCode ? ', with its security code' : has || codeRows === null ? ', its security code could not be read' : ', no security code in Chrome'}`, fields, left });
    }
  }
  return out;
}
// A phone number as a form's box takes it: its digits, with the country's code but for India's +91 (a ten-digit box is
// what forms there have). null when it is more than a number (an extension, "ext. 42" or "x42", or letters): taking the
// marks out would run the extension into the number, so such a one is left out and said.
export function phoneOf(raw) {
  const t = plain(raw); if (!t) return '';
  if (/[A-Za-z#;,*]/.test(t) || !/^\+?[\d ().-]+$/.test(t)) return null;
  let phone = t.replace(/[^\d+]/g, ''); if (/^\+91\d{10}$/.test(phone)) phone = phone.slice(3);
  return phone.replace(/^\+/, '');
}
// Every address: Chrome keeps the street as one value of one to three lines (the first line here, the rest joined into
// the second), the country as two letters (its English name here), and a phone number with its country's code.
export function addresses(from = files()) {
  const out = [], region = new Intl.DisplayNames(['en'], { type: 'region' }); out.failed = [];
  for (const f of from) {
    const tokens = rows(f, "select guid, type, value from address_type_tokens where value != ''"), list = rows(f, 'select guid from addresses order by use_count desc') ?? rows(f, 'select guid from addresses');
    if (!tokens || !list) { out.failed.push(profile(f)); continue; }
    const parts = new Map(); for (const t of tokens) { if (!parts.has(t.guid)) parts.set(t.guid, new Map()); parts.get(t.guid).set(Number(t.type), String(t.value)); }
    for (const a of list) {
      const p = parts.get(a.guid); if (!p) continue;
      const lines = (p.get(PART.street) || '').split('\n').map(plain).filter(Boolean), code = (p.get(PART.country) || '').toUpperCase(), left = [];
      let country = ''; try { country = /^[A-Z]{2}$/.test(code) ? region.of(code) : plain(code); } catch { country = code; }
      const phone = phoneOf(p.get(PART.phone)); if (phone === null) left.push('phone: it has an extension or letters, which a phone box does not take');
      const fields = { 'full name': plain(p.get(PART.full)) || plain(`${p.get(PART.first) || ''} ${p.get(PART.last) || ''}`), phone: phone || '', 'line 1': lines[0] || '', 'line 2': lines.slice(1).join(', '), city: plain(p.get(PART.city)), state: plain(p.get(PART.state)), 'PIN code': plain(p.get(PART.zip)).replace(/[^A-Za-z0-9 -]/g, ''), country };
      for (const k of Object.keys(fields)) { if (fields[k].length > 200) { left.push(`${k}: longer than 200 characters`); delete fields[k]; } else if (!fields[k]) delete fields[k]; }
      // No first line and no city: nothing to know it by. Said with what was left out of it and why, or that it has neither.
      if (!fields['line 1'] && !fields.city) { if (Object.keys(fields).length || left.length) out.push({ shown: `An address${fields['full name'] ? ' of ' + fields['full name'].slice(0, 60) : ''}`, unreadable: true, why: left.some(l => /^line 1/.test(l)) ? 'its first line is longer than Vault keeps, and it has no city' : `it has no first line and no city${left.length ? ' (left out of it: ' + left.join('; ') + ')' : ''}` }); continue; }
      out.push({ shown: [fields['line 1'], fields.city].filter(Boolean).join(', ') + (fields['full name'] ? ` (${fields['full name']})` : ''), fields, left });
    }
  }
  return out;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const what = process.argv[2], fail = m => { console.error('vault: ' + m); process.exit(1); };
  if (!['cards', 'addresses'].includes(what)) fail('import-details: cards or addresses');
  if (!fstatSync(1).isFIFO()) fail('this runs inside vault import: its output goes straight into the vault, never to a terminal or a file');
  let tty; try { tty = openSync('/dev/tty', 'r+'); } catch { fail(`run vault import ${what} in your own Terminal: it shows you each one and asks what to call it`); }
  const say = t => writeSync(tty, t), hear = () => { const b = Buffer.alloc(400); let s = ''; for (;;) { const n = readSync(tty, b, 0, b.length); if (n <= 0) break; s += b.toString('utf8', 0, n); if (s.includes('\n')) break; } return s.split('\n')[0].replace(/\r$/, ''); };
  let taken = ''; for await (const c of process.stdin) taken += c;
  const names = new Set(taken.split('\n').filter(Boolean).map(l => l.toLowerCase()));
  if (!files().length) { say('Google Chrome has saved nothing on this Mac.\n'); process.exit(0); }
  let list;
  if (what === 'cards') {
    const looked = files().map(f => rows(f, 'select guid from credit_cards'));
    if (!looked.some(r => r === null || r.length)) { say('Chrome has no cards saved on this Mac.\n'); process.exit(0); }

    const pass = process.env.CHROME_SAFE_STORAGE_TEST ?? await new Promise((resolve, reject) => execFile('/usr/bin/security', ['find-generic-password', '-w', '-s', 'Chrome Safe Storage'], (e, out) => e ? reject(e) : resolve(out.replace(/\n$/, '')))).catch(() => fail('macOS did not give the Chrome key (was the prompt allowed?). Nothing was brought in'));
    list = cards(chromeKey(pass));
  } else list = addresses();
  // A profile whose file could not be read is said by its name: it is not "nothing saved".
  for (const prof of list.failed) say(`Chrome's saved ${what} in its profile "${plain(prof)}" could not be read (Chrome may keep them another way now, or the file is damaged), so nothing from that profile is shown here.\n`);
  if (!list.length) { if (!list.failed.length) say(`Chrome has no ${what} saved on this Mac.\n`); process.exit(list.failed.length ? 1 : 0); }
  const one = what === 'cards' ? 'card' : 'address', category = what === 'cards' ? 'Card' : 'Address';
  say(`Chrome has ${list.length} ${list.length === 1 ? one : what}. Give each a name you will know it by (like "${what === 'cards' ? 'Main card' : 'Home address'}"), or press Enter to leave it out.\n`);
  let n = 0;
  for (const item of list) {
    if (item.unreadable) { say(`${item.shown}: ${item.why || 'Chrome\'s copy of its number could not be read'}, so it is left out.\n`); continue; }
    for (;;) {
      say(`${item.shown}\n${item.left.map(l => `  Left out, not changed to fit: ${l}.\n`).join('')}  Name for this ${one} (Enter skips it): `);
      const name = hear().trim();
      if (!name) break;
      if (name.length > 60 || name === '-' || name.toLowerCase() === 'off' || /[\p{Cc}\p{Cf}]/u.test(name)) { say('  A name of up to 60 characters, please.\n'); continue; }
      if (names.has(name.toLowerCase())) { say(`  "${name}" is in Vault already, and nothing there is replaced. Another name?\n`); continue; }
      names.add(name.toLowerCase()); process.stdout.write(JSON.stringify({ name, kind: category, fields: item.fields, left_out: item.left.map(l => l.split(':')[0]) }) + '\n'); n++; break;
    }
  }
  closeSync(tty);
  if (!n) console.error('Nothing was named, so nothing was brought in.');
}
