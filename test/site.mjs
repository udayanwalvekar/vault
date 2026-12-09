// A fake website for tests, one sign-in style per port, so each is its own "site" (origin).
// It records every form post: which host it went to and whether it carried the test password.
import http from 'node:http';

const page = (title, body) => `<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`;
const form = (action, inner) => `<form method="post" action="${action}">${inner}<button type="submit">Sign in</button></form>`;
const EMAIL = '<label>Email <input name="email" type="email" autocomplete="username"></label>';
const PASS = '<label>Password <input name="password" type="password" autocomplete="current-password"></label>';

export function startSite({ user, pass, ports, record }) {
  const servers = [];
  const kinds = { [ports.plain]: 'plain', [ports.two]: 'two', [ports.spa]: 'spa', [ports.trap]: 'trap', [ports.show]: 'show', [ports.frame]: 'frame', [ports.code]: 'code' };
  for (const port of Object.keys(kinds)) {
    const kind = kinds[port];
    const s = http.createServer((req, res) => {
      let body = ''; req.on('data', d => body += d); req.on('end', () => {
        if (req.method === 'POST') {
          let decoded = ''; try { decoded = [...new URLSearchParams(body).values()].join('\n'); } catch {}
          let email = null; try { email = new URLSearchParams(body).get('email'); } catch {}
          record.push({ host: req.headers.host, path: req.url, email, carriedPassword: body.includes(pass) || decoded.includes(pass) });
        }
        const f = new URLSearchParams(body);
        const home = () => { res.writeHead(302, { location: '/home', 'set-cookie': 'sid=ok; path=/' }); res.end(); };
        const html = h => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(h); };
        if (req.url === '/home') return html(page('Welcome, ' + user, /sid=ok/.test(req.headers.cookie || '') ? '<p>Signed in.</p>' : '<p>Not signed in.</p>'));
        if (kind === 'plain') {
          if (req.method === 'POST') return f.get('email') === user && f.get('password') === pass ? home() : html(page('Sign in', '<p>Wrong password</p>' + form('/', EMAIL + PASS)));
          return html(page('Sign in', form('/', EMAIL + PASS)));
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
            eye.onclick = () => { const p = document.querySelector('[name=password]'); p.type = p.type === 'password' ? 'text' : 'password'; p.style.width = '200px'; p.style.height = '20px'; };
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
        if (kind === 'frame') return html(page('Framed', `<iframe src="http://127.0.0.1:${ports.plain}/" width="600" height="400"></iframe>`));
        if (kind === 'trap') {
          if (req.method === 'POST') return html(page('Posted', ''));
          return html(page('Sign in', form('/', EMAIL + PASS + '<label>Notes <input name="notes" type="text" id="notes"></label>') +
            `<script>document.querySelector('[name=password]').addEventListener('focus', () => setTimeout(() => document.getElementById('notes').focus(), 0));</script>`));
        }
      });
    });
    s.listen(Number(port), '127.0.0.1'); servers.push(s);
  }
  return () => servers.forEach(s => s.close());
}
