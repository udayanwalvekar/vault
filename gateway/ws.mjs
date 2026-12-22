// Just enough WebSocket for the vault's two lines on this Mac (outside.mjs, chrome.mjs): whole text messages, with a
// limit on one message, and on how much and how often in ten seconds, so whatever is at the other end can't stall the gateway.
import { createHash, randomBytes } from 'node:crypto';

export const accept = key => createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');

// Feed it what arrives. hear gets each whole message; end is called once, at the first thing that breaks the rules.
export function reader({ max, flood, often = Infinity, masked, hear, end }) {
  let bufs = [], have = 0, need = 2, parts = [], size = 0, since = Date.now(), came = 0, count = 0, over = false;
  const stop = () => { over = true; bufs = parts = []; end(); };
  return d => {
    if (over) return;
    if (Date.now() - since > 10e3) { since = Date.now(); came = count = 0; }
    if ((came += d.length) > flood) return stop();
    bufs.push(d); have += d.length;
    while (!over && have >= need) {
      const b = bufs.length > 1 ? Buffer.concat(bufs) : bufs[0]; bufs = [b];
      const short = b[1] & 127, start = short === 126 ? 4 : short === 127 ? 10 : 2, kind = b[0] & 15;
      if (have < start) { need = start; return; }
      const n = short === 126 ? b.readUInt16BE(2) : short === 127 ? Number(b.readBigUInt64BE(2)) : short, at = start + (masked ? 4 : 0);
      if (!!(b[1] & 128) !== masked || b[0] & 0x70 || size + n > max || kind === 8) return stop();
      if (have < at + n) { need = at + n; return; }
      const body = masked ? Buffer.from(b.subarray(at, at + n)) : b.subarray(at, at + n);
      if (masked) for (let i = 0; i < n; i++) body[i] ^= b[start + (i & 3)];
      bufs = [b.subarray(at + n)]; have -= at + n; need = 2;
      if (++count > often || parts.length > 4096) return stop();   // endless tiny or empty pieces cost memory too
      if (kind === 9 || kind === 10) continue;
      if (kind !== (parts.length ? 0 : 1)) return stop();
      parts.push(body); size += n;
      if (b[0] & 128) { const text = Buffer.concat(parts).toString('utf8'); parts = []; size = 0; hear(text); }
    }
  };
}

// One whole text message. What goes to a server is masked, what goes to a browser is not.
export function frame(text, mask) {
  const body = Buffer.from(text), n = body.length, m = mask ? 128 : 0;
  const head = n < 126 ? Buffer.from([0x81, m | n]) : n < 65536 ? Buffer.from([0x81, m | 126, n >> 8, n & 255]) : Buffer.concat([Buffer.from([0x81, m | 127]), (b => (b.writeBigUInt64BE(BigInt(n)), b))(Buffer.alloc(8))]);
  if (!mask) return Buffer.concat([head, body]);
  const k = randomBytes(4); for (let i = 0; i < n; i++) body[i] ^= k[i & 3];
  return Buffer.concat([head, k, body]);
}
