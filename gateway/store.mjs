// The vault, as the gateway sees it. Secrets are sealed and opened only by the vaultkey program
// (AES-256-GCM under a data key sealed to two Secure Enclave keys: ML-KEM-768 + P-256), so a secret never
// appears on a command line or in a plain file. index.json holds names only (site origin, username, tag).
// Lock: a lock file in the vault folder, which belongs to the separate vault account, so agents can't remove it.
import { execFile } from 'node:child_process';
import { closeSync, existsSync, fchmodSync, fsyncSync, openSync, readFileSync, writeFileSync, rmSync, renameSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { totp } from './totp.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), 'vaultkey');
// An authenticator key is sealed under a name no saved site can have: a site is a URL origin, which has no spaces.
const KEYNAME = origin => 'totp ' + origin;
// A document's files and its number are sealed the same way, under names no site can have ("doc <id>", "file 0").
const DOCNAME = id => 'doc ' + id;
// Every other field of an item ("expiry", "line 1") the same way, under its name in small letters. The number keeps the
// name it had before there were fields, so a document saved by 0.10.0 needs no change.
const FIELD = name => name.toLowerCase() === 'number' ? 'number' : 'field ' + name.toLowerCase();
const DOC_BUFFER = 96 << 20;   // a document's file can be up to 20 MB
const alike = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
// What Vault starts with is data beside the program, never code: the categories (a name and its fields; nothing in the
// program knows a category by name), and the addresses of payment companies' form frames. Both are read once.
// A category's field: type is text (typed as saved), number (typed as letters and digits only), date or month (a card's
// expiry); hidden: typed twice at the owner's prompt and never shown. pays: its items can pay, so the vault takes a
// second look before a button is pressed while one of them is in a form.
const HERE = dirname(fileURLToPath(import.meta.url)), data = f => JSON.parse(readFileSync(join(HERE, f), 'utf8'));
const STARTER = data('categories.json'), PAYMENT = data('payment-frames.json');

const exec = (args, input, maxBuffer = 1 << 20) => new Promise((resolve, reject) => {
  const p = execFile(BIN, args, { maxBuffer, encoding: 'buffer' }, (err, stdout, stderr) =>
    err ? reject(new Error((stderr || '').toString().trim() || err.message)) : resolve(stdout));
  p.stdin.on('error', () => {});   // on a busy Mac it can be done before it is handed anything: how it ended (above) is what counts
  p.stdin.end(input);
});

// A list is written beside the old one, down to the disk, then swapped in: a full disk, a crash or the power going
// leaves the old list whole. A half-written index.json would leave every login sealed with nothing to find it by.
const saveList = (file, list) => {
  const tmp = file + '.new', fd = openSync(tmp, 'w', 0o600);
  try { fchmodSync(fd, 0o600); writeFileSync(fd, JSON.stringify(list, null, 1)); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, file);
};

// How the owner signs in to a site, when they said so (vault how). owner: only they can; none: they have no account there.
export const WAYS = ['password', 'google', 'github', 'apple', 'microsoft', 'email', 'phone', 'owner', 'none'];
// An agent may leave a note too (by: 'agent'), only of a way in it has just used. That the owner alone can sign in, or has
// no account, is the owner's to say: a tricked agent could otherwise tell every other agent to stop.
export const NOTED = ['google', 'github', 'apple', 'microsoft', 'email'];

export class Store {
  constructor(dir) { this.dir = dir; this.indexFile = join(dir, 'index.json'); this.lockFile = join(dir, 'LOCKED'); }

  async open() {
    if (!existsSync(join(this.dir, 'key.sealed'))) { await exec(['init', this.dir]); writeFileSync(this.indexFile, '[]', { mode: 0o600 }); }
    return this;
  }

  get locked() { return existsSync(this.lockFile); }
  async lock() { writeFileSync(this.lockFile, new Date().toISOString(), { mode: 0o600 }); }
  async unlock() { rmSync(this.lockFile, { force: true }); }   // owner only (vault unlock); never an agent command

  index() { return JSON.parse(readFileSync(this.indexFile, 'utf8')); }
  saveIndex(list) { saveList(this.indexFile, list); }

  // Logins are keyed by exact origin (scheme + host + port) and username.
  // account= picks one of several: an exact username, a label, or an email domain (account=gmail.com).
  find(origin, account) {
    const all = this.index().filter(e => e.origin === origin && !e.keyOnly);   // a key kept for another Mac is not a login
    if (!account) return all;
    const a = String(account).toLowerCase();
    return all.filter(e => e.username === account || e.tag === account || e.username.toLowerCase().endsWith('@' + a));
  }
  // How the owner signs in to each site (vault how): names only, like the index. An entry is the owner's own word, or an
  // agent's note (by: 'agent'), which the owner's word replaces and an agent can never put in an owner's place.
  // A damaged list reads as empty for a sign-in, but stops a save: saving must never drop what the owner said.
  hows(strict = false) { const f = join(this.dir, 'how.json'); try { return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : []; } catch (e) { if (strict) throw new Error('the list of how you sign in (how.json) is damaged, so nothing was changed'); return []; } }
  how(origin) { return this.hows().find(h => h.origin === origin) || null; }
  setHows(entries) { const list = this.hows(true).filter(h => !entries.some(e => e.origin === h.origin)); saveList(join(this.dir, 'how.json'), [...list, ...entries.filter(e => e.how)]); }

  async add({ origin, username, secret, tag, madeByAgent = false }) {
    await exec(['put', this.dir, origin, username], secret);
    const all = this.index(); const old = all.find(e => e.origin === origin && e.username === username);
    const list = all.filter(e => e !== old);
    list.push({ origin, username, tag: tag ?? old?.tag, madeByAgent, added: new Date().toISOString(), ...(old && old.totp ? { totp: true } : {}), ...(old && old.shared ? { shared: true } : {}) });   // a new password keeps its authenticator key, and its label
    this.saveIndex(list);
  }

  // Authenticator keys: one per saved login, put in and taken out by the owner only. A key saved while this Mac keeps
  // keys for other Macs (vault codes serve) is shared with them, and may have no password next to it (keyOnly).
  // `remote`, when set, is the other Mac that keeps keys for this one: { has(origin, username), code(origin, username) }.
  localHas(origin, username) { return this.index().some(e => e.origin === origin && e.username === username && e.totp); }
  sharedHas(origin, username) { return this.index().some(e => e.origin === origin && e.username === username && e.totp && e.shared); }
  sharedKeys() { return this.index().filter(e => e.totp && e.shared).map(e => [e.origin, e.username]); }
  hasCode(origin, username) { return this.localHas(origin, username) || !!this.remote?.has(origin, username); }
  async setCode(origin, username, key, { share = false } = {}) {
    const list = this.index(); let e = list.find(x => x.origin === origin && x.username === username);
    if (!e && !share) throw new Error('no saved login for that site and username: save it first with vault add');
    await exec(['put', this.dir, KEYNAME(origin), username], JSON.stringify(key));
    if (!e) { e = { origin, username, keyOnly: true, added: new Date().toISOString() }; list.push(e); }
    e.totp = true; if (share) e.shared = true; this.saveIndex(list);
    return { keyOnly: !!e.keyOnly, shared: !!e.shared };
  }
  async dropCode(origin, username) {
    try { await exec(['del', this.dir, KEYNAME(origin), username]); } catch {}
    const list = this.index(); const e = list.find(x => x.origin === origin && x.username === username && x.totp);
    if (!e) return 0;
    if (e.keyOnly) this.saveIndex(list.filter(x => x !== e)); else { delete e.totp; delete e.shared; this.saveIndex(list); }
    return 1;
  }
  // The code for now, into the gateway's memory only. Never logged, never sent to an agent.
  async localCode(origin, username, at = Date.now()) {
    if (this.locked) throw new Error('vault is locked');
    return totp(JSON.parse((await exec(['get', this.dir, KEYNAME(origin), username])).toString('utf8')), at);
  }
  async code(origin, username, at = Date.now()) {
    if (this.locked) throw new Error('vault is locked');
    if (this.localHas(origin, username) || !this.remote?.has(origin, username)) return this.localCode(origin, username, at);
    return this.remote.code(origin, username);
  }
  // Other sealed secrets (the codes pairing), under names no saved site can have.
  async seal(name, user, value) { await exec(['put', this.dir, name, user], value); }
  async unseal(name, user) { return (await exec(['get', this.dir, name, user])).toString('utf8'); }
  async unsealDel(name, user) { await exec(['del', this.dir, name, user]); }

  // At every start: seal and open a throwaway secret, so a broken chip key or vault fails loudly, not at first sign-in.
  async selfTest() {
    const probe = 'self-test ' + Date.now() + ' ' + Math.random();
    await exec(['put', this.dir, 'vault-selftest', 'probe'], probe);
    const back = (await exec(['get', this.dir, 'vault-selftest', 'probe'])).toString('utf8');
    await exec(['del', this.dir, 'vault-selftest', 'probe']);
    if (back !== probe) throw new Error('vault self-test failed');
  }

  async remove(origin, username) {
    try { await exec(['del', this.dir, origin, username]); } catch {}
    try { await exec(['del', this.dir, KEYNAME(origin), username]); } catch {}
    const list = this.index(); const left = list.filter(e => !(e.origin === origin && e.username === username));
    this.saveIndex(left); return list.length - left.length;
  }

  // Documents (vault docs): ID cards, passports, company papers. docs.json holds the document's name, whose, valid until
  // and each file's kind and size, never a file's own name (scans often carry the ID number in it); each file and the
  // document's number are sealed records. Only the owner's channel opens one.
  // A missing list is empty; a damaged one stops everything, so saving can never drop the documents it couldn't read.
  docs() { const f = join(this.dir, 'docs.json'); return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : []; }
  saveDocs(list) { saveList(join(this.dir, 'docs.json'), list); }
  // whose: undefined = any, '' = the owner's own, else a company or person, matched without case.
  findDocs(name, whose) {
    const n = String(name).toLowerCase();
    return this.docs().filter(d => d.name.toLowerCase() === n && (whose === undefined || d.whose.toLowerCase() === String(whose).toLowerCase()));
  }
  async addDoc({ name, whose, until, number, files, kind, card }) {   // card: does the number given now read as a card's (yes or no; nothing when no number was given)
    const old = this.findDocs(name, whose)[0];
    // A new scan of a document keeps the number saved for it (and who saved it), as it keeps its sites: with the number
    // gone, an agent could save one of its own, which is allowed only where none is saved.
    // Read as vault docs open reads it, so it also works while the vault is locked, as filing a new scan always did.
    let carried = false;
    if (!number && old?.number) {
      try { number = (await exec(['get', this.dir, DOCNAME(old.id), 'number'])).toString('utf8'); carried = true; }
      catch { throw new Error(`the number saved for "${name}" could not be read, so nothing was replaced. Add --number and type it again`); }
    }
    // Its other fields stay with it the same way (a card's expiry, an address's lines), each still marked as the owner's or an agent's.
    const fields = Object.create(null);
    for (const k of Object.keys(old?.fields || {})) {
      try { fields[k] = (await exec(['get', this.dir, DOCNAME(old.id), FIELD(k)])).toString('utf8'); }
      catch { throw new Error(`what is saved under "${name}" could not be read, so nothing was replaced`); }
    }
    const id = randomBytes(8).toString('hex');
    for (const [i, f] of files.entries()) await exec(['put', this.dir, DOCNAME(id), 'file ' + i], f.data);
    if (number) await exec(['put', this.dir, DOCNAME(id), 'number'], number);
    for (const [k, v] of Object.entries(fields)) await exec(['put', this.dir, DOCNAME(id), FIELD(k)], v);
    kind = kind ?? old?.kind;   // its category: none written means a document, as every item was before there were categories
    // Sites the owner allowed this document on (vault docs allow) stay with it when the owner replaces its files.
    const entry = { id, name, whose, until, number: !!number, files: files.map(f => ({ type: f.type, size: f.data.length })), added: new Date().toISOString(), ...(kind && !alike(kind, 'Document') ? { kind } : {}), ...(old?.fields ? { fields: old.fields } : {}), ...(old?.sites?.length ? { sites: old.sites } : {}), ...(carried && old.numberBy ? { numberBy: old.numberBy } : {}), ...(carried ? (typeof old.numberCard === 'boolean' ? { numberCard: old.numberCard } : {}) : number && typeof card === 'boolean' ? { numberCard: card } : {}) };
    this.saveDocs([...this.docs().filter(d => !old || d.id !== old.id), entry]);   // callers run one document action at a time
    if (old) await this.dropDocRecords(old);   // a document saved again under the same name replaces the old one
    return { replaced: !!old, entry };
  }
  // A new item with its fields, whole or not at all (vault import): the sealed fields first, under a new id, and the
  // entry in the list last. When a field can't be written, what was written is taken out again and nothing is listed.
  // Returns the entry; throws with { left: how many sealed records could not be taken out again } when it failed.
  async addWhole({ name, kind, fields, whose = '', confirmed }) {   // fields: [[name, value, card]]; confirmed: the day the owner said yes to what an agent proposed
    const id = randomBytes(8).toString('hex'), done = [], rec = k => alike(k, 'number') ? 'number' : FIELD(k);   // a field called "number" is kept where a document's number is
    const undo = async () => { let left = 0; for (const k of done) { try { await exec(['del', this.dir, DOCNAME(id), rec(k)]); } catch { left++; } } return left; };
    try { for (const [k, v] of fields) { await exec(['put', this.dir, DOCNAME(id), rec(k)], v); done.push(k); } }
    catch { throw Object.assign(new Error('not saved'), { left: await undo() }); }
    const num = fields.find(([k]) => alike(k, 'number')), rest = fields.filter(([k]) => !alike(k, 'number'));
    const entry = { id, name, whose, until: '', number: !!num, files: [], added: new Date().toISOString(), ...(confirmed ? { confirmed } : {}), ...(kind && !alike(kind, 'Document') ? { kind } : {}), ...(rest.length ? { fields: Object.fromEntries(rest.map(([k, , card]) => [k.toLowerCase(), card ? { card: true } : {}])) } : {}), ...(num ? { numberCard: !!num[2] } : {}) };
    try { this.saveDocs([...this.docs(), entry]); }
    catch { throw Object.assign(new Error('not listed'), { left: await undo() }); }
    return entry;
  }
  async openDoc(d) {
    const files = [];
    for (const [i, f] of d.files.entries()) files.push({ ...f, data: await exec(['get', this.dir, DOCNAME(d.id), 'file ' + i], '', DOC_BUFFER) });
    const number = d.number ? (await exec(['get', this.dir, DOCNAME(d.id), 'number'])).toString('utf8') : '';
    const fields = Object.create(null); for (const k of Object.keys(d.fields || {})) fields[k] = (await exec(['get', this.dir, DOCNAME(d.id), FIELD(k)])).toString('utf8');
    return { files, number, fields };
  }
  // Only the files, for the gateway to hand to its own browser (vault attach). page: 1-based, or all of them.
  async docFiles(d, page) {
    if (this.locked) throw new Error('vault is locked');
    const out = [];
    for (const [i, f] of d.files.entries()) if (!page || page === i + 1) out.push({ type: f.type, page: i + 1, data: await exec(['get', this.dir, DOCNAME(d.id), 'file ' + i], '', DOC_BUFFER) });
    return out;
  }
  // A document's number, saved or changed by the owner for a document that is already there (vault docs number).
  // byAgent: an agent put it in (it may, where there was none): remembered until the owner types the number themselves.
  // card: does it read as a payment card's number. Written into the same entry in the same write as the number it
  // describes (a second write could fail after the first, and leave a new number with the old note; Codex, 30 Dec).
  async setDocNumber(d, number, byAgent = false, card = false) {
    await exec(['put', this.dir, DOCNAME(d.id), 'number'], number);
    const list = this.docs(), e = list.find(x => x.id === d.id); if (!e) return;
    e.number = true; e.numberCard = !!card; if (byAgent) e.numberBy = 'agent'; else delete e.numberBy; this.saveDocs(list);
  }
  // The number as it is saved, for the gateway to look at once (does it read as a card's): never logged, never sent on.
  async numberOf(d) { if (this.locked) throw new Error('vault is locked'); return (await exec(['get', this.dir, DOCNAME(d.id), 'number'])).toString('utf8'); }
  // One field of an item, for the gateway to type into a form itself (vault fill). Never logged, never sent to an agent.
  async field(d, name) {
    if (this.locked) throw new Error('vault is locked');
    return (await exec(['get', this.dir, DOCNAME(d.id), FIELD(name)])).toString('utf8');
  }
  // Is anything saved for that field? In docs.json a field is a name (in small letters) and who saved it, never a value.
  // Only what the item itself holds counts: a field called "constructor" is not saved because every object has one.
  hasField(d, name) { return alike(name, 'number') ? !!d.number : !!d.fields && Object.hasOwn(d.fields, name.toLowerCase()); }
  fieldBy(d, name) { return d.fields && Object.hasOwn(d.fields, name.toLowerCase()) ? d.fields[name.toLowerCase()]?.by : undefined; }
  // Saved or changed by the owner; or put in by an agent where there was none, which is remembered like a number's.
  // card: the value reads as a payment card's number (the gateway saw it as it was saved). Kept as a yes with the
  // field's name, never the value: an item that holds one counts as one that can pay, whatever its category.
  async setField(d, name, value, byAgent = false, card = false) {
    if (alike(name, 'number')) return this.setDocNumber(d, value, byAgent, card);
    await exec(['put', this.dir, DOCNAME(d.id), FIELD(name)], value);
    const list = this.docs(), e = list.find(x => x.id === d.id); if (!e) return;
    e.fields = { ...e.fields, [name.toLowerCase()]: { ...(byAgent ? { by: 'agent' } : {}), ...(card ? { card: true } : {}) } }; this.saveDocs(list);
  }
  markCard(d, name, card = true) {
    const list = this.docs(), e = list.find(x => x.id === d.id); if (!e) return;
    if (alike(name, 'number')) { if (e.numberCard === card) return; e.numberCard = card; }   // a plain yes or no: no note at all means nobody has looked yet (a number saved by an older Vault)
    else { const k = name.toLowerCase(), f = e.fields && Object.hasOwn(e.fields, k) ? e.fields[k] : null; if (!f || !!f.card === card) return; e.fields = { ...e.fields, [k]: { ...(f.by ? { by: f.by } : {}), ...(card ? { card: true } : {}) } }; }
    this.saveDocs(list);
  }
  // Can this item pay? By its category; or because it holds a value in a field an agent added to its category (an agent
  // can add "card number" to Bank account); or because a value saved in it reads as a card number. The window's word,
  // the stop before paying and the short time in the owner's Chrome all go by this. (Second security read, 29 Dec:
  // by the category alone, a card kept anywhere but in Card had neither.)
  itemPays(d) {
    const kind = this.kindOf(d);
    // (pays_for_others, in the category's data: an item of it that is somebody else's can pay. Somebody else's bank
    // account is where money is sent to. One that came in through Vault's window counts whatever it says about whose
    // it is: only what the owner saves at their own Terminal as their own is their own.)
    return this.canPay(kind) || (kind.pays_for_others === true && (!!d.whose || !!d.confirmed)) || !!d.numberCard || Object.values(d.fields || {}).some(x => x?.card) || kind.fields.some(f => f.by === 'agent' && this.hasField(d, f.name));
  }

  // Categories (vault categories): what kind of thing an item is, and which fields it has. The ones Vault starts with
  // (categories.json) and the owner's own (categories.json in the vault folder: names and kinds of field, never a value).
  // The owner's file adds categories, and adds fields to one Vault starts with; it never takes a field away.
  // A damaged file reads as none of the owner's for a look, but stops a save, so saving can never drop what was there.
  // Its shape is checked too (a list of names, each with a list of named fields): a file that parses but is something
  // else must not stop an ordinary document from being listed, opened or typed.
  ownCategories(strict = false) {
    const f = join(this.dir, 'categories.json'), bad = () => { if (strict) throw new Error('the list of your categories (categories.json) is damaged, so nothing was changed'); return []; };
    let list; try { list = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : []; } catch { return bad(); }
    const ok = c => c && typeof c === 'object' && typeof c.name === 'string' && c.name && Array.isArray(c.fields) && c.fields.every(x => x && typeof x === 'object' && typeof x.name === 'string' && x.name && (x.type === undefined || ['text', 'number', 'date', 'month'].includes(x.type)));
    return Array.isArray(list) && list.every(ok) ? list : bad();
  }
  categories() {
    const own = this.ownCategories(), mine = n => own.find(c => alike(c.name, n));
    return [...STARTER.map(s => ({ ...s, fields: [...s.fields, ...(mine(s.name)?.fields || []).filter(f => !s.fields.some(x => alike(x.name, f.name)))], ...(mine(s.name)?.pays === true ? { pays: true } : {}), starter: true })),
      ...own.filter(c => !STARTER.some(s => alike(s.name, c.name)))];
  }
  category(name) { return this.categories().find(c => alike(c.name, name)) || null; }
  // Can its items pay? The owner said so (pays), or an agent made the category and the owner has not said that it can't:
  // an agent that files a card under a category of its own would otherwise switch off the stop before paying for it.
  startsPaying(name) { return STARTER.some(s => alike(s.name, name) && s.pays === true); }
  canPay(c) { return c?.pays === true || (c?.by === 'agent' && c?.pays !== false); }
  // An item's category. One whose category is gone from the list (a damaged file) has no fields until it is back.
  kindOf(d) { return this.category(d.kind || 'Document') || { name: d.kind, fields: [], missing: true }; }   // missing: its category is not in the list (the owner's file is damaged, or the category was taken out by hand)
  // A new category, or new fields on one that is there. A field that is there stays as it is.
  addCategory({ name, fields, pays, byAgent = false }) {   // pays: true or false when the owner said so, else nothing
    const own = this.ownCategories(true), had = this.category(name), fresh = fields.filter(f => !had?.fields.some(x => alike(x.name, f.name)));
    let e = own.find(c => alike(c.name, name));
    if (!e) { e = { name: had?.name || name, fields: [], added: new Date().toISOString(), ...(byAgent && !had ? { by: 'agent' } : {}) }; own.push(e); }
    e.fields.push(...fresh.map(f => ({ ...f, ...(byAgent && had ? { by: 'agent' } : {}) }))); if (pays !== undefined) e.pays = pays;
    saveList(join(this.dir, 'categories.json'), own);
    return { created: !had, added: fresh.map(f => f.name), category: this.category(name) };
  }
  // Payment companies' form frames (vault frames): the addresses where a shop's card boxes really sit, one level below
  // the shop's page. The ones Vault starts with (payment-frames.json) and the owner's own (frames.json in the vault
  // folder), which only the owner adds to. shared: checkout addresses that every shop of a payment company uses.
  ownFrames(strict = false) {
    const f = join(this.dir, 'frames.json'), bad = () => { if (strict) throw new Error('the list of your payment frames (frames.json) is damaged, so nothing was changed'); return []; };
    let list; try { list = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : []; } catch { return bad(); }
    return Array.isArray(list) && list.every(x => x && typeof x === 'object' && typeof x.frame === 'string' && typeof x.on === 'string') ? list : bad();
  }
  // The frames that count on one shop's pages: the ones Vault starts with (on every shop an item is allowed on), and the
  // ones the owner added for that shop alone ({ frame, on }: an address the owner vouched for once, for one shop).
  frames(shop) { return [...new Set([...PAYMENT.frames, ...this.ownFrames().filter(x => x.on === shop).map(x => x.frame)])]; }
  starterFrames() { return [...PAYMENT.frames]; }
  startsWith(origin) { return PAYMENT.frames.includes(origin); }
  sharedCheckout(origin) { return PAYMENT.shared.includes(origin); }
  sharedCheckouts() { return [...PAYMENT.shared]; }
  addFrame(frame, on) { const own = this.ownFrames(true); if (!own.some(x => x.frame === frame && x.on === on)) saveList(join(this.dir, 'frames.json'), [...own, { frame, on, added: new Date().toISOString() }]); }
  dropFrame(frame, on) { const own = this.ownFrames(true), left = own.filter(x => !(x.frame === frame && (!on || x.on === on))); if (left.length !== own.length) saveList(join(this.dir, 'frames.json'), left); return own.length - left.length; }
  removeCategory(name) { const own = this.ownCategories(true), left = own.filter(c => !alike(c.name, name)); saveList(join(this.dir, 'categories.json'), left); return own.length - left.length; }
  // The sites a document may be uploaded on, or have its number typed on. Owner only.
  // yes: when the owner last said Allow for this item on each site. An item that can pay is typed in the owner's own
  // Chrome only for a short while after it (gateway/server.mjs PAY_FRESH_MS); everything else goes by sites alone.
  allowDocs(ids, origin) { const list = this.docs(); for (const d of list) if (ids.includes(d.id)) { d.sites = [...new Set([...(d.sites || []), origin])]; d.yes = { ...d.yes, [origin]: Date.now() }; } this.saveDocs(list); }
  stopDocs(origin) { const list = this.docs(); let n = 0; for (const d of list) if (d.sites?.includes(origin)) { d.sites = d.sites.filter(s => s !== origin); if (!d.sites.length) delete d.sites; if (d.yes) { delete d.yes[origin]; if (!Object.keys(d.yes).length) delete d.yes; } n++; } if (n) this.saveDocs(list); return n; }
  // How long ago that was, in ms: endless when no time was kept (allowed before times were kept) or the clock went back.
  yesAt(d, origin) { const at = d.yes && Object.hasOwn(d.yes, origin) ? d.yes[origin] : null; return typeof at === 'number' ? at : 0; }
  yesAge(d, origin) { const at = d.yes && Object.hasOwn(d.yes, origin) ? d.yes[origin] : null, age = Date.now() - at; return typeof at === 'number' && age >= 0 ? age : Infinity; }
  async removeDoc(d) { this.saveDocs(this.docs().filter(x => x.id !== d.id)); await this.dropDocRecords(d); }
  async dropDocRecords(d) {
    for (const i of d.files.keys()) { try { await exec(['del', this.dir, DOCNAME(d.id), 'file ' + i]); } catch {} }
    if (d.number) { try { await exec(['del', this.dir, DOCNAME(d.id), 'number']); } catch {} }
    for (const k of Object.keys(d.fields || {})) { try { await exec(['del', this.dir, DOCNAME(d.id), FIELD(k)]); } catch {} }
  }

  // Returns the secret into the gateway's memory only. Callers never log it or send it to an agent.
  async secret(origin, username) {
    if (this.locked) throw new Error('vault is locked');
    return (await exec(['get', this.dir, origin, username])).toString('utf8');
  }
}
