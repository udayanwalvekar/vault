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
import { join } from 'node:path';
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
const rows = (file, sql) => { const db = new DatabaseSync(new URL(pathToFileURL(file).href + '?immutable=1'), { readOnly: true }); try { return db.prepare(sql).all(); } catch { return []; } finally { db.close(); } };

// A card number that is one: 12 to 19 digits whose check sum is right (the Luhn sum every card number carries).
export const cardNumber = s => { const d = String(s).replace(/[ -]/g, ''); if (!/^\d{12,19}$/.test(d)) return null; let sum = 0; for (let i = 0; i < d.length; i++) { let n = +d[d.length - 1 - i]; if (i % 2) { n *= 2; if (n > 9) n -= 9; } sum += n; } return sum % 10 ? null : d; };
export const network = d => /^4/.test(d) ? 'Visa' : /^(5[1-5]|2[2-7])/.test(d) ? 'Mastercard' : /^3[47]/.test(d) ? 'American Express' : /^(60|65|81|82|508)/.test(d) ? 'RuPay' : /^35/.test(d) ? 'JCB' : /^3[068]/.test(d) ? 'Diners Club' : 'Card';
// Chrome's lock on one value, opened: null when it is not Chrome's "v10" or the key does not fit.
export function unlock(blob, key) {
  const raw = Buffer.from(blob || []); if (raw.subarray(0, 3).toString() !== 'v10') return null;
  try { const d = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20)); return Buffer.concat([d.update(raw.subarray(3)), d.final()]).toString('utf8') || null; } catch { return null; }
}
export const chromeKey = pass => pbkdf2Sync(pass, 'saltysalt', 1003, 16, 'sha1');

// Every card in those files: { shown: what the owner is shown, fields } or { shown, unreadable: true }.
export function cards(key, from = files()) {
  const out = [];
  for (const f of from) {
    const codes = new Map(rows(f, 'select guid, value_encrypted from local_stored_cvc').map(r => [r.guid, r.value_encrypted]));
    for (const c of rows(f, 'select guid, name_on_card, expiration_month, expiration_year, card_number_encrypted from credit_cards order by use_count desc')) {
      const number = cardNumber(unlock(c.card_number_encrypted, key) || ''), holder = plain(c.name_on_card).slice(0, 200), code = unlock(codes.get(c.guid), key);
      if (!number) { out.push({ shown: `A card${holder ? ' of ' + holder : ''}`, unreadable: true }); continue; }
      const m = Number(c.expiration_month), y = Number(c.expiration_year), fields = { number, ...(m >= 1 && m <= 12 && y >= 2000 ? { expiry: `${String(m).padStart(2, '0')}/${y}` } : {}), ...(code && /^\d{3,4}$/.test(code) ? { 'security code': code } : {}), ...(holder ? { 'name on card': holder } : {}) };
      out.push({ shown: `${network(number)} ending ${number.slice(-4)}${holder ? ', ' + holder : ''}${fields.expiry ? ', expires ' + fields.expiry : ''}${fields['security code'] ? ', with its security code' : ', no security code in Chrome'}`, fields });
    }
  }
  return out;
}
// Every address: Chrome keeps the street as one value of one to three lines (the first line here, the rest joined into
// the second), the country as two letters (its English name here), and a phone number with its country's code (left
// out here for India's +91, since a ten-digit box is what forms there have; any other keeps its code, without the +).
export function addresses(from = files()) {
  const out = [], region = new Intl.DisplayNames(['en'], { type: 'region' });
  for (const f of from) {
    const parts = new Map(); for (const t of rows(f, "select guid, type, value from address_type_tokens where value != ''")) { if (!parts.has(t.guid)) parts.set(t.guid, new Map()); parts.get(t.guid).set(Number(t.type), String(t.value)); }
    for (const a of rows(f, 'select guid from addresses order by use_count desc')) {
      const p = parts.get(a.guid); if (!p) continue;
      const lines = (p.get(PART.street) || '').split('\n').map(plain).filter(Boolean), code = (p.get(PART.country) || '').toUpperCase();
      let country = ''; try { country = /^[A-Z]{2}$/.test(code) ? region.of(code) : plain(code); } catch { country = code; }
      let phone = plain(p.get(PART.phone)).replace(/[^\d +.-]/g, '').trim(); if (/^\+91[ -]?/.test(phone) && phone.replace(/\D/g, '').length === 12) phone = phone.replace(/^\+91[ -]?/, ''); phone = phone.replace(/^\+/, '');
      const fields = { 'full name': plain(p.get(PART.full)) || plain(`${p.get(PART.first) || ''} ${p.get(PART.last) || ''}`), phone, 'line 1': lines[0] || '', 'line 2': lines.slice(1).join(', '), city: plain(p.get(PART.city)), state: plain(p.get(PART.state)), 'PIN code': plain(p.get(PART.zip)).replace(/[^A-Za-z0-9 -]/g, ''), country };
      for (const k of Object.keys(fields)) { fields[k] = fields[k].slice(0, 200); if (!fields[k]) delete fields[k]; }
      if (!fields['line 1'] && !fields.city) continue;
      out.push({ shown: [fields['line 1'], fields.city].filter(Boolean).join(', ') + (fields['full name'] ? ` (${fields['full name']})` : ''), fields });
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
    if (!files().some(f => rows(f, 'select guid from credit_cards').length)) { say('Chrome has no cards saved on this Mac.\n'); process.exit(0); }
    const pass = process.env.CHROME_SAFE_STORAGE_TEST ?? await new Promise((resolve, reject) => execFile('/usr/bin/security', ['find-generic-password', '-w', '-s', 'Chrome Safe Storage'], (e, out) => e ? reject(e) : resolve(out.replace(/\n$/, '')))).catch(() => fail('macOS did not give the Chrome key (was the prompt allowed?). Nothing was brought in'));
    list = cards(chromeKey(pass));
  } else list = addresses();
  if (!list.length) { say(`Chrome has no ${what} saved on this Mac.\n`); process.exit(0); }
  const one = what === 'cards' ? 'card' : 'address', category = what === 'cards' ? 'Card' : 'Address';
  say(`Chrome has ${list.length} ${list.length === 1 ? one : what}. Give each a name you will know it by (like "${what === 'cards' ? 'HDFC card' : 'Home address'}"), or press Enter to leave it out.\n`);
  let n = 0;
  for (const item of list) {
    if (item.unreadable) { say(`${item.shown}: Chrome's copy of its number could not be read, so it is left out.\n`); continue; }
    for (;;) {
      say(`${item.shown}\n  Name for this ${one} (Enter skips it): `);
      const name = hear().trim();
      if (!name) break;
      if (name.length > 60 || name === '-' || name.toLowerCase() === 'off' || /[\p{Cc}\p{Cf}]/u.test(name)) { say('  A name of up to 60 characters, please.\n'); continue; }
      if (names.has(name.toLowerCase())) { say(`  "${name}" is in Vault already, and nothing there is replaced. Another name?\n`); continue; }
      names.add(name.toLowerCase()); process.stdout.write(JSON.stringify({ name, kind: category, fields: item.fields }) + '\n'); n++; break;
    }
  }
  closeSync(tty);
  if (!n) console.error('Nothing was named, so nothing was brought in.');
}
