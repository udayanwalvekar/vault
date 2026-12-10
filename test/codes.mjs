// Checks for codes between two Macs (gateway/codes.mjs): pairing without sending the pairing code, which requests the
// Mac that keeps the keys answers, sealed answers, its limits. The full path, two vaults signing in with a code from
// the other, is in test/run.mjs.
//   TEST_DIR=<empty scratch folder> node test/codes.mjs
import { mkdirSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { isTailnet, newPairing, newSide, pairKeys, request, open, checkAsk, Codes, LIMITS } from '../gateway/codes.mjs';

const DIR = process.env.TEST_DIR; if (!DIR) { console.error('set TEST_DIR'); process.exit(2); }
mkdirSync(DIR, { recursive: true, mode: 0o700 });
const R = []; const ok = (n, c, d = '') => { R.push(c); console.log((c ? 'PASS ' : 'FAIL ') + n + (d ? '  ' + d : '')); };

ok('Tailscale addresses only (100.64.0.0/10)', ['100.64.0.1', '100.77.129.73', '100.127.255.255'].every(isTailnet) && !['100.63.255.255', '100.128.0.1', '10.0.0.1', '127.0.0.1', '', 'x100.64.0.1'].some(isTailnet));
const p = newPairing();
ok('a pairing code is 12 unmistakable characters', /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(p) && newPairing() !== p, p.replace(/[A-Z0-9]/g, 'X'));

// Pairing math: both sides get the same secret from the code; a wrong code, or someone in the middle with keys of
// their own, gets different proofs and a different secret.
const A = newSide(), B = newSide(), M = newSide();
const ka = pairKeys(A, B.pub, p, A.pub, B.pub), kb = pairKeys(B, A.pub, p.toLowerCase().replace(/-/g, ' '), A.pub, B.pub);
const wrong = pairKeys(A, B.pub, newPairing(), A.pub, B.pub), mid = pairKeys(M, B.pub, p, M.pub, B.pub);
ok('pairing: the same secret on both sides, never the code on the wire; a wrong code or a middleman gets nothing that fits',
  ka.secret === kb.secret && ka.keyMacProof === kb.keyMacProof && wrong.keyMacProof !== kb.keyMacProof && mid.secret !== ka.secret && !JSON.stringify([A.pub, B.pub, ka.keyMacProof, ka.agentMacProof]).includes(p.replace(/-/g, '')));

// One paired Mac at 100.70.0.2 with a known secret.
const SECRET = ka.secret;
const macs = [{ id: 'mac1', name: 'Agent Mac', ip: '100.70.0.2' }];
const ask = (body, over = {}) => ({ ...request(SECRET, 'mac1', { kind: 'code', origin: 'https://site.example', username: 'me@example.com', ...body }), ...over });
const seen = new Map(); const opts = { macs, ip: '100.70.0.2', seen, secretOf: async () => SECRET };
const good = ask({});
const first = await checkAsk(good, opts), again = await checkAsk(good, opts);
ok('a sealed, fresh request from the paired Mac is taken; the same request again is not', first.body?.origin === 'https://site.example' && /seen before/.test(again.error || ''), again.error);
const tampered = ask({}); tampered.box = tampered.box.slice(0, -2) + (tampered.box.endsWith('AA') ? 'BB' : 'AA');
const results = {
  'another address': await checkAsk(ask({}), { ...opts, ip: '100.70.0.3' }),
  'an old request': await checkAsk(request(SECRET, 'mac1', { kind: 'code' }, Date.now() - 60e3), opts),
  'another secret': await checkAsk(request(randomBytes(32).toString('base64url'), 'mac1', { kind: 'code' }), opts),
  'a changed request': await checkAsk(tampered, opts),
  'a request moved to another time': await checkAsk({ ...ask({}), ts: Date.now() - 1000 }, opts),
  'an unknown Mac': await checkAsk({ ...ask({}), id: 'mac9' }, opts),
  'not a code or list request': await checkAsk(ask({ kind: 'secret' }), opts),
};
const taken = Object.entries(results).filter(([, r]) => !r.error).map(([k]) => k);
ok('refused: another address, an old request, another secret, a changed request, a moved time, an unknown Mac, another kind', taken.length === 0, taken.length ? 'taken: ' + taken.join(', ') : '');

// The key Mac's answers, with a stand-in vault: sealed, limits per site and per Mac, locked, no shared key.
const store = { locked: false, keys: new Set(['https://a.example me', 'https://b.example me']),
  sharedHas(o, u) { return this.keys.has(o + ' ' + u); }, sharedKeys() { return [...this.keys].map(k => k.split(' ')); },
  async localCode() { return { code: '123456', left: 20 }; }, async unseal() { return SECRET; }, async seal() {}, async unsealDel() {} };
const logged = [];
const c = new Codes({ dir: DIR, store, log: r => logged.push(r) });
c.state.serve = { host: '100.70.0.1', name: 'Key Mac' }; c.state.macs = macs;
const askAs = async (origin, ip = '100.70.0.2') => { const q = ask({ origin, username: 'me' }); return { q, a: await c.answer(q, ip) }; };
const opened = ({ q, a }) => open(SECRET, 'answers', ['answer', q.nonce], a);
const one = await askAs('https://a.example');
ok('an answer is sealed for that one request: only the paired Mac can read it', opened(one)?.code === '123456' && !JSON.stringify(one.a).includes('123456') && open(SECRET, 'answers', ['answer', 'another'], one.a) === null);
const site = []; for (let i = 0; i < LIMITS.perSitePerHour; i++) site.push(opened(await askAs('https://a.example')));
ok(`at most ${LIMITS.perSitePerHour} codes an hour for one site`, site.slice(0, -1).every(r => r.code === '123456') && /for one site/.test(site.at(-1).error || ''), site.at(-1).error);
c.state.given = Array.from({ length: LIMITS.perMacPerHour }, (_, i) => ({ at: Date.now(), mac: 'mac1', origin: 'https://spread.example/' + i }));
const mac = opened(await askAs('https://b.example'));
ok(`at most ${LIMITS.perMacPerHour} codes an hour for one Mac`, /at most \d+ codes an hour$/.test(mac.error || ''), mac.error);
c.state.given = [];
store.locked = true; const locked = opened(await askAs('https://a.example')); store.locked = false;
const noKey = opened(await askAs('https://c.example'));
const stranger = await askAs('https://a.example', '100.70.0.9');
ok('no code while locked or for a key not shared; errors travel sealed; a stranger hears only "refused"', /locked/.test(locked.error || '') && /no shared authenticator key/.test(noKey.error || '')
  && JSON.stringify(stranger.a) === '{"refused":true}', `${locked.error} | ${noKey.error} | ${JSON.stringify(stranger.a)}`);
ok('every code given and refused is logged, never the code', logged.some(l => l.result === 'given') && logged.some(l => /refused/.test(l.result)) && !JSON.stringify(logged).includes('123456'), `${logged.length} lines`);

// Pairing on the key Mac: five tries close it; the right code pairs; no pairing open takes nothing.
const serveErr = await c.serve('127.0.0.1', 'Key Mac').catch(e => e.message);
ok('serving needs a Tailscale address', /Tailscale address/.test(serveErr), serveErr);
const code = newPairing();
c.pending = { code, until: Date.now() + 60e3, tries: 0 };
const tryPair = async (guess, ip = '100.70.0.5') => {
  const me = newSide(); const s = c.pairStart({ v: 2, kind: 'pair', a: me.pub, name: 'New Mac' }, ip);
  if (!s.pair) return s.answer;
  const k = pairKeys(me, s.answer.b, guess, me.pub, s.answer.b);
  if (k.keyMacProof !== s.answer.proof) return { refused: true, local: 'key Mac proof did not fit', fin: await c.pairFinish(s.pair, { proof: k.agentMacProof }, ip) };
  return { ...(await c.pairFinish(s.pair, { proof: k.agentMacProof }, ip)), secret: k.secret };
};
const good2 = await tryPair(code);
ok('the right pairing code pairs, and both vaults hold the same secret', typeof good2.id === 'string' && good2.secret && c.state.macs.some(m => m.id === good2.id && m.name === 'New Mac'), JSON.stringify({ ...good2, secret: good2.secret ? 'yes' : 'no' }));
c.pending = { code, until: Date.now() + 60e3, tries: 0 };
const tries = []; for (let i = 0; i < 6; i++) tries.push(await tryPair(newPairing()));
ok('a wrong code is caught before anything is sent; five tries close the pairing', tries.slice(0, 5).every(t => t.local && t.fin?.pairing === 'wrong') && tries[5].pairing === 'closed' && c.pending === null, JSON.stringify(tries[5]));
c.close(); rmSync(DIR, { recursive: true, force: true });
const failed = R.filter(x => !x).length;
console.log(`${R.length - failed} of ${R.length} codes checks passed`);
process.exit(failed ? 1 : 0);
