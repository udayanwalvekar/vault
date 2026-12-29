// Signing in. The gateway finds the sign-in boxes, checks the page's real address against the saved login,
// types the password itself, presses sign in, and tells the agent only what happened.
// Checks inside the page run in a private "isolated world": the page's own scripts can't see or change them.
import { sameSite, savedFor } from './share.mjs';
import { AUTOFILL } from './items.mjs';
import { NOTED } from './store.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

export function originOf(url) { try { return new URL(url).origin; } catch { return null; } }

export function okScheme(origin, allowHttpLocal) {
  if (!origin) return false;
  if (origin.startsWith('https://')) return true;
  return allowHttpLocal && /^http:\/\/(127\.0\.0\.1|([a-z0-9-]+\.)*localhost)(:\d+)?$/.test(origin);
}

// Every visible input on the page, including same-site frames, with the address of the document it sits in.
export async function findFields(tab) {
  const mainFrame = await tab.mainFrameId();
  const { root } = await tab.send('DOM.getDocument', { depth: -1, pierce: true });
  const inputs = []; let order = 0;
  const walk = (node, frameId, docUrl) => {
    if (node.nodeName === '#document' && node.documentURL) docUrl = node.documentURL;
    if (node.nodeName === 'INPUT') {
      const a = {}; const l = node.attributes || [];
      for (let i = 0; i < l.length; i += 2) a[l[i].toLowerCase()] = l[i + 1];
      inputs.push({ id: node.backendNodeId, frameId, docUrl, type: (a.type || 'text').toLowerCase(), attrs: a, order: order++ });
    }
    for (const c of node.children || []) walk(c, frameId, docUrl);
    for (const c of node.shadowRoots || []) walk(c, frameId, docUrl);
    if (node.contentDocument) walk(node.contentDocument, node.frameId || frameId, node.contentDocument.documentURL);
  };
  walk(root, mainFrame, root.documentURL);
  const out = [];
  for (const i of inputs) {
    if (i.type === 'hidden') continue;
    try { const { model } = await tab.send('DOM.getBoxModel', { backendNodeId: i.id }); if (model.width > 0 && model.height > 0) out.push(i); } catch {}
  }
  return out;
}

// Where a node sits: the frame and the address of the document it belongs to. null if it is not on the page.
export async function whereIs(tab, backendNodeId) {
  const mainFrame = await tab.mainFrameId();
  const { root } = await tab.send('DOM.getDocument', { depth: -1, pierce: true });
  let found = null;
  const walk = (n, frameId, docUrl) => {
    if (found) return;
    if (n.nodeName === '#document' && n.documentURL) docUrl = n.documentURL;
    if (n.backendNodeId === backendNodeId) {
      const a = {}; const l = n.attributes || []; for (let i = 0; i < l.length; i += 2) a[l[i].toLowerCase()] = l[i + 1];
      found = { docUrl, name: n.nodeName, attrs: a, main: frameId === mainFrame }; return;
    }
    for (const c of n.children || []) walk(c, frameId, docUrl);
    for (const c of n.shadowRoots || []) walk(c, frameId, docUrl);
    if (n.contentDocument) walk(n.contentDocument, n.frameId || frameId, n.contentDocument.documentURL);
  };
  walk(root, mainFrame, root.documentURL);
  return found;
}

const isUserBox = f => ['text', 'email', 'tel'].includes(f.type) || /username|email/.test(f.attrs.autocomplete || '');
const isPwBox = f => f.type === 'password';
// A box that asks who you are (an email, a username, a phone number), told from a search box by what it calls itself.
const hint = f => [f.attrs.name, f.attrs.id, f.attrs.placeholder, f.attrs['aria-label']].join(' ').slice(0, 300);
const isNameBox = f => f.type === 'email' || /username|email|webauthn|tel/.test(f.attrs.autocomplete || '') || (['text', 'tel'].includes(f.type) && /e-?mail|user|log-?in|identi|account|phone|mobile/i.test(hint(f)) && !/search/i.test(hint(f)));
const isEmailBox = f => f.type === 'email' || /email/.test(f.attrs.autocomplete || '') || /e-?mail/i.test(hint(f));

// Which ways in a sign-in page offers, read from the names of its buttons, links and words against a short fixed list.
// What comes back holds only the vault's own words and refs to click: nothing a page wrote is passed on to an agent.
// parts: { ref, role: 'button' | 'link' | 'text', name } (tab.parts). Then what the page's own boxes are: a password box,
// the ref of a box that asks who you are, of one that asks for an email, and of Google's own button; and the site's name.
const WITH = /^(?:or )?(?:continue|sign ?in|sign ?up|log ?in|login|connect|authenticate|register|join) (?:with|using|via|through) (?:your |an? |my )?(.+)$/;
const WAY = [['google', /^google\b/], ['apple', /^apple\b/], ['github', /^github\b/], ['microsoft', /^microsoft\b/], ['facebook', /^facebook\b/], ['x', /^(x|twitter)\b/],
  ['passkey', /^pass ?key\b/], ['sso', /^(saml )?sso\b|^single sign.?on\b|^saml\b/], ['email', /^e-?mail\b|^(magic|login|sign.?in) link\b/], ['phone', /^(phone|mobile|sms|otp|whatsapp)\b/], ['password', /^password\b/]];
// The same, said another way. On a button or link it gives its ref; in the page's plain words, only that it is there.
const SAID = [['email', /\b(e-?mail|send) me an? (one.?time |login |sign.?in |magic )?(link|code)\b|\b(magic|login) link\b/], ['passkey', /\bpass ?key\b/], ['sso', /\bsso\b|\bsingle sign.?on\b/],
  ['phone', /^use (my |your )?(phone|mobile)\b|\botp (based )?(login|sign.?in)\b/]];
const BARE = ['google', 'apple', 'github', 'microsoft'];   // a button named only "Google" counts next to sign-in boxes; a footer has such links too
export function waysIn(parts, { password = false, name = null, email = null, google = null, host = '' } = {}) {
  const o = {}; let more = 0; const set = (k, v) => { if (o[k] === undefined || (o[k] === true && v !== true)) o[k] = v; };
  if (password) o.password = true;
  for (const p of parts) {
    if (String(p.name).length > 80) continue;   // no button that signs you in has a name this long, and a page decides the length
    const n = String(p.name).toLowerCase().replace(/\u{1d54f}/gu, 'x').replace(/\s+/g, ' ').replace(/^[^a-z0-9]+/, '');
    if (p.role === 'text') { for (const [k, re] of SAID) if (re.test(n)) set(k, true); continue; }
    const m = WITH.exec(n), k = m && WAY.find(([, re]) => re.test(m[1]))?.[0];
    if (k) set(k, k === 'password' ? true : p.ref);
    else if (m) more++;   // "Continue with <a name the vault has no word for>"
    else if (BARE.includes(n)) { if ((password || name !== null) && !host.includes(n)) set(n, p.ref); }   // not the site's own name in its menu
    else { for (const [w, re] of SAID) if (re.test(n)) set(w, p.ref); if (/\bpassword\b/.test(n)) o.password = true; }
  }
  if (google !== null) set('google', google);   // Google's own button, in a frame of Google's
  if (!o.password && o.email === undefined && email !== null) o.email = email;   // an email box and no word of a password
  if (more) o.more = more;
  return o;
}
async function offersOf(tab, pw, fields) {
  if (tab.outside) return {};   // another browser's own words are not the vault's to pass on, and its refs mean nothing to an agent
  try { return waysIn(await tab.parts(), { password: !!pw, name: fields.find(isNameBox)?.id ?? null, email: fields.find(f => isNameBox(f) && isEmailBox(f))?.id ?? null, google: (await tab.googleButtons())[0] ?? null, host: hostOf(await tab.url()) }); } catch { return {}; }
}
export const CALLED = { google: 'Google', apple: 'Apple', github: 'GitHub', microsoft: 'Microsoft', facebook: 'Facebook', x: 'X', email: 'a code or link by email', phone: 'a code sent to a phone', sso: 'a company sign-in (SSO)', passkey: 'a passkey' };
// The ways in the vault tells an agent to try by itself: the ones an agent may note afterwards (vault how), and no others.
// Facebook and X are named when a page offers them, and are the owner's to say.
const THROUGH = NOTED.filter(k => k !== 'email');
const listed = (l, and = 'and') => l.length > 1 ? l.slice(0, -1).join(', ') + ` ${and} ` + l[l.length - 1] : l[0] || '';
const others = o => Object.keys(o).filter(k => CALLED[k]);
const says = o => listed(others(o).map(k => CALLED[k])) + (o.more ? ` (and ${o.more} more the vault has no word for: vault see shows ${o.more > 1 ? 'them' : 'it'})` : '');
const hostOf = origin => { try { return new URL(origin).host; } catch { return 'this site'; } };

// The line for the owner when a login is saved for a sister address: the one command that makes it work here too.
export const sameAsLine = (origin, sister) => `Vault has a login for ${hostOf(sister)} but not for ${hostOf(origin)}, and it types a password only on the exact address it was saved for. To use the same login on ${hostOf(origin)}, run this in your own Terminal: vault add ${origin} --same-as ${sister}  Run it only if both addresses belong to the same company`;
export const pasteable = origin => /^[\w.:\/-]+$/.test(origin);   // the owner pastes the line into a Terminal: only a plain address goes into one
// A login is saved for this site, but not under the account the agent named: say which are, not "nothing saved".
export function otherAccounts(store, origin, account) {
  const all = account ? store.find(origin) : []; if (!all.length) return null;
  const named = String(account).replace(/[^\x20-\x7e]/g, '?').slice(0, 40);
  return { result: 'which_account', origin, accounts: all.map(e => e.username), why: `${all.length} login${all.length === 1 ? ' is' : 's are'} saved for this site, none under account=${named}. Run vault login again with account=<one of these, exactly>` };
}

// How the owner signs in here, when it is not a saved password (vault how). The owner's own word comes before anything
// saved: it is newer than a password Chrome once kept. An agent's note (by: 'agent') is only ever said where there is
// nothing to type anyway, and says whose it is: it changes the vault's words, never whether or where a password is typed.
// offers: the page's ways in, at home. Without them (another browser) nothing is said about vault see or refs, which work only at home.
export function ownersWay(way, origin, offers) {
  if (!way || way.how === 'password') return null;
  const day = iso => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const noted = way.by === 'agent', set = noted ? `noted by an agent on ${day(way.set)}, not confirmed by the owner` : 'by the owner', said = noted ? set : 'set by the owner';
  const host = hostOf(origin), { how, account } = way, base = { origin, how, account, set }, ref = typeof offers?.[how] === 'number' ? offers[how] : undefined;
  const check = noted ? '. If that does not fit this page or this job, go by offers, or ask the owner' : '';
  if (how === 'owner') return { result: 'owner_only', ...base, why: `the owner signs in to ${host} themselves (set by the owner): it wants something only they have, such as a passkey or a code on their own devices. Tell them the site and what the job needs`,
    reply: `Signing in to ${host} is yours: you told Vault to leave it to you. Tell me when you are signed in there, and in which browser.` };
  if (how === 'none') return { result: 'no_login', ...base, why: `the owner has no account on ${host} and does not want one made (set by the owner). Do the job without signing in if you can, or tell the owner what it needs` };
  if (how === 'phone') return { result: 'other_way', ...base, why: `the owner signs in to ${host} with a code sent to their phone (set by the owner). Start the sign-in on the page, then ask the owner for the code, naming the site` };
  if (how === 'email') return { result: 'other_way', ...base, ref, why: `the owner signs in to ${host} with a code or link sent by email${account ? ' to ' + account : ''} (${said}). ${ref ? `Start at ref ${ref} (the email box, or the button that leads to it)` : offers ? 'Find the email box (vault see)' : 'Find the email box there with your own browser tool'}: type that address, press continue, then get the code or the link from that inbox (the guide says how)${check}` };
  const P = CALLED[how];
  return { result: 'other_way', ...base, ref, why: `the owner signs in to ${host} through ${P}${account ? ' as ' + account : ''} (${said}). ${ref ? `Press that button (ref ${ref})` : offers ? `This page shows no ${P} button the vault can name: look with vault see, or open the site's sign-in page. If the site is already signed in, there is nothing to do` : `Press the ${P} button there`}. If ${P} asks for a sign-in, run vault login there${account ? ' with account=' + account : ''}. If it shows another account, switch to that one: do not carry on as the wrong one${check}` };
}

// Nothing can be typed here. Says why as exactly as the vault can: a login is saved but not under that account; the boxes
// sit in a frame; a login is saved for a sister address; and which other ways in the page offers.
async function nothingToType(tab, store, { origin, account, pw, anchor, fields, all, mainFrame }) {
  const wrong = anchor && otherAccounts(store, origin, account); if (wrong) return wrong;
  if (!pw && !(anchor && isNameBox(anchor))) {
    const inFrame = all.find(f => f.frameId !== mainFrame && (isPwBox(f) || /username|webauthn/.test(f.attrs.autocomplete || '')));
    if (inFrame) {   // a frame of the site's own is named; another site's is not (its name is a word the page chose)
      const from = originOf(inFrame.docUrl), own = from && (from === origin || sameSite(origin, from));
      return { result: 'not_found', origin, in_frame: own ? from : true, why: `the sign-in boxes are inside a frame${own ? ' from ' + hostOf(from) : ' from another site'}, and the vault never types inside a frame (a page could frame a real sign-in and take what is typed). ${own && from !== origin ? 'If that address has a sign-in page of its own, open it and run vault login there; otherwise this' : 'This'} sign-in is the owner's: tell them the site` };
    }
  }
  const o = await offersOf(tab, pw, fields), saved = store.find(origin).length, sisters = saved ? [] : savedFor(store, origin), extra = others(o), host = hostOf(origin);
  const more = { ...(sisters.length ? { saved_for: sisters } : {}), ...(Object.keys(o).length ? { offers: o } : {}) };
  const note = store.how(origin), noted = note?.by === 'agent' && !tab.outside && ownersWay(note, origin, o); if (noted) return { ...noted, ...more };   // an agent's note of how it got in before
  if (!anchor && (saved || !extra.length)) return !extra.length ? { result: 'not_found', why: 'no sign-in boxes on this page' }
    : { result: 'not_found', origin, ...more, why: 'no sign-in boxes on this page, and a login is saved for this site. If the site is already signed in, there is nothing to do. If a button here opens the sign-in form, press it and run vault login again (offers: what this page shows; the numbers are refs for vault click)' };
  const also = sisters.length ? ` A login is saved for ${listed(sisters.map(hostOf))}, ${sisters.length > 1 ? 'other addresses' : 'another address'} of the same site: the vault types a password only on the exact address it was saved for, so if that address has its own sign-in page, open it and run vault login there.` : '';
  const through = extra.filter(k => THROUGH.includes(k)).map(k => CALLED[k]);
  const press = ` press that button (the numbers in offers are refs for vault click), pick the account for this job, and stop if it asks to allow more than name and email, or to make a new account.`;
  if (!o.password && extra.length) return { result: 'other_way', origin, ...more, why: `this page shows no password box, and nothing is saved for ${sisters.length ? 'this address' : 'this site'}. It offers ${says(o)}.${also}`
    + (through.length ? ` Through ${listed(through, 'or')}:${press}` : '')
    + (o.email ? ' By email: type the owner\'s email for this job, press continue, then get the code or the link from their inbox (the guide says how); if a password box comes instead, run vault login again.' : '')
    + (o.phone ? ' A code sent to a phone is the owner\'s to give.' : '') + (o.passkey || o.sso ? ' A passkey or a company sign-in is the owner\'s to do.' : '') + ' If you can\'t tell which one the owner uses, ask them' };
  // With a button for Google or the like on the page, that is tried first: the owner often has no password on such a site.
  // The ready line for the owner comes only when there is nothing else to try, since an agent hands a ready line straight on.
  const why = (sisters.length ? 'nothing is saved for this address.' + also.replace(/\.$/, '') : 'nothing is saved for this site')
    + (through.length ? `. The page also offers ${says(o)}: the owner may well sign in that way, so try it first:${press} If that does not get you in, tell the owner the site` : extra.length ? `. The page also offers ${says(o)}` : '')
    + (!pasteable(origin) ? '' : (through.length ? '; ' : '. ') + (sisters.length && pasteable(sisters[0]) ? `${through.length ? 't' : 'T'}o use the same login here, the owner runs: vault add ${origin} --same-as ${sisters[0]}` : `${through.length ? 'i' : 'I'}f they use a password here, they save it with: vault add ${origin}`));
  const reply = !pasteable(origin) || through.length ? undefined
    : sisters.length && pasteable(sisters[0]) ? sameAsLine(origin, sisters[0])
    : `Vault has no login for ${host}. If you sign in there with a password, save it in your own Terminal: vault add ${origin}` + (extra.length ? `  If you sign in there another way (${listed(extra.map(k => CALLED[k]), 'or')}), tell me which.` : '');
  return { result: 'no_login', origin, ...more, why, reply };
}

async function inPage(tab, field, fn, ...args) {
  const { executionContextId } = await tab.send('Page.createIsolatedWorld', { frameId: field.frameId, worldName: 'agent-vault' });
  const { object } = await tab.send('DOM.resolveNode', { backendNodeId: field.id, executionContextId });
  const r = await tab.send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: fn, arguments: args.map(value => ({ value })), returnByValue: true });
  return r.result.value;
}

const FOCUS = `function (wantPw) { this.focus(); if (this.select) this.select();
  return this.getRootNode().activeElement === this && (!wantPw || this.type === 'password'); }`;
// Checks the box and types into it in one go, inside the very document the box belongs to. Nothing can run in between,
// and if the page has moved on, that document is gone and nothing is typed. (Checking first and typing with a second
// message left a gap of a few ms: a window the tab had opened earlier could send the tab to another site in it, and the
// password was typed there. Review, 22 Dec.) getRootNode: a box inside a web component has its own active element.
const TYPE = `function (s, wantPw, origin, until) { if (Date.now() > until) return 'late'; if (location.origin !== origin || self.origin !== origin) return false; this.focus(); if (this.select) this.select();
  if (this.getRootNode().activeElement !== this || (wantPw && this.type !== 'password')) return false;
  return document.execCommand('insertText', false, s); }`;
// A page too busy to get to it in time types nothing: whoever asked has given up by then, or the owner has said stop. In
// another browser that time is short, and it is asked again.
async function put(tab, field, s, wantPw, origin) {
  for (let i = 0; i < 8; i++) { const r = await inPage(tab, field, TYPE, s, wantPw, origin, Date.now() + (tab.outside ? 1500 : 30e3)); if (r !== 'late') return r; }
  return false;
}
const LEN = `function () { return this.getRootNode().activeElement === this ? this.value.length : -1; }`;
const CLEAR = `function () { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  set.call(this, ''); this.dispatchEvent(new Event('input', { bubbles: true })); return true; }`;
// After a failed check: remove the secret from any box in this frame it may have landed in.
const SCRUB = `function (s) { let n = 0; for (const el of new Set([this, ...this.ownerDocument.querySelectorAll('input, textarea')])) {
  if (el.value && el.value.includes(s)) { const p = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(p, 'value').set.call(el, el.value.split(s).join('')); el.dispatchEvent(new Event('input', { bubbles: true })); n++; } } return n; }`;

// Where pressing Enter sends the form: its action, and its default button's formaction if it has one. Both must be
// the saved site, or a page that shows injected HTML could post the password somewhere else (review, 9 Dec).
// Asked of the browser, since a box named "action" would answer for the form; and an image button is not in its elements.
const FORM_TARGETS = `function () { const f = this.form; if (!f) return []; const of = what => Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, what).get.call(f);
  const bs = [...of('elements'), ...this.getRootNode().querySelectorAll('input[type=image]')].filter(e => e.form === f && (e.type === 'submit' || e.type === 'image') && e.hasAttribute('formaction'));
  return [of('action')].concat(bs.map(b => b.formAction)); }`;
// After a sign-in, every password box in every frame is emptied, whatever it holds: a page that takes the form away
// and draws it again keeps the values. (It never looks at what is in them, so it can't be used to test a guess.)
const EMPTY_PW = `function () { let n = 0; const empty = root => { for (const el of root.querySelectorAll('*')) {
  if (el.shadowRoot) empty(el.shadowRoot);
  if (el instanceof HTMLInputElement && el.type === 'password' && el.value) { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ''); el.dispatchEvent(new Event('input', { bubbles: true })); n++; } } }; empty(this); return n; }`;
async function emptyPasswordBoxes(tab) {
  let tree; try { ({ frameTree: tree } = await tab.send('Page.getFrameTree')); } catch { return; }
  const ids = []; const walk = t => { ids.push(t.frame.id); (t.childFrames || []).forEach(walk); }; walk(tree);
  for (const frameId of ids) {
    try {
      const { executionContextId } = await tab.send('Page.createIsolatedWorld', { frameId, worldName: 'agent-vault' });
      const { result } = await tab.send('Runtime.evaluate', { expression: 'document', contextId: executionContextId });
      await tab.send('Runtime.callFunctionOn', { objectId: result.objectId, functionDeclaration: EMPTY_PW, returnByValue: true });
    } catch {}
  }
}

async function typeSecretInto(tab, field, secret, isPassword) {
  if (!(await put(tab, field, secret, isPassword, originOf(field.docUrl)).catch(() => false))) return 'focus_moved';
  const len = await inPage(tab, field, LEN).catch(() => -1);
  if (len !== secret.length) { await inPage(tab, field, SCRUB, secret).catch(() => {}); return 'focus_moved'; }
  return 'ok';
}

// Before submitting: if the page has a "verify you are human" check, give it time to pass by itself (most do,
// invisibly), then tick the box once. Returns false if it still hasn't passed: a person has to do it.
async function checkPassed(tab) {
  let frames = []; try { frames = await tab.challengeFrames(); } catch {}
  if (!frames.length) return true;
  for (let i = 0; i < 16; i++) { if (await tab.tokenPresent()) return true; await sleep(500); }
  const r = await tab.tick();
  return r.result === 'passed';
}

async function pressEnter(tab) {
  await tab.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
  await tab.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
}

async function waitFor(tab, test, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await sleep(300);
    let f; try { f = await findFields(tab); } catch { continue; }   // mid-navigation
    const r = await test(f); if (r) return r;
  }
  return null;
}

// A password box that has just appeared is often drawn again, or the cursor moved, while the page slides in (X does this).
// Wait until the same box has stood still for 0.9 s, at most 6 s. Nothing secret is typed meanwhile.
async function settled(tab, pw, mainFrame, origin) {
  let calm = 0, last = pw, shape = '';
  for (let i = 0; i < 20 && calm < 3; i++) {
    await sleep(300);
    let now, s = ''; try {
      now = await visiblePw(tab, await findFields(tab), mainFrame, origin);
      if (now) s = JSON.stringify((await tab.send('DOM.getBoxModel', { backendNodeId: now.id })).model.content);
    } catch { now = null; }   // mid-navigation
    if (now && last && now.id === last.id && s === shape) calm++; else calm = 0;
    last = now; shape = s;
  }
  return last;
}

// Can a person see this box? X keeps a hidden password box (inert, see-through) on the page that asks only for the name.
const VISIBLE = `function (faint) { if (!this.checkVisibility({ opacityProperty: !faint, visibilityProperty: true })) return false;
  for (let e = this; e; e = e.parentElement || e.getRootNode().host || null) if (e.inert) return false; return true; }`;
async function visiblePw(tab, fields, mainFrame, origin, faint = false) {   // faint: a see-through box counts too
  for (const f of fields) if (isPwBox(f) && f.frameId === mainFrame && (!origin || originOf(f.docUrl) === origin) && await inPage(tab, f, VISIBLE, faint).catch(() => false)) return f;
  return null;
}

// Still on the page? A removed box can linger in memory, detached, so ask the page itself.
async function onPage(tab, field) { try { return await inPage(tab, field, 'function () { return this.isConnected; }') === true; } catch { return false; } }

export async function login(tab, store, opts = {}) {
  let pw = null, secret = null, codeBox = null;
  try { return await signIn(tab, store, opts, (f, s, c) => { if (f) { pw = f; secret = s; } if (c) codeBox = c; }); }
  finally {
    // Whatever happened, a password box the vault filled never outlives the sign-in with its value in it, and no other
    // box on the page keeps the password either. A code box it filled is emptied too.
    if (pw && await onPage(tab, pw)) { try { await inPage(tab, pw, CLEAR); } catch {} }
    if (secret) await emptyPasswordBoxes(tab);
    await emptyBoxes(tab, codeBox);
    secret = null;
  }
}

// check, when given, says why this login may not be typed here (null: it may). It runs before anything is typed, and once
// more with the password itself, right before that is.
async function signIn(tab, store, { account, allowHttpLocal = false, check } = {}, track) {
  const mainFrame = await tab.mainFrameId();
  const pageOrigin = originOf(await tab.url());
  // Only boxes in the page itself, never in a frame: a page could frame the real sign-in page and steal the cursor.
  let all = await findFields(tab), fields = all.filter(f => f.frameId === mainFrame);
  let pw = await visiblePw(tab, fields, mainFrame);
  // Only a hidden one: it may be fading in with the page. One that stays see-through but can be typed in is how some sites
  // draw theirs, or a slow fade. One switched off (inert, as X's) is left alone: that page asks for the name first.
  if (!pw && fields.some(isPwBox)) {
    pw = await waitFor(tab, f => visiblePw(tab, f, mainFrame), 1500);
    all = await findFields(tab); fields = all.filter(f => f.frameId === mainFrame);
    pw = pw || await visiblePw(tab, fields, mainFrame, undefined, true);
  }
  const anchor = pw || fields.find(isUserBox);
  const secure = okScheme(pageOrigin, allowHttpLocal), nothing = { account, pw, anchor, fields, all, mainFrame };
  const said = secure ? store.how(pageOrigin) : null;
  const way = said && !said.by && ownersWay(said, pageOrigin, tab.outside ? null : await offersOf(tab, pw, fields)); if (way) return way;
  if (!anchor) return secure ? nothingToType(tab, store, { origin: pageOrigin, ...nothing }) : { result: 'not_found', why: 'no sign-in boxes on this page' };
  const origin = originOf(anchor.docUrl);
  if (origin !== pageOrigin) return { result: 'refused', why: 'sign-in boxes belong to a different site than the page', origin };
  if (!okScheme(origin, allowHttpLocal)) return { result: 'refused', why: 'not a secure (https) page', origin };

  const entries = store.find(origin, account);
  if (!entries.length) return nothingToType(tab, store, { origin, ...nothing });
  if (entries.length > 1) return { result: 'which_account', origin, accounts: entries.map(e => e.username) };
  const entry = entries[0];
  const no = check ? await check(entry) : null;
  if (no) return { result: 'vault_only', origin, why: no };

  let userBox = null;   // the box the vault typed the username into, never taken for a code box
  // Two-step sign-in: the name first, then the password on the next screen.
  if (!pw) {
    userBox = anchor;
    const r = await typeSecretInto(tab, anchor, entry.username, false);
    if (r !== 'ok') return { result: 'refused', why: 'the cursor jumped to another box', origin };
    if (!(await checkPassed(tab))) return { result: 'bot_check', why: 'the site wants "verify you are human" and one tick did not pass it; a person has to do it', origin };
    await pressEnter(tab);
    pw = await waitFor(tab, f => visiblePw(tab, f, mainFrame, origin), 10000);
    if (!pw) return { result: 'not_signed_in', why: `no password box appeared after the name: the site may be asking for something else first, or holding this browser back (${tab.outside ? 'look at the page there with your own browser tool' : 'vault see shows the page'})`, origin };
    pw = await settled(tab, pw, mainFrame, origin);
    if (!pw) return { result: 'not_signed_in', why: 'the password box went away again after the name', origin };
    if (originOf(await tab.url()) !== origin) return { result: 'refused', why: 'the page moved to a different site', origin };
  } else {
    if (originOf(pw.docUrl) !== origin) return { result: 'refused', why: 'password box is on a different site', origin };
    const user = fields.filter(f => isUserBox(f) && f.frameId === pw.frameId && f.order < pw.order).pop();
    if (user) {
      userBox = user;
      const r = await typeSecretInto(tab, user, entry.username, false);
      if (r !== 'ok') return { result: 'refused', why: 'the cursor jumped to another box', origin };
    }
  }

  const targets = await inPage(tab, pw, FORM_TARGETS).catch(() => null);
  if (!Array.isArray(targets) || targets.some(u => originOf(u) !== origin))
    return { result: 'refused', why: 'this form would send the password to another site', origin };

  const before = await tab.url();
  let secret = await store.secret(origin, entry.username);
  const late = check ? await check(entry, secret) : null;
  if (late) { secret = null; return { result: 'vault_only', origin, why: late }; }
  track(pw, true);
  const r = await typeSecretInto(tab, pw, secret, true);
  if (r !== 'ok') { secret = null; return { result: 'refused', why: 'the cursor jumped away from the password box; nothing was left on the page', origin }; }
  tab.filled.add(pw.id);
  if (!(await checkPassed(tab))) { secret = null; return { result: 'bot_check', why: 'the site wants "verify you are human" and one tick did not pass it; a person has to do it', origin }; }
  // A code box in the password's own form (some sites ask for both at once): with a saved key, the vault fills it too.
  let code = null, codeBox = null;
  if (store.hasCode(origin, entry.username)) {
    const b = ((await codeBoxes(tab, origin, { strictText: false })) || []).filter(x => x.id !== pw.id && x.id !== userBox?.id);
    if (b.length === 1 && await sameForm(tab, b[0], pw)) {
      try { code = await freshCode(store, origin, entry.username); }
      catch (e) {   // the key is on the owner's other Mac (vault codes), and it gave no code
        if (store.localHas(origin, entry.username)) throw e;
        secret = null; return { result: 'needs_code', origin, account: entry.username, authenticator: true, why: `the authenticator key for this login is on the owner's other Mac, and it gave no code: ${e.message}. Nothing was sent; tell the owner the site and that reason` };
      }
      codeBox = b; track(null, null, codeBox);
    }
  }
  // While the form is sent, no request may carry the password (or the code) in its address: a form sent by GET would put
  // it in the address bar, the history and every reply about the page. Such a request is stopped before it leaves.
  const guard = await tab.guardAddresses([secret, code].filter(Boolean));
  secret = null;
  try {
    if (codeBox) {
      const no = await typeCode(tab, origin, codeBox, code);
      code = null;
      if (no) return { result: 'refused', why: no, origin };
      if (!(await inPage(tab, pw, FOCUS, true).catch(() => false))) return { result: 'refused', why: 'the cursor could not go back to the password box', origin };   // Enter sends the password's form
    }
    const done = await afterSubmit(tab, guard, { pw, before, origin, mainFrame, entry });
    return codeBox && done.result === 'signed_in' ? { ...done, two_step: 'authenticator code, typed by the vault' } : done;
  }
  finally { code = null; await guard.stop(); }
}

// Looks again and again until what it looks for has held for a second and a half, and returns that. One look can take long
// (LinkedIn's home page on a busy Mac: 4 to 13 s), and says nothing of when in that time it saw the page. So what counts is
// the time from the end of the first good look to the start of another, and a no comes only from a look that began after ms
// have passed (10 s more for a page that can't be looked at at all). stop() ends it at once, whatever the look said.
// While the site still owes an answer (waiting), it is too early for a no: that comes 5 s after the answer, or after 40 s.
export async function held(look, ms, stop = () => null, waiting = () => false) {
  const start = Date.now(); let end = start + ms, since = 0;
  for (;;) {
    await sleep(300);
    const at = Date.now(); let r = null, saw = true; try { r = await look(); } catch { saw = false; }   // mid-navigation
    const no = stop(); if (no) return no;
    if (waiting()) end = Math.max(end, Math.min(Date.now() + 5000, start + 40e3));
    if (!r) { since = 0; if (at > end + (saw ? 0 : 10e3)) return null; }
    else if (!since) since = Date.now(); else if (at - since >= 1500) return r;
  }
}

async function afterSubmit(tab, guard, { pw, before, origin, mainFrame, entry }) {
  await pressEnter(tab);

  // Signed in = the filled box is gone from the page, or the page moved on, and no password box shows for a second
  // and a half in a row. A box that is only shrunk or hidden does not count, and a form the page takes away and
  // draws again (a wrong password, "Signing in…" then the same form) is not a sign-in.
  return await held(async () => {
    const gone = !(await onPage(tab, pw)), now = await tab.url(), f = await findFields(tab);
    const pwShown = gone ? f.some(x => isPwBox(x) && x.frameId === mainFrame) : f.some(isPwBox);
    return (gone || now !== before) && !pwShown ? { result: 'signed_in', origin, account: entry.username, url: now } : null;
  }, 12000, () => guard.blocked && { result: 'refused', why: 'this form would put the password in the page address, so the vault stopped it', origin, account: entry.username }, guard.waiting)
    || { result: 'not_signed_in', why: guard.waiting() ? `the site had not answered when the vault stopped waiting: it may still work, or the password may be wrong. Look at the page before trying again (${tab.outside ? 'with your own tool in that browser' : 'vault see'})` : 'the password box is still there: wrong password, a code, or a bot check', origin, account: entry.username };
}

// The second step, after the vault's own password on this same site. The vault types an authenticator code only into a
// box that clearly asks for one (a bare "code" or "verify" is not enough: a search or promo box must never get it), or
// a row of one-digit boxes on a page that talks about a code, and only on a page that asks for an authenticator code,
// not one that says a code was sent by text or email.
const CODE_HINT = /one.?time|otp|totp|authenticator|2fa|mfa|two.?factor|two.?step|2.?step|verification.?code|security.?code|auth.?code|passcode/i;
const ASKS_CODE = /authenticat|two.?factor|two.?step|2.?step|2fa|mfa|multi.?factor|verification code|security code|one.?time|\b6.?digit|six.?digit|code (from|in) (your|the) .{0,30}app/i;
const SENT_CODE = /text message|\bsms\b|we (sent|texted|emailed)|sent (a|the|your) code|check your (email|phone|inbox)|ending in \d/i;
const BY_APP = /authenticator|authentication app|code (from|in) (your|the) .{0,30}app/i;

// Whether the page says plainly that the code went by text message or by email: 'text', 'email', or null when it says
// neither or both. For the agent to know where to look; it changes nothing about what the vault types.
export function sentBy(text) {
  const t = String(text).slice(0, 20000);
  const sms = /\btext message\b|\bsms\b|\btexted\b|\bby text\b|sent (it |a code |the code |your code )?to (your |the )?(phone|mobile|number)\b|(phone|mobile) number ending|\bending in \d{2,4}\b/i.test(t);
  const mail = /\bemailed\b|\bby e-?mail\b|check your (e-?mail|inbox)\b|sent (it |a code |the code |your code |an e-?mail )?to (your |the )?(e-?mail|inbox)\b|sent to \S{1,60}@\S/i.test(t);
  return sms === mail ? null : sms ? 'text' : 'email';
}

export async function pageText(tab) {
  try {
    const { executionContextId } = await tab.send('Page.createIsolatedWorld', { frameId: await tab.mainFrameId(), worldName: 'agent-vault' });
    const { result } = await tab.send('Runtime.evaluate', { expression: "(document.body && document.body.innerText || '').slice(0, 20000)", contextId: executionContextId, returnByValue: true });
    return String(result.value || '');
  } catch { return ''; }
}
// After the password, some sites wait for a tap on the owner's phone ("Check your LinkedIn app", Google's "Tap Yes"). Only on
// an address that is still part of signing in, so a home page with such words is not taken for one.
const PHONE_TAP = /check your .{0,30}(app|phone|device|tablet)\b|tap (yes|approve|allow)|sent (a|you a) (push )?notification|approve (the|this|your) (sign.?in|log.?in|request)|open the .{0,30} app/i;
const SIGNING_IN = /(^|[/_.-])(challenges?(v\d)?|checkpoint|verify|verification|sign[_-]?in|log[_-]?(in|on)|auth|authenticate|oauth2?|2fa|mfa|two[_-]?(factor|step)|sso)(?=$|[/_.-])/i;   // whole words, so /blog/insights is not one
export async function wantsTap(tab) { let u; try { u = new URL(await tab.url()); } catch { return false; } return SIGNING_IN.test(u.pathname) && PHONE_TAP.test(await pageText(tab)); }
// What kind of second-step page this is: 'app' (wants an authenticator code), 'sent' (a code sent by text or email),
// 'ask' (asks how to check it's you, or about a code, without saying which), or null.
export function codePageKind(text) {
  if (BY_APP.test(text)) return 'app';
  if (SENT_CODE.test(text)) return 'sent';
  if (ASKS_CODE.test(text)) return 'ask';
  return null;
}

export async function codeBoxes(tab, origin, { strictText } = {}) {
  const mainFrame = await tab.mainFrameId();
  const f = (await findFields(tab)).filter(x => x.frameId === mainFrame && originOf(x.docUrl) === origin && !['password', 'checkbox', 'radio', 'submit', 'button', 'image', 'file', 'search'].includes(x.type));
  const hinted = f.filter(x => /one-time-code/i.test(x.attrs.autocomplete || '') || CODE_HINT.test([x.attrs.autocomplete, x.attrs.name, x.attrs.id, x.attrs.placeholder, x.attrs['aria-label']].join(' ')));
  if (hinted.length) return [hinted[0]];
  const digits = f.filter(x => x.attrs.maxlength === '1');
  if (digits.length >= 4 && (strictText === undefined ? ASKS_CODE.test(await pageText(tab)) : strictText)) return digits;
  return null;
}

const VALUE_LEN = `function () { return (this.value || '').length; }`;
const SAME_FORM = `function (o) { return !!this.form && this.form === o.form; }`;
async function sameForm(tab, a, b) {
  if (a.frameId !== b.frameId) return false;
  try {
    const { executionContextId } = await tab.send('Page.createIsolatedWorld', { frameId: a.frameId, worldName: 'agent-vault' });
    const oa = (await tab.send('DOM.resolveNode', { backendNodeId: a.id, executionContextId })).object.objectId;
    const ob = (await tab.send('DOM.resolveNode', { backendNodeId: b.id, executionContextId })).object.objectId;
    const r = await tab.send('Runtime.callFunctionOn', { objectId: oa, functionDeclaration: SAME_FORM, arguments: [{ objectId: ob }], returnByValue: true });
    return r.result.value === true;
  } catch { return false; }
}

// The code for now. One about to run out may be stale by the time the site checks it: wait for the next one.
async function freshCode(store, origin, username) {
  const first = await store.code(origin, username);   // one ask only, unless it is about to run out (the key may be on another Mac)
  if (first.left >= 4) return first.code;
  await sleep(first.left * 1000 + 500);
  return (await store.code(origin, username)).code;
}

// Types the code into the code box(es), once their form is checked to send to the same site. Returns null when typed,
// or why not (with the boxes emptied again).
async function typeCode(tab, origin, boxes, code) {
  const targets = await inPage(tab, boxes[0], FORM_TARGETS).catch(() => null);
  if (!Array.isArray(targets) || targets.some(u => originOf(u) !== origin)) return 'this form would send the code to another site';
  let typed = true;
  if (boxes.length > 1) {   // one digit per box; the page may move the cursor along by itself
    if (boxes.length < code.length) typed = false;
    for (let i = 0; typed && i < code.length; i++) {
      if (!(await put(tab, boxes[i], code[i], false, origin).catch(() => false))) { typed = false; break; }
      if ((await inPage(tab, boxes[i], VALUE_LEN).catch(() => 1)) !== 1) typed = false;
    }
  } else if (!(await put(tab, boxes[0], code, false, origin).catch(() => false))) typed = false;
  else {
    const n = await inPage(tab, boxes[0], VALUE_LEN).catch(() => code.length);   // a page that sends the form at the last digit has moved on
    if (n !== code.length) typed = false;
  }
  if (typed) return null;
  await emptyBoxes(tab, boxes);
  return 'the cursor jumped away from the code box; the code was taken back off the page';
}
async function emptyBoxes(tab, boxes) { for (const b of boxes || []) if (await onPage(tab, b)) { try { await inPage(tab, b, CLEAR); } catch {} } }

// The second step on its own page: types the code into the code box of the site the vault just signed in to, then
// waits until that box is gone. The agent is paused on the tab meanwhile and only hears what happened. Any request
// whose address would carry the code is stopped, and the code box is emptied whatever happens.
export async function enterCode(tab, store, { origin, username }, { allowHttpLocal = false } = {}) {
  if (originOf(await tab.url()) !== origin || !okScheme(origin, allowHttpLocal)) return { result: 'refused', why: 'the page is not the site the vault signed in to', origin };
  const kind = codePageKind(await pageText(tab));
  const boxes = kind === 'app' || kind === 'ask' ? await codeBoxes(tab, origin, { strictText: true }) : null;
  if (!boxes) return { result: 'needs_code', origin, kind };
  const before = await tab.url();
  let code; try { code = await freshCode(store, origin, username); }
  catch (e) { if (store.localHas(origin, username)) throw e; return { result: 'needs_code', origin, kind, keeper: e.message }; }   // the other Mac gave no code
  const guard = await tab.guardAddresses([code]);
  try {
    const no = await typeCode(tab, origin, boxes, code);
    code = null;
    if (no) return { result: 'refused', why: no, origin };
    // Pages that send the form by themselves at the last digit have already moved on; the rest get Enter.
    if (await onPage(tab, boxes[0]) && await tab.url() === before) await pressEnter(tab);
    return await held(async () => {
      const now = await tab.url(), still = await codeBoxes(tab, origin, { strictText: false }), pwShown = (await findFields(tab)).some(isPwBox);
      return !still && !pwShown && (now !== before || !(await onPage(tab, boxes[0]))) ? { result: 'signed_in', origin, account: username, url: now, two_step: 'authenticator code, typed by the vault' } : null;
    }, 12000, () => guard.blocked && { result: 'refused', why: 'this form would put the code in the page address, so the vault stopped it', origin }, guard.waiting) || { result: 'not_signed_in', why: 'the site did not take the authenticator code: the saved key may be wrong (the owner can save it again with vault 2fa)', origin, account: username };
  } finally { code = null; await guard.stop(); await emptyBoxes(tab, boxes); }
}

// A saved value (vault fill): the agent points at a box, the vault puts one field of one of the owner's items there (a
// document's number, a card's expiry, a line of an address) and says only whether the box took it. As with a password,
// everything happens in one step inside the page, so nothing can move the page in between: its address, what the box is,
// whether the box would cut the value, the typing, and the look afterwards. What the box is is asked of the browser,
// never judged by what it holds.
// Not a search box, not a box whose form sends its fields in the page address or to another site. A box that suggests as
// you type (role combobox) takes only words that are not hidden (how.combo: a line of an address), since what is typed
// there goes to whoever makes the suggestions as each letter lands. A form that says nothing
// about how it is sent would go by address if the browser sent it, so it is set to send in the body instead; a form the
// page's own script sends is not touched by that.
// how (gateway/items.mjs toType) says what kind of value it is, and so which boxes take it and how the look afterwards
// goes. A number: letters and digits only count, capitals aside (real boxes add spaces, drop them and put letters in
// capitals). Words: capitals and runs of spaces aside; they may go into a text area and an email box too. A date:
// digits only count (a box may add its own " / "); a browser's own date or month box is set directly, in the one form
// it takes. A dropdown takes any of them but a document's number (how.plain: that goes into plain boxes only, as it
// always did): CHOICE below says which one choice is the value, and none is picked if that is not plain. A pick the
// page takes back at once is not called filled: the choice that was there is put back.
// A box that did not keep the value gets back what it held before, and so does any other box the value reached
// meanwhile: nothing the vault did not change is touched, and the form is sent as it was before. What the boxes held is
// noted first, the box itself included (one inside a web component is not among the page's own).
// A box too short for the value, and a dropdown with no choice for it, are left alone and answered in the same word, so
// the answer says nothing of the value.
// Kept the same as fill() in addon/page.js, which does this in the owner's Chrome.
// Which one choice of a dropdown is the saved value: that option, or null when none is, or when it can't be told.
// What a choice shows (its label) counts first; its value only when nothing shown fits, and never against it: when the
// words say one choice and a value says another, none is picked.
// A month asked for alone (how.month) is picked only when the choice itself says which month it is: what it shows
// holds that month's number or its English name (and names no other month), or, when what it shows names no month, its
// value is that month's English name. Never by its place in the list, and never by a number that is only its value: a
// list numbered from 0 has the next month under that number, and every way of reading the numbering off the list
// picked a neighbour month for some list (August became September, then July; reviews of 29 and 30 Dec). In a list
// that shows a "0" the numbers shown count from nought, so they name nothing either. A list in which no choice says
// its month this way is answered 'unsure': it would have to be read by position alone, and that is the owner's to pick.
// A choice that is switched off, by itself or with its group, is not picked. The same text is in addon/page.js.
export const CHOICE = `(sel, how) => {
  const norm = v => String(v).replace(/\\s+/g, ' ').trim().toLowerCase(), words = t => norm(t).split(/[^a-z0-9]+/).filter(Boolean), picks = how.picks.map(norm);
  const off = o => o.disabled || (o.parentElement instanceof HTMLOptGroupElement && o.parentElement.disabled), all = [...sel.options], live = all.filter(o => !off(o));
  const shows = o => picks.includes(norm(o.label)) || (!!how.loose && words(o.label).length > 0 && words(o.label).every(w => picks.includes(w)));
  if (how.month) {
    const names = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'], named = w => names.findIndex(n => n === w || n.slice(0, 3) === w) + 1;
    const nought = all.some(o => words(o.label).some(w => /^0{1,2}$/.test(w)));
    const says = o => words(o.label).flatMap(w => /^\\d{1,2}$/.test(w) ? [nought ? -1 : Number(w)] : [named(w)].filter(Boolean)), byValue = o => !says(o).length && named(norm(o.value)) === how.month;
    const by = live.filter(o => says(o).length && says(o).every(m => m === how.month));
    if (by.length) return by.length === 1 ? by[0] : null;
    const valued = live.filter(byValue); if (valued.length) return valued.length === 1 ? valued[0] : null;
    return all.some(o => says(o).some(m => m > 0) || named(norm(o.value))) ? null : 'unsure';
  }
  const shown = live.filter(shows), valued = live.filter(o => picks.includes(norm(o.value)));
  if (shown.length === 1) return valued.every(o => o === shown[0]) ? shown[0] : null;
  return !shown.length && valued.length === 1 ? valued[0] : null;
}`;
// What a box says it is for, in the web's own words: the last of the standard autofill words in its autocomplete
// attribute ("shipping address-line2" is address-line2), or nothing. A fixed word from a fixed list, never the page's
// own text. A real card form moves the cursor on by itself (Stripe: from the number to the expiry), and a click can land
// one box off: so a field that names the words it fits (how.fits, from the category's data) is not typed into a box
// that declares another, and what is typed is answered with the box's own word, so the agent sees which box took it.
// (Found on a real Stripe form, 29 Dec: the security code went into the expiry box and was answered "filled".)
// The same text is in addon/page.js.
export const MARKED = `(el) => { const std = ${JSON.stringify(AUTOFILL)}; return (el.getAttribute('autocomplete') || '').toLowerCase().split(/\\s+/).filter(t => std.includes(t)).pop() || ''; }`;
const VALUE = `function (s, origin, until, look, how) { if (Date.now() > until) return 'late';
  if (location.origin !== origin || self.origin !== origin) return 'site';
  if (self !== top || this.ownerDocument !== document) return 'frame';
  const drop = this instanceof HTMLSelectElement, area = this instanceof HTMLTextAreaElement, box = this instanceof HTMLInputElement;
  if (!drop && !area && !box) return 'kind';
  if (drop && (how.plain || this.multiple)) return 'kind';
  if (area && how.kind !== 'text') return 'area';
  const role = (this.getAttribute('role') || '').toLowerCase();
  if (!drop && (this.type === 'search' || role === 'searchbox' || (role === 'combobox' && !how.combo) || this.closest('search, [role=search]') || (this.getAttribute('enterkeyhint') || '').toLowerCase() === 'search')) return 'search';
  const dated = box && ['date', 'month'].includes(this.type);
  if (dated ? !(how.kind === 'date' && (this.type === 'date') === (how.iso.length === 10)) : box && !['text', 'tel', 'number', 'password'].concat(how.kind === 'text' ? ['email'] : []).includes(this.type)) return 'kind';
  if (this.matches(':disabled') || this.readOnly) return 'kind';   // switched off by itself or by the fieldset around it
  const f = this.form, of = what => Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, what).get.call(f), attr = (e, a) => (Element.prototype.getAttribute.call(e, a) || '').trim().toLowerCase();
  if (f) { const bs = [...of('elements'), ...this.getRootNode().querySelectorAll('input[type=image]')].filter(e => e.form === f && (e.type === 'submit' || e.type === 'image'));
    if (attr(f, 'method') === 'get' || bs.some(b => b.hasAttribute('formmethod') && b.formMethod === 'get')) return 'address';
    if ([of('action')].concat(bs.filter(b => b.hasAttribute('formaction')).map(b => b.formAction)).some(u => { try { return new URL(u, document.baseURI).origin !== origin; } catch { return true; } })) return 'elsewhere'; }
  const marked = (${MARKED})(this), tail = marked ? ' ' + marked : '';
  if (marked && how.fits && how.fits.length && !how.fits.includes(marked)) return 'elsebox';
  if (look) return 'ok';
  const norm = v => String(v).replace(/\\s+/g, ' ').trim().toLowerCase(), key = how.kind === 'text' ? norm : how.kind === 'date' ? v => String(v).replace(/\\D/g, '') : v => String(v).replace(/[^a-z0-9]/gi, '').toLowerCase();
  const set = (el, v) => { Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value').set.call(el, v); for (const t of ['input', 'change']) el.dispatchEvent(new Event(t, { bubbles: true })); };
  const method = f && of('method') === 'get' ? Element.prototype.getAttribute.call(f, 'method') : undefined, asItWas = () => { if (method === null) Element.prototype.removeAttribute.call(f, 'method'); else if (method !== undefined) Element.prototype.setAttribute.call(f, 'method', method); };
  if (drop) { const fit = (${CHOICE})(this, how); if (!fit || fit === 'unsure') return fit || 'lost';
    const index = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex'), was = index.get.call(this), old = this.options[was] || null, pick = i => { index.set.call(this, i); for (const t of ['input', 'change']) this.dispatchEvent(new Event(t, { bubbles: true })); };
    // What the pick is meant to be, in its own words and value, noted before the page hears of it: a page can put its
    // own choice back at once, or rewrite the picked choice in place ("Aug" made "Sep" under the same choice).
    const want = [fit.label, fit.value], before = old ? [was, old.label, old.value] : null;
    if (method !== undefined) Element.prototype.setAttribute.call(f, 'method', 'post');
    this.focus(); pick(fit.index);
    const now = this.isConnected ? this.options[index.get.call(this)] : null;
    // (still switched on after the page heard of it, its group too: a page can switch the group off as it is picked)
    if (now && now.label === want[0] && now.value === want[1] && !now.disabled && !(now.parentElement instanceof HTMLOptGroupElement && now.parentElement.disabled) && !this.matches(':disabled')) return JSON.stringify({ ok: 1, was: before, box: marked });   // was: the choice before (where it stood, its words, its value), so clear=yes can put that very one back
    if (this.isConnected) { const back = old && [...this.options].includes(old) ? old.index : -1; if (index.get.call(this) !== back) pick(back); }
    asItWas(); return 'lost'; }
  if (dated) { const was = this.value; if (method !== undefined) Element.prototype.setAttribute.call(f, 'method', 'post');
    set(this, how.iso); if (this.value === how.iso) return 'ok' + tail;
    set(this, was); asItWas(); return 'lost'; }
  if (this.type !== 'number' && this.maxLength >= 0 && this.maxLength < s.length) return 'lost';
  this.focus(); if (this.select) this.select();
  if (this.getRootNode().activeElement !== this) return 'lost';
  const boxes = [...new Set([this, ...document.querySelectorAll('input, textarea')])], was = new Map(boxes.map(el => [el, el.value]));
  if (method !== undefined) Element.prototype.setAttribute.call(f, 'method', 'post');
  if (!document.execCommand('insertText', false, s) || key(this.value) !== key(s)) set(this, s);   // a box that takes no typing gets the value put in directly
  if (key(this.value) === key(s)) return 'ok' + tail;
  for (const el of new Set([...boxes, ...document.querySelectorAll('input, textarea')])) { const old = was.get(el) ?? ''; if (el.value !== old && (el === this || key(el.value).includes(key(s)))) set(el, old); }
  asItWas();
  return 'lost'; }`;
// A list of months that would have to be read by position: said in words of its own, the same in both browsers.
export const UNSURE = 'the choices of that dropdown do not say which month each one is: none shows a month\'s number or its English name. The vault never picks a month by its place in a list (a list can count from 0, and the neighbour month would be picked), so nothing was picked. Picking it for the owner is not possible here: tell them that this one choice on the form is theirs to make';
const FRAME = 'that box sits in a frame inside the page, which may belong to someone else. The vault only types into a box of the page itself';
// What each word from the page means for the agent, for a document's number. Shared with the owner's Chrome (gateway/server.mjs).
export const NUMBER_SAYS = {
  site: ['wrong_page', 'the page is not on that site any more, so nothing was typed'],
  frame: ['not_a_box', FRAME],
  kind: ['not_a_box', 'that is not a box a number can go into. The vault types into a plain text, number, phone or password box that can be typed in'],
  area: ['not_a_box', 'that is a text area, for free text: the vault types no document number into one'],
  search: ['not_a_box', 'that is a search box: the vault types no document number into one'],
  address: ['not_a_box', 'that box sits in a form that sends its fields in the page address, where they stay in the history and can be read. The vault types no document number into one'],
  elsewhere: ['not_a_box', 'that box sits in a form that sends to another site, so nothing was typed'],
  elsebox: ['not_taken', 'that box is one the page marks for something else than this field (its own autofill word says so), so nothing was typed. Point at the right box, then try again'],
  lost: ['not_taken', 'that box did not take the number, and nothing of it is left on the page. It may not be the box for it, or the form may want it as the owner wrote it (as=saved types it exactly as saved)'],
  unsure: ['not_taken', UNSURE],
  late: ['not_taken', 'the page was too busy to take the number in time; nothing was typed. Try once more'],
  gone: ['wrong_page', 'the page changed while the vault looked at that box. Run vault see again, then try once more'],
};
// The same for every other field (a card's expiry, a line of an address): where the words above speak of a number.
export const VALUE_SAYS = { ...NUMBER_SAYS,
  kind: ['not_a_box', 'that is not a box this field can go into. The vault types into a text, number, phone or password box that can be typed in, picks a choice in a dropdown, sets a browser\'s own date box (a date only), and types words into an email box or a text area too'],
  area: ['not_a_box', 'that is a text area, for free text: the vault types only a field of words into one, never a number or a date'],
  search: ['not_a_box', 'that is a search box: the vault types nothing saved into one'],
  address: ['not_a_box', 'that box sits in a form that sends its fields in the page address, where they stay in the history and can be read. The vault types nothing saved into one'],
  lost: ['not_taken', 'that box did not take it, and nothing of it is left on the page. It may not be the box for that field. A date or a month may need as= in the form the box wants (like as=DD-MM-YYYY or as=MM/YYYY); a dropdown is picked only when exactly one of its choices fits'],
  late: ['not_taken', 'the page was too busy to take it in time; nothing was typed. Try once more'],
};
const said = (word, says) => { const [result, why] = says[word] || says.lost; return { result, why }; };
const NUMBER_HOW = { kind: 'number', picks: [] };
// Is that ref a box the value can go into? Asked before the value is taken out of the vault, so pointing at the wrong
// thing costs nothing. null: it is. The typing step asks all of it again, in the same breath as it types.
export async function numberBox(tab, ref, origin, how = NUMBER_HOW, says = NUMBER_SAYS) {
  const at = await whereIs(tab, ref);
  if (!at) return { result: 'not_a_box', why: 'no such ref on this page: run vault see again and use a ref from it' };
  if (!['INPUT', 'TEXTAREA', 'SELECT'].includes(at.name)) return said('kind', says);
  if (at.name === 'TEXTAREA' && how.kind !== 'text') return said('area', says);
  if (!at.main || originOf(at.docUrl) !== origin) return { result: 'not_a_box', why: FRAME };
  const word = await inPage(tab, { id: ref, frameId: await tab.mainFrameId() }, VALUE, '', origin, Date.now() + 30e3, true, how).catch(() => 'gone');
  return word === 'ok' ? null : said(word, says);
}
export async function fillNumber(tab, ref, value, origin, how = NUMBER_HOW, says = NUMBER_SAYS) {
  const field = { id: ref, frameId: await tab.mainFrameId() };
  await tab.sameLoad?.();   // what was filled on a page the tab has left is forgotten before this page's box is noted
  const word = await inPage(tab, field, VALUE, value, origin, Date.now() + 30e3, false, how).catch(() => 'lost');   // once: a page that goes away while it is asked holds nothing any more, and one too busy for 30 seconds is not asked again
  // A box answers "ok" and, when it says what it is for, that word; a dropdown answers with the choice it had before.
  let picked = null; try { const j = JSON.parse(String(word)); if (j && j.ok === 1) picked = j; } catch {}
  const ok = picked ? ['', picked.box] : /^ok()(?: ([a-z0-9-]+))?$/.exec(String(word));
  if (!ok) return said(word, says);
  tab.numbered.add(ref);
  if (picked && !tab.before.has(ref)) tab.before.set(ref, Array.isArray(picked.was) ? picked.was.slice(0, 3) : null);   // a dropdown: the choice it had before the vault's first pick on this page (null: none)
  return { result: 'filled', ...(AUTOFILL.includes(ok[1] === '' ? ok[2] : ok[1]) ? { box: ok[1] === '' ? ok[2] : ok[1] } : {}) };   // box: what the page says that box is for, when it says so in the standard words
}
// Empties what the vault put into a box: one the agent pointed at wrongly (clear=yes), or all of them (vault lock). A
// dropdown goes back to the choice it really had before the vault's first pick on this page (was; none, if it had
// none): the choice the page was written with is not always the one its script had set. The page says whether it
// is so afterwards.
const UNFILL = `function (was) { if (this instanceof HTMLSelectElement) { const index = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex'); let to;
    // The very choice that was there: found by its own words and value, not by where it stood (a page can add a choice
    // in front). When it can't be told which one that is, nothing is called cleared.
    if (was === null) to = -1; else if (Array.isArray(was)) { const same = [...this.options].filter(o => o.label === was[1] && o.value === was[2]); if (same.length !== 1) return false; to = same[0].index; }
    else to = Math.max([...this.options].findIndex(o => o.defaultSelected), 0);
    index.set.call(this, to); for (const t of ['input', 'change']) this.dispatchEvent(new Event(t, { bubbles: true }));
    const now = this.options[index.get.call(this)] || null; return to === -1 ? index.get.call(this) === -1 : !!now && now.index === to && (!Array.isArray(was) || (now.label === was[1] && now.value === was[2])); }
  Object.getOwnPropertyDescriptor(this instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value').set.call(this, '');
  for (const t of ['input', 'change']) this.dispatchEvent(new Event(t, { bubbles: true })); return this.value === ''; }`;
// How many could not be emptied. A box stays remembered (and shown as filled, and not typed over) until the page said it
// is empty again or it is known to be gone from the page: a browser that did not answer is neither, so it can be
// tried again. (Before, the box was forgotten first and any failure was answered "cleared"; review, 29 Dec.)
export async function emptyNumbers(tab, ref) {
  await tab.sameLoad?.(); let failed = 0;
  for (const id of ref === undefined ? [...tab.numbered] : [ref]) {
    const field = { id, frameId: await tab.mainFrameId().catch(() => null) }; let done = false;
    // Done only on a plain answer: the page says the box is gone (false), or that it is empty again (true). No answer, or
    // an answer with nothing in it, is neither. Of the browser's own errors only the one for a part that is no longer
    // there counts as gone.
    try { const there = await inPage(tab, field, 'function () { return this.isConnected; }'); done = there === false || (there === true && await inPage(tab, field, UNFILL, tab.before.get(id)) === true); }
    catch (e) { done = /No node with given id|Could not find node with given id/i.test(String(e?.message)); }
    if (done) { tab.numbered.delete(id); tab.before.delete(id); } else failed++;
  }
  return failed;
}
