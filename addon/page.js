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
    const f = inputs().filter(el => shows(el) && el !== refs.user && !['password', 'checkbox', 'radio', 'submit', 'button', 'image', 'file', 'search'].includes(el.type));
    const hint = el => ['autocomplete', 'name', 'id', 'placeholder', 'aria-label'].map(a => el.getAttribute(a) || '').join(' ');
    const one = f.find(el => /one-time-code/i.test(el.getAttribute('autocomplete') || '') || CODE_HINT.test(hint(el))); if (one) return [one];
    const digits = f.filter(el => el.getAttribute('maxlength') === '1'); return digits.length >= 4 && ASKS_CODE.test(words()) ? digits : [];
  }
  const formOf = el => el?.form || null;
  function sendsTo(el) {   // every address this box's form could be sent to
    const f = formOf(el); if (!f) return [];
    const bs = [...f.querySelectorAll('button, input')].filter(b => ['submit', 'image'].includes(b.type) && b.hasAttribute('formaction'));
    return [originOf(f.getAttribute('action') || location.href), ...bs.map(b => originOf(b.getAttribute('formaction')))];
  }
  function humanCheck() {   // a "verify you are human" box, or a puzzle, that is still open
    const frames = [...each(document)].filter(el => el instanceof HTMLIFrameElement && shows(el) && /challenges\.cloudflare\.com|hcaptcha\.com|(google\.com|recaptcha\.net)\/recaptcha/.test(el.src) && !/[?&]size=invisible(&|$)/.test(el.src));
    if (!frames.length) return false;
    return ![...document.querySelectorAll('[name=cf-turnstile-response], [name=h-captcha-response], [name=g-recaptcha-response]')].some(el => el.value);
  }
  const set = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); for (const t of ['input', 'change']) el.dispatchEvent(new Event(t, { bubbles: true, composed: true })); };

  return {
    look() {
      const all = inputs(), pws = all.filter(el => el.type === 'password');
      refs.pw = pws.find(el => shows(el)) || pws.find(el => shows(el, true)) || null;
      const users = all.filter(el => isUser(el) && shows(el) && (!refs.pw || (el.compareDocumentPosition(refs.pw) & 4)));
      const near = refs.pw?.form ? users.filter(el => el.form === refs.pw.form) : users;
      refs.user = (refs.pw ? near.at(-1) || users.at(-1) : users.find(el => /username|email/.test(el.getAttribute('autocomplete') || '') || el.type === 'email') || users[0]) || null;
      return { origin: location.origin, user: !!refs.user, pw: !!refs.pw, sendsTo: sendsTo(refs.pw || refs.user), check: humanCheck(), inUse: !!refs.pw?.value };
    },
    // Checks the page and the box, and types, in one go. true only if the box now holds exactly what was given.
    type(what, value, origin) {
      if (location.origin !== origin) return false;
      const boxes = what === 'code' ? codeBoxes() : [refs[what]]; if (!boxes[0] || boxes.some(b => !b.isConnected)) return false;
      if (sendsTo(boxes[0]).some(o => o !== origin)) return false;
      if (what === 'code' && boxes.length > 1 && boxes.length < value.length) return false;
      const parts = boxes.length > 1 ? [...value] : [value];
      for (const [i, part] of parts.entries()) {
        const el = boxes[i]; el.focus(); el.select?.(); typed.add(el);
        if (el.getRootNode().activeElement !== el || (what === 'pw' && el.type !== 'password')) { this.empty(); return false; }
        if (!document.execCommand('insertText', false, part) || el.value !== part) if (el.isConnected && el.value !== part) set(el, part);
        if (el.isConnected && el.value !== part && !(what === 'code' && !el.value)) { set(el, ''); this.empty(); return false; }
      }
      if (what === 'code') refs.code = boxes; return true;
    },
    // Sends the form the way a click on its button would. A form that would put the boxes in the page's address is stopped.
    send(what) {
      const el = what === 'code' ? refs.code?.[0] : refs[what]; if (!el?.isConnected) return true;   // the page has sent it by itself
      const f = formOf(el); blocked = false;
      const guard = e => { if (!e.defaultPrevented && (e.submitter?.hasAttribute('formmethod') ? e.submitter.formMethod : (e.target.getAttribute('method') || 'get').toLowerCase()) === 'get') { e.preventDefault(); blocked = true; } };
      const root = el.getRootNode(), where = root === document ? window : root;   // a submit inside a web component is not heard outside it
      where.addEventListener('submit', guard);
      const ready = b => shows(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true';
      if (f) { const b = [...f.querySelectorAll('button, input')].find(x => ['submit', 'image'].includes(x.type) && ready(x)); if (b) b.click(); else f.requestSubmit(); }
      else {
        let b = null; for (let e = up(el); e && !b; e = up(e)) { const bs = [...e.querySelectorAll('button, input[type=submit], [role=button]')].filter(ready); b = bs.find(x => /^\s*(sign|log)[ -]?(in|on)\b|^\s*(continue|next|submit|verify|confirm)\b/i.test(x.innerText || x.value || '')) || null; }
        if (b) b.click(); else for (const t of ['keydown', 'keypress', 'keyup']) el.dispatchEvent(new KeyboardEvent(t, { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, composed: true }));
      }
      setTimeout(() => where.removeEventListener('submit', guard), 3000);
      return !blocked;
    },
    // Where things stand, in fixed words.
    state() {
      const t = words(), pws = inputs().filter(el => el.type === 'password'), boxes = codeBoxes();
      return { origin: location.origin, pw: pws.some(el => shows(el)), pwGone: !refs.pw?.isConnected, blocked, check: humanCheck(), codeBox: boxes.length > 0, codeGone: !refs.code?.[0]?.isConnected,
        kind: BY_APP.test(t) ? 'app' : SENT_CODE.test(t) ? 'sent' : ASKS_CODE.test(t) ? 'ask' : null, tap: SIGNING_IN.test(location.pathname) && PHONE_TAP.test(t), error: (performance.getEntriesByType('navigation')[0]?.responseStatus || 0) >= 400 };
    },
    // Empties what the vault typed, and once it typed a password, every password box (a page can draw its form again with
    // what was in it). Where it typed nothing, what is there is the owner's, and stays.
    empty() { const pws = [...typed].some(el => el === refs.pw) ? inputs().filter(x => x.type === 'password') : []; for (const el of new Set([...typed, ...pws])) if (el.isConnected && el.value) set(el, ''); typed.clear(); return true; },
  };
})();
