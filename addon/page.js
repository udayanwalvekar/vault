// What the add-on can do on a page, and all it can do: find the sign-in boxes, type into them, send the form, and say in
// a few fixed words what the page looks like. It never reports what a page says. It runs in a world of its own, which the
// page's own scripts can't see into, and only in the page itself, never in a frame of it.
globalThis.vault ??= (() => {
  const refs = {}, typed = new Set(); let blocked = false;   // typed: the boxes the vault put something in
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
  const set = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); for (const t of ['input', 'change']) el.dispatchEvent(new Event(t, { bubbles: true, composed: true })); };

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
    // Which page of the tab's history this is, and the one before it: for the add-on only, to tell how far the tab went.
    place() { const e = navigation.entries(), i = navigation.currentEntry?.index ?? -1; return [e[i], e[i - 1]].map(x => x ? x.key + ' ' + x.url : null); },
    // Empties what the vault typed, and once it typed a password, every password box (a page can draw its form again with
    // what was in it). Where it typed nothing, what is there is the owner's, and stays.
    empty() { const pws = [...typed].some(el => el === refs.pw) ? inputs().filter(x => x.type === 'password') : []; for (const el of new Set([...typed, ...pws])) if (el.isConnected && el.value) set(el, ''); typed.clear();
      for (const [x, [name, was]] of switched) was === null ? Element.prototype.removeAttribute.call(x, name) : Element.prototype.setAttribute.call(x, name, was); switched.clear(); return true; },
  };
  addEventListener('pagehide', () => page.empty());   // Chrome can bring a page back as it was left: not with the password in it
  return page;
})();
