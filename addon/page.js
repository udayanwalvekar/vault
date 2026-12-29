// What the add-on can do on a page, and all it can do: find the sign-in boxes, type into them, send the form, and say in
// a few fixed words what the page looks like; and put one value the vault sends into the box that has the cursor (a
// document's number, a card's expiry, a line of an address: vault fill). It never reports what a page says or what a box holds. It runs in a world of its own,
// which the page's own scripts can't see into, and only in the page itself. The one exception is a value typed into a
// payment company's frame directly below the page (framed, below): there it runs in that frame, and checks that frame.
globalThis.vault ??= (() => {
  const refs = {}, typed = new Set(), numbers = new Set(), before = new Map(); let blocked = false;   // typed: the boxes the vault put something in for a sign-in; numbers: a saved value (vault fill); before: for a dropdown among them, the choice it had before the vault's first pick
  const inside = el => el.shadowRoot || chrome.dom?.openOrClosedShadowRoot?.(el) || null;
  const each = function* (root) { for (const el of root.querySelectorAll('*')) { yield el; const s = el instanceof HTMLElement ? inside(el) : null; if (s) yield* each(s); } };
  const inputs = () => [...each(document)].filter(el => el instanceof HTMLInputElement && el.type !== 'hidden');
  const up = el => el.parentElement || el.getRootNode().host || null;
  const shows = (el, faint = false) => {
    const b = el.getBoundingClientRect(); if (!(b.width > 0 && b.height > 0) || !el.checkVisibility({ opacityProperty: !faint, visibilityProperty: true })) return false;
    for (let e = el; e; e = up(e)) if (e.inert) return false; return true;
  };
  const originOf = u => { try { return new URL(u, document.baseURI).origin; } catch { return null; } };
  const here = () => self.origin === location.origin ? location.origin : 'null';   // a page its site shut in a sandbox is not the site
  const isUser = el => ['text', 'email', 'tel'].includes(el.type) || /username|email/.test(el.getAttribute('autocomplete') || '');
  // The same words as gateway/fill.mjs (test/chrome.mjs checks they are).
  const CODE_HINT = /one.?time|otp|totp|authenticator|2fa|mfa|two.?factor|two.?step|2.?step|verification.?code|security.?code|auth.?code|passcode/i;
  const ASKS_CODE = /authenticat|two.?factor|two.?step|2.?step|2fa|mfa|multi.?factor|verification code|security code|one.?time|\b6.?digit|six.?digit|code (from|in) (your|the) .{0,30}app/i;
  const SENT_CODE = /text message|\bsms\b|we (sent|texted|emailed)|sent (a|the|your) code|check your (email|phone|inbox)|ending in \d/i;
  const BY_APP = /authenticator|authentication app|code (from|in) (your|the) .{0,30}app/i;
  const PHONE_TAP = /check your .{0,30}(app|phone|device|tablet)\b|tap (yes|approve|allow)|sent (a|you a) (push )?notification|approve (the|this|your) (sign.?in|log.?in|request)|open the .{0,30} app/i;
  const SIGNING_IN = /(^|[/_.-])(challenges?(v\d)?|checkpoint|verify|verification|sign[_-]?in|log[_-]?(in|on)|auth|authenticate|oauth2?|2fa|mfa|two[_-]?(factor|step)|sso)(?=$|[/_.-])/i;
  const words = () => (document.body?.innerText || '').slice(0, 20000);
  const cursor = () => { let el = document.activeElement; for (let s; el instanceof HTMLElement && (s = inside(el)) && s.activeElement;) el = s.activeElement; return el; };   // the box that has the cursor, inside a web component too

  function codeBoxes() {
    // While the password box is there, only a box in its own form: another form's code box is for something else.
    const own = refs.pw?.isConnected && shows(refs.pw, true) ? el => el.form && el.form === refs.pw.form : () => true;
    const f = inputs().filter(el => shows(el) && own(el) && el !== refs.user && !['password', 'checkbox', 'radio', 'submit', 'button', 'image', 'file', 'search'].includes(el.type));
    const hint = el => ['autocomplete', 'name', 'id', 'placeholder', 'aria-label'].map(a => el.getAttribute(a) || '').join(' ');
    const one = f.find(el => /one-time-code/i.test(el.getAttribute('autocomplete') || '') || CODE_HINT.test(hint(el))); if (one) return [one];
    const digits = f.filter(el => el.getAttribute('maxlength') === '1'); return digits.length >= 4 && ASKS_CODE.test(words()) ? digits : [];
  }
  // What a form says of itself, asked of the browser: a box named "action" or "method" can't answer in its place.
  const F = HTMLFormElement.prototype, of = (f, what) => Object.getOwnPropertyDescriptor(F, what).get.call(f);
  const buttonsOf = f => [...each(document)].filter(b => (b instanceof HTMLButtonElement || b instanceof HTMLInputElement) && ['submit', 'image'].includes(b.type) && b.form === f);
  const sendsTo = el => el?.form ? [of(el.form, 'action'), ...buttonsOf(el.form).filter(b => b.hasAttribute('formaction')).map(b => b.formAction)].map(originOf) : [];   // every address its form could go to
  // A form sent by GET puts its boxes in the page's address. So such a form is switched to POST while a secret of the vault's
  // is in it, however the page sends it, and when the browser itself is about to send it, it is stopped.
  const switched = new Map(), watched = new WeakSet();
  const stopIt = e => { if (!e.defaultPrevented && switched.has(e.submitter?.hasAttribute('formmethod') ? e.submitter : e.target)) { e.preventDefault(); blocked = true; } };
  function noAddress(el) {
    const turn = (x, name) => { switched.has(x) || switched.set(x, [name, Element.prototype.getAttribute.call(x, name)]); Element.prototype.setAttribute.call(x, name, 'post'); };
    if (!el.form) return; if (of(el.form, 'method') === 'get') turn(el.form, 'method');
    for (const b of buttonsOf(el.form)) if (b.hasAttribute('formmethod') && b.formMethod === 'get') turn(b, 'formmethod');
    const root = el.getRootNode(), where = root === document ? window : root;   // a submit inside a web component is not heard outside it
    if (!watched.has(where)) { watched.add(where); where.addEventListener('submit', stopIt); }
  }
  function humanCheck() {   // a "verify you are human" box, or a puzzle, that is still open
    const frames = [...each(document)].filter(el => el instanceof HTMLIFrameElement && shows(el) && /challenges\.cloudflare\.com|hcaptcha\.com|(google\.com|recaptcha\.net)\/recaptcha/.test(el.src) && !/[?&]size=invisible(&|$)/.test(el.src));
    if (!frames.length) return false;
    return ![...document.querySelectorAll('[name=cf-turnstile-response], [name=h-captcha-response], [name=g-recaptcha-response]')].some(el => el.value);
  }
  const set = (el, v) => { Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value').set.call(el, v); for (const t of ['input', 'change']) el.dispatchEvent(new Event(t, { bubbles: true, composed: true })); };

  // What the vault typed on this page (or in this frame): a payment form can draw its boxes again with the old values in
  // new boxes (Stripe does, when another way to pay is looked at and the card chosen again), and such a box is the
  // vault's to empty as well (clear=yes, and when the page is left). So each box the vault typed into leaves a mark: the
  // value as a salted hash, never the value itself, with the field it belongs to (its form, its name, its id, its kind, the web's
  // word for it) and with the boxes that were on the page then. A box drawn again is known only on strict terms: the
  // marked box itself is gone from the page; the new one was not there when the value was typed (a box that was is
  // never "drawn again", whatever it holds: a quantity of 08 beside an expiry month of 08, Codex, 29 and 30 Dec); it
  // agrees with the marked one in name, id, kind and the web's word for it, each of them, and one of the three names
  // is there to agree on; it holds that value; and it is the only such box. Anything less is left alone, and the clear
  // says it failed. A mark ends when its field is emptied. Letters and digits only
  // count, capitals aside, since a box shows a number in its own groups.
  const salt = crypto.getRandomValues(new Uint32Array(2)), marks = [];
  const mark = v => { v = String(v ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''); if (!v) return null; let a = salt[0], b = salt[1];
    for (let i = 0; i < v.length; i++) { const c = v.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909); b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return 4294967296 * (2097151 & b) + (a >>> 0); };
  const typable = x => x instanceof HTMLInputElement || x instanceof HTMLTextAreaElement;
  const formOf = f => f ? [f.id, Element.prototype.getAttribute.call(f, 'name') || '', Element.prototype.getAttribute.call(f, 'action') || ''].join('\n') : null;
  const remember = (el, value) => { forget(el); marks.push({ el, hashes: [mark(el.value), mark(value)].filter(h => h !== null), tag: el.tagName, kind: el.type, name: el.getAttribute('name') || '', id: el.id || '', word: markedAs(el), form: el.form, formWas: formOf(el.form), there: new WeakSet([...each(document)].filter(typable)) }); };
  const forget = el => { for (let i = marks.length; i--;) if (marks[i].el === el || marks[i].now === el) marks.splice(i, 1); };
  // The one box that took a marked box's place, or null: only once the marked box is gone, only a box that was not on
  // the page when the value was typed, only in the same form (the form itself, or one made again with the same name
  // and address), only the same field by every name it has, only holding that value.
  const redrawn = m => {
    if (m.el.isConnected || !(m.name || m.id || m.word)) return null;
    const same = x => typable(x) && !numbers.has(x) && !m.there.has(x) && x.tagName === m.tag && x.type === m.kind && (m.form && m.form.isConnected ? x.form === m.form : formOf(x.form) === m.formWas)
      && (x.getAttribute('name') || '') === m.name && (x.id || '') === m.id && markedAs(x) === m.word && m.hashes.includes(mark(x.value));
    const found = [...each(document)].filter(same); return found.length === 1 ? found[0] : null;
  };
  // What a box says it is for, in the web's own words (its autocomplete attribute), or nothing. The same text as MARKED
  // in gateway/fill.mjs, where the why is written (a test holds the two together).
  const markedAs = (el) => { const std = ["name","honorific-prefix","given-name","additional-name","family-name","honorific-suffix","nickname","username","new-password","current-password","one-time-code","organization-title","organization","street-address","address-line1","address-line2","address-line3","address-level4","address-level3","address-level2","address-level1","country","country-name","postal-code","cc-name","cc-given-name","cc-additional-name","cc-family-name","cc-number","cc-exp","cc-exp-month","cc-exp-year","cc-csc","cc-type","transaction-currency","transaction-amount","language","bday","bday-day","bday-month","bday-year","sex","url","photo","tel","tel-country-code","tel-national","tel-area-code","tel-local","tel-local-prefix","tel-local-suffix","tel-extension","email","impp"]; return (el.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/).filter(t => std.includes(t)).pop() || ''; };
  // Which one choice of a dropdown is the saved value: that option, or null when none is or it can't be told. What a
  // choice shows counts first, its value only when nothing shown fits and never against it; a month asked for alone is
  // picked only when the choice itself says which month it is, never by its place in the list ('unsure' when no choice
  // says). The same text as CHOICE in gateway/fill.mjs, where the why is written (a test holds the two together).
  const choiceOf = (sel, how) => {
  const norm = v => String(v).replace(/\s+/g, ' ').trim().toLowerCase(), words = t => norm(t).split(/[^a-z0-9]+/).filter(Boolean), picks = how.picks.map(norm);
  const off = o => o.disabled || (o.parentElement instanceof HTMLOptGroupElement && o.parentElement.disabled), all = [...sel.options], live = all.filter(o => !off(o));
  const shows = o => picks.includes(norm(o.label)) || (!!how.loose && words(o.label).length > 0 && words(o.label).every(w => picks.includes(w)));
  if (how.month) {
    const names = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'], named = w => names.findIndex(n => n === w || n.slice(0, 3) === w) + 1;
    const nought = all.some(o => words(o.label).some(w => /^0{1,2}$/.test(w)));
    const says = o => words(o.label).flatMap(w => /^\d{1,2}$/.test(w) ? [nought ? -1 : Number(w)] : [named(w)].filter(Boolean)), byValue = o => !says(o).length && named(norm(o.value)) === how.month;
    const by = live.filter(o => says(o).length && says(o).every(m => m === how.month));
    if (by.length) return by.length === 1 ? by[0] : null;
    const valued = live.filter(byValue); if (valued.length) return valued.length === 1 ? valued[0] : null;
    return all.some(o => says(o).some(m => m > 0) || named(norm(o.value))) ? null : 'unsure';
  }
  const shown = live.filter(shows), valued = live.filter(o => picks.includes(norm(o.value)));
  if (shown.length === 1) return valued.every(o => o === shown[0]) ? shown[0] : null;
  return !shown.length && valued.length === 1 ? valued[0] : null;
};
  const OLD = { kind: 'number', picks: [], plain: true };
  // Puts one value into one box: what the box is, the typing and the look afterwards, in one go. base: the address the
  // box's form may send to (the page's own site; inside a payment frame, the frame's own). One fixed word comes back.
  function put(el, base, value, look, how) {
    if (el instanceof HTMLIFrameElement || el instanceof HTMLFrameElement || el instanceof HTMLObjectElement || el instanceof HTMLEmbedElement) return 'frame';
    if (!el || el === document.body || el === document.documentElement) return 'cursor';
    const drop = el instanceof HTMLSelectElement, area = el instanceof HTMLTextAreaElement, box = el instanceof HTMLInputElement;
    if (!drop && !area && !box) return 'kind';
    if (drop && (how.plain || el.multiple)) return 'kind';   // a document's number goes into plain boxes only, as it always did; a list that takes several choices is not picked in
    if (area && how.kind !== 'text') return 'area';
    const role = (el.getAttribute('role') || '').toLowerCase();   // a box that suggests as you type takes only a field of words that is not hidden (how.combo); a real search box takes nothing
    if (!drop && (el.type === 'search' || role === 'searchbox' || (role === 'combobox' && !how.combo) || el.closest('search, [role=search]') || (el.getAttribute('enterkeyhint') || '').toLowerCase() === 'search')) return 'search';
    const dated = box && ['date', 'month'].includes(el.type);
    if (dated ? !(how.kind === 'date' && (el.type === 'date') === (how.iso.length === 10)) : box && !['text', 'tel', 'number', 'password'].concat(how.kind === 'text' ? ['email'] : []).includes(el.type)) return 'kind';
    if (el.matches(':disabled') || el.readOnly) return 'kind';   // switched off by itself or by the fieldset around it
    const f = el.form, attr = (e, a) => (Element.prototype.getAttribute.call(e, a) || '').trim().toLowerCase();
    if (f) {   // sent by address: never
      if (attr(f, 'method') === 'get' || buttonsOf(f).some(b => b.hasAttribute('formmethod') && b.formMethod === 'get')) return 'address';
      if (sendsTo(el).some(o => o !== base)) return 'elsewhere';
    }
    const marked = markedAs(el), tail = marked ? ' ' + marked : '';
    if (marked && how.fits && how.fits.length && !how.fits.includes(marked)) return 'elsebox';   // the cursor is in a box the page marks for something else (a card form moves it on by itself)
    if (look) return 'ok';
    const taken = () => { numbers.add(el); if (typable(el)) remember(el, value); return 'ok' + tail; };
    const norm = v => String(v).replace(/\s+/g, ' ').trim().toLowerCase(), key = how.kind === 'text' ? norm : how.kind === 'date' ? v => String(v).replace(/\D/g, '') : v => String(v).replace(/[^a-z0-9]/gi, '').toLowerCase();
    const method = f && of(f, 'method') === 'get' ? Element.prototype.getAttribute.call(f, 'method') : undefined;   // says nothing about how it is sent: in the body, if the browser sends it
    const asItWas = () => { if (method === null) Element.prototype.removeAttribute.call(f, 'method'); else if (method !== undefined) Element.prototype.setAttribute.call(f, 'method', method); };
    if (drop) {
      const fit = choiceOf(el, how); if (!fit || fit === 'unsure') return fit || 'lost';
      const index = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex'), old = el.options[index.get.call(el)] || null, was = old && { o: old, label: old.label, value: old.value }, pick = i => { index.set.call(el, i); for (const t of ['input', 'change']) el.dispatchEvent(new Event(t, { bubbles: true, composed: true })); };
      // What the pick is meant to be, and what was there before, each in its own words and value, noted before the page
      // hears of it: a page can put its own choice back at once, or rewrite a choice in place (the picked one, or the
      // old one: "Goa" made "Mumbai" under the same choice, and a clear then called that the choice that was there).
      const want = [fit.label, fit.value];
      if (method !== undefined) Element.prototype.setAttribute.call(f, 'method', 'post');
      pick(fit.index);
      const now = el.isConnected ? el.options[index.get.call(el)] : null;
      if (now && now.label === want[0] && now.value === want[1] && !now.disabled && !(now.parentElement instanceof HTMLOptGroupElement && now.parentElement.disabled) && !el.matches(':disabled')) { if (!before.has(el)) before.set(el, was); return taken(); }   // before: the very choice that was there, in its words and value (null: none); still switched on, its group too
      if (el.isConnected) { const back = old && [...el.options].includes(old) ? old.index : -1; if (index.get.call(el) !== back) pick(back); }
      asItWas(); return 'lost';
    }
    if (dated) {
      const was = el.value; if (method !== undefined) Element.prototype.setAttribute.call(f, 'method', 'post');
      set(el, how.iso); if (el.value === how.iso) return taken();
      set(el, was); asItWas(); return 'lost';
    }
    if (el.type !== 'number' && el.maxLength >= 0 && el.maxLength < value.length) return 'lost';
    el.select?.();
    const boxes = [...new Set([el, ...document.querySelectorAll('input, textarea')])], was = new Map(boxes.map(x => [x, x.value]));   // the box itself too: one inside a web component is not among the page's own
    if (method !== undefined) Element.prototype.setAttribute.call(f, 'method', 'post');
    if (!document.execCommand('insertText', false, value) || key(el.value) !== key(value)) set(el, value);   // a tab that is not in front takes no typing: the value is put in directly
    if (key(el.value) === key(value)) return taken();
    for (const x of new Set([...boxes, ...document.querySelectorAll('input, textarea')])) { const old = was.get(x) ?? ''; if (x.value !== old && (x === el || key(x.value).includes(key(value)))) set(x, old); }
    asItWas();
    return 'lost';
  }
  // In a frame: the word the page above passed down to the one frame that has its cursor (page.point). Only from the
  // page directly above, and only kept, never answered.
  let pointed = null;
  // It tells the add-on itself that it has the word (a fixed message with nothing of the owner's in it), so the add-on
  // need not ask every frame of the tab: one frame that can't answer just then would hold up all of them.
  if (self !== top) addEventListener('message', e => { if (e.source === parent && e.data && typeof e.data.vault === 'string') { pointed = e.data.vault; try { chrome.runtime.sendMessage({ holds: pointed }).catch(() => {}); } catch {} } });

  const page = {
    look() {
      const all = inputs(), pws = all.filter(el => el.type === 'password');
      refs.pw = pws.find(el => shows(el)) || pws.find(el => shows(el, true)) || null;
      const users = all.filter(el => isUser(el) && shows(el) && (!refs.pw || (el.compareDocumentPosition(refs.pw) & 4)));
      const near = refs.pw?.form ? users.filter(el => el.form === refs.pw.form) : users;
      refs.user = (refs.pw ? near.at(-1) || users.at(-1) : users.find(el => /username|email/.test(el.getAttribute('autocomplete') || '') || el.type === 'email') || users[0]) || null;
      return { origin: here(), user: !!refs.user, pw: !!refs.pw, sendsTo: sendsTo(refs.pw || refs.user) };
    },
    // Checks the page and the box, and types, in one go. true only if the box now holds exactly what was given. A page too
    // busy to get to it in time types nothing: the owner may have said stop since.
    type(what, value, origin, until) {
      if (!(Date.now() < until)) return 'late';
      if (here() !== origin) return false;
      if (what !== 'code' && refs[what] && !refs[what].isConnected) page.look();   // drawn again since: everything below is checked on the new one
      const boxes = what === 'code' ? codeBoxes() : [refs[what]]; if (!boxes[0] || boxes.some(b => !b.isConnected)) return false;
      if (sendsTo(boxes[0]).some(o => o !== origin)) return false;
      if (what === 'code' && boxes.length > 1 && boxes.length < value.length) return false;
      const parts = boxes.length > 1 ? [...value] : [value]; if (what !== 'user') noAddress(boxes[0]);
      for (const [i, part] of parts.entries()) {
        const el = boxes[i]; el.focus(); el.select?.(); typed.add(el);
        if (el.getRootNode().activeElement !== el || (what === 'pw' && el.type !== 'password')) { this.empty(); return false; }
        if (!document.execCommand('insertText', false, part) || el.value !== part) if (el.isConnected && el.value !== part) set(el, part);
        if (el.isConnected && el.value !== part && !(what === 'code' && !el.value)) { set(el, ''); this.empty(); return false; }
      }
      if (what === 'code') refs.code = boxes; return true;
    },
    // Sends the form the way a click on its button would. false: it would have put the boxes in the page's address.
    send(what) {
      const el = what === 'code' ? refs.code?.[0] : refs[what]; if (!el?.isConnected) return true;   // the page has sent it by itself
      const f = el.form; blocked = false; if (what !== 'user') noAddress(el);   // again: the page may have drawn its buttons since
      const ready = b => shows(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true';
      if (f) { const b = buttonsOf(f).find(ready); if (b) b.click(); else F.requestSubmit.call(f); }
      else {
        let b = null; for (let e = up(el); e && !b; e = up(e)) { const bs = [...e.querySelectorAll('button, input[type=submit], [role=button]')].filter(ready); b = bs.find(x => /^\s*(sign|log)[ -]?(in|on)\b|^\s*(continue|next|submit|verify|confirm)\b/i.test(x.innerText || x.value || '')) || null; }
        if (b) b.click(); else for (const t of ['keydown', 'keypress', 'keyup']) el.dispatchEvent(new KeyboardEvent(t, { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, composed: true }));
      }
      return !blocked;
    },
    // Where things stand, in fixed words.
    state() {
      const t = words(), pws = inputs().filter(el => el.type === 'password'), boxes = codeBoxes();
      return { origin: here(), pw: pws.some(el => shows(el)), pwGone: !refs.pw?.isConnected, blocked, check: humanCheck(), codeBox: boxes.length > 0, codeGone: !refs.code?.[0]?.isConnected,
        kind: BY_APP.test(t) ? 'app' : SENT_CODE.test(t) ? 'sent' : ASKS_CODE.test(t) ? 'ask' : null, tap: SIGNING_IN.test(location.pathname) && PHONE_TAP.test(t), error: (performance.getEntriesByType('navigation')[0]?.responseStatus || 0) >= 400 };
    },
    // A saved value (a document's number, a card's expiry, a line of an address), into the box that has the cursor: the
    // agent put it there with its own tool, on a page the owner has open. One step, as for a password: the site, what
    // the box is, the typing and the look afterwards. One fixed word comes back. how says what kind of value it is, and so
    // which boxes take it and how the look goes: a number (letters and digits only, capitals aside: real boxes add spaces
    // and capitals), words (capitals and runs of spaces aside; a text area and an email box take them too), a date (digits
    // only; a browser's own date or month box is set directly). A dropdown takes any of them: the one choice that fits is
    // picked. A box that did not keep the value gets back what it held, and so does any other box it reached: nothing
    // else is touched, and the form is sent as it was. A box too short for it, and a dropdown with no one choice for it,
    // are left alone, and answered in the same word.
    // look: only say whether this is a box the value can go into, before the vault takes it out at all.
    // Kept the same as VALUE in gateway/fill.mjs, which does this in the vault's own browser.
    // A request with no "how" comes from a gateway of before there were items (an update half done, or taken back): it
    // gets the rules of a document's number, and the one word for success that gateway knows.
    fill(origin, value, until, look, how) {
      if (!(Date.now() < until)) return 'late';
      if (here() !== origin) return 'site';
      const r = put(cursor(), origin, value, look, how || OLD); return !how && String(r).startsWith('ok') ? 'ok' : r;
    },
    // The same, when the box with the cursor is inside a payment company's frame (Stripe, Razorpay and the like put a
    // shop's card boxes in a frame of their own, one level below the shop's page). This runs inside that frame, and
    // checks there, in the same step as the typing: that the page above passed this frame the word for this request
    // (so it is the one frame that has the cursor); that the frame is a direct child of the page, and that page is the
    // site the item is allowed on (the browser's own word for who is above, not the page's); that the frame's own
    // address is on the vault's list of payment companies' form frames; and then everything about the box itself. A
    // frame that is not on the list is named, so the owner can be told which address it is. Every other frame says no.
    framed(word, origin, value, until, look, how, list) {
      if (self === top || !word || pointed !== word) return 'no';
      if (!(Date.now() < until)) return 'late';
      const above = location.ancestorOrigins;
      if (above.length !== 1) return 'deep';
      if (above[0] !== origin) return 'site';
      if (self.origin !== location.origin) return 'frame';   // shut in a sandbox: not the payment company's own page
      const el = cursor();
      if (el instanceof HTMLIFrameElement || el instanceof HTMLFrameElement) return 'deep';   // the cursor is one frame further down: this frame only wraps it
      if (!Array.isArray(list) || !list.includes(location.origin)) return 'unlisted ' + location.origin;
      const r = put(el, location.origin, value, look, how || OLD); return !how && String(r).startsWith('ok') ? 'ok' : r;
    },
    // In the page itself: passes a word, made for this one request, down to the frame that has the cursor. The frame's
    // own scripts may see the word; it opens nothing by itself.
    point(word) { const el = cursor(); if (!(el instanceof HTMLIFrameElement) || !el.contentWindow) return false; el.contentWindow.postMessage({ vault: word }, '*'); return true; },
    unframed(word, own) { return self === top || !word || pointed !== word ? 'no' : page.unfill(false, own); },
    // Empties the box that has the cursor, if the vault put a value into it (the agent had the cursor in the wrong one). A
    // dropdown goes back to the choice it really had before the vault's first pick (none, if it had none), and the page
    // is looked at afterwards: one that did not let go stays remembered, and the answer says so. all: every box a value
    // went into, when the page is left, and the boxes a form drew again in their place. own: only the very box the
    // vault typed into, never one drawn in its place (asked for once this site has had its misses for the hour: whether
    // a new box "holds that value" is not answered any more, and the vault's own box can still be emptied).
    unfill(all, own) {
      const el = cursor(), again = own ? [] : marks.map(m => (m.now = redrawn(m))).filter(Boolean);   // boxes a form drew again in place of ones the vault typed into
      if (!all && !numbers.has(el) && !again.includes(el)) return 'notmine';
      const index = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex'); let stuck = false;
      for (const x of all ? new Set([...numbers, ...again]) : [el]) {
        let done = true;
        if (x.isConnected && x instanceof HTMLSelectElement) {
          // The very choice that was there before the vault's first pick, by its words and its value as they were then:
          // that option itself when it still reads so, else the one choice that does (the page made its choices again,
          // or rewrote the old one in place). When it can't be told which, nothing is called cleared. And it is looked
          // at again after the page heard of it: only that choice standing there is "cleared".
          const was = before.get(x), reads = o => !!o && o.label === was.label && o.value === was.value; let to;
          if (was === null) to = -1; else if (was) { const same = [...x.options].includes(was.o) && reads(was.o) ? [was.o] : [...x.options].filter(reads); to = same.length === 1 ? same[0].index : null; }
          else to = Math.max([...x.options].findIndex(o => o.defaultSelected), 0);
          if (to === null) done = false; else { index.set.call(x, to); for (const t of ['input', 'change']) x.dispatchEvent(new Event(t, { bubbles: true, composed: true })); done = index.get.call(x) === to && (!was || reads(x.options[to])); }
        }
        else if (x.isConnected && x.value) { set(x, ''); done = x.value === ''; }
        if (done) { numbers.delete(x); before.delete(x); forget(x); } else stuck = true;
      }
      return stuck ? 'stuck' : 'cleared';
    },
    // Which page of the tab's history this is, and the one before it: for the add-on only, to tell how far the tab went.
    place() { const e = navigation.entries(), i = navigation.currentEntry?.index ?? -1; return [e[i], e[i - 1]].map(x => x ? x.key + ' ' + x.url : null); },
    // Empties what the vault typed, and once it typed a password, every password box (a page can draw its form again with
    // what was in it). Where it typed nothing, what is there is the owner's, and stays.
    empty() { const pws = [...typed].some(el => el === refs.pw) ? inputs().filter(x => x.type === 'password') : []; for (const el of new Set([...typed, ...pws])) if (el.isConnected && el.value) set(el, ''); typed.clear();
      for (const [x, [name, was]] of switched) was === null ? Element.prototype.removeAttribute.call(x, name) : Element.prototype.setAttribute.call(x, name, was); switched.clear(); return true; },
  };
  addEventListener('pagehide', () => { page.empty(); page.unfill(true); });   // Chrome can bring a page back as it was left: not with the password or a number in it
  return page;
})();
