// When Vault updates itself, the add-on in the owner's Chrome follows by itself: nothing to click, no new code, even
// when the new version asks Chrome for more. Its own copy of Vault, browser and ports. Exits non-zero if a check fails.
//   TEST_DIR=<empty scratch folder> node test/update.mjs       CHROME=<path of a Google Chrome> uses that one, out of sight
import { spawn, execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findChrome } from '../gateway/browser.mjs';
import { ADDON_ID } from '../gateway/chrome.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = process.env.TEST_DIR; if (!DIR) { console.error('set TEST_DIR'); process.exit(2); }
const APP = join(DIR, 'app'), LINE = 14390, DEBUG = 14391, SOCK = join(homedir(), `.avtu-${process.pid}.sock`), real = process.env.CHROME;
const env = { ...process.env, VAULT_DIR: join(DIR, 'data'), VAULT_SOCK: SOCK, VAULT_CODES_PORT: '14392', VAULT_CHROME_PORT: String(LINE) };
const results = [], sleep = ms => new Promise(r => setTimeout(r, ms));
const check = (name, pass, detail = '') => { results.push(!!pass); console.log((pass ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')); };
const until = async (f, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) { const v = await Promise.resolve(f()).catch(() => null); if (v) return v; } return null; };
const call = cmd => new Promise((y, n) => { const c = net.createConnection(SOCK, () => c.write(JSON.stringify({ cmd, caller: 'test' }) + '\n')); let o = ''; c.on('data', d => o += d); c.on('end', () => { try { y(JSON.parse(o)); } catch (e) { n(e); } }); c.on('error', n); });
const up = async () => (await call('browser')).browsers[0]?.open === true;

let gw, br;
const startGateway = async () => { gw = spawn('node', [join(APP, 'gateway/server.mjs')], { env }); let o = ''; for (const s of [gw.stdout, gw.stderr]) s.on('data', d => o += d); if (!(await until(() => o.includes('gateway ready'), 60000))) throw new Error('the gateway did not start: ' + o); };
// The program folder changes the way an update does it: the new one is moved into place, the gateway starts again.
const update = async (version, more = []) => {
  const next = join(DIR, 'next'); cpSync(join(ROOT, 'addon'), next, { recursive: true });
  const m = JSON.parse(readFileSync(join(next, 'manifest.json'), 'utf8')); m.version = version; m.permissions.push(...more); writeFileSync(join(next, 'manifest.json'), JSON.stringify(m));
  if (gw) { if (gw.exitCode === null) { gw.kill('SIGTERM'); await new Promise(y => gw.on('exit', y)); } renameSync(join(APP, 'addon'), join(DIR, 'was-' + version)); }
  renameSync(next, join(APP, 'addon')); await startGateway();
};
const local = p => fetch(`http://127.0.0.1:${DEBUG}${p}`), list = async () => (await local('/json/list')).json();
const startChrome = async load => {
  const addon = join(APP, 'addon');
  br = spawn(real || findChrome(), [`--user-data-dir=${join(DIR, 'chrome')}`, `--remote-debugging-port=${DEBUG}`, '--headless', '--use-mock-keychain', '--password-store=basic', '--no-first-run', ...(real ? ['--remote-debugging-pipe', '--enable-unsafe-extension-debugging'] : [`--disable-extensions-except=${addon}`, `--load-extension=${addon}`]), 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  if (real && load) br.stdio[3].write(JSON.stringify({ id: 1, method: 'Extensions.loadUnpacked', params: { path: addon } }) + '\0');
  if (!(await until(() => local('/json/version'), 60000))) throw new Error('Chrome did not start in a minute' + (br.exitCode === null ? '' : ` (it stopped, ${br.exitCode})`));   // slow when many start at once
};
const inTab = async (t, expression) => { const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((y, n) => { ws.onopen = y; ws.onerror = n; }); try { return await new Promise(y => { ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id === 1) y(d.result?.result?.value); }; ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } })); setTimeout(y, 5000); }); } finally { ws.close(); } };
const find = async (type, end) => (await list()).find(t => t.type === type && t.url.includes(ADDON_ID) && t.url.endsWith(end));
// Developer mode, as a person switches it on or off at chrome://extensions. Chrome turns such an add-on off without it.
const developerMode = async on => { const t = await (await fetch(`http://127.0.0.1:${DEBUG}/json/new?chrome://extensions`, { method: 'PUT' })).json(); const ok = await until(async () => (await inTab(t, `chrome.developerPrivate?.updateProfileConfiguration({ inDeveloperMode: ${on} }).then(() => chrome.developerPrivate.getProfileConfiguration()).then(c => c.inDeveloperMode)`)) === on); await local('/json/close/' + t.id); if (!ok) throw new Error('could not set developer mode'); };
// What runs in Chrome now: asked of the add-on itself.
const running = async () => { const w = await find('service_worker', 'background.js'); return w && inTab(w, `chrome.permissions.getAll().then(p => chrome.runtime.getManifest().version + ' ' + p.permissions.sort().join(','))`); };
const follows = async (version, more) => { const v = await until(async () => { const r = await running(); return r?.startsWith(version + ' ') && (await up()) && r; }, 30000); return { ok: !!v && more.every(p => v.includes(p)), says: v || `still ${await running().catch(() => 'nothing')}, connected: ${await up().catch(() => false)}` }; };

try {
  mkdirSync(APP, { recursive: true }); for (const d of ['gateway', 'cli']) cpSync(join(ROOT, d), join(APP, d), { recursive: true });
  await update('0.9.1'); await startChrome(true);
  await developerMode(true); const w = await until(() => find('service_worker', 'background.js')); await until(async () => (await inTab(w, `chrome.storage?.local.set({ port: ${LINE} }).then(() => 1)`)) === 1);
  if (real) {   // to an owner whose Chrome is closed, this one is a stranger; to one whose everyday profile it has, it is theirs
    const which = home => execFileSync(join(ROOT, 'cli/chrome-setup'), ['which'], { env: { CFFIXED_USER_HOME: home } }).toString().trim(), at = join(DIR, 'home/Library/Application Support/Google');
    mkdirSync(at, { recursive: true }); const stranger = which(join(DIR, 'home')); symlinkSync(join(DIR, 'chrome'), join(at, 'Chrome'));
    check('only the Google Chrome with the owner\'s everyday profile is taken for theirs', stranger === '' && which(join(DIR, 'home')) === String(br.pid));
  }
  const admin = (...a) => execFileSync('node', [join(APP, 'cli/vault-admin.mjs'), 'browser', 'chrome', ...a], { env }).toString();
  const connect = async page => { const code = admin().match(/[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/)[0]; await until(async () => (await inTab(page, `document.readyState === 'complete' && (document.getElementById('code').value = '${code}', document.getElementById('form').requestSubmit(), 1)`)) === 1); };
  const page = await until(() => find('page', '/connect.html')); await connect(page);
  let r = await follows('0.9.1', []); check('connected once, with a code', r.ok, r.says);
  const pages = async () => (await list()).filter(t => t.type === 'page' && t.url.includes(ADDON_ID)).length;
  await fetch(`http://127.0.0.1:${DEBUG}/json/new?about:blank`, { method: 'PUT' }); await local('/json/close/' + page.id); await sleep(500);   // a Chrome with no tab left would quit

  await update('0.9.2'); r = await follows('0.9.2', []);
  check('Vault updated with Chrome open: the add-on follows by itself, still connected', r.ok && !(await pages()), r.says);
  await update('0.9.3', ['downloads', 'webRequest']); r = await follows('0.9.3', ['downloads', 'webRequest']);
  check('the same when the new version asks Chrome for more', r.ok && !(await pages()), r.says);
  if (real) {
  br.kill('SIGTERM'); await new Promise(y => br.on('exit', y)); await update('0.9.4', ['history']); await startChrome(false); r = await follows('0.9.4', ['history']);
  check('Vault updated while Chrome was closed: the add-on is the new one when Chrome opens', r.ok && !(await pages()), r.says);
  }
  if (!real) console.log('SKIP  developer mode off and on, and an add-on kept in a closed Chrome: only Google Chrome itself shows these (set CHROME)');
  else {   // the test Chrome gets the add-on another way, at every start, and keeps it without developer mode
  await developerMode(false); const off = !!(await until(async () => !(await up()), 8000)); await developerMode(true); r = await follows('0.9.4', []);
  check('developer mode off takes the add-on away; on again brings it back, still connected', off && r.ok, r.says);
  admin('off'); const cut = !!(await until(async () => !(await up()), 8000)), quiet = !(await pages()); admin();   // a code is waiting, as when the owner connects it again
  br.stdio[3].write(JSON.stringify({ id: 2, method: 'Extensions.loadUnpacked', params: { path: join(APP, 'addon') } }) + '\0');
  const again = await until(() => find('page', '/connect.html'), 10000); if (again) await connect(again); r = await follows('0.9.4', []);
  check('disconnected by the owner, then loaded again: it asks for a new code by itself, and connects', cut && quiet && !!again && r.ok, r.says);
  }
} catch (e) { check('the run itself', false, e.stack); }
finally { br?.kill('SIGKILL'); gw?.kill('SIGTERM'); await sleep(1000); rmSync(DIR, { recursive: true, force: true }); rmSync(SOCK, { force: true }); }
process.exit(results.every(Boolean) ? 0 : 1);
