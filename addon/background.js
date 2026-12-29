// The add-on's own part: keeps the line to the vault open, and carries out its few requests. A request can open a sign-in
// page in a new tab, type into its boxes, send it and close that tab; or type one value into the box that has the cursor
// on a page that is already open, or in a payment company's frame directly below it (a document's number, a card: vault fill). Nothing here can read a page, run code the vault
// sends, or open, move, send or close a tab the add-on did not open, so whoever got hold of the line could do no more.
import { PORT, lineKeys, newSide, open, pairKeys, random, seal } from './link.mjs';

const port = async () => (await chrome.storage.local.get('port')).port || PORT;   // tests use another
const sleep = ms => new Promise(r => setTimeout(r, ms));
let ws = null, starting = null, met;   // met: 'taken' or 'turned away', once Vault has answered this add-on's secret

// The tabs the add-on opened, and the one a sign-in is under way in. Chrome may stop this worker at any moment and start it
// again later, so both are also kept where that doesn't lose them, and a sign-in cut off that way is cleaned up first.
const mine = new Set(); let working = null, left = null;   // left: the page a sign-in was left on, with a step to do
const keep = () => chrome.storage.session.set({ mine: [...mine], working, left });
const back = (async () => { const was = await chrome.storage.session.get(['mine', 'working', 'left']); left = was.left ?? null; for (const t of was.mine || []) mine.add(t); if (was.working != null) await REQUESTS.done({ tab: was.working, close: true }); })().catch(() => {});
// The owner went to look at one: it is theirs from then on, and the add-on never closes it.
chrome.tabs.onActivated.addListener(async ({ tabId }) => { await back; if (mine.delete(tabId)) await keep(); });
// A frame that the page handed a word to says so here (page.js): word -> who waits for it.
const hearing = new Map();
chrome.runtime.onMessage.addListener((m, from) => { if (from.id === chrome.runtime.id && from.tab && typeof m?.holds === 'string') hearing.get(m.holds)?.(from); });
const inPage = async (tabId, fn, ...args) => {
  await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['page.js'] });
  const [r] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: (f, a) => vault[f](...a), args: [fn, args] });
  return r.result;
};
const loaded = async tabId => { for (let i = 0; i < 80; i++) { await sleep(250); if ((await chrome.tabs.get(tabId)).status === 'complete') return; } };
const hasBoxes = async tabId => { try { const l = await inPage(tabId, 'look'); return l.pw || l.user; } catch { return false; } };

const REQUESTS = {
  // Always a new tab, behind the one in front. A page of the site that is already open may want the password for something
  // else ("type it to close your account").
  async open({ url }) {
    if (!(await chrome.windows.getAll({ windowTypes: ['normal'] })).length) return { none: true };
    const t = await chrome.tabs.create({ url, active: false }); mine.add(t.id); working = t.id; await keep(); await loaded(t.id);
    for (let i = 0; i < 16 && !(await hasBoxes(t.id)); i++) await sleep(500);
    return { tab: t.id };
  },
  look: ({ tab }) => inPage(tab, 'look'),
  type: ({ tab, what, value, origin, until }) => inPage(tab, 'type', what, value, origin, until),
  send: ({ tab, what }) => inPage(tab, 'send', what),
  state: ({ tab }) => inPage(tab, 'state'),
  // Is the tab still on the page the sign-in was left on, or at most one click further?
  async still({ tab }) { try { return left?.tab === tab && !!left.page && (await inPage(tab, 'place')).includes(left.page); } catch { return false; } },
  // A document's number, into the box that has the cursor on a page the owner has open. The tab is found by its address
  // (the page asked for, with or without what follows a ? or #) and must be the only one. It is typed into and nothing
  // else: never opened, moved, sent or closed, and never remembered as one of the add-on's own.
  // When the cursor is not in a box of the page itself but in a frame, and the vault sent its list of payment companies'
  // form frames: the page passes a word made for this request down to the frame that has the cursor, and that frame, if
  // it is such a frame directly below a page of the allowed site, types (page.js framed). Every check is made inside the
  // frame, in the step that types. The add-on needs no more leave than it has: it already may run its own script in a tab.
  async fill({ url, origin, value, until, clear, look, how, frames, own }) {
    const part = (u, whole) => { try { const x = new URL(u); return x.origin === origin ? x.origin + x.pathname + (whole ? x.search : '') : null; } catch { return null; } };
    const open = (await chrome.tabs.query({})).filter(t => !t.discarded && part(t.url, false));
    let at = open.filter(t => part(t.url, true) === part(url, true)); if (!at.length) at = open.filter(t => part(t.url, false) === part(url, false));
    if (at.length !== 1) return at.length ? 'many' : 'none';
    value = look ? '' : String(value);   // (no "how": a gateway of before there were items; the page then goes by a document number's rules)
    // The shop's own page is first asked, with nothing of the owner's in the question, whether the box with the cursor is
    // one of its own. Only then is the value handed to it. When the box sits in a payment company's frame, the shop's
    // page never gets the value at all (it used to: review, 29 Dec). blank: how the value is to be put in, without the value.
    const blank = how && { ...how, picks: [], ...(how.iso ? { iso: how.iso.replace(/\d/g, '0') } : {}), ...(how.month ? { month: 1 } : {}) };
    const said = await (clear ? inPage(at[0].id, 'unfill', false, !!own) : inPage(at[0].id, 'fill', origin, '', until, true, blank));
    if (!clear && !look && said === 'ok') return inPage(at[0].id, 'fill', origin, value, until, false, how);
    if (!Array.isArray(frames) || said !== (clear ? 'notmine' : 'frame')) return said;
    // The value is never handed into a frame it is not for (a shop's page has others: ads, counters), and no step waits
    // on every frame of the tab: a frame that can't run a script just then (a browser tool holds each new frame for a
    // moment) would stall the whole fill, and the vault would call Chrome closed. So the add-on's script is put into the
    // frames without waiting for them, the page hands the word to the frame that has the cursor, and that frame says by
    // itself that it has it. About a second is waited for that; then the value goes to that one frame alone, which
    // checks everything again by itself in the step that types. If no frame answers, the answer is the page's own.
    const tabId = at[0].id, word = crypto.randomUUID();
    chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['page.js'] }).catch(() => {});
    let from = null; const heard = new Promise(y => hearing.set(word, y));
    try {
      for (let i = 0; i < 12 && !from; i++) {
        if (!(await inPage(tabId, 'point', word))) return said;
        from = await Promise.race([heard, sleep(90).then(() => null)]);
        if (from && (from.tab?.id !== tabId || !(from.frameId > 0))) return said;
      }
    } finally { hearing.delete(word); }
    if (!from) return said;
    // To that one document, by its own id (a frame that has gone elsewhere since is another document, and gets nothing).
    // And for a value, the document is first asked once more with no value, and answers for itself: a frame that says
    // it holds the word is not taken at its word. (Second security read, 29 Dec: an unlisted frame that took the cursor
    // between the vault's look and its typing was handed the number as an argument, though it typed nothing.)
    const inDoc = async args => { const r = await Promise.race([chrome.scripting.executeScript({ target: from.documentId ? { tabId, documentIds: [from.documentId] } : { tabId, frameIds: [from.frameId] }, func: (f, a) => vault[f](...a), args }), sleep(1500).then(() => null)]).catch(() => null); return r?.[0]?.result; };
    const answer = r => r && r !== 'no' ? r : said;
    if (clear) return answer(await inDoc(['unframed', [word, !!own]]));
    const first = await inDoc(['framed', [word, origin, '', until, true, blank, frames]]);
    if (look || first !== 'ok') return answer(first);
    return answer(await inDoc(['framed', [word, origin, value, until, false, how, frames]]));
  },
  // Nothing the vault typed stays behind.
  async done({ tab, close }) {
    await inPage(tab, 'empty').catch(() => {}); left = close ? null : { tab, page: (await inPage(tab, 'place').catch(() => []))[0] };
    if (close && mine.delete(tab)) await chrome.tabs.remove(tab).catch(() => {}); working = null; await keep(); return true;
  },
};

async function connect() {
  await back;
  const { secret } = await chrome.storage.local.get('secret');
  if (!secret || (ws && ws.readyState <= 1)) return;
  const s = ws = new WebSocket(`ws://127.0.0.1:${await port()}/`), nonce = random(18); let line = null, beat = 0, queue = Promise.resolve(), out = Promise.resolve();
  const say = obj => out = out.then(async () => s.send(await seal(line, obj))).catch(() => {});   // one at a time: the messages are counted
  const end = () => { clearInterval(beat); s.close(); };
  const no = () => { met = 'turned away'; chrome.storage.session.set({ no: true }); end(); };
  s.onopen = () => s.send(JSON.stringify({ v: 1, hello: nonce }));
  s.onclose = () => { clearInterval(beat); if (ws === s) ws = null; chrome.storage.session.set({ up: false }); if (working !== null) REQUESTS.done({ tab: working, close: true }); setTimeout(start, 5000); };
  s.onmessage = m => { queue = queue.then(async () => {
    if (!line) { const { hello, unpaired } = JSON.parse(m.data); if (unpaired) return no(); if (typeof hello !== 'string' || hello.length < 20) return end(); line = await lineKeys(secret, nonce, hello, 'addon'); return; }
    let q; try { q = await open(line, m.data); } catch { return met === 'taken' ? end() : no(); }   // anything the vault did not seal for this add-on ends the line here
    if (q.op === 'hi') {
      met = 'taken'; chrome.storage.session.set({ no: false });
      say({ id: q.id, ok: { version: chrome.runtime.getManifest().version, fills: 3 } }); chrome.storage.session.set({ up: true });   // fills 2: this add-on knows items (any field, dropdowns, payment frames); 3: and a clear of the vault's very own box only (own); one from before says nothing
      beat = setInterval(() => say({ beat: 1 }), 20000);   // keeps this worker awake
      // The vault was updated, and the files of the add-on with it: start again from them. Once for each version, so a
      // copy loaded from somewhere else doesn't go round and round.
      if (q.version && q.version !== chrome.runtime.getManifest().version && (await chrome.storage.local.get('tried')).tried !== q.version) { await chrome.storage.local.set({ tried: q.version }); setTimeout(() => chrome.runtime.reload(), 500); }
      return;
    }
    if (q.args?.tab !== undefined && working !== q.args.tab) { working = q.args.tab; await keep(); }
    let a; try { if (!Object.hasOwn(REQUESTS, q.op)) throw 0; a = { ok: await REQUESTS[q.op](q.args || {}) }; } catch { a = { failed: true }; }   // no words of a page go back
    say({ id: q.id, ...a });
  }).catch(end); };
}
const start = () => starting ??= connect().catch(() => {}).finally(() => { starting = null; });

// From the add-on's own page: the code the owner carried over from Vault.
async function pair(code) {
  const side = await newSide();
  const s = new WebSocket(`ws://127.0.0.1:${await port()}/`);
  try {
    const next = () => new Promise((y, n) => { s.onmessage = m => y(JSON.parse(m.data)); s.onclose = s.onerror = () => n(new Error('closed')); setTimeout(() => n(new Error('late')), 10000); });
    await new Promise((y, n) => { s.onopen = y; s.onerror = () => n(new Error('no vault')); });
    let answer = next(); s.send(JSON.stringify({ v: 1, pair: side.pub }));
    const { pub, proof } = await answer; if (!pub) return 'closed';
    const k = await pairKeys(side, pub, code, side.pub, pub);
    if (k.vaultProof !== proof) { s.send(JSON.stringify({ proof: 'no' })); return 'wrong'; }
    answer = next(); s.send(JSON.stringify({ proof: k.addonProof }));
    if (!(await answer).paired) return 'wrong';
    await chrome.storage.local.set({ secret: k.secret }); ws?.close(); setTimeout(start, 200); return 'paired';
  } catch (e) { return e.message === 'no vault' ? 'none' : 'closed'; } finally { s.close(); }
}
chrome.runtime.onMessage.addListener((m, from, answer) => { if (from.id !== chrome.runtime.id || !from.url?.startsWith(chrome.runtime.getURL(''))) return; if (m.pair) { pair(String(m.pair)).then(answer); return true; } });
// Put into Chrome, or loaded again, with nothing to connect it: its page asks for the code. A secret Vault turns away (the
// owner disconnected this Chrome) counts as nothing; one Vault hasn't answered yet doesn't, it may just be starting.
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (!['install', 'update'].includes(reason)) return;
  for (let i = 0; i < 24 && met !== 'taken'; i++) {
    if (met === 'turned away' || !(await chrome.storage.local.get('secret')).secret) return chrome.runtime.openOptionsPage();
    await new Promise(y => setTimeout(y, 250));
  }
});
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());
chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });   // never to a page the add-on works on
chrome.alarms.create('line', { periodInMinutes: 0.5 }); chrome.alarms.onAlarm.addListener(start); chrome.runtime.onStartup.addListener(start);
start();
