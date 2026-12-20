// Checks for the Chrome sorter: risky kinds of site stay out, everyday ones go in, http never goes in.
//   node test/sites.mjs
import { groupOf, GROUP_INFO, goesIn, siteOf, pick } from '../cli/sites.mjs';

const want = {
  'https://www.hdfcbank.com': 'money', 'https://paypal.com': 'money', 'https://www.coinbase.com': 'money', 'https://onlinesbi.sbi': 'money',
  'https://www.irs.gov': 'gov', 'https://incometax.gov.in': 'gov', 'https://app.docusign.com': 'gov',
  'https://accounts.google.com': 'google', 'https://www.youtube.com': 'google',
  'https://appleid.apple.com': 'reset', 'https://github.com': 'reset', 'https://login.microsoftonline.com': 'reset', 'https://dash.cloudflare.com': 'reset',
  'https://admin.example.com': 'admin', 'https://acme.atlassian.net': 'admin', 'https://10.0.0.1': 'admin',
  'https://www.linkedin.com': 'people', 'https://x.com': 'people', 'https://app.slack.com': 'people', 'https://calendly.com': 'people',
  'https://ads.tiktok.com': 'ads',
  'https://www.amazon.in': 'shop', 'https://www.airbnb.com': 'shop', 'https://www.swiggy.com': 'shop',
  'https://www.indeed.com': 'private', 'https://canvas.stanford.edu': 'private',
  'http://old.example.com': 'http', 'http://localhost:3000': 'http', 'https://localhost': 'admin',
  'https://outlook.office365.com': 'reset', 'https://webmail.example.net': 'reset', 'https://mail.zoho.in': 'reset', 'https://login.yahoo.co.jp': 'reset',
  'https://www.icicidirect.com': 'money', 'https://www.hsbc.co.in': 'money', 'https://www.binance.us': 'money',
  'https://gitlab.example.com': 'admin', 'https://jenkins.corp.example': 'admin', 'https://www.ovh.com': 'reset', 'https://app.supabase.co': 'reset',
  'https://www.notion.so': 'everyday', 'https://www.figma.com': 'everyday', 'https://www.nytimes.com': 'everyday', 'https://www.wikipedia.org': 'everyday',
};
let bad = 0;
for (const [o, g] of Object.entries(want)) { const got = groupOf(o); if (got !== g) { bad++; console.log(`FAIL ${o}: ${got}, want ${g}`); } }
const wpAdmin = groupOf('https://blog.example.com', '/wp-admin/');
if (wpAdmin !== 'admin') { bad++; console.log('FAIL wp-admin path: ' + wpAdmin); }
const ins = Object.entries(GROUP_INFO).filter(([, g]) => g.goesIn).map(([id]) => id);
if (ins.join() !== 'everyday') { bad++; console.log('FAIL only everyday sites go in: ' + ins); }
for (const g of ['money', 'google', 'reset', 'gov', 'admin', 'people', 'shop', 'ads', 'private', 'everyday']) if (!goesIn(g, true)) { bad++; console.log('FAIL --all should take ' + g); }
if (goesIn('http', true)) { bad++; console.log('FAIL --all must still leave http out'); }
if (goesIn('money') || !goesIn('everyday')) { bad++; console.log('FAIL default import changed'); }
for (const [h, s] of [['www.linkedin.com', 'linkedin.com'], ['premium.linkedin.com', 'linkedin.com'], ['www.amazon.in', 'amazon.in'], ['netbanking.hdfcbank.co.in', 'hdfcbank.co.in'], ['www.bbc.co.uk', 'bbc.co.uk'], ['evil.example', 'evil.example']]) if (siteOf(h) !== s) { bad++; console.log(`FAIL siteOf ${h}: ${siteOf(h)}`); }
// Which logins go in (pick). Blobs stand for Chrome's encrypted values: the same password always gives the same blob.
const R = (origin, user, blob) => ({ origin, user, blob });
const rowsIn = [
  R('https://www.notion.so', 'me@mail.com', 'P1'), R('https://www.paypal.com', 'me@mail.com', 'P1'),   // reused with a bank-kind site
  R('https://www.figma.com', 'me@mail.com', 'P2'), R('https://www.canva.com', 'me@mail.com', 'P2'),   // reused on two everyday sites
  R('https://workspace.google.com', 'hello@me.co', 'P3'),                                            // Google account saved on the sign-up page
  R('https://accounts.google.com', 'me@gmail.com', 'P4'), R('https://myaccount.google.com', 'me@gmail.com', 'P5'),   // real sign-in row wins
  R('https://sites.google.com', 'nickname', 'P6'),                                                   // not an email: no copy for the sign-in page
  R('http://old.example.com', 'me@mail.com', 'P7'), R(null, 'me@mail.com', 'P8'),                    // http and app rows never go in
];
const keepOf = all => new Set(rowsIn.map(r => r.origin).filter(o => o && goesIn(groupOf(o), all)));
const has = (r, o, u, b) => r.logins.some(l => l.origin === o && l.username === u && (!b || l.blob === b));
const def = pick(rowsIn, keepOf(false), false), every = pick(rowsIn, keepOf(true), true);
const checks = [
  ['default: a password also saved on a bank-kind site stays out', !has(def, 'https://www.notion.so', 'me@mail.com')],
  ['default: a password reused on two everyday sites goes in', has(def, 'https://www.figma.com', 'me@mail.com') && has(def, 'https://www.canva.com', 'me@mail.com')],
  ['default: no Google login goes in', !def.logins.some(l => l.origin.includes('google'))],
  ['--all: reused passwords go in, bank-kind site too', has(every, 'https://www.notion.so', 'me@mail.com') && has(every, 'https://www.paypal.com', 'me@mail.com') && every.held === 0],
  ['--all: a Google password saved on the sign-up page also goes in for the sign-in page', has(every, 'https://accounts.google.com', 'hello@me.co', 'P3') && has(every, 'https://workspace.google.com', 'hello@me.co')],
  ['--all: the real sign-in row wins over a copy from another Google page', has(every, 'https://accounts.google.com', 'me@gmail.com', 'P4') && !has(every, 'https://accounts.google.com', 'me@gmail.com', 'P5')],
  ['--all: a Google row whose username is not an email gets no sign-in copy', !has(every, 'https://accounts.google.com', 'nickname')],
  ['--all: http and app rows never go in', !every.logins.some(l => !l.origin.startsWith('https://'))],
  ['--all: a non-Google login with an email gets no sign-in copy', !has(every, 'https://accounts.google.com', 'me@mail.com')],
  ['default: the held-back count is still kept', def.held === 1],
];
// The real accounts.google.com row wins in any order and any case; with no real row, the newest Google page wins.
const G = (rows) => pick(rows, new Set(rows.map(r => r.origin)), true).logins.filter(l => l.origin === 'https://accounts.google.com');
const g1 = G([R('https://myaccount.google.com', 'me@gmail.com', 'STALE'), R('https://accounts.google.com', 'Me@Gmail.com', 'REAL')]);
checks.push(['--all: the real sign-in row wins even when read later and in another case', g1.length === 1 && g1[0].blob === 'REAL']);
const g2 = G([{ ...R('https://workspace.google.com', 'me@co.com', 'OLD'), changed: 100 }, { ...R('https://myaccount.google.com', 'Me@co.com', 'NEW'), changed: 200 }]);
checks.push(['--all: with no real row, the password set most recently on a Google page wins', g2.length === 1 && g2[0].blob === 'NEW']);
const g3 = G([R('https://google.com.evil.co', 'me@gmail.com', 'X'), R('https://accounts.google.co.in', 'me@gmail.com', 'Y'), R('https://xgoogle.com', 'me@gmail.com', 'Z')]);
checks.push(['--all: lookalike hosts get no sign-in copy', g3.length === 0]);
for (const [name, ok] of checks) if (!ok) { bad++; console.log('FAIL ' + name); }
console.log(bad ? `${bad} failed` : `PASS all ${Object.keys(want).length + 20 + checks.length} sorter checks`); process.exit(bad ? 1 : 0);
