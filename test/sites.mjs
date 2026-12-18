// Checks for the Chrome sorter: risky kinds of site stay out, everyday ones go in, http never goes in.
//   node test/sites.mjs
import { groupOf, GROUP_INFO, goesIn, siteOf } from '../cli/sites.mjs';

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
console.log(bad ? `${bad} failed` : `PASS all ${Object.keys(want).length + 20} sorter checks`); process.exit(bad ? 1 : 0);
