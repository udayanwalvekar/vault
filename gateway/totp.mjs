// Authenticator codes (TOTP, RFC 6238): the same digits an authenticator app shows, made from the key a site gives
// when you turn on two-step sign-in. The key is sealed in the vault like a password; only the gateway makes codes.
import { createHmac } from 'node:crypto';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

// "JBSW Y3DP EHPK 3PXP", any case, spaces, dashes and padding allowed. Null if it isn't base32.
export function base32(s) {
  const clean = String(s ?? '').toUpperCase().replace(/[\s-]/g, '').replace(/=+$/, '');
  if (!clean || /[^A-Z2-7]/.test(clean)) return null;
  let bits = 0, val = 0; const out = [];
  for (const ch of clean) {
    val = ((val << 5) | B32.indexOf(ch)) & 0xffff; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

// What the owner pastes: the key itself, or the otpauth://totp/... link a QR code holds. Null if it's neither.
export function parseKey(input) {
  const t = String(input ?? '').trim();
  let secret = t, algorithm = 'SHA1', digits = 6, period = 30;
  if (/^otpauth:/i.test(t)) {
    let u; try { u = new URL(t); } catch { return null; }
    if (u.host.toLowerCase() !== 'totp') return null;   // counter-based (hotp) keys are not supported
    secret = u.searchParams.get('secret') || '';
    algorithm = (u.searchParams.get('algorithm') || 'SHA1').toUpperCase();
    digits = Number(u.searchParams.get('digits') || 6);
    period = Number(u.searchParams.get('period') || 30);
  }
  const key = base32(secret);
  if (!key || key.length < 10) return null;
  if (!['SHA1', 'SHA256', 'SHA512'].includes(algorithm) || ![6, 7, 8].includes(digits) || !(Number.isInteger(period) && period >= 15 && period <= 120)) return null;
  return { secret: secret.toUpperCase().replace(/[\s-]/g, '').replace(/=+$/, ''), algorithm, digits, period };
}

// The code for a moment in time, and how many seconds it has left.
export function totp({ secret, algorithm = 'SHA1', digits = 6, period = 30 }, at = Date.now()) {
  const counter = Math.floor(at / 1000 / period);
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac(algorithm.toLowerCase(), base32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = (((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 10 ** digits;
  return { code: String(n).padStart(digits, '0'), left: period - (Math.floor(at / 1000) % period) };
}
