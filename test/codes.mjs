// Checks for codes between two Macs (gateway/codes.mjs): which requests the Mac that keeps the keys answers, its
// limits, and pairing. The full path, two vaults signing in with a code from the other, is in test/run.mjs.
//   TEST_DIR=<empty scratch folder> node test/codes.mjs
import { mkdirSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { isTailnet, newPairing, sign, checkAsk, Codes, LIMITS } from '../gateway/codes.mjs';

const DIR = process.env.TEST_DIR; if (!DIR) { console.error('set TEST_DIR'); process.exit(2); }
mkdirSync(DIR, { recursive: true, mode: 0o700 });
const R = []; const ok = (n, c, d = '') => { R.push(c); console.log((c ? 'PASS ' : 'FAIL ') + n + (d ? '  ' + d : '')); };
const nonce = () => randomBytes(18).toString('base64url');

ok('Tailscale addresses only (100.64.0.0/10)', ['100.64.0.1', '100.77.129.73', '100.127.255.255'].every(isTailnet) && !['100.63.255.255', '100.128.0.1', '10.0.0.1', '127.0.0.1', '', 'x100.64.0.1'].some(isTailnet));
const p = newPairing();
ok('a pairing code is 12 unmistakable characters', /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(p) && newPairing() !== p, p.replace(/[A-Z0-9]/g, 'X'));

// One paired Mac at 100.70.0.2 with a known secret.
const SECRET = randomBytes(32).toString('base64url');
const macs = [{ id: 'mac1', name: 'Agent Mac', ip: '100.70.0.2' }];
const req = (over = {}) => { const r = { v: 1, kind: 'code', id: 'mac1', origin: 'https://site.example', username: 'me@example.com', ts: Date.now(), nonce: nonce(), ...over };
  if (!('sig' in over)) r.sig = sign(SECRET, [1, r.kind, r.id, r.origin, r.username, r.ts, r.nonce]); return r; };
const seen = new Map(); const opts = { macs, ip: '100.70.0.2', seen, secretOf: async () => SECRET };
const good = req();
const first = await checkAsk(good, opts), again = await checkAsk(good, opts);
ok('a signed, fresh request from the paired Mac is taken; the same request again is not', !!first.mac && /seen before/.test(again.error || ''), again.error);
const results = {
  'another address': await checkAsk(req(), { ...opts, ip: '100.70.0.3' }),
  'an old request': await checkAsk(req({ ts: Date.now() - 60e3 }), opts),
  'a wrong signature': await checkAsk(req({ sig: sign('other secret', ['x']) }), opts),
  'a changed site': await checkAsk({ ...req(), origin: 'https://other.example' }, opts),
  'an unknown Mac': await checkAsk(req({ id: 'mac9' }), opts),
  'not a code or list request': await checkAsk(req({ kind: 'secret' }), opts),
};
const taken = Object.entries(results).filter(([, r]) => !r.error).map(([k]) => k);
ok('refused: another address, an old request, a wrong signature, a changed site, an unknown Mac, another kind', taken.length === 0, taken.length ? 'taken: ' + taken.join(', ') : Object.values(results).map(r => r.error.split(' ').slice(0, 4).join(' ')).join(' | '));

// The key Mac's answers, with a stand-in vault: limits per site and per Mac, locked, no key.
const store = { locked: false, keys: new Set(['https://a.example me', 'https://b.example me']),
  localHas(o, u) { return this.keys.has(o + ' ' + u); }, localKeys() { return [...this.keys].map(k => k.split(' ')); },
  async localCode() { return { code: '123456', left: 20 }; }, async unseal() { return SECRET; }, async seal() {}, async unsealDel() {} };
const logged = [];
const c = new Codes({ dir: DIR, store, log: r => logged.push(r) });
c.state.serve = { host: '100.70.0.1', name: 'Key Mac' }; c.state.macs = macs;
const askAs = async (origin, over = {}) => c.answer(req({ origin, username: 'me', ...over }), over.ip || '100.70.0.2');
const site = []; for (let i = 0; i < LIMITS.perSitePerHour + 1; i++) site.push(await askAs('https://a.example'));
ok(`at most ${LIMITS.perSitePerHour} codes an hour for one site`, site.slice(0, -1).every(r => r.code === '123456') && /for one site/.test(site.at(-1).error || ''), site.at(-1).error);
c.state.given = [];
const signedReq = req({ origin: 'https://a.example', username: 'me' }), answer = await c.answer(signedReq, '100.70.0.2');
ok('an answer is signed for that one request', answer.code === '123456' && answer.sig === sign(SECRET, ['code', signedReq.nonce, '123456', 20]));
c.state.given = Array.from({ length: LIMITS.perMacPerHour }, (_, i) => ({ at: Date.now(), mac: 'mac1', origin: 'https://spread.example/' + i }));
const mac = await askAs('https://b.example');
ok(`at most ${LIMITS.perMacPerHour} codes an hour for one Mac`, /at most \d+ codes an hour$/.test(mac.error || ''), mac.error);
c.state.given = [];
store.locked = true; const locked = await askAs('https://a.example'); store.locked = false;
const noKey = await askAs('https://c.example');
ok('no code while the key Mac is locked, or for a login it has no key for', /locked/.test(locked.error || '') && /no authenticator key/.test(noKey.error || ''), `${locked.error} | ${noKey.error}`);
ok('every code given and refused is logged, never the code', logged.some(l => l.result === 'given') && logged.some(l => /refused/.test(l.result)) && !JSON.stringify(logged).includes('123456'), `${logged.length} lines`);

// Pairing: five wrong tries close it; a closed or old pairing takes nothing.
const pairing = (await c.serve('127.0.0.1', 'Key Mac').catch(e => ({ error: e.message })));
ok('serving needs a Tailscale address', /Tailscale address/.test(pairing.error || ''), pairing.error);
c.state.pending = { hash: '0'.repeat(64), until: Date.now() + 60e3, tries: 0 };
const tries = []; for (let i = 0; i < 6; i++) tries.push((await c.answer({ v: 1, kind: 'pair', code: 'AAAA-BBBB-CCC' + i, name: 'x' }, '100.70.0.9')).error);
ok('five wrong pairing codes close the pairing', tries.slice(0, 5).every(e => /wrong pairing code/.test(e)) && /no pairing is open/.test(tries[5]), tries.at(-1));
c.close(); rmSync(DIR, { recursive: true, force: true });
const failed = R.filter(x => !x).length;
console.log(`${R.length - failed} of ${R.length} codes checks passed`);
process.exit(failed ? 1 : 0);
