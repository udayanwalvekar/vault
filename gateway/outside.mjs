// Signing in inside another browser of the owner's on this Mac (vault browser), such as the one their agents drive on a
// debugging port. The vault opens a tab of its own there and types with the same checks as at home. It is a sign-in made
// in that browser, not one carried over, so a site sees one browser only.
// The price: whatever can drive that browser can also read a page while the vault types in it. So the owner allows each
// browser once, some sites never leave home, and neither does a password that also opens one of those.
import { createHmac, randomBytes } from 'node:crypto';
import { chmodSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { Browser } from './browser.mjs';
import { browserPath, refusal } from './share.mjs';
import { accept, frame, reader } from './ws.mjs';

const NO_STEP = 'that browser did not take a step of the sign-in';
const LIMITS = { max: 16 << 20, flood: 96 << 20, often: 100000 }, UNREAD = 4 << 20, UNANSWERED = 2000;   // the busiest real page stays far below

// Whatever answers on that port is not trusted. Its events reach only the listeners made for it, and can't throw past
// them; none of its words are passed on; too much at once, and the vault lets go.
export class OutsideBrowser extends Browser {
  constructor(port) { super({}); this.port = port; this.asked = new Set(); this.mine = new Set(); }   // the tabs it opened there, from the moment it asks for one

  async start() {
    const path = await browserPath(this.port), key = randomBytes(16).toString('base64');   // only an answer that names this Mac and this port
    this.sock = await new Promise((yes, no) => {
      const req = http.get({ host: '127.0.0.1', port: this.port, path, agent: false, headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': key } });
      const fail = () => { clearTimeout(t); req.destroy(); no(new Error('no browser')); }, t = setTimeout(fail, 5000);
      req.on('error', fail); req.on('response', fail);
      req.on('upgrade', (res, sock, first) => {
        sock.on('error', () => {});
        if (res.headers['sec-websocket-accept'] !== accept(key)) { sock.destroy(); return fail(); }
        clearTimeout(t); const read = reader({ ...LIMITS, masked: false, hear: text => this.onMessage(text), end: () => { this.letGo(); sock.destroy(); } });
        sock.on('data', read); sock.on('close', () => this.letGo()); if (first.length) read(first); yes(sock);
      });
    });
    if (this.exited) { this.sock.destroy(); throw new Error('no browser'); }   // stopped meanwhile
    return this;
  }

  onMessage(raw) {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (this.asked.delete(m.id) && typeof m.result?.targetId === 'string') this.exited ? this.shut(m.result.targetId) : this.mine.add(m.result.targetId);
    if (this.exited) return;
    if (m.id !== undefined) {
      const p = this.pending.get(m.id); if (!p) return; this.pending.delete(m.id);
      m.error || !m.result || typeof m.result !== 'object' ? p.reject(new Error(NO_STEP)) : p.resolve(m.result);
    } else if (typeof m.method === 'string' && m.params && typeof m.params === 'object') for (const l of [...this.listeners]) l(m);
  }
  on(fn) { return super.on(m => { try { Promise.resolve(fn(m)).catch(() => {}); } catch {} }); }
  write(text) {
    if (this.exited) throw new Error('that browser closed');
    if (this.sock.writableLength > UNREAD || this.pending.size > UNANSWERED) { this.letGo(); this.sock.destroy(); throw new Error('that browser closed'); }   // it stopped listening
    this.sock.write(frame(text, true));
  }
  send(method, params, sessionId) {
    const answer = super.send(method, params, sessionId);
    if (method === 'Target.createTarget') this.asked.add(this.id);
    if (method === 'Target.closeTarget') this.mine.delete(params.targetId);
    return answer;
  }
  shut(targetId) { try { this.sock.write(frame(JSON.stringify({ id: ++this.id, method: 'Target.closeTarget', params: { targetId } }), true)); } catch {} }

  // Lets go at once: from here on nothing more is typed there. The vault's own tabs in it are closed on the way out, also
  // one just asked for and not there yet; the browser itself stays open.
  letGo() {
    if (this.exited) return;
    this.exited = true;
    if (this.sock) { for (const t of this.mine) this.shut(t); if (!this.asked.size) this.sock.end(); setTimeout(() => this.sock.destroy(), 1000).unref(); }
    for (const [, p] of this.pending) p.reject(new Error('that browser closed')); this.pending.clear();
    for (const fn of this.leaving || []) fn(); this.onGone?.();
  }
  // Does something there for at most ms, and stops waiting the moment the vault lets go.
  within(ms, work) {
    return new Promise((yes, no) => {
      const gone = () => no(new Error('that browser closed')); (this.leaving ||= new Set()).add(gone);
      const late = setTimeout(() => this.letGo(), ms);
      work.then(yes, no).finally(() => { clearTimeout(late); this.leaving.delete(gone); }); if (this.exited) gone();
    });
  }
  async stop() { this.letGo(); }
}

// An error in the vault's own words, fit for an agent to read.
const own = text => Object.assign(new Error(text), { own: true });

export class Outside {
  constructor({ dir, store }) { this.file = join(dir, 'browsers.json'); this.store = store; this.kept = null; this.version = 0; this.saving = 0; }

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
  // it, made with a key that lives only in this process, so no password is held to compare against. Asked twice: before
  // anything is typed, and again with the very password about to be typed, since logins can change in between.
  async why(entry, secret) {
    const no = refusal(entry.origin); if (no) return no;
    const print = this.print(secret ?? await this.store.secret(entry.origin, entry.username));
    let kept, v; do { v = this.version; kept = await this.keptPrints(); } while (v !== this.version);
    if (this.saving) throw own('logins are being saved in the vault right now, so it can\'t check this password against them yet; try again in a moment');
    return kept.has(print) ? 'the same password also opens an account that stays in the vault\'s own browser (Google, money, government, or email, cloud and code accounts), so the vault does not type it anywhere else. Do this job in the vault\'s own browser (vault open), or tell the owner: a password of its own for this site ends it' : null;
  }
  print(secret) { return createHmac('sha256', this.key ??= randomBytes(32)).update(secret).digest('hex'); }
  keptPrints() {
    return this.kept ??= (async () => {
      const prints = new Set();
      for (const e of this.store.index()) if (!e.keyOnly && refusal(e.origin)) prints.add(this.print(await this.store.secret(e.origin, e.username)));
      return prints;
    })().catch(e => { this.kept = null; throw own('the vault could not check whether this password is used elsewhere, so it did not type it: ' + e.message); });
  }
  changed() { this.version++; this.kept = null; }   // the owner saved or removed logins
}
