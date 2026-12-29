// vault attach: one of the owner's documents goes into a website's upload box, and the agent never gets it.
// Run end to end against fake websites on this Mac, with a gateway of its own. Exits non-zero if any check fails.
//   TEST_DIR=<empty scratch folder> node test/attach.mjs
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = process.env.TEST_DIR; if (!DIR) { console.error('set TEST_DIR'); process.exit(2); }
const SOCK = join(homedir(), `.avta-${process.pid}.sock`);
const KEEP_MS = 9000;
const results = [], replies = [];
const check = (name, pass, detail = '') => { results.push({ name, pass }); console.log((pass ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sha = b => createHash('sha256').update(b).digest('hex');
const freePort = () => new Promise(done => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => done(p)); }); });

// Three "sites": one the owner allows, one they never allow, and the allowed one's own pages that pull the other in.
const uploads = [];   // every file a site received: { site, path, name, bytes }
const pressed = [];   // each time a page said its upload button was pressed
const page = (title, body) => `<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`;
function site(label, other) {
  return http.createServer((req, res) => {
    const chunks = []; req.on('data', d => chunks.push(d)); req.on('end', () => {
      const body = Buffer.concat(chunks), html = h => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(h); };
      // A sign-in the site takes seven seconds to answer.
      if (req.method === 'POST' && req.url === '/pressed') { pressed.push(label); return html(''); }   // a page saying its button was pressed
      if (req.method === 'POST' && req.url === '/slow-login') return setTimeout(() => html(page('Welcome', '<p>Signed in.</p>')), 7000);
      if (req.method === 'POST') {
        // Each part of the form: its file name and its bytes.
        const boundary = Buffer.from('--' + ((req.headers['content-type'] || '').split('boundary=')[1] || 'none'));
        let at = body.indexOf(boundary);
        while (at >= 0) {
          const next = body.indexOf(boundary, at + boundary.length); if (next < 0) break;
          const part = body.subarray(at + boundary.length + 2, next - 2), split = part.indexOf('\r\n\r\n');
          const head = part.subarray(0, split).toString('latin1'), name = /filename="([^"]*)"/.exec(head)?.[1];
          if (name) uploads.push({ site: label, path: req.url, name, bytes: Buffer.from(part.subarray(split + 4)) });
          at = next;
        }
        return html(page('Received', `<p>Thank you. We got ${uploads.filter(u => u.site === label).slice(-1)[0]?.name || 'nothing'}.</p>`));
      }
      const form = (attrs = '') => `<form method="post" enctype="multipart/form-data" action="/upload"><label>Your document <input type="file" name="doc" ${attrs}></label><button type="submit">Send</button></form>`;
      if (req.url === '/form') return html(page('Upload', form()));
      if (req.url === '/many') return html(page('Upload', form('multiple')));
      // The way most sites do it: the real box is hidden, a button opens the file picker, and a script sends the file.
      if (req.url === '/button') return html(page('Upload', `<input type="file" id="f" style="display:none"><button type="button" id="b">Upload document</button><a href="/form">Plain link</a><p id="o">Nothing yet.</p>
        <script>b.onclick = () => f.click(); f.onchange = async () => { const d = new FormData(); d.append('doc', f.files[0]); await fetch('/upload-js', { method: 'POST', body: d }); o.textContent = 'Sent.'; };</script>`));
      // A button whose file picker opens most of a second after the press; and a page with a sign-in form and an upload box.
      if (req.url === '/button-slow') return html(page('Upload', '<input type="file" id="f" style="display:none"><button type="button" id="b">Upload document</button><script>b.onclick = () => { fetch("/pressed", { method: "POST" }); setTimeout(() => f.click(), 500); };</script>'));
      if (req.url === '/slow-signin') return html(page('Sign in', '<form method="post" action="/slow-login"><label>Email <input name="email" type="email" autocomplete="username"></label><label>Password <input name="password" type="password" autocomplete="current-password"></label><button type="submit">Sign in</button></form>' + form()));
      // The allowed site's page, with the other site's upload form inside it.
      if (req.url === '/framed') return html(page('Upload', `<p>Upload below.</p><iframe src="http://127.0.0.1:${other()}/form" width="600" height="200"></iframe>`));
      if (req.url === '/opens') return html(page('Upload', '<a href="/form" target="_blank">Open the upload form</a>'));
      // A button that, pressed, takes the tab to the other site.
      html(page('Hello', '<p>Nothing here.</p>'));
    });
  });
}
const listen = s => new Promise(done => s.listen(0, '127.0.0.1', () => done(s.address().port)));
let portB = 0;
const siteA = site('allowed', () => portB), siteB = site('other', () => 0);
const portA = await listen(siteA); portB = await listen(siteB);
const A = `http://127.0.0.1:${portA}`, B = `http://127.0.0.1:${portB}`;

mkdirSync(DIR, { recursive: true, mode: 0o700 });
const env = { ...process.env, VAULT_DIR: DIR, VAULT_SOCK: SOCK, VAULT_ALLOW_HTTP_LOCAL: '1', VAULT_CALLER: 'test', VAULT_CODES_PORT: String(await freePort()), VAULT_ATTACH_KEEP_MS: String(KEEP_MS), VAULT_ATTACH_PICKER_MS: '1200' };
const gw = spawn('node', [join(ROOT, 'gateway/server.mjs')], { env });
let gwOut = ''; gw.stdout.on('data', d => gwOut += d); gw.stderr.on('data', d => gwOut += d);
for (let i = 0; i < 80 && !gwOut.includes('gateway ready'); i++) await sleep(250);
const done = async code => { gw.kill('SIGTERM'); await sleep(1500); siteA.close(); siteB.close(); rmSync(DIR, { recursive: true, force: true }); rmSync(DIR.replace(/\/?$/, '') + '-files', { recursive: true, force: true }); process.exit(code); };
if (!gwOut.includes('gateway ready')) { console.error('gateway did not start:\n' + gwOut); await done(1); }

function call(cmd, args = {}) {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(SOCK, () => c.write(JSON.stringify({ cmd, caller: 'test', ...args }) + '\n'));
    let out = ''; c.on('data', d => out += d); c.on('end', () => { replies.push(out); try { resolve(JSON.parse(out)); } catch (e) { reject(e); } }); c.on('error', reject);
  });
}
const admin = (args, input) => { try { return execFileSync('node', [join(ROOT, 'cli/vault-admin.mjs'), ...args], { env, input: input ?? '', maxBuffer: 64 << 20, stdio: ['pipe', 'pipe', 'pipe'] }).toString(); } catch (e) { return 'ERR ' + String(e.stderr || e.message); } };
const refOf = (view, re) => { const m = re.exec(view.page || ''); return m ? Number(m[1]) : null; };
const plainFiles = () => { const out = []; const walk = d => { for (const f of readdirSync(d)) { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : out.push(p); } }; try { walk(join(DIR, 'attach')); } catch {} return out; };

try {
  // The owner's documents: a tax card with two files, and a company paper under the same name.
  const FILES = DIR.replace(/\/?$/, '') + '-files'; mkdirSync(FILES, { recursive: true, mode: 0o700 });
  const MARK = 'doc-marker-' + randomBytes(9).toString('hex');
  const pdf = Buffer.concat([Buffer.from(`%PDF-1.4\n% ${MARK} front\n`), randomBytes(40000), Buffer.from('\n%%EOF\n')]);
  const png = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.from(MARK + ' back'), randomBytes(30000)]);
  const paper = Buffer.concat([Buffer.from(`%PDF-1.4\n% ${MARK} company\n`), randomBytes(5000)]);
  writeFileSync(join(FILES, 'ABCDE1234F front.pdf'), pdf); writeFileSync(join(FILES, 'back scan.png'), png); writeFileSync(join(FILES, 'gst.pdf'), paper);
  const read = (...f) => execFileSync('node', [join(ROOT, 'cli/docs-files.mjs'), 'read', ...f.map(x => join(FILES, x))], { env, maxBuffer: 64 << 20 });
  const addDoc = (name, whose, ...f) => admin(['docs', 'add', name, whose, '2030-03-11'], Buffer.concat([Buffer.from('\n'), read(...f)]));
  addDoc('PAN card', 'me', 'ABCDE1234F front.pdf', 'back scan.png'); addDoc('GST certificate', 'Acme', 'gst.pdf');

  // 1. Nothing is allowed until the owner says so.
  let t = (await call('open', { url: A + '/form' })).tab, view = await call('see', { tab: t });
  const box = refOf(view, /\[(\d+)\] [^\n]*\(upload box/);
  let r = await call('attach', { tab: t, ref: box, doc: 'PAN card', page: 1 });
  check('before the owner allows it, nothing is attached, and the agent is told the owner\'s command', r.result === 'not_allowed' && r.reply.includes(`vault docs allow ${A} "PAN card"`) && r.start === `vault docs allow ${A} "PAN card" --owner-asked` && /Nothing was uploaded/.test(r.reply) && plainFiles().length === 0 && box !== null, JSON.stringify(r).slice(0, 200));

  // 2. An agent can't allow it for itself: the agents' socket has no such command.
  await call('docs', { action: 'allow', site: A, names: 'PAN card' });
  const sneak = await call('attach', { tab: t, ref: box, doc: 'PAN card', page: 1 });
  check('an agent cannot allow a site for itself', sneak.result === 'not_allowed' && !(await call('docs')).documents.some(d => d.use_on));

  // 3. The owner allows the tax card on site A only.
  const allowed = admin(['docs', 'allow', A, 'me', 'PAN card']);
  const wrongName = admin(['docs', 'allow', A, '-', 'GST certificate', 'No such paper']), notSite = admin(['docs', 'allow', 'javascript:alert(1)', '-', 'PAN card']);
  const listed = (await call('docs')).documents;
  check('the owner allows a document on one site; a wrong name or address allows nothing', /Agents can now upload "PAN card" on /.test(allowed) && /no document called "No such paper"/.test(wrongName) && /give the site as https/.test(notSite)
    && JSON.stringify(listed.find(d => d.name === 'PAN card').use_on) === JSON.stringify([A]) && !listed.find(d => d.name === 'GST certificate').use_on, allowed.slice(0, 80));

  // 4. One page into a one-file box, then the form is sent: the site gets the very bytes, under a plain name.
  r = await call('attach', { tab: t, ref: box, doc: 'PAN card' });
  const tooMany = r.result === 'too_many' && r.pages === 2 && (await call('attach', { tab: t, ref: box, doc: 'PAN card', page: 9 })).result === 'no_page';
  r = await call('attach', { tab: t, ref: box, doc: 'pan CARD', page: 1 });
  const held = plainFiles(), modes = held.length ? (statSync(join(DIR, 'attach')).mode & 0o777).toString(8) + '/' + (statSync(dirname(held[0])).mode & 0o777).toString(8) + '/' + (statSync(held[0]).mode & 0o777).toString(8) : 'none';
  view = await call('see', { tab: t });
  await call('click', { tab: t, ref: refOf(view, /\[(\d+)\] button "Send"/) }); await sleep(800);
  let got = uploads.filter(u => u.site === 'allowed' && u.path === '/upload');
  check('one page goes into the box and the site receives it byte for byte, under a plain name', tooMany && r.result === 'attached' && got.length === 1 && sha(got[0].bytes) === sha(pdf) && got[0].name === 'pan-card.pdf' && !/ABCDE1234F/.test(got[0].name), `${r.result} ${got[0]?.name} ${got.length}`);
  check('the plain file waits where only the vault account can open it', held.length === 1 && modes === '700/700/600', modes);

  // 5. Both pages into a box that takes several.
  await call('goto', { tab: t, url: A + '/many' }); view = await call('see', { tab: t });
  r = await call('attach', { tab: t, ref: refOf(view, /\[(\d+)\] [^\n]*\(upload box/), doc: 'PAN card' });
  view = await call('see', { tab: t }); await call('click', { tab: t, ref: refOf(view, /\[(\d+)\] button "Send"/) }); await sleep(800);
  got = uploads.filter(u => u.site === 'allowed' && u.path === '/upload').slice(1);
  check('a box that takes several files gets every page, in order', r.result === 'attached' && r.files === 2 && got.length === 2 && sha(got[0].bytes) === sha(pdf) && sha(got[1].bytes) === sha(png) && got[1].name === 'pan-card-2.png', got.map(g => g.name).join(','));

  // 6. The usual kind of site: a hidden box behind a button, sent by script.
  await call('goto', { tab: t, url: A + '/button' }); view = await call('see', { tab: t });
  const hinted = /upload box that is not drawn/.test(view.page);
  r = await call('attach', { tab: t, ref: refOf(view, /\[(\d+)\] button "Upload document"/), doc: 'PAN card', page: 2 }); await sleep(1000);
  got = uploads.filter(u => u.path === '/upload-js');
  const link = await call('attach', { tab: t, ref: refOf(await call('see', { tab: t }), /\[(\d+)\] link "Plain link"/), doc: 'PAN card', page: 1 });
  check('a button that opens the file picker works too; a link that opens none attaches nothing', hinted && r.result === 'attached' && got.length === 1 && sha(got[0].bytes) === sha(png) && link.result === 'not_upload', `${r.result} ${got.length} ${link.result}`);

  // 7. Another site never gets it: not directly, not in a frame inside the allowed site.
  const tb = (await call('open', { url: B + '/form' })).tab; view = await call('see', { tab: tb });
  const direct = await call('attach', { tab: tb, ref: refOf(view, /\[(\d+)\] [^\n]*\(upload box/), doc: 'PAN card', page: 1 });
  await call('goto', { tab: t, url: A + '/framed' }); await sleep(600);
  const tries = []; for (let ref = 1; ref <= 120; ref++) tries.push(await call('attach', { tab: t, ref, doc: 'PAN card', page: 1 }));
  check('another site gets nothing: not directly, and not from a frame inside the allowed site', direct.result === 'not_allowed' && tries.some(x => /frame inside the page/.test(x.why || '')) && !tries.some(x => x.result === 'attached')
    && uploads.every(u => u.site === 'allowed'), `direct ${direct.result}, frame refused ${tries.filter(x => /frame inside/.test(x.why || '')).length}`);
  await call('close', { tab: tb });

  // 8. A window another page opened is refused, and so are unknown or doubtful names.
  await call('goto', { tab: t, url: A + '/opens' }); view = await call('see', { tab: t });
  const w = (await call('click', { tab: t, ref: refOf(view, /\[(\d+)\] link "Open the upload form"/) })).opened_tabs?.[0]; await sleep(500);
  const wv = w ? await call('see', { tab: w }) : {}, inWindow = w ? await call('attach', { tab: w, ref: refOf(wv, /\[(\d+)\] [^\n]*\(upload box/), doc: 'PAN card', page: 1 }) : {};
  addDoc('PAN card', 'Acme', 'gst.pdf');
  const unknown = await call('attach', { tab: t, ref: 1, doc: 'Passport' }), which = await call('attach', { tab: t, ref: 1, doc: 'PAN card' }), other = await call('attach', { tab: t, ref: 1, doc: 'PAN card', for: 'Acme' });
  check('a window another page opened, an unknown name and a name two documents share are all refused', inWindow.result === 'own_tab_first' && unknown.result === 'no_document' && which.result === 'which_document' && other.result === 'not_allowed', `${inWindow.result} ${unknown.result} ${which.result} ${other.result}`);
  if (w) await call('close', { tab: w });
  // The line the owner is given to paste: it says whose document when two share the name, and whatever a name holds
  // (an agent can file a document under any name) reaches the owner's shell as that one name and nothing else.
  const ODD = `Bob's "ID" $(touch ran) \`id\`; x`;
  addDoc(ODD, 'me', 'gst.pdf'); const offName = addDoc('Off', 'me', 'gst.pdf');
  const tb2 = (await call('open', { url: B + '/form' })).tab;
  const mine = await call('attach', { tab: tb2, ref: 1, doc: 'PAN card', for: 'me' }), oddOne = await call('attach', { tab: tb2, ref: 1, doc: ODD });
  const quoted = / docs allow \S+ (.*)  Then tell me/.exec(oddOne.reply || '')?.[1] || '""';
  const asShell = execFileSync('sh', ['-c', `printf '%s' ${quoted}`], { cwd: FILES }).toString();
  check('the owner\'s command names whose document it is, and an odd name cannot run anything in their shell', mine.reply.includes(`"PAN card" --for me`) && /^ERR/.test(offName) && !(await call('docs')).documents.some(d => d.name === 'Off') && other.reply.includes(`"PAN card" --for "Acme"`) && asShell === ODD && !existsSync(join(FILES, 'ran')), quoted);
  await call('close', { tab: tb2 });

  // 9. The plain files go when the tab closes, and by themselves after their time.
  await call('goto', { tab: t, url: A + '/form' }); view = await call('see', { tab: t });
  await call('attach', { tab: t, ref: refOf(view, /\[(\d+)\] [^\n]*\(upload box/), doc: 'PAN card', for: 'me', page: 1 });
  const whileOpen = plainFiles().length; await call('close', { tab: t }); await sleep(300); const afterClose = plainFiles().length;
  t = (await call('open', { url: A + '/form' })).tab; view = await call('see', { tab: t });
  await call('attach', { tab: t, ref: refOf(view, /\[(\d+)\] [^\n]*\(upload box/), doc: 'PAN card', for: 'me', page: 1 });
  const fresh = plainFiles().length; await sleep(KEEP_MS + 1500); const afterTime = plainFiles().length;
  const sentBefore = uploads.length;
  view = await call('see', { tab: t }); await call('click', { tab: t, ref: refOf(view, /\[(\d+)\] button "Send"/) }); await sleep(800);
  const late = uploads.slice(sentBefore);
  check('the plain files are deleted when the tab closes, and after their time; a form sent after that carries no document', whileOpen >= 1 && afterClose === 0 && fresh === 1 && afterTime === 0 && !late.some(u => u.bytes.includes(MARK)), `${whileOpen}/${afterClose}/${fresh}/${afterTime}, sent late: ${late.length}`);

  // 9b. A sign-in holds its tab: nothing else happens on it, and nobody looks at it, while the password is typed. A
  // document that was waiting its turn for that tab (one goes in at a time) does not take the tab when its turn comes,
  // and does not end the hold. The first attach here is a slow one (a link that opens no file picker), so the second waits.
  admin(['add', A, 'owner@example.com'], 'Pw-' + randomBytes(9).toString('hex'));
  const st = (await call('open', { url: A + '/slow-signin' })).tab, stBox = refOf(await call('see', { tab: st }), /\[(\d+)\] [^\n]*\(upload box/);
  const slowTab = (await call('open', { url: A + '/button' })).tab, noPicker = refOf(await call('see', { tab: slowTab }), /\[(\d+)\] link "Plain link"/);
  const sentAt = uploads.length, ahead = call('attach', { tab: slowTab, ref: noPicker, doc: 'PAN card', for: 'me', page: 1 }); await sleep(150);
  const waiting = call('attach', { tab: st, ref: stBox, doc: 'PAN card', for: 'me', page: 1 }); await sleep(150);
  const signing = call('login', { tab: st });
  const aheadR = await ahead, waited = await waiting, during = await call('see', { tab: st }), heldFiles = plainFiles().length;
  const signed = await signing, afterSignIn = await call('see', { tab: st });
  check('a document waiting its turn for a tab where a sign-in has begun: it is turned away as busy, the tab stays closed to looks until the sign-in is over, and no plain copy is made',
    aheadR.result === 'not_upload' && /^busy: the vault is signing in on this tab/.test(waited.error || '') && /^busy: the vault is signing in on this tab/.test(during.error || '') && heldFiles === 0 && typeof signed.result === 'string' && typeof afterSignIn.page === 'string' && uploads.length === sentAt,
    `first: ${aheadR.result}; the one that waited: ${waited.error || waited.result}; a look meanwhile: ${during.error || 'answered'}; plain files: ${heldFiles}; sign-in: ${signed.result}`);
  await call('close', { tab: st }); await call('close', { tab: slowTab });

  // 9c. A lock that lands while a document is on its way in: the document is let finish, and then its plain copy goes
  // with the lock. This page's file picker opens half a second after the press, and the page says when it was pressed:
  // the lock is sent at that moment, when the document has been opened and its plain copy is not yet written.
  const lt = (await call('open', { url: A + '/button-slow' })).tab, slowButton = refOf(await call('see', { tab: lt }), /\[(\d+)\] button "Upload document"/);
  const pressedBefore = pressed.length, onItsWay = call('attach', { tab: lt, ref: slowButton, doc: 'PAN card', for: 'me', page: 1 });
  for (let i = 0; i < 300 && pressed.length === pressedBefore; i++) await sleep(10);
  const sawPress = pressed.length > pressedBefore, lockedMid = await call('lock'), arrived = await onItsWay, leftBehind = plainFiles();
  admin(['unlock']); await call('close', { tab: lt });
  check('a lock that lands while a document is on its way into a box: the document still goes in, and once both are done no plain copy of it is on the disk', sawPress && lockedMid.locked === true && arrived.result === 'attached' && leftBehind.length === 0, `the press was seen: ${sawPress}; the attach: ${arrived.result || arrived.error}; plain files left: ${leftBehind.length}`);

  // 10. A replaced document keeps its sites; off stops it; a locked vault attaches nothing.
  addDoc('PAN card', 'me', 'gst.pdf');
  const kept = (await call('docs')).documents.find(d => d.name === 'PAN card' && d.whose === 'owner').use_on;
  await call('goto', { tab: t, url: A + '/form' }); view = await call('see', { tab: t });
  const ref = refOf(view, /\[(\d+)\] [^\n]*\(upload box/);
  await call('lock'); const locked = await call('attach', { tab: t, ref, doc: 'PAN card', for: 'me' }); admin(['unlock']);
  const stopped = admin(['docs', 'allow', A, '-', 'off']), after = await call('attach', { tab: t, ref, doc: 'PAN card', for: 'me' });
  check('a replaced document keeps its sites; off stops it; a locked vault attaches nothing', JSON.stringify(kept) === JSON.stringify([A]) && locked.result === 'locked' && /No document goes to/.test(stopped) && after.result === 'not_allowed' && plainFiles().length === 0, `${locked.result} ${after.result} ${stopped.slice(0, 40)}`);

  // 11. The agent never got a byte of a document: not in any reply, the log, or what the gateway printed.
  const log = readFileSync(join(DIR, 'log.jsonl'), 'utf8');
  const B64 = [pdf, png, paper].flatMap(b => [0, 1, 2].map(skip => b.subarray(skip, skip + 60).toString('base64').slice(4, 44)));   // the file's first bytes as an answer would carry them, at any of the three offsets
  const leaks = [...replies, log, gwOut].filter(x => x.includes(MARK) || x.includes('ABCDE1234F') || B64.some(s => x.includes(s)));
  const logged = log.split('\n').filter(l => l.includes('"cmd":"attach"')).map(l => JSON.parse(l));
  check('no reply, log line or gateway output ever carries a byte of a document or its old file name', leaks.length === 0 && logged.some(l => l.result === 'attached' && l.doc === 'PAN card' && l.origin === A), `leaks ${leaks.length}, attach lines ${logged.length}`);
  // 12. A document whose second file cannot be written (a full disk): the first one is not left lying there.
  const { Attach } = await import('../gateway/attach.mjs');
  const HALF = DIR.replace(/\/?$/, '') + '-files/half', a = new Attach({ dir: HALF });
  const fakeTab = { id: 1, mainFrameId: async () => 'F', url: async () => 'https://a.example/form',
    send: async m => m === 'DOM.getDocument' ? { root: { nodeName: '#document', documentURL: 'https://a.example/form', backendNodeId: 1, children: [{ nodeName: 'INPUT', backendNodeId: 5, attributes: ['type', 'file', 'multiple', ''] }] } } : {} };
  const half = await a.put(fakeTab, 5, { name: 'PAN card', origin: 'https://a.example', files: [{ type: 'application/pdf', data: Buffer.from('one'), page: 1 }, { type: 'image/png', data: 7, page: 2 }] }).catch(e => ({ result: 'threw ' + e.message }));
  check('a document that could only be half written leaves no plain file behind', half.result === 'failed' && !JSON.stringify(half).includes(HALF) && readdirSync(join(HALF, 'attach')).length === 0, JSON.stringify(half));
  // 13. A page that goes to another site while the document is on its way: before the file is made, and just after.
  const one = { name: 'PAN card', origin: 'https://a.example', files: [{ type: 'application/pdf', data: Buffer.from('one'), page: 1 }] };
  const gone = await a.put({ ...fakeTab, url: async () => 'https://b.example/form' }, 5, one);
  let asks = 0; const swapped = await a.put({ ...fakeTab, url: async () => asks++ ? 'https://b.example/form' : 'https://a.example/form' }, 5, one);
  check('a page that has gone to another site gets nothing, and a file already made for it is deleted', gone.result === 'moved' && swapped.result === 'failed' && readdirSync(join(HALF, 'attach')).length === 0, `${gone.result} ${swapped.result}`);
} catch (e) { check('the checks ran to the end', false, e.stack || String(e)); }

const failed = results.filter(x => !x.pass).length;
console.log(`${results.length - failed} of ${results.length} passed`);
if (failed) console.log(gwOut.split('\n').slice(-15).join('\n'));
await done(failed ? 1 : 0);
