// Checks for authenticator codes: the RFC 6238 test vectors (SHA-1, SHA-256, SHA-512), and what the owner may paste.
//   node test/totp.mjs
import { totp, parseKey, base32 } from '../gateway/totp.mjs';

const R = []; const ok = (n, c, d = '') => { R.push(c); console.log((c ? 'PASS ' : 'FAIL ') + n + (d ? '  ' + d : '')); };
const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const enc = buf => { let bits = 0, val = 0, out = ''; for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += A[(val >>> (bits - 5)) & 31]; bits -= 5; } val &= 255; } if (bits) out += A[(val << (5 - bits)) & 31]; return out; };

// RFC 6238, appendix B: 8 digits, 30-second steps, ASCII seeds.
const seeds = { SHA1: '12345678901234567890', SHA256: '12345678901234567890123456789012', SHA512: '1234567890123456789012345678901234567890123456789012345678901234' };
const vectors = [[59, '94287082', '46119246', '90693936'], [1111111109, '07081804', '68084774', '25091201'], [1111111111, '14050471', '67062674', '99943326'],
  [1234567890, '89005924', '91819424', '93441116'], [2000000000, '69279037', '90698825', '38618901'], [20000000000, '65353130', '77737706', '47863826']];
let bad = [];
for (const [t, ...want] of vectors) ['SHA1', 'SHA256', 'SHA512'].forEach((alg, i) => {
  const got = totp({ secret: enc(Buffer.from(seeds[alg])), algorithm: alg, digits: 8, period: 30 }, t * 1000).code;
  if (got !== want[i]) bad.push(`${alg}@${t}: ${got} != ${want[i]}`);
});
ok('RFC 6238 test vectors, SHA-1 / SHA-256 / SHA-512 (18 codes)', bad.length === 0, bad.join('; '));

const k = 'JBSWY3DPEHPK3PXP';   // the common documentation example key
ok('base32 round trip', enc(base32(k)) === k);
const spaced = parseKey('jbsw y3dp ehpk 3pxp');
ok('a key pasted in groups and lower case is read', spaced && spaced.secret === k && spaced.digits === 6 && spaced.period === 30 && spaced.algorithm === 'SHA1');
const link = parseKey('otpauth://totp/Example:me%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Example&algorithm=SHA256&digits=8&period=60');
ok('an otpauth:// link is read with its settings', link && link.secret === k && link.algorithm === 'SHA256' && link.digits === 8 && link.period === 60);
const left = totp({ secret: k }, 1000 * 1000).left;
ok('seconds left counts down within the step', left === 30 - (1000 % 30), String(left));
const refused = ['', 'not a key!', 'JBSWY3DP', 'otpauth://hotp/x?secret=JBSWY3DPEHPK3PXP&counter=1', 'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&algorithm=MD5',
  'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&digits=4', 'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&period=5', 'https://example.com/?secret=JBSWY3DPEHPK3PXP'];
const taken = refused.filter(x => parseKey(x) !== null);
ok('wrong things are refused: junk, too short, counter keys, unknown settings, a web link', taken.length === 0, taken.join(' | '));

const failed = R.filter(x => !x).length;
console.log(`\n${R.length - failed} of ${R.length} checks passed`);
process.exit(failed ? 1 : 0);
