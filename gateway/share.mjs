// Handing over a site the vault is signed in to (vault share). The vault's own browser stays closed to everyone, so a
// job that must run in another browser of yours (your agents' own, say) can't use what the vault signed in to. For a site
// the owner allowed, and only to the one browser they named for it, the gateway copies that site's sign-in cookies
// across by itself. Never a password, never to an agent: the agent hears only that it was done.
// The other browser must be on this Mac (127.0.0.1), with its debugging port open.
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { groupOf, GROUP_INFO } from '../cli/sites.mjs';

// Never handed over, whatever the owner's settings: money, government, and accounts that can reset all the others.
// Google also signs you out everywhere when its sign-in turns up in a second browser.
const NEVER = ['google', 'money', 'gov', 'reset'];

// One cookie as the vault's browser lists it -> as the other browser takes it. A cookie with no dot in front of its
// domain belongs to that one host only: it is given by address, or Chrome would widen it to every sub-site.
export function cookieParam(c) {
  const p = { name: c.name, value: c.value, path: c.path, secure: c.secure, httpOnly: c.httpOnly };
  if (c.domain.startsWith('.')) p.domain = c.domain; else p.url = `${c.secure ? 'https' : 'http'}://${c.domain}${c.path}`;
  if (c.sameSite) p.sameSite = c.sameSite;
  if (c.priority) p.priority = c.priority;
  if (!c.session && c.expires > 0) p.expires = c.expires;
  return p;
}

export class Share {
  constructor({ dir, allowLocal = false }) { this.file = join(dir, 'share.json'); this.allowLocal = allowLocal; }

  list() { return existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : []; }
  save(list) {
    const tmp = this.file + '.new';
    writeFileSync(tmp, JSON.stringify(list, null, 1), { mode: 0o600 }); chmodSync(tmp, 0o600); renameSync(tmp, this.file);
  }
  find(origin) { return this.list().find(e => e.origin === origin); }

  // Owner only.
  allow(origin, port) {
    let ok = false; try { ok = new URL(origin).origin === origin && (origin.startsWith('https://') || this.allowLocal); } catch {}
    if (!ok) return { error: 'give the site exactly as https://host' };
    const n = Number(port); if (!Number.isInteger(n) || n < 1024 || n > 65535) return { error: 'give the other browser\'s debugging port, a number like 9222' };
    const group = groupOf(origin);
    if (NEVER.includes(group)) return { error: `${origin} stays in the vault's own browser. ${GROUP_INFO[group].name}: ${GROUP_INFO[group].why}` };
    this.save([...this.list().filter(e => e.origin !== origin), { origin, port: n, added: new Date().toISOString() }]);
    return { allowed: origin, port: n };
  }
  stop(origin) { const l = this.list(), left = l.filter(e => e.origin !== origin); this.save(left); return { stopped: l.length - left.length }; }

  // Copies the cookies the site's own page gets, no other site's, from the vault's tab to the browser named for it.
  async give(tab, url, { origin, port }) {
    const { cookies } = await tab.send('Network.getCookies', { urls: [origin + '/', url] });
    const params = cookies.filter(c => !c.partitionKey).map(cookieParam);   // partitioned ones belong to other sites' embeds
    if (!params.length) return { result: 'nothing_to_share', origin, why: 'the vault\'s browser holds nothing for this site: sign in first (vault login)' };
    let other; try { other = await connect(port); } catch { return { result: 'no_browser', origin, port, why: `no browser answers on port ${port} of this Mac: start it, then try again` }; }
    // Chrome's own error text is not passed on, so nothing about a cookie can leave with it.
    try { await other.send('Storage.setCookies', { cookies: params }); } catch { return { result: 'not_shared', origin, port, why: 'the other browser did not take the sign-in' }; } finally { other.close(); }
    return { result: 'shared', origin, port, note: 'open the site in that browser to check it is signed in' };
  }
}

async function connect(port) {
  const r = await fetch(`http://127.0.0.1:${port}/json/version`, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  const u = new URL((await r.json()).webSocketDebuggerUrl);
  if (u.protocol !== 'ws:' || u.hostname !== '127.0.0.1' || u.port !== String(port)) throw new Error('not a browser on this Mac');
  const ws = new WebSocket(u);
  const within = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('timeout')), ms).unref())]);
  await within(new Promise((yes, no) => { ws.onopen = yes; ws.onerror = () => no(new Error('no connection')); }), 10000).catch(e => { ws.close(); throw e; });
  return {
    send: (method, params) => within(new Promise((yes, no) => {
      ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id === 1) d.error ? no(new Error('refused')) : yes(d.result); };
      ws.onclose = () => no(new Error('closed'));
      ws.send(JSON.stringify({ id: 1, method, params }));
    }), 15000),
    close: () => ws.close(),
  };
}
