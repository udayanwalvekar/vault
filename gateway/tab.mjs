// What a dropdown offers, for vault see, and picking one of them. Words only, 80 at most, each shown cut at 60 characters.
// Two choices that begin with the same 60 characters would look alike that way, so those are shown whole (200 at most).
// Control and unseen characters are taken out of every label: these are a page's words, and they go into Vault's answers.
const WORDS = `const whole = o => o.text.replace(/[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]/gu, ' ').replace(/\\s+/g, ' ').trim(), words = o => whole(o).slice(0, 60), open = [...this.options].filter(o => !o.disabled && words(o));
  const alike = new Map(); for (const o of open) alike.set(words(o), (alike.get(words(o)) || 0) + 1);
  const shown = o => alike.get(words(o)) > 1 ? whole(o).slice(0, 200) : words(o);`;
const OPTIONS = `function () { if (!(this instanceof HTMLSelectElement) || this.ownerDocument !== document) return null; ${WORDS}
  return { now: this.selectedIndex >= 0 ? shown(this.options[this.selectedIndex]) : '', list: open.slice(0, 80).map(shown), more: Math.max(0, open.length - 80) }; }`;
const CHOOSE = `function (want) { if (!(this instanceof HTMLSelectElement) || this.ownerDocument !== document || this.disabled) return null; ${WORDS}
  // The whole label first, then the label as vault see shows it, then its first 60 characters: unless several choices fit.
  const w = want.replace(/\\s+/g, ' ').trim().toLowerCase(), by = f => open.filter(x => f(x).toLowerCase() === w);
  const exact = by(whole), near = exact.length ? exact : by(shown).length ? by(shown) : by(words);
  if (!exact.length && near.length > 1) return { many: near.slice(0, 10).map(shown) };
  const o = near[0] || open.find(x => x.value.toLowerCase() === w);
  if (!o) return { no: open.slice(0, 80).map(shown) };
  this.focus(); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex').set.call(this, o.index);
  for (const t of ['input', 'change']) this.dispatchEvent(new Event(t, { bubbles: true })); return { chosen: shown(o) }; }`;

// One tab in the locked browser, and the only things an agent can do with it: open a page, see it,
// click, type, press a key. There is deliberately no way to run code in a page.
export class Tab {
  constructor(browser, targetId, sessionId, id, allowHttpLocal = false) {
    this.b = browser; this.targetId = targetId; this.sessionId = sessionId; this.id = id; this.busy = false; this.allowHttpLocal = allowHttpLocal;
    this.filled = new Set(); // boxes the vault typed a password into: never shown, never typed over
    this.numbered = new Set(); // boxes, text areas and dropdowns the vault put a saved value into (vault fill): the same
    this.before = new Map();   // for a dropdown among them: the choice it had before the vault's first pick (clear=yes puts that back)
  }

  static async create(browser, id, allowHttpLocal = false) {
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', ...(browser.port ? { background: true } : {}) });   // in the owner's other browser, their tab stays in front
    const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
    const t = new Tab(browser, targetId, sessionId, id, allowHttpLocal);
    await t.send('Page.enable');
    await t.send('DOM.enable');
    // Every tab acts as the one in front. Behind another tab, Google's sign-in stops at "Loading" and never shows the password box.
    await t.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    return t;
  }

  // A window a page opened by itself ("Continue with Google" does this): the agent can see and click in it like any tab.
  // openedBy marks it, because the page that opened it can still send it elsewhere: the vault never types a secret there.
  static async adopt(browser, targetId, id, openedBy, allowHttpLocal = false) {
    const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
    const t = new Tab(browser, targetId, sessionId, id, allowHttpLocal);
    t.openedBy = openedBy;
    await t.send('Page.enable');
    await t.send('DOM.enable');
    // Every tab acts as the one in front. Behind another tab, Google's sign-in stops at "Loading" and never shows the password box.
    await t.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    return t;
  }

  send(method, params) { return this.b.send(method, params, this.sessionId); }

  // Only real web pages. javascript:, file:, chrome:, data: and the like would let an agent run code in a page
  // or read the vault account's files.
  allowed(url) {
    let u; try { u = new URL(url); } catch { return false; }
    if (u.protocol === 'https:') return true;
    return this.allowHttpLocal && u.protocol === 'http:' && (['127.0.0.1', 'localhost'].includes(u.hostname) || u.hostname.endsWith('.localhost'));   // tests: a.site.localhost is this Mac too
  }

  async goto(url) {
    if (!this.allowed(url)) throw new Error('only https:// pages can be opened');
    const loaded = this.b.waitFor(m => m.sessionId === this.sessionId && m.method === 'Page.loadEventFired', 20000).catch(() => null);
    const r = await this.send('Page.navigate', { url });
    await (r.errorText ? Promise.race([loaded, new Promise(d => setTimeout(d, 3000))]) : loaded);
    // The page asked for could not be loaded: an error, as before. A page that sent the tab on to an address that could
    // not be loaded is not: where() names that address.
    if (r.errorText) { const w = await this.where(); if (!w.could_not_load || w.url === new URL(url).href) throw new Error(r.errorText); }
    return this.url();
  }

  async url() { const { frameTree } = await this.send('Page.getFrameTree'); return frameTree.frame.url; }

  // Where the tab is, as the agent is told. A sign-in that returns to an address on this Mac where nothing listens ends
  // on Chrome's own error page: then the address the tab was sent to is told instead, because a tool that takes a pasted
  // address (Claude Code's complete_authentication) needs it whole. Only an address on this Mac, and never in a tab where
  // the vault stopped a request itself: that request's address is the one that carried the password.
  // Nothing that decides where a password goes reads this: that is url().
  async where() {
    const { frameTree: { frame } } = await this.send('Page.getFrameTree');
    let here = false; try { here = !this.stopped && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(frame.unreachableUrl).hostname); } catch {}
    return here ? { url: frame.unreachableUrl, could_not_load: true } : { url: frame.url };
  }

  async mainFrameId() { const { frameTree } = await this.send('Page.getFrameTree'); return frameTree.frame.id; }

  // What the agent sees: the accessibility view (roles and names), each part with a ref to click or type into.
  // Password boxes are listed, but their contents never are.
  async see() {
    await this.sameLoad();
    // The view and the list of the page's boxes are two reads: both must be of the same page, so it is looked at again
    // if the page moved on in between. A page that cannot be read is not shown at all, rather than shown with its boxes open.
    let nodes, boxes;
    for (let i = 0; ; i++) {
      const was = await this.loaded();
      ({ nodes } = await this.send('Accessibility.getFullAXTree'));
      try { boxes = await this.typedInto(); } catch { throw new Error('the page could not be read just now: run vault see again'); }
      if (await this.loaded() === was) break;
      if (i >= 2) throw new Error('the page keeps changing: run vault see again in a moment');
    }
    // Nothing inside a text box is shown: its text child is its value (a password, if "Show password" was pressed).
    // A box is one by what it is, not only by the role the page gives it: a box the page calls a button or a link
    // would otherwise have what is typed in it (a number the vault typed) listed as the page's own words.
    const byId = new Map(nodes.map(n => [n.nodeId, n])); const inside = new Set();
    const mark = id => { for (const c of (byId.get(id) || {}).childIds || []) { if (!inside.has(c)) { inside.add(c); mark(c); } } };
    for (const n of nodes) if (['textbox', 'searchbox', 'combobox', 'spinbutton'].includes(n.role && n.role.value) || boxes.has(n.backendDOMNodeId) || this.numbered.has(n.backendDOMNodeId)) mark(n.nodeId);   // a date box the vault set: its day, month and year too
    // And what the vault typed is shown nowhere else in the view either. A page's markup can carry a box's contents
    // into the name of another part: a heading or a link with the box inside it, a button named after it. So what each
    // box the vault filled holds now is read here, used only to leave such a name or line out, and forgotten.
    // A page seldom repeats it letter for letter: a checkout draws a picture of the card with the number in groups of
    // four and the name in capitals (review, 29 Dec: vault see handed the agent the whole card that way). So only
    // letters and digits are compared, capitals aside, from four of them up. A shorter one (a three-digit security
    // code, a month) can't be found inside other words that way without hiding half the page: a line is left out when
    // it holds that value as a number or a word of its own. Too much left out is the lesser harm. A page that shows the
    // value changed some other way (its last four digits, a month by its name) is not caught by this.
    const bare = v => String(v).toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''), long = [], short = [];
    for (const ref of new Set([...this.numbered, ...this.filled])) { const v = await this.inPage(ref, 'function () { return this instanceof HTMLSelectElement ? (this.selectedOptions[0] || {}).label || "" : typeof this.value === "string" ? this.value : ""; }').catch(() => ''); if (typeof v === 'string' && bare(v).length >= 2) (bare(v).length >= 4 ? long : short).push(bare(v)); }   // one letter or digit alone is in every page: not looked for
    const repeats = words => { const all = bare(words); if (long.some(v => all.includes(v))) return true; if (!short.length) return false; const own = String(words).toLowerCase().split(/[^\p{L}\p{N}]+/u); return short.some(v => own.includes(v)); };
    const keep = new Set(['heading', 'link', 'button', 'textbox', 'searchbox', 'spinbutton', 'checkbox', 'radio', 'combobox', 'menuitem', 'tab', 'option', 'StaticText', 'image', 'alert', 'status', 'Date', 'DateTime']);   // spinbutton: a box for numbers. Date, DateTime: a browser's own date or month box, as one part
    // A page can draw a value in pieces of its own: each group of four digits, or each digit, as a part by itself (card
    // pictures that turn digit by digit are built so; second security read, 29 Dec: the whole number could be read back
    // from the view, piece by piece). So the pieces of text are also joined in the order they are shown, letters and
    // digits only, and every piece that a typed value runs through is left out.
    const spread = new Set();
    if (long.length) {
      let all = ''; const at = [];
      for (const n of nodes) { if (n.ignored || inside.has(n.nodeId) || !(n.role && n.role.value === 'StaticText')) continue; const t = bare((n.name && n.name.value) || ''); if (t) { at.push([all.length, all.length + t.length, n.nodeId]); all += t; } }
      for (const v of long) for (let i = all.indexOf(v); i >= 0; i = all.indexOf(v, i + 1)) for (const [a, b, id] of at) if (a < i + v.length && b > i) spread.add(id);
    }
    const lines = [];
    const seenText = new Set();
    for (const n of nodes) {
      if (n.ignored || inside.has(n.nodeId)) continue;
      const role = n.role && n.role.value; if (!keep.has(role)) continue;
      const name = ((n.name && n.name.value) || '').trim(), hidden = repeats(name) || spread.has(n.nodeId);
      if (role === 'StaticText') { const line = hidden ? '(not shown: it repeats what the vault typed)' : name; if (!line || seenText.has(line)) continue; seenText.add(line); lines.push(line); continue; }
      let line = `[${n.backendDOMNodeId}] ${role}${name && !hidden ? ' "' + name + '"' : ''}${hidden ? ' (its name repeats what the vault typed, so it is not shown)' : ''}`;
      const textRole = role === 'textbox' || role === 'searchbox' || role === 'spinbutton';
      if (textRole || boxes.has(n.backendDOMNodeId)) {
        // What is in a box is never shown: a page can draw a password into a plain box ("Show password").
        const isPw = this.filled.has(n.backendDOMNodeId) || await this.isPassword(n.backendDOMNodeId);
        if (this.numbered.has(n.backendDOMNodeId)) line += ' (filled by the vault)';
        else if (isPw) line += ' (password box: the vault fills it)';
        else if (n.value && n.value.value) line += ' (has text)';
        else if (!textRole) line += ' (a box: what is in it is not shown)';   // the page calls it something else
      }
      // A browser's own date or month box: the vault can set a saved date there (its day, month and year have refs of their own).
      if (role === 'Date' || role === 'DateTime') line += this.numbered.has(n.backendDOMNodeId) ? ' (filled by the vault)' : ' (a date box: vault fill sets a saved date here)';
      // A dropdown's choices are the page's own words, not something typed: they are listed, so one can be chosen.
      // One the vault picked in shows neither its choices nor which one is chosen now.
      if (role === 'combobox' && this.numbered.has(n.backendDOMNodeId)) { if (!line.endsWith(' (filled by the vault)')) line += ' (filled by the vault)'; }
      else if (role === 'combobox') { const o = await this.inPage(n.backendDOMNodeId, OPTIONS).catch(() => null); if (o) line += ` (dropdown${o.now ? `, now "${o.now}"` : ''}: vault choose picks one of: ${o.list.join(' | ')}${o.more ? ` | and ${o.more} more` : ''})`; }
      lines.push(line);
      if (lines.length > 400) { lines.push('(cut at 400 lines)'); break; }
    }
    // Google's own button sits in a frame of Google's, which the view above can't see into. A click on the frame presses it.
    for (const id of await this.googleButtons().catch(() => [])) lines.push(`[${id}] button "Sign in with Google" (Google's own button)`);
    return { ...await this.where(), page: lines.join('\n') };
  }

  // Which load of which page the tab shows now.
  async loaded() { const { frameTree: { frame } } = await this.send('Page.getFrameTree'); return `${frame.loaderId} ${frame.url}`; }
  // What the vault put into boxes is forgotten once the tab shows another page. A new page numbers its parts afresh,
  // and another site starts from 1 again: a number kept from the page before would then name a box the vault never
  // touched there, which vault see would call filled, vault type would refuse, and vault lock would empty. (Found
  // 29 Dec: a tab sent from one site to another showed a box of the second as "filled by the vault".) The same page
  // changing its own address is still the same load. Asked before anything reads or adds to those lists.
  async sameLoad() {
    let now; try { ({ frameTree: { frame: { loaderId: now } } } = await this.send('Page.getFrameTree')); } catch { return; }
    if (now !== this.load) { this.load = now; this.numbered.clear(); this.before.clear(); }
  }

  // Every part of the page itself that takes typing, whatever role the page gave it: text areas, and inputs that are
  // not a button, a tick box, a slider, a colour or a file. Date and time boxes are left out too: what shows inside
  // them (day, month, year) are parts of the page with refs of their own. (One the vault set a saved date in is
  // hidden whole by vault see, parts and all: it is in this.numbered.)
  // (Frames are not gone into: the view does not show them.)
  // The same walk notes the page's upload boxes (this.uploads), which the view points out, so the page is read once.
  async typedInto() {
    const { root } = await this.send('DOM.getDocument', { depth: -1, pierce: true }), ids = new Set(), files = [];
    const walk = n => {
      if (n.nodeName === 'TEXTAREA') ids.add(n.backendNodeId);
      else if (n.nodeName === 'INPUT') { const l = n.attributes || []; let type = 'text'; for (let i = 0; i < l.length; i += 2) if (l[i].toLowerCase() === 'type') type = l[i + 1].toLowerCase();
        if (type === 'file') files.push(n.backendNodeId); else if (!/^(?:submit|button|reset|image|checkbox|radio|range|color|hidden|date|datetime-local|month|week|time)$/.test(type)) ids.add(n.backendNodeId); }
      for (const c of [...n.children || [], ...n.shadowRoots || []]) walk(c);
    };
    walk(root); this.uploads = files; return ids;
  }

  // The names of the page's buttons, links and words, for the gateway's own reading (fill.mjs: which ways in a page
  // offers). Never sent to an agent as they are. Cut short: a page decides how many there are and how long.
  async parts() {
    const { nodes } = await this.send('Accessibility.getFullAXTree');
    const roles = { button: 'button', link: 'link', tab: 'button', radio: 'button', menuitem: 'button', StaticText: 'text' }, out = [];
    for (const n of nodes) {
      const role = !n.ignored && roles[n.role && n.role.value], name = ((n.name && n.name.value) || '').trim();
      if (role && name && name.length <= 80) out.push({ ref: n.backendDOMNodeId, role, name });
      if (out.length >= 2000) break;
    }
    return out;
  }

  // One part of the page by its own role and name, however long the name and whatever the role (parts() lists only
  // short names of a few roles). A part the accessibility view gives no name: the words drawn in it.
  async named(backendNodeId) {
    const { nodes } = await this.send('Accessibility.getPartialAXTree', { backendNodeId, fetchRelatives: false });
    const n = nodes.find(x => x.backendDOMNodeId === backendNodeId) || nodes[0] || {}, role = (n.role && n.role.value) || '';
    let name = ((n.name && n.name.value) || '').trim();
    if (!name) name = String(await this.inPage(backendNodeId, 'function () { return (this.getAttribute && this.getAttribute("aria-label")) || this.innerText || (this.tagName === "INPUT" && /^(submit|button|reset)$/i.test(this.type) ? this.value : "") || ""; }').catch(() => '') || '').trim();
    return { role, name: name.slice(0, 400) };
  }
  // The part of the page that has the cursor (what Enter would press), or null.
  async focused() {
    const { executionContextId } = await this.send('Page.createIsolatedWorld', { frameId: await this.mainFrameId(), worldName: 'agent-vault' });
    const { result } = await this.send('Runtime.evaluate', { expression: 'document.activeElement', contextId: executionContextId });
    if (!result || !result.objectId) return null;
    const { node } = await this.send('DOM.describeNode', { objectId: result.objectId });
    return node && node.nodeName !== 'BODY' ? node.backendNodeId : null;
  }

  async attrs(backendNodeId) {
    const { node } = await this.send('DOM.describeNode', { backendNodeId });
    const a = {}; const list = node.attributes || [];
    for (let i = 0; i < list.length; i += 2) a[list[i].toLowerCase()] = list[i + 1];
    return { name: node.nodeName, attrs: a };
  }

  async isPassword(backendNodeId) {
    try { const { name, attrs } = await this.attrs(backendNodeId); return name === 'INPUT' && (attrs.type || '').toLowerCase() === 'password'; } catch { return false; }
  }

  async center(backendNodeId) {
    await this.send('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(() => {});
    const { model } = await this.send('DOM.getBoxModel', { backendNodeId });
    const q = model.content; return { x: (q[0] + q[2] + q[4] + q[6]) / 4, y: (q[1] + q[3] + q[5] + q[7]) / 4 };
  }

  async click(backendNodeId) {
    const { x, y } = await this.center(backendNodeId);
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
      await this.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    await new Promise(r => setTimeout(r, 400));
    return this.url();
  }

  async type(backendNodeId, text) {
    await this.sameLoad();
    if (this.numbered.has(backendNodeId)) throw new Error('the vault typed something saved into that box, so it can\'t be typed over. If it is the wrong box, vault fill with clear=yes empties it');
    if (this.filled.has(backendNodeId) || await this.isPassword(backendNodeId)) throw new Error('password boxes are filled by the vault only');
    await this.send('DOM.focus', { backendNodeId });
    await this.send('Input.insertText', { text });
  }

  // Something asked of one part of the page itself (never of a frame in it), in a world the page's scripts can't see into.
  async inPage(backendNodeId, fn, ...args) {
    const { executionContextId } = await this.send('Page.createIsolatedWorld', { frameId: await this.mainFrameId(), worldName: 'agent-vault' });
    const { object } = await this.send('DOM.resolveNode', { backendNodeId, executionContextId });
    const r = await this.send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: fn, arguments: args.map(value => ({ value })), returnByValue: true });
    return r.result.value;
  }

  // A dropdown (a <select>): picks the choice with those words, and tells the page as a person's pick would. A page often
  // moves on at once (a "choose your state" page), so the address afterwards is the answer, as for a click.
  async choose(backendNodeId, option) {
    await this.sameLoad();
    if (this.numbered.has(backendNodeId)) throw new Error('the vault picked that choice from something saved, so it can\'t be picked over. If it is the wrong dropdown, vault fill with clear=yes puts it back');
    const r = await this.inPage(backendNodeId, CHOOSE, String(option));
    if (r === null) throw new Error('that is not a dropdown of the page: vault see marks them. Other kinds of menu open with vault click');
    if (r.no) throw new Error(`no choice "${String(option).slice(0, 60)}" in that dropdown. It has: ${r.no.join(' | ')}`);
    if (r.many) throw new Error(`more than one choice begins with those words. Give one of them whole: ${r.many.join(' | ')}`);
    await new Promise(y => setTimeout(y, 400));
    return { chosen: r.chosen, ...await this.where() };
  }

  async press(key) {
    const keys = { Enter: [13, '\r'], Tab: [9, ''], Escape: [27, ''] };
    const k = keys[key]; if (!k) throw new Error('keys allowed: Enter, Tab, Escape');
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: k[0], text: k[1] || undefined });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: k[0] });
  }

  // "Verify you are human" boxes (Cloudflare Turnstile, hCaptcha, reCAPTCHA): tick the box once, the way a person
  // would, and report whether the site accepted it. Never solves a puzzle: if one appears, a person must do it.
  async challengeFrames() { const { boxes, puzzles } = await this.humanChecks(); return [...boxes, ...puzzles]; }
  async humanChecks() {
    const { root } = await this.send('DOM.getDocument', { depth: -1, pierce: true });
    const boxes = [], frames = [], puzzles = [];
    const walk = n => {
      if (n.nodeName === 'IFRAME') {
        const a = {}; const l = n.attributes || []; for (let i = 0; i < l.length; i += 2) a[l[i].toLowerCase()] = l[i + 1];
        const src = a.src || '';
        // reCAPTCHA's invisible kind has no box to tick: it scores the visit when the form is sent, and its puzzle frame
        // (bframe) sits hidden on the page until the site wants one. Neither is a check in the way unless it shows.
        const google = /(google\.com|recaptcha\.net)\/recaptcha\//.test(src);
        if (google && /\/bframe(\?|$)/.test(src)) frames.push(n.backendNodeId);
        else if (google && /[?&]size=invisible(&|$)/.test(src)) {}
        else if (/challenges\.cloudflare\.com|hcaptcha\.com|google\.com\/recaptcha|recaptcha\.net/.test(src)) boxes.push(n.backendNodeId);
      }
      for (const c of n.children || []) walk(c);
      for (const c of n.shadowRoots || []) walk(c);
      if (n.contentDocument) walk(n.contentDocument);
    };
    walk(root);
    for (const id of frames) if (await this.shows(id)) puzzles.push(id);
    return { boxes, puzzles };
  }

  // Asked in a world of its own, so the page's scripts can't answer for it. Scrolled out of view still counts as showing.
  async shows(backendNodeId) {
    try {
      const { executionContextId } = await this.send('Page.createIsolatedWorld', { frameId: await this.mainFrameId(), worldName: 'agent-vault' });
      const { object } = await this.send('DOM.resolveNode', { backendNodeId, executionContextId });
      const r = await this.send('Runtime.callFunctionOn', { objectId: object.objectId, returnByValue: true,
        functionDeclaration: 'function () { const b = this.getBoundingClientRect(); return this.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && b.width > 1 && b.height > 1 && b.bottom + scrollY > 0 && b.right + scrollX > 0; }' });
      return r.result.value === true;
    } catch { return true; }   // can't tell: treat it as a check, and leave it to a person
  }

  async googleButtons() {
    const { root } = await this.send('DOM.getDocument', { depth: -1, pierce: true });
    const ids = [];
    const walk = n => {
      if (n.nodeName === 'IFRAME') {
        const l = n.attributes || []; const i = l.findIndex((x, k) => k % 2 === 0 && x.toLowerCase() === 'src');
        if (i >= 0 && l[i + 1].startsWith('https://accounts.google.com/gsi/button')) ids.push(n.backendNodeId);
      }
      for (const c of n.children || []) walk(c);
      for (const c of n.shadowRoots || []) walk(c);
      if (n.contentDocument) walk(n.contentDocument);
    };
    walk(root);
    const shown = [];
    for (const backendNodeId of ids) { try { const { model } = await this.send('DOM.getBoxModel', { backendNodeId }); if (model.width > 20 && model.height > 10) shown.push(backendNodeId); } catch {} }
    return shown;
  }

  async tokenPresent() {
    // A passed check leaves a token in a hidden box; only its presence is read, never its value.
    const { root } = await this.send('DOM.getDocument', { depth: -1, pierce: true });
    let ids = [];
    const walk = n => {
      if (n.nodeName === 'INPUT' || n.nodeName === 'TEXTAREA') {
        const l = n.attributes || []; for (let i = 0; i < l.length; i += 2) if (l[i] === 'name' && /cf-turnstile-response|h-captcha-response|g-recaptcha-response/.test(l[i + 1])) ids.push(n.backendNodeId);
      }
      for (const c of n.children || []) walk(c); for (const c of n.shadowRoots || []) walk(c); if (n.contentDocument) walk(n.contentDocument);
    };
    walk(root);
    for (const backendNodeId of ids) {
      try {
        const { object } = await this.send('DOM.resolveNode', { backendNodeId });
        const r = await this.send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: 'function () { return (this.value || "").length > 0; }', returnByValue: true });
        if (r.result.value) return true;
      } catch {}
    }
    return false;
  }

  // A box asking for a one-time code (sent by email, text or an app), visible on the page.
  async codeBox() {
    const { root } = await this.send('DOM.getDocument', { depth: -1, pierce: true });
    const cands = [];
    const walk = n => {
      if (n.nodeName === 'INPUT') {
        const a = {}; const l = n.attributes || []; for (let i = 0; i < l.length; i += 2) a[l[i].toLowerCase()] = l[i + 1];
        const type = (a.type || 'text').toLowerCase();
        const hint = [a.autocomplete, a.name, a.id, a.placeholder, a['aria-label'], a.inputmode].join(' ');
        if (type !== 'password' && type !== 'hidden' && (/one-time-code/i.test(a.autocomplete || '') || /\b(otp|code|verification|passcode|2fa|one.?time)\b/i.test(hint))) cands.push(n.backendNodeId);
      }
      for (const c of n.children || []) walk(c); for (const c of n.shadowRoots || []) walk(c); if (n.contentDocument) walk(n.contentDocument);
    };
    walk(root);
    for (const backendNodeId of cands) { try { const { model } = await this.send('DOM.getBoxModel', { backendNodeId }); if (model.width > 0 && model.height > 0) return backendNodeId; } catch {} }
    return null;
  }

  async tick() {
    const { boxes: frames, puzzles } = await this.humanChecks();
    if (puzzles.length) return { result: 'needs_human', why: 'the site shows a puzzle; a person has to do it' };
    if (!frames.length) return { result: 'no_check', why: 'no "verify you are human" box on this page' };
    if (await this.tokenPresent()) return { result: 'passed', why: 'already passed' };
    for (const backendNodeId of frames) {
      try {
        await this.send('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(() => {});
        const { model } = await this.send('DOM.getBoxModel', { backendNodeId });
        const q = model.border; const left = Math.min(q[0], q[6]), top = Math.min(q[1], q[3]), h = Math.abs(q[7] - q[1]);
        const x = left + Math.min(30, (q[2] - q[0]) / 2), y = top + h / 2;
        for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
          await this.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
      } catch {}
    }
    for (let i = 0; i < 20; i++) { await new Promise(r => setTimeout(r, 500)); if (await this.tokenPresent()) return { result: 'passed' }; }
    return { result: 'needs_human', why: 'the check did not pass after one tick; a person has to do it' };
  }

  // Stops any request from this tab whose address carries a secret (the password, or an authenticator code), as typed
  // or encoded. On only while a form the vault filled is being sent; every other request goes on untouched. A secret
  // made only of digits counts only as a number of its own, not inside a longer one (a timestamp, an id).
  // It also knows whether the site still owes an answer to something the page sent meanwhile (waiting): a site that checks
  // the password by script shows the same form until then.
  async guardAddresses(secrets) {
    const list = (Array.isArray(secrets) ? secrets : [secrets]).filter(Boolean);
    const forms = [...new Set(list.filter(x => !/^\d+$/.test(x)).flatMap(x => [x, encodeURIComponent(x), new URLSearchParams({ x }).toString().slice(2)]))];
    const numbers = list.filter(x => /^\d+$/.test(x)).map(x => new RegExp('(^|\\D)' + x + '(\\D|$)'));
    const sent = new Set(), g = { blocked: false, waiting: () => sent.size > 0 };
    const off = this.b.on(async m => {
      if (m.sessionId !== this.sessionId) return;
      if (['Network.responseReceived', 'Network.loadingFinished', 'Network.loadingFailed'].includes(m.method)) return void sent.delete(m.params.requestId);
      if (m.method === 'Page.frameNavigated' && m.params?.frame && !m.params.frame.parentId) return void sent.clear();   // a page that is gone waits for nothing
      if (m.method !== 'Fetch.requestPaused') return;
      const { requestId, request, networkId, resourceType } = m.params;
      if (networkId && !['GET', 'HEAD', 'OPTIONS'].includes(request.method) && ['Document', 'XHR', 'Fetch'].includes(resourceType)) sent.add(networkId);
      const hit = forms.some(f => request.url.includes(f)) || numbers.some(r => r.test(request.url));
      if (hit) g.blocked = this.stopped = true;
      await this.send(hit ? 'Fetch.failRequest' : 'Fetch.continueRequest', hit ? { requestId, errorReason: 'BlockedByClient' } : { requestId }).catch(() => {});
    });
    await this.send('Network.enable').catch(() => {});   // without it the wait is only the usual one
    await this.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
    g.stop = async () => { await this.send('Fetch.disable').catch(() => {}); await this.send('Network.disable').catch(() => {}); off(); sent.clear(); forms.length = 0; numbers.length = 0; };
    return g;
  }

  async close() { await this.b.send('Target.closeTarget', { targetId: this.targetId }).catch(() => {}); }
}
