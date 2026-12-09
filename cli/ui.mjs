// Terminal looks, the same as lfg and ccd: teal for done and chosen, sky for commands, amber for something to fix,
// one question at a time as a ❯ list. Colour only on a terminal, never with NO_COLOR. Keys come from /dev/tty, never
// stdin (under `curl … | bash` stdin is the installer itself).
import fs from 'node:fs';
import tty from 'node:tty';

export const TEAL = [45, 212, 191], SKY = [56, 189, 248], AMBER = [251, 191, 36];
const STOPS = [[45, 212, 191], [56, 189, 248], [167, 139, 250], [244, 114, 182], [251, 113, 133]];
const TRACK = [43, 45, 58];
const TRUECOLOR = ['truecolor', '24bit'].includes(process.env.COLORTERM);
export const DIM = '2', BOLD = '1';

export function colour(c, back = false) {
  const kind = back ? 48 : 38;
  if (TRUECOLOR) return `${kind};2;${c[0]};${c[1]};${c[2]}`;
  if (Math.max(...c) - Math.min(...c) < 24) return `${kind};5;${232 + Math.min(23, Math.max(0, Math.round((c[0] + c[1] + c[2]) / 3 / 10 - 0.8)))}`;
  return `${kind};5;${16 + 36 * Math.round(c[0] / 51) + 6 * Math.round(c[1] / 51) + Math.round(c[2] / 51)}`;
}
const heat = t => {
  const x = Math.min(Math.max(t, 0), 1) * (STOPS.length - 1); const i = Math.min(Math.floor(x), STOPS.length - 2);
  return STOPS[i].map((a, k) => Math.round(a + (STOPS[i + 1][k] - a) * (x - i)));
};

// A gradient bar, the picture at the top of the welcome (the same bar as ccdm's and lfg's).
export function bar(done, width) {
  const full = Math.floor(Math.min(Math.max(done, 0), 1) * width); const out = [];
  for (let i = 0; i < full; i++) {
    const c = colour(heat(Math.floor(i / width * 24) / 23));
    if (out.length && out[out.length - 1][1] === c) out[out.length - 1][0] += '█'; else out.push(['█', c]);
  }
  out.push(['█'.repeat(width - full), colour(TRACK)]);
  return out;
}

// Pieces are [text, style]. Cut at the window edge so nothing wraps.
export function paint(pieces, cols) {
  let left = cols - 1, out = '';
  for (const [t, style] of pieces) {
    const text = [...t].slice(0, Math.max(left, 0)).join(''); left -= [...text].length;
    if (text) out += style && !process.env.NO_COLOR ? `\x1b[${style}m${text}\x1b[0m` : text;
  }
  return out;
}

// One line to stdout: painted on a terminal, plain and whole anywhere else (an agent, a pipe, a log).
export function line(pieces) {
  if (process.stdout.isTTY) console.log(paint(pieces, process.stdout.columns || 80));
  else console.log(pieces.map(p => p[0]).join(''));
}

// Someone is watching only when stdout is a terminal AND /dev/tty opens (another installer may run us with our
// output going to its log).
export function watching() {
  if (!process.stdout.isTTY) return false;
  try { fs.closeSync(fs.openSync('/dev/tty', 'r+')); return true; } catch { return false; }
}

const IDLE = 60000;   // a question with no key for a minute counts as skipped (an agent driving a terminal)

export class Ask {
  constructor() { this.fd = fs.openSync('/dev/tty', 'r+'); this.in = new tty.ReadStream(this.fd); this.out = new tty.WriteStream(this.fd); }
  cols() { return this.out.columns || 80; }   // a terminal with no size set counts as 80
  put(s) { this.out.write(s); }
  say(lines) { this.put(lines.map(l => paint(l, this.cols()) + '\r\n').join('')); }
  close() { try { this.in.setRawMode(false); } catch {} this.in.destroy(); this.out.destroy(); }

  // options: [[label, dim note]]. Resolves to the index chosen, or null (Esc, Ctrl-C, or nobody there).
  choose(question, options, at = 0) {
    const teal = colour(TEAL);
    let n = 0;
    const draw = () => {
      const lines = [[['  ' + question, BOLD]], []];
      options.forEach(([label, sub], i) => {
        const on = i === at;
        lines.push([[on ? '  ❯ ' : '    ', teal + ';1'], [`${i + 1}. `, on ? teal : DIM], [label, on ? teal : ''], [sub ? '  · ' + sub : '', DIM]]);
      });
      lines.push([], [['  Enter to confirm · Esc to skip', DIM]]);
      this.put((n ? `\x1b[${n}A` : '') + '\r\x1b[J' + lines.map(l => paint(l, this.cols()) + '\r\n').join(''));
      n = lines.length;
    };
    return new Promise(resolve => {
      let timer;
      const finish = got => {
        clearTimeout(timer); this.in.off('data', onKey);
        this.put((n ? `\x1b[${n}A` : '') + '\r\x1b[J\x1b[?25h');
        try { this.in.setRawMode(false); } catch {}
        this.in.pause();
        this.say([[[got !== null ? '  ✓ ' : '  · ', got !== null ? teal : DIM], [question, DIM], [got !== null ? '  ' + options[got][0] : '  skipped', '']]]);
        resolve(got);
      };
      const idle = () => { clearTimeout(timer); timer = setTimeout(() => finish(null), IDLE); };
      const onKey = buf => {
        idle();
        const k = buf.toString('latin1');
        if (k === '\r' || k === '\n') return finish(at);
        if (k === '\x03' || k === '\x04' || k === '\x1b' || k === 'q') return finish(null);
        if (k === '\x1b[A' || k === '\x1bOA' || k === 'k') at = (at + options.length - 1) % options.length;
        else if (k === '\x1b[B' || k === '\x1bOB' || k === 'j') at = (at + 1) % options.length;
        else if (/^[1-9]$/.test(k) && Number(k) <= options.length) { at = Number(k) - 1; return finish(at); }
        else return;
        draw();
      };
      this.in.setRawMode(true); this.in.resume();
      this.put('\x1b[?25l'); draw();
      // Keys typed before the question showed are dropped.
      setTimeout(() => { this.in.on('data', onKey); idle(); }, 50);
    });
  }
}
