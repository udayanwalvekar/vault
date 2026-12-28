// Handing over a site the vault is signed in to (vault share). The vault's own browser stays closed to everyone, so a
// job that must run in another browser of yours (your agents' own, say) can't use what the vault signed in to. For a site
// the owner allowed, and only to the one browser they named for it, the gateway copies that site's sign-in cookies
// across by itself. Never a password, never to an agent: the agent hears only that it was done.
// The other browser must be on this Mac (127.0.0.1), with its debugging port open.
import { randomBytes } from 'node:crypto';
import { chmodSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { groupOf, GROUP_INFO } from '../cli/sites.mjs';
import { okScheme } from './fill.mjs';

// Never handed over, whatever the owner's settings: money, government, and accounts that can reset all the others.
// Google also signs you out everywhere when its sign-in turns up in a second browser.
const NEVER = ['google', 'money', 'gov', 'reset'];

// The cookies a site's own page can use, out of everything the vault's browser holds: its host's own, and those of the
// domain above it (sub-sites share those, so they go along). A cookie kept apart per site (partitioned) goes only when
// it was kept for this site.
// Then each as the other browser takes it. A cookie with no dot in front of its domain belongs to that one host only: it
// is given by address, or Chrome would widen it to every sub-site.
export function siteCookies(cookies, origin) {
  const { hostname: host, protocol } = new URL(origin);
  const covers = d => d.startsWith('.') ? host === d.slice(1) || host.endsWith(d) : host === d;
  const keptHere = c => { if (c.partitionKeyOpaque) return false; if (!c.partitionKey) return true; try { return covers('.' + new URL(c.partitionKey.topLevelSite).hostname); } catch { return false; } };
  return cookies.filter(c => covers(c.domain) && keptHere(c)).map(c => {
    const p = { name: c.name, value: c.value, path: c.path, secure: c.secure, httpOnly: c.httpOnly };
    if (c.domain.startsWith('.')) p.domain = c.domain; else p.url = `${protocol}//${c.domain}${c.path}`;
    for (const k of ['sameSite', 'priority', 'sourceScheme', 'sourcePort', 'partitionKey']) if (c[k] !== undefined) p[k] = c[k];
    if (!c.session && c.expires > 0) p.expires = c.expires;
    return p;
  });
}

// "https://www.site.example/" as people paste it -> the exact site, or null. The one rule for what a site address is.
export function siteIn(text, allowLocal) {
  try { const u = new URL(text); return okScheme(u.origin, allowLocal) && !u.username && !u.password && !u.hostname.endsWith('.') ? u.origin : null; } catch { return null; }
}
// Names that many unrelated people put their own pages under: two addresses there are not "the same site".
const SHARED = /(^|\.)(github\.io|gitlab\.io|vercel\.app|netlify\.app|pages\.dev|workers\.dev|web\.app|firebaseapp\.com|herokuapp\.com|appspot\.com|run\.app|blogspot\.[a-z.]+|wordpress\.com|azurewebsites\.net|amazonaws\.com|cloudfront\.net|onrender\.com|fly\.dev|railway\.app|deno\.dev|glitch\.me|replit\.app|repl\.co|ngrok\.io|ngrok\.app|ngrok\.dev|ngrok-free\.app|ngrok-free\.dev|trycloudflare\.com|myshopify\.com|notion\.site|webflow\.io|framer\.app|wixsite\.com|weebly\.com|surge\.sh|r2\.dev|hf\.space|streamlit\.app|lovable\.app|supabase\.co|itch\.io|neocities\.org|tumblr\.com|substack\.com|gitbook\.io|readthedocs\.io|carrd\.co|zendesk\.com|freshdesk\.com|atlassian\.net|sharepoint\.com|azurestaticapps\.net|codesandbox\.io|csb\.app|stackblitz\.io|replit\.dev|bubbleapps\.io|squarespace\.com|pythonanywhere\.com|duckdns\.org|ts\.net|auth0\.com|okta\.com|github\.dev|windows\.net|azure\.com|ondigitalocean\.app|salesforce\.com|force\.com|on\.aws|awsapps\.com|b2clogin\.com|ciamlogin\.com|amazoncognito\.com|my\.site\.com|typeform\.com|ghost\.io|devtunnels\.ms|loca\.lt|googleusercontent\.com|cloudfunctions\.net|elasticbeanstalk\.com|bitbucket\.io|ddns\.net|sslip\.io|oktapreview\.com|onelogin\.com|cloudapp\.net|gitpod\.io|retool\.com)$/;
// Two addresses of one company (account.apple.com and appleid.apple.com): the same main name. That is the last two parts
// of the host, and three when the part before the last is three letters or fewer: under co.uk, uk.com, or.jp, eu.org and
// the like, strangers each have a name of their own. This also refuses two addresses of hp.com or x.com: the safe side.
// Under a two-letter country ending the same holds for the longer names people register under (school.nz, police.uk,
// firm.in), and one part more is needed where schools sit under a state (a.k12.ca.us, a.vic.edu.au). That last rule also
// refuses two addresses of a company called by a state's letters (wa.co.uk): the safe side again. A place name
// (tokyo.jp) is not known here, so two strangers under one still count as one site.
// Still a rough rule (the real one is the public list of shared suffixes). Never by a bare number address. A dot at the
// end of a name is the same name, so it is taken off first (a.github.io. is under github.io too).
const UNDER_COUNTRY = /^(?:co|com|net|org|gov|ac|edu|nic|res|gen|ind|firm|school|police|k12)$/, REGION = /^(?:k12|act|nsw|nt|qld|sa|tas|vic|wa)$/;
const mainOf = host => { const p = host.toLowerCase().split('.'), cc = (p[p.length - 1] || '').length === 2, two = p[p.length - 2] || '';
  return p.slice(two.length <= 3 || (cc && UNDER_COUNTRY.test(two)) ? (cc && REGION.test(p[p.length - 3] || '') ? -4 : -3) : -2).join('.'); };
export function sameSite(a, b) {
  try {
    const x = new URL(a), y = new URL(b), hx = x.hostname.replace(/\.+$/, ''), main = mainOf(hx);
    if (x.protocol !== y.protocol || /^[\d.]+$|:/.test(hx) || !main.includes('.') || SHARED.test(hx)) return false;
    return main === mainOf(y.hostname.replace(/\.+$/, ''));
  } catch { return false; }
}
// Other addresses of the same site that do have a saved login. The vault never types one of those here: it only says so.
export const savedFor = (store, origin) => [...new Set(store.index().filter(e => !e.keyOnly && e.origin !== origin && sameSite(origin, e.origin)).map(e => e.origin))].slice(0, 5);
export const refusal = origin => { const g = groupOf(String(origin).replace(/\.+(?=(:\d+)?$)/, ''));   // bank.example. is bank.example
  return NEVER.includes(g) ? `${origin} stays in the vault's own browser. ${GROUP_INFO[g].name}: ${GROUP_INFO[g].why}` : null; };

export class Share {
  constructor({ dir, allowLocal = false }) { this.file = join(dir, 'share.json'); this.allowLocal = allowLocal; }

  // A missing or damaged file means nothing is allowed; the owner's next change writes a good one.
  list() { try { const l = JSON.parse(readFileSync(this.file, 'utf8')); return Array.isArray(l) ? l.filter(e => e && typeof e.origin === 'string' && Number.isInteger(e.port)) : []; } catch { return []; } }
  save(list) {
    const tmp = this.file + '.new';
    writeFileSync(tmp, JSON.stringify(list, null, 1), { mode: 0o600 }); chmodSync(tmp, 0o600); renameSync(tmp, this.file);
  }
  // Checked against the lists again each time: a site added to them later stops being shared.
  find(origin) { return this.list().find(e => e.origin === origin && !refusal(e.origin)); }

  // Owner only.
  allow(site, port) {
    const origin = siteIn(site, this.allowLocal);
    if (!origin) return { error: 'give the site as https://host' };
    const n = Number(port); if (!Number.isInteger(n) || n < 1024 || n > 65535) return { error: 'give the other browser\'s debugging port, a number like 9222' };
    const no = refusal(origin); if (no) return { error: no };
    this.save([...this.list().filter(e => e.origin !== origin), { origin, port: n, added: new Date().toISOString() }]);
    return { allowed: origin, port: n };
  }
  stop(site) {
    const origin = siteIn(site, this.allowLocal); if (!origin) return { error: 'give the site as https://host' };
    const l = this.list(), left = l.filter(e => e.origin !== origin); this.save(left); return { stopped: l.length - left.length, origin };
  }

  async give(tab, { origin, port }) {
    const params = siteCookies((await tab.send('Storage.getCookies')).cookies, origin);
    if (!params.length) return { result: 'nothing_to_share', origin, why: 'the vault\'s browser holds nothing for this site: sign in first (vault login)' };
    // The other side's own words are not passed on, so nothing about a cookie can come back with an error.
    let path; try { path = await browserPath(port); } catch { return { result: 'no_browser', origin, port, why: `no browser answers on port ${port} of this Mac: start it, then try again` }; }
    try { await tell(port, path, 'Storage.setCookies', { cookies: params }); } catch { return { result: 'not_confirmed', origin, port, why: 'the other browser did not confirm it took the sign-in: check the site there before trying again' }; }
    return { result: 'shared', origin, port, note: 'open the site in that browser to check it is signed in' };
  }
}

// Talking to the other browser. Whatever answers on that port is not trusted: a small answer, in time, or the
// connection is cut. No answer may throw outside these promises, since that would stop the whole gateway.
const ANSWER_MAX = 64 << 10;

export function browserPath(port) {
  return new Promise((resolve, reject) => {
    let body = '';
    const end = (err, v) => { clearTimeout(timer); req.destroy(); err ? reject(err) : resolve(v); };
    const req = http.get({ host: '127.0.0.1', port, path: '/json/version', agent: false }, res => {
      res.on('error', end);
      res.on('data', d => { body += d; if (body.length > ANSWER_MAX) end(new Error('too much')); });
      res.on('end', () => {
        try {
          const u = new URL(JSON.parse(body).webSocketDebuggerUrl);
          if (u.protocol !== 'ws:' || u.hostname !== '127.0.0.1' || u.port !== String(port)) throw new Error('not a browser on this Mac');
          end(null, u.pathname);
        } catch (e) { end(e); }
      });
    });
    const timer = setTimeout(() => end(new Error('no answer')), 5000);
    req.on('error', end);
  });
}

// One command, one answer, over a WebSocket that is cut as soon as either is done.
function tell(port, path, method, params) {
  return new Promise((resolve, reject) => {
    let sock = null, buf = Buffer.alloc(0);
    const end = err => { clearTimeout(timer); req.destroy(); sock?.destroy(); err ? reject(err) : resolve(); };
    const req = http.request({ host: '127.0.0.1', port, path, agent: false, headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': randomBytes(16).toString('base64') } });
    const timer = setTimeout(() => end(new Error('no answer')), 15000);
    const read = d => {
      buf = Buffer.concat([buf, d]); if (buf.length > ANSWER_MAX) return end(new Error('too much'));
      while (buf.length >= 2) {
        const kind = buf[0] & 15, whole = buf[0] & 128, masked = buf[1] & 128; let n = buf[1] & 127, at = 2;
        if (masked || n === 127 || kind === 8) return end(new Error('not an answer'));
        if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); at = 4; }
        if (buf.length < at + n) return;
        const text = buf.toString('utf8', at, at + n); buf = buf.subarray(at + n);
        if (kind !== 1 || !whole) continue;
        let m; try { m = JSON.parse(text); } catch { return end(new Error('not an answer')); }
        if (m?.id === 1) return end(m.error || !m.result ? new Error('refused') : null);
      }
    };
    req.on('error', end); req.on('response', res => { res.on('error', end); end(new Error('not a browser')); });
    req.on('upgrade', (_, s, head) => {
      sock = s; s.on('error', end); s.on('close', () => end(new Error('closed'))); s.on('data', read);
      s.write(frame(JSON.stringify({ id: 1, method, params }))); if (head.length) read(head);
    });
    req.end();
  });
}
function frame(text) {   // one whole text message, masked as a client must
  const body = Buffer.from(text), mask = randomBytes(4), long = body.length > 65535;
  const head = Buffer.alloc(long ? 10 : body.length > 125 ? 4 : 2); head[0] = 0x81;
  if (long) { head[1] = 255; head.writeBigUInt64BE(BigInt(body.length), 2); } else if (body.length > 125) { head[1] = 254; head.writeUInt16BE(body.length, 2); } else head[1] = 128 | body.length;
  for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
  return Buffer.concat([head, mask, body]);
}
