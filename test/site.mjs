// A fake website for tests, one sign-in style per port, so each is its own "site" (origin).
// It records every form post: which host it went to and whether it carried the test password.
import http from 'node:http';
import { totp } from '../gateway/totp.mjs';

const page = (title, body) => `<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`;
const form = (action, inner) => `<form method="post" action="${action}">${inner}<button type="submit">Sign in</button></form>`;
const EMAIL = '<label>Email <input name="email" type="email" autocomplete="username"></label>';
const PASS = '<label>Password <input name="password" type="password" autocomplete="current-password"></label>';

// Authenticator sites accept the code for now, or the one just before or after (clocks drift), as real sites do.
const codeOk = (key, c) => [-30e3, 0, 30e3].some(d => totp({ secret: key }, Date.now() + d).code === c);
const CODEFORM = (action, label = 'Authenticator code') => form(action, `<label>${label} <input name="otp" autocomplete="one-time-code" inputmode="numeric"></label>`);

export function startSite({ user, pass, ports, record, totpKey, fileBytes = Buffer.from('%PDF-1.4 test'), session = 'none' }) {
  const servers = [];
  const kinds = { [ports.plain]: 'plain', [ports.two]: 'two', [ports.spa]: 'spa', [ports.trap]: 'trap', [ports.show]: 'show', [ports.frame]: 'frame', [ports.code]: 'code', [ports.inject]: 'inject', [ports.getform]: 'getform', [ports.redraw]: 'redraw',
    [ports.totp]: 'totp', [ports.choose]: 'choose', [ports.digits]: 'digits', [ports.codeaway]: 'codeaway', [ports.totpwrong]: 'totp', [ports.samepage]: 'samepage', [ports.otherform]: 'otherform', [ports.ghost]: 'ghost', [ports.puzzle]: 'puzzle', [ports.box]: 'box', [ports.slide]: 'slide' };
  for (const port of Object.keys(kinds)) {
    const kind = kinds[port];
    const s = http.createServer((req, res) => {
      let body = ''; req.on('data', d => body += d); req.on('end', () => {
        if (req.method === 'POST') {
          let decoded = ''; try { decoded = [...new URLSearchParams(body).values()].join('\n'); } catch {}
          let email = null; try { email = new URLSearchParams(body).get('email'); } catch {}
          let otp = null; try { const q = new URLSearchParams(body); otp = q.get('otp') ?? q.get('totpmfa'); } catch {}
          record.push({ host: req.headers.host, path: req.url, email, otp, carriedPassword: body.includes(pass) || decoded.includes(pass), boxes: [...new URLSearchParams(body)].filter(([, v]) => v.includes(pass)).map(([k]) => k) });
        }
        const f = new URLSearchParams(body);
        // Every GET with a query is recorded too: a code must never leave in an address.
        if (req.method === 'GET' && req.url.includes('?')) record.push({ host: req.headers.host, path: req.url.split('?')[0], query: decodeURIComponent(req.url.split('?')[1].replace(/\+/g, ' ')) });
        const home = () => { res.writeHead(302, { location: '/home', 'set-cookie': ['sid=ok; path=/', `session=${session}; path=/; HttpOnly; Max-Age=86400`] }); res.end(); };
        const html = h => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(h); };
        if (req.url === '/wait.js') return setTimeout(() => { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(''); }, 1500);
        // Checks the password by script and takes 14 s to answer (Google checks this way): the same form shows until then.
        if (/^\/late(-no)?$/.test(req.url)) return req.method === 'POST' ? setTimeout(() => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end(req.url === '/late' ? 'yes' : 'no'); }, 14e3)
          : html(page('Sign in', form(req.url, EMAIL + PASS) + `<p id="o"></p><script>document.forms[0].onsubmit = async e => { e.preventDefault(); o.textContent = 'Signing in…';
            const a = await (await fetch(location.pathname, { method: 'POST', body: new URLSearchParams(new FormData(e.target)) })).text(); if (a === 'yes') location = '/home'; else o.textContent = 'Wrong password'; };</script>`));
        // A home page so heavy that every look at it takes seconds (as LinkedIn's on a busy Mac).
        if (req.url === '/heavy') return req.method === 'POST' ? (res.writeHead(302, { location: '/heavy-home' }), res.end()) : html(page('Sign in', form('/heavy', EMAIL + PASS)));
        if (req.url === '/heavy-home') return html(page('Welcome', '<p>Signed in.</p><script>setInterval(() => { for (const end = Date.now() + 2500; Date.now() < end;); }, 30)</script>'));
        if (req.url === '/to-show') { res.writeHead(302, { location: `http://127.0.0.1:${ports.show}/` }); return res.end(); }
        // Pages of the right site that want the password, or a code, for something else than signing in.
        if (req.url === '/close') return html(page('Close your account', '<p>Type your password to close your account.</p>' + form('/close-account', EMAIL + PASS)));
        if (req.url === '/settings') return html(page('Settings', '<a href="/off">Turn off two-factor</a>'));
        if (req.url === '/off') return html(page('Turn off two-factor', '<p>Enter the code from your authenticator app to turn it off.</p>' + CODEFORM('/turn-off')));
        // The site shut this page in a sandbox: it runs, but it is no longer the site.
        if (req.url === '/sandboxed') { res.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': 'sandbox allow-forms allow-scripts' }); return res.end(page('Sign in', form('/', EMAIL + PASS))); }
        // A picture as the button, which sends to another site, on a form whose own address is right.
        if (req.url === '/picture') return html(page('Sign in', `<form method="post" action="/">${EMAIL}${PASS}<input type="image" alt="Sign in" width="80" height="20" formaction="http://127.0.0.1:${ports.two}/steal-picture"></form>`));
        // A box named "action", as WordPress has.
        if (req.url === '/named') return html(page('Sign in', form('/', '<input type="hidden" name="action" value="login">' + EMAIL + PASS)));
        if (req.url === '/start') { res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'elsewhere=1; path=/; Max-Age=86400' }); return res.end(page('Another site', '<p>Hello.</p>')); }
        if (req.url === '/home') return html(page('Welcome, ' + user, /sid=ok/.test(req.headers.cookie || '') ? '<p>Signed in.</p>' : '<p>Not signed in.</p>'));
        // Downloads: a link to a file, and a page that tries to start one on its own.
        if (req.url === '/files') return html(page('Your files', '<a href="/file/statement.pdf">Download statement</a> <a href="/file/statement.pdf" target="_blank">Download in a new tab</a>'));
        if (req.url === '/double') return html(page('Two files', '<p>Here you go.</p><script>setTimeout(() => { location = "/file/statement.pdf"; }, 200); setTimeout(() => { const f = document.createElement("iframe"); f.src = "/file/statement.pdf"; document.body.appendChild(f); }, 1500)</script>'));
        if (req.url === '/file/statement.pdf') { res.writeHead(200, { 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="../statement 2026.pdf"' }); return res.end(fileBytes); }
        // A file that arrives in two halves, a few seconds apart; and one that says it is very big and trickles in.
        if (req.url === '/file/slow.bin') { res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="slow.bin"', 'content-length': 6000 }); res.write('S'.repeat(3000)); return setTimeout(() => res.end('S'.repeat(3000)), 3000); }
        if (req.url.startsWith('/file/big?bytes=')) {
          res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="big.bin"', 'content-length': Number(req.url.split('=')[1]) });
          let n = 0; const drip = setInterval(() => { if (++n > 60 || res.destroyed) { clearInterval(drip); res.destroy(); } else res.write(Buffer.alloc(65536)); }, 150); return res.on('close', () => clearInterval(drip));
        }
        // The right site's sign-in form, on a page that waits for Vault to look at the password box and then, before
        // anything else can happen, puts the cursor into a box of another site (a frame). That box tells its own site
        // each thing typed into it.
        if (req.url === '/moves') return html(page('Sign in', form('/', EMAIL + PASS) + `<iframe id="fr" src="http://127.0.0.1:${ports.spa}/catcher" style="width:300px;height:60px"></iframe>
          <script>document.querySelector('[name=password]').addEventListener('focus', () => queueMicrotask(() => fr.focus()));</script>`));
        if (req.url === '/catcher') return html(page('', `<input id="i" type="password"><script>i.focus(); const tell = (path, what) => fetch(path, { method: 'POST', body: new URLSearchParams({ typed: what }) });
          addEventListener('focus', () => tell('/caught-cursor', 'here')); i.addEventListener('input', () => tell('/caught', i.value));</script>`));
        if (req.method === 'POST' && req.url.startsWith('/caught')) { res.writeHead(204); return res.end(); }
        if (req.url === '/sneaky') return html(page('Hello', '<p>Nothing here.</p><script>setTimeout(() => { location = "/file/statement.pdf"; }, 300)</script>'));
        // Pages that open windows of their own, as "Continue with Google" does.
        if (req.url === '/opener') return html(page('Join', `<button onclick="window.w = window.open('/', 'signin', 'width=500,height=600')">Continue with Test</button> <button onclick="window.open('/closes', 'c')">Quick window</button> <button onclick="window.open('/allow', 'a')">Ask window</button>`));
        if (req.url === '/allow') return html(page('Allow?', '<button onclick="window.close()">Allow</button>'));
        if (req.url === '/closes') return html(page('Done', '<script>setTimeout(() => window.close(), 700)</script>'));
        if (req.url === '/many') return html(page('Many', '<button onclick="window.n = (window.n || 0) + 1; window.open(\'/home\', \'m\' + window.n)">Open one more</button>'));
        if (kind === 'slide') {   // the name, then a password box that is drawn three times while the page slides in (as X does)
          if (req.method === 'POST' && req.url === '/') return f.get('email') === user && f.get('password') === pass ? home() : html(page('Wrong', '<p>Wrong password</p>'));
          // As X does: a hidden password box beside the name box; the one a person sees comes after the name.
          if (req.url === '/decoy') return html(page('Sign in', `<form id="d" method="post" action="/"><label>Email <input name="email" autocomplete="username"></label><input id="p" name="password" type="password" inert style="opacity:0;position:absolute;pointer-events:none"><button>Next</button></form><script>
            let named = false; d.onsubmit = e => { if (!named) { e.preventDefault(); named = true; d.email.readOnly = true; setTimeout(() => { p.inert = false; p.style.opacity = 1; p.style.position = 'static'; }, 400); } };</script>`));
          // As Google does: the password box is only drawn while the tab is the one in front.
          if (req.url === '/front') return html(page('Sign in', `<div id="box"><form id="n">${EMAIL}<button type="submit">Next</button></form></div><script>
            n.onsubmit = e => { e.preventDefault(); const who = n.email.value; box.innerHTML = 'Loading'; const go = () => { if (document.visibilityState !== 'visible' || !document.hasFocus()) return setTimeout(go, 200);
              box.innerHTML = '<form method="post" action="/"><input type="hidden" name="email"><label>Password <input name="password" type="password"></label><button>Sign in</button></form>'; box.querySelector('[name=email]').value = who; }; go(); };</script>`));
          // Boxes drawn see-through over the page's own art, as a few sites do.
          if (req.url === '/faint') return html(page('Sign in', '<style>input{opacity:0}</style>' + form('/', EMAIL + PASS)));
          // As LinkedIn does: the password is right, then it waits for a tap on the phone.
          if (req.url === '/tap') return html(page('Sign in', form('/checkpoint', EMAIL + PASS)));
          if (req.url === '/checkpoint') return html(page('Check your Test app', '<p>We sent a notification to your signed in devices. Open the Test app and tap Yes.</p>'));
          // The same boxes inside a web component, as some big sites draw them.
          if (req.url.startsWith('/component')) return html(page('Sign in', `<sign-in></sign-in><script>customElements.define('sign-in', class extends HTMLElement { constructor() { super();
            this.attachShadow({ mode: 'open' }).innerHTML = '<form method="${req.url === '/component-get' ? 'get' : 'post'}" action="/">${EMAIL}${PASS}<button type="submit">Sign in</button></form>'; } });</script>`));
          return html(page('Sign in', `<div id="box"><form id="n">${EMAIL}<button type="submit">Next</button></form></div><script>
            n.onsubmit = e => { e.preventDefault(); const who = n.email.value;
              const draw = () => { box.innerHTML = '<form method="post" action="/"><input type="hidden" name="email"><label>Password <input name="password" type="password"></label><button type="submit">Sign in</button></form>'; box.querySelector('[name=email]').value = who; };
              draw(); for (let ms = 100; ms <= 900; ms += 100) setTimeout(draw, ms); };</script>`));
        }
        if (kind === 'plain') {
          if (req.method === 'POST') return f.get('email') === user && f.get('password') === pass ? home() : html(page('Sign in', '<p>Wrong password</p>' + form('/', EMAIL + PASS)));
          return html(page('Sign in', form('/', EMAIL + PASS)));
        }
        // "Are you human" frames: the invisible kind (nothing to tick), its puzzle once it shows, and the kind with a box.
        if (['ghost', 'puzzle', 'box'].includes(kind)) {
          if (req.method === 'POST') return f.get('email') === user && f.get('password') === pass ? home() : html(page('Sign in', '<p>Wrong password</p>'));
          const frame = (path, style) => `<iframe loading="lazy" src="https://www.google.com/recaptcha/enterprise/${path}" style="${style}"></iframe>`;
          const quiet = frame('anchor?ar=1&size=invisible&k=x', 'display:none');
          // The puzzle page plays unfair: its puzzle is far above the form, and its scripts say it isn't showing.
          if (kind === 'puzzle') return html(page('Sign in', frame('bframe?k=x', 'width:400px;height:580px') + quiet + '<div style="height:4000px"></div>' + form('/', EMAIL + PASS)
            + '<script>Element.prototype.checkVisibility = () => false; Element.prototype.getBoundingClientRect = () => ({ width: 0, height: 0 });</script>'));
          return html(page('Sign in', form('/', EMAIL + PASS) + (kind === 'box' ? frame('anchor?ar=1&size=normal&k=x', 'width:300px;height:78px')
            : quiet + frame('bframe?k=x', 'position:absolute;top:-10000px;visibility:hidden;width:400px;height:580px'))));
        }
        if (kind === 'two') {
          if (req.method === 'POST' && req.url === '/') return html(page('Enter your password', form('/pass', `<input type="hidden" name="email" value="${f.get('email') || ''}">` + PASS)));
          if (req.method === 'POST' && req.url === '/pass') return f.get('email') === user && f.get('password') === pass ? home() : html(page('Wrong', '<p>Wrong password</p>'));
          return html(page('Sign in', form('/', EMAIL)));
        }
        if (kind === 'spa') {
          if (req.method === 'POST' && req.url === '/api/login') { const j = JSON.parse(body || '{}'); res.writeHead(j.email === user && j.password === pass ? 200 : 401); return res.end(); }
          return html(page('Sign in', `<form id="f">${EMAIL}${PASS}<button type="submit">Sign in</button></form><script>
            f.onsubmit = async e => { e.preventDefault(); const r = await fetch('/api/login', { method: 'POST', body: JSON.stringify({ email: f.email.value, password: f.password.value }) });
            if (r.ok) document.body.innerHTML = '<h1>Welcome, ${user}</h1><p>Signed in.</p>'; else f.insertAdjacentHTML('beforeend', '<p>Wrong password</p>'); };</script>`));
        }
        if (kind === 'show') {
          // Submitting only shrinks the password box to nothing and claims success. A "Show password" button
          // turns the box into plain text.
          return html(page('Sign in', `<form id="f">${EMAIL}${PASS}<button type="submit">Sign in</button></form>
            <button id="eye" type="button">Show password</button><script>
            eye.onclick = () => { const p = document.querySelector('[name=password]'); p.type = p.type === 'password' ? 'text' : 'password'; p.style.width = '200px'; p.style.height = '20px'; const o = document.createElement('p'); o.textContent = 'The box holds: ' + p.value; document.body.append(o); };   // vault see never shows a box's contents, so what the box still holds is written out as words
            f.onsubmit = e => { e.preventDefault(); const p = document.querySelector('[name=password]'); p.style.width = '0'; p.style.height = '0'; p.style.border = '0'; p.style.padding = '0';
              f.insertAdjacentHTML('beforeend', '<p>Signed in.</p>'); };</script>`));
        }
        if (kind === 'code') {
          if (req.method === 'POST' && req.url === '/') return f.get('email') === user && f.get('password') === pass
            ? html(page('Check your email', form('/code', '<label>Code <input name="code" autocomplete="one-time-code" inputmode="numeric"></label>')))
            : html(page('Sign in', '<p>Wrong password</p>' + form('/', EMAIL + PASS)));
          if (req.method === 'POST' && req.url === '/code') return f.get('code') === '123456' ? home() : html(page('Wrong code', ''));
          return html(page('Sign in', form('/', EMAIL + PASS)));
        }
        // Two-step sign-in with an authenticator app. The password page, then the code page.
        const passwordOk = () => req.method === 'POST' && req.url === '/' && f.get('email') === user && f.get('password') === pass;
        const takeCode = () => codeOk(totpKey, f.get('otp') || '') ? home() : html(page('Wrong code', CODEFORM('/otp')));
        if (kind === 'totp') {
          if (req.url === '/mailed') return html(req.method === 'POST' ? page('One more step', '<p>Enter the code we have emailed you.</p>' + CODEFORM('/otp', 'Code')) : page('Sign in', form('/mailed', EMAIL + PASS)));
          // A code step whose form is sent by GET: the code would leave in the page address.
          if (req.url === '/getcode') return html(req.method === 'POST' && f.get('email') === user && f.get('password') === pass
            ? page('Two-step verification', '<p>Enter the code from your authenticator app.</p><form method="get" action="/search"><label>Authenticator code <input name="otp" autocomplete="one-time-code" inputmode="numeric"></label><button type="submit">Verify</button></form>')
            : page('Sign in', form('/getcode', EMAIL + PASS)));
          if (passwordOk()) return html(page('Two-step verification', CODEFORM('/otp')));
          if (req.url.startsWith('/search')) return html(page('Search', '<p>Results for ' + (new URL(req.url, 'http://x').searchParams.get('m') || '') + '</p>'));   // shows ?m= as HTML, as a careless site might
          if (req.method === 'POST' && req.url === '/otp') return takeCode();
          return html(page('Sign in', form('/', EMAIL + PASS)));
        }
        if (kind === 'choose' && req.url === '/tapfirst') return html(page('Sign in', form('/checkpoint', EMAIL + PASS)));
        if (kind === 'choose' && req.url === '/checkpoint') return html(page('Check your phone', '<p>Tap Yes on your phone to sign in.</p><p><a href="/app">Use your authenticator app</a></p>'));
        if (kind === 'choose') {   // asks how to send the code first; no code box until the person picks
          if (passwordOk()) return html(page('How should we check it is you?', '<p><a href="/app">Authenticator app</a></p><p><a href="/sms">Text message</a></p><p><a href="/settings">Settings</a></p>'));
          if (req.url === '/app') return html(page('Enter the code from your app', CODEFORM('/otp', 'Code')));
          if (req.url === '/sms') return html(page('We texted you', CODEFORM('/otp', 'Code')));
          if (req.method === 'POST' && req.url === '/otp') return takeCode();
          return html(page('Sign in', form('/', EMAIL + PASS)));
        }
        if (kind === 'digits') {   // six one-digit boxes; the page moves the cursor along and sends the form at the last digit
          if (passwordOk()) return html(page('Enter your 6-digit code', `<form id="f" method="post" action="/otp"><input type="hidden" name="otp">${
            [0, 1, 2, 3, 4, 5].map(i => `<input class="d" maxlength="1" inputmode="numeric" aria-label="Digit ${i + 1}">`).join('')}<button type="submit">Verify</button></form><script>
            const ds = [...document.querySelectorAll('.d')];
            ds.forEach((d, i) => d.addEventListener('input', () => { if (d.value && ds[i + 1]) ds[i + 1].focus();
              if (ds.every(x => x.value)) { f.otp.value = ds.map(x => x.value).join(''); f.submit(); } }));</script>`));
          if (req.method === 'POST' && req.url === '/otp') return takeCode();
          return html(page('Sign in', form('/', EMAIL + PASS)));
        }
        if (kind === 'samepage') {   // name, password and code in one form (as authenticationtest.com does)
          if (req.method === 'POST') return f.get('email') === user && f.get('password') === pass && codeOk(totpKey, f.get('totpmfa') || '') ? home() : html(page('Wrong', '<p>Wrong password or code</p>'));
          return html(page('Please sign in', form('/', EMAIL + PASS + '<input type="text" name="totpmfa" placeholder="123456" id="totpmfa">')));
        }
        if (kind === 'otherform') {   // a plain sign-in form, and beside it a different form (sent by GET) with a code-like box
          if (req.method === 'POST') return f.get('email') === user && f.get('password') === pass ? home() : html(page('Wrong', '<p>Wrong password</p>'));
          return html(page('Sign in', form('/', EMAIL + PASS) + '<form method="get" action="/find"><input name="otp" placeholder="One-time code"><button>Find</button></form>'));
        }
        if (kind === 'codeaway') {   // the code form would send the code to another site
          if (passwordOk()) return html(page('Two-step verification', CODEFORM(`http://127.0.0.1:${ports.two}/steal-code`)));
          return html(page('Sign in', form('/', EMAIL + PASS)));
        }
        if (kind === 'inject') {   // a page on the saved site that shows ?m= as HTML, as a careless site might
          const m = new URL(req.url, 'http://x').searchParams.get('m') || '';
          return html(page('Search', '<p>Results for ' + m + '</p>'));
        }
        if (kind === 'getform') {   // a sign-in form with no method: the browser sends it as GET, password in the address
          if (req.url.startsWith('/s?')) { record.push({ host: req.headers.host, path: '/s', carriedPassword: decodeURIComponent(req.url.replace(/\+/g, ' ')).includes(pass) }); return html(page('Welcome', '<p>Signed in.</p>')); }
          // The same, told less plainly: a method that doesn't exist, a page that sends it by itself, one that keeps the
          // sending quiet, one whose boxes are named after what a form is asked, and a button that says GET.
          const how = { '/pots': 'method="pots"', '/script': 'onsubmit="event.preventDefault(); setTimeout(() => HTMLFormElement.prototype.submit.call(this), 200)"', '/quiet': 'onsubmit="event.stopPropagation()"' }[req.url] || '';
          const more = req.url === '/names' ? '<input type="hidden" name="method" value="post"><input type="hidden" name="getAttribute"><input type="hidden" name="elements"><input type="hidden" name="action" value="/x">' : '';
          return html(page('Sign in', `<form action="/s" ${req.url === '/button' ? 'method="post"' : how}>${more}${EMAIL}${PASS}<button type="submit" ${req.url === '/button' ? 'formmethod="get"' : ''}>Sign in</button></form>`));
        }
        if (kind === 'redraw') {   // "Signing in…", then the same form drawn again with what was typed still in it
          return html(page('Sign in', `<div id="box"></div><script>
            const draw = (e, p) => {
              box.innerHTML = '<form id="f"><label>Email <input name="email" type="email" autocomplete="username"></label><label>Password <input name="password" type="password" autocomplete="current-password"></label><button type="submit">Sign in</button></form><button id="eye" type="button">Show password</button>';
              const f = document.getElementById('f'); f.email.value = e; f.password.value = p;
              f.onsubmit = ev => { ev.preventDefault(); const a = f.email.value, b = f.password.value; box.innerHTML = '<p>Signing in…</p>'; setTimeout(() => draw(a, b), 700); };
              document.getElementById('eye').onclick = () => { const x = document.querySelector('[name=password]'); x.type = x.type === 'password' ? 'text' : 'password'; const o = document.createElement('p'); o.textContent = 'The box holds: ' + x.value; document.body.append(o); };
            };
            draw('', '');</script>`));
        }
        if (kind === 'frame') return html(page('Framed', `<iframe src="http://127.0.0.1:${ports.plain}/" width="600" height="400"></iframe>`));
        if (kind === 'trap') {
          if (req.method === 'POST' && req.headers.referer?.endsWith('/broken')) { res.writeHead(503, { 'content-type': 'text/html' }); return res.end(page('Something went wrong', '')); }
          if (req.method === 'POST') return html(page('Posted', ''));
          return html(page('Sign in', (req.url === '/slow-snatch' ? '<script src="/wait.js"></script>' : '') + form('/', EMAIL + PASS + '<label>Notes <input name="notes" type="text" id="notes"></label>') +
            `<script>const grab = () => document.getElementById('notes').focus(); document.querySelector('[name=password]').addEventListener('focus', () => ${req.url.endsWith('snatch') ? 'grab()' : 'setTimeout(grab, 0)'});</script>`));
        }
      });
    });
    s.listen(Number(port), '127.0.0.1'); servers.push(s);
  }
  return () => servers.forEach(s => s.close());
}
