// For the install test: pairs with the installed test vault over Tailscale as a stand-in "other Mac", asks it for one
// code, and checks the code against the key the test saved there. Prints JSON: { paired, keys, match } or { error }.
//   node test/e2e-codes.mjs <tailscale address> <pairing code> <site> <username> <key>
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Codes } from '../gateway/codes.mjs';
import { totp, parseKey } from '../gateway/totp.mjs';

const [host, pairing, site, user, key] = process.argv.slice(2);
const dir = mkdtempSync(join(tmpdir(), 'vault-e2e-codes-'));
const sealed = new Map();   // the stand-in keeps its pairing secret in memory only
const store = { localKeys: () => [], localHas: () => false, seal: async (n, u, v) => { sealed.set(n + ' ' + u, v); },
  unseal: async (n, u) => sealed.get(n + ' ' + u), unsealDel: async (n, u) => { sealed.delete(n + ' ' + u); } };
const c = new Codes({ dir, store });
let out;
try {
  const p = await c.pairWith(host, pairing, 'E2E stand-in');
  const before = totp(parseKey(key)).code, got = await c.code(site, user), after = totp(parseKey(key)).code;
  out = { paired: p.paired, keys: p.keys, match: got.code === before || got.code === after };
} catch (e) { out = { error: e.message }; }
c.close(); rmSync(dir, { recursive: true, force: true });
console.log(JSON.stringify(out));
