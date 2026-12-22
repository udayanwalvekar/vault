// Signing in inside another browser of the owner's on this Mac (vault browser), such as the one their agents drive on a
// debugging port. The vault opens a tab of its own there and types with the same checks as at home. It is a sign-in made
// in that browser, not one carried over, so a site sees one browser only.
// The price: whatever can drive that browser can also read a page while the vault types in it. So the owner allows each
// browser once, some sites never leave home, and neither does a password that also opens one of those.
import { createHmac, randomBytes } from 'node:crypto';
import { chmodSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Browser } from './browser.mjs';
import { browserPath, refusal } from './share.mjs';

export class OutsideBrowser extends Browser {
  constructor(port) { super({}); this.port = port; }

  async start() {
    const path = await browserPath(this.port);   // only an answer that names this Mac and this port
    this.ws = new WebSocket(`ws://127.0.0.1:${this.port}${path}`);
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.ws.close(); reject(new Error('no answer')); }, 5000);
      this.ws.onopen = () => { clearTimeout(t); resolve(); };
      this.ws.onerror = this.ws.onclose = () => { clearTimeout(t); reject(new Error('no browser')); };
    });
    this.ws.onmessage = m => { if (typeof m.data === 'string') this.onMessage(m.data); };
    this.ws.onerror = () => {};
    this.ws.onclose = () => {
      this.exited = true;
      for (const [, p] of this.pending) p.reject(new Error('that browser closed')); this.pending.clear();
      this.onGone?.();
    };
    return this;
  }

  write(text) { if (this.exited) throw new Error('that browser closed'); this.ws.send(text); }
  async stop() { this.ws?.close(); }   // lets go of it; the browser itself stays open
}

export class Outside {
  constructor({ dir, store }) { this.file = join(dir, 'browsers.json'); this.store = store; this.kept = null; }

  // A missing or damaged file means no browser is allowed; the owner's next change writes a good one.
  list() { try { const l = JSON.parse(readFileSync(this.file, 'utf8')); return Array.isArray(l) ? l.filter(e => e && Number.isInteger(e.port)) : []; } catch { return []; } }
  save(list) {
    const tmp = this.file + '.new';
    writeFileSync(tmp, JSON.stringify(list, null, 1), { mode: 0o600 }); chmodSync(tmp, 0o600); renameSync(tmp, this.file);
  }
  find(where) { return this.list().find(e => String(e.port) === String(where)); }

  // Owner only.
  allow(where) {
    const port = Number(where); if (!Number.isInteger(port) || port < 1024 || port > 65535) return { error: 'give that browser\'s debugging port, a number like 9222' };
    this.save([...this.list().filter(e => e.port !== port), { port, added: new Date().toISOString() }]);
    return { allowed: port };
  }
  stop(where) { const l = this.list(), left = l.filter(e => String(e.port) !== String(where)); this.save(left); return { stopped: l.length - left.length, port: String(where).slice(0, 10) }; }

  // Why this login may not be typed outside the vault's own browser, or null. A password is compared by a keyed print of
  // it, made with a key that lives only in this process, so no password is held to compare against.
  async why(entry) {
    const no = refusal(entry.origin); if (no) return no;
    const same = (await this.keptPrints()).has(this.print(await this.store.secret(entry.origin, entry.username)));
    return same ? 'the same password also opens an account that stays in the vault\'s own browser (Google, money, government, or email, cloud and code accounts), so the vault does not type it anywhere else. Do this job in the vault\'s own browser (vault open), or tell the owner: a password of its own for this site ends it' : null;
  }
  print(secret) { return createHmac('sha256', this.key ??= randomBytes(32)).update(secret).digest('hex'); }
  keptPrints() {
    return this.kept ??= (async () => {
      const prints = new Set();
      for (const e of this.store.index()) if (!e.keyOnly && refusal(e.origin)) prints.add(this.print(await this.store.secret(e.origin, e.username)));
      return prints;
    })().catch(e => { this.kept = null; throw new Error('could not check whether this password is used elsewhere: ' + e.message); });
  }
  changed() { this.kept = null; }   // the owner saved or removed logins
}
