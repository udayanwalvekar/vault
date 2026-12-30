// `vault update` and `vault repair`, for a person at a terminal: a live screen of what the updater is doing.
//
// The work is done as root by setup/vault-root.sh and setup/apply.sh, through sudo. Asked with the word --screen, they
// say where they are in lines like "@vault step download Downloading Vault 1.2.3" on their output. This file reads
// those and draws: the parts as a list, the running one with a spinner and its seconds, done ones with a tick and
// their time, a note under the running one when there is something to say, and at the end one line on how it went,
// with what is new. With nobody watching, with NO_COLOR, or into a pipe: the same words as plain lines, no codes.
//
// Rules it keeps:
//   - Nothing is drawn until the first line comes from the root side: sudo asks for the password on the terminal
//     itself (or shows a Touch ID window), and the two must not fight for the screen.
//   - Only the root side's standard output can carry "@vault" lines. Its error output is collected and shown under
//     the part that failed, never read as marks: the gateway's own log ends up there, and a web page can put words in it.
//   - Everything that came from the root side or from a file loses its control characters before it is printed.
//   - A line it does not know is shown as a note; a mark it does not know is ignored. So a newer updater under this
//     screen, or this one under an older, still reads fine.
//   - Reading never stops, whatever happens to the drawing, and the cursor is always given back.
//   - While the root side is swapping the old version for the new one it cannot be interrupted (it says
//     "@vault hold on"). A Ctrl-C then does not end this screen either: it says why nothing stops, and goes on.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { bar, colour, paint, watching, TEAL, SKY, AMBER, DIM, BOLD } from './ui.mjs';

const teal = colour(TEAL), sky = colour(SKY), amber = colour(AMBER);
const SPIN = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const LONGEST = 2000;   // a line from the root side is cut here
const VERSION = /^\d+\.\d+\.\d+$/;
export const HELD = 'finishing this part first, so Vault is not left half changed';   // said when Ctrl-C comes during the swap

// ---- text from outside ----

// Colour and cursor codes go whole; then every other control character, and the marks that reorder or hide text.
const CODES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[@-Z\\-_]/g;
export const clean = t => String(t ?? '').replace(CODES, '').replace(/\t/g, ' ')
  .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, '');

// How many columns a piece of text takes (Chinese, Japanese, Korean and emoji take two; joiners take none).
const two = c => c >= 0x1100 && (c <= 0x115f || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff)
  || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1faff) || (c >= 0x20000 && c <= 0x3fffd));
const none = c => (c >= 0x300 && c <= 0x36f) || (c >= 0xfe00 && c <= 0xfe0f) || c === 0x200d;
export const width = t => { let n = 0; for (const ch of t) { const c = ch.codePointAt(0); n += none(c) ? 0 : two(c) ? 2 : 1; } return n; };
// Cut to n columns, with … where something was left out.
export function fit(t, n) {
  if (n <= 0) return '';
  if (width(t) <= n) return t;
  let out = '', w = 0;
  for (const ch of t) { const c = width(ch); if (w + c > n - 1) break; out += ch; w += c; }
  return out + '…';
}
// Break at spaces so no line is wider than n columns. A word wider than that is cut.
export function wrap(t, n) {
  const lines = []; let cur = '';
  for (const word of t.split(/ +/).filter(Boolean)) {
    const w = width(word) > n ? fit(word, n) : word;
    if (cur && width(cur) + 1 + width(w) > n) { lines.push(cur); cur = w; } else cur = cur ? cur + ' ' + w : w;
  }
  if (cur) lines.push(cur);
  return lines;
}

// Splits what arrives into lines, however it is cut into pieces. A line with no end in sight is cut at LONGEST and
// the rest of it dropped, so nothing can fill memory.
export function lines(onLine) {
  const dec = new StringDecoder('utf8'); let buf = '', dropping = false;
  const take = () => {
    for (let i; (i = buf.search(/[\r\n]/)) >= 0;) {
      const l = buf.slice(0, i); buf = buf.slice(i + 1);
      if (dropping) { dropping = false; continue; }
      if (l) onLine(l.slice(0, LONGEST));
    }
    if (buf.length > LONGEST) { if (!dropping) onLine(buf.slice(0, LONGEST)); buf = ''; dropping = true; }
  };
  return {
    push(chunk) { buf += typeof chunk === 'string' ? chunk : dec.write(chunk); take(); },
    end() { buf += dec.end(); take(); if (buf && !dropping) onLine(buf.slice(0, LONGEST)); buf = ''; },
  };
}

// One line of the root side's output: a mark, or null for a line that is just words.
export function parse(line) {
  const m = /^@vault ([a-z]+)(?: (.*))?$/.exec(line);
  if (!m) return null;
  const kind = m[1], rest = clean(m[2] || '').trim();
  if (kind === 'step') { const s = /^([a-z0-9_-]{1,24}) +(.+)$/.exec(rest); return s ? { kind, id: s[1], words: s[2].slice(0, 200) } : { kind: 'unknown' }; }
  if (kind === 'ok' || kind === 'bad' || kind === 'note') return { kind, words: rest.slice(0, 400) };
  if (kind === 'bytes') { const b = /^(\d{1,15}) (\d{1,15})$/.exec(rest); return b ? { kind, got: Number(b[1]), total: Number(b[2]) } : { kind: 'unknown' }; }
  if (kind === 'hold') return rest === 'on' || rest === 'off' ? { kind, on: rest === 'on' } : { kind: 'unknown' };
  if (kind === 'more') return /^\d{1,2}$/.test(rest) ? { kind, n: Number(rest) } : { kind: 'unknown' };
  if (kind === 'end') {
    const [how, ...pairs] = rest.split(/ +/); if (!/^[a-z-]{1,24}$/.test(how || '')) return { kind: 'unknown' };
    const facts = {}; for (const p of pairs) { const i = p.indexOf('='); if (i > 0) facts[p.slice(0, i)] = p.slice(i + 1, i + 61); }
    return { kind, how, facts };
  }
  return { kind: 'unknown' };
}

// ---- what is known so far ----

// The parts and how it ended, built up from the lines as they come. `on` hears each change (for the plain printer).
export class Story {
  constructor({ now = Date.now, on = () => {} } = {}) {
    this.now = now; this.on = on;
    this.steps = [];        // { id, words, state: 'run' | 'ok' | 'bad', found, note, bytes, t0, t1 }
    this.more = null;       // how many parts are still to come, once the root side has said
    this.how = null;        // how it ended, in the root side's word: updated, newest, kept, offline ...
    this.facts = {};
    this.errors = [];       // the root side's error output, cleaned
    this.loose = [];        // notes that came while no part was running (apply.sh's closing "Note: ..." lines)
    this.held = false;      // the root side is in the part that cannot be interrupted
    this.settled = false;   // ... and has come out of it: a whole Vault is in place and has answered
    this.wait = '';         // what to say under the running part after a Ctrl-C that was held off
    this.began = null;      // when the first line came
    this.code = null;       // the exit code, once it has ended
  }
  get running() { const s = this.steps[this.steps.length - 1]; return s && s.state === 'run' ? s : null; }
  _first() { if (this.began === null) this.began = this.now(); }
  _close(state, found) {
    const s = this.running; if (!s) return null;
    s.state = state; s.t1 = this.now(); s.found = found || ''; s.note = ''; s.bytes = null;
    return s;
  }
  out(line) {
    this._first();
    const m = parse(line);
    if (!m) {   // just words: a note for the part that is running. After the ending is known they add nothing.
      const words = clean(line).trim(); if (!words || this.how) return;
      this._note(words); return;
    }
    if (m.kind === 'step') {
      const was = this._close('ok'); if (was) this.on({ type: 'ok', step: was });
      if (this.more !== null && this.more > 0) this.more--;
      const s = { id: m.id, words: m.words, state: 'run', found: '', note: '', bytes: null, t0: this.now(), t1: null };
      this.steps.push(s); this.on({ type: 'step', step: s });
    } else if (m.kind === 'ok' || m.kind === 'bad') {
      const s = this._close(m.kind, m.words); if (s) this.on({ type: m.kind, step: s });
    } else if (m.kind === 'note') {
      if (m.words) this._note(m.words);
    } else if (m.kind === 'bytes') {
      const s = this.running; if (s) { s.bytes = { got: m.got, total: m.total }; this.on({ type: 'bytes', step: s }); }
    } else if (m.kind === 'more') this.more = m.n;
    else if (m.kind === 'hold') { this.held = m.on; if (!m.on) { this.settled = true; this.wait = ''; } }
    else if (m.kind === 'end') { this.how = m.how; Object.assign(this.facts, m.facts); }
  }
  _note(words) {
    const s = this.running;
    if (s) { s.note = words; s.bytes = null; } else if (this.loose.length < 8) this.loose.push(words);
    this.on({ type: 'note', words });
  }
  err(line) {
    this._first();
    const words = clean(line).trim(); if (!words) return;
    if (this.errors.length < 200) this.errors.push(words);
    this.on({ type: 'err', words });
  }
  // The root side has ended. A part still running finished with it: done if all went well, failed if not.
  close(code) {
    this.code = code; this.held = false; this.wait = '';
    const s = this._close(code === 0 ? 'ok' : 'bad'); if (s) this.on({ type: s.state, step: s });
    if (code !== 0 && this.steps.length && !this.steps.some(x => x.state === 'bad')) this.steps[this.steps.length - 1].state = 'bad';
  }
  get seconds() { return this.began === null ? 0 : (this.now() - this.began) / 1000; }
  get total() { return this.more === null ? null : this.steps.length + this.more; }
}

const took = s => { s = Math.max(0, Math.floor(s)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`; };
const size = n => n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
const logins = n => /^\d+$/.test(n || '') ? `${n} saved login${n === '1' ? '' : 's'}` : '';
const ver = v => VERSION.test(v || '') ? v : '';

// When a part takes long and the root side has said nothing about it: what a person should know while waiting.
const SLOW = {
  ask: 'GitHub is slow to answer from here. This can take a few minutes.',
  download: 'GitHub is slow to answer from here. This can take a few minutes.',
  answer: 'Starting can take up to three minutes on a busy Mac.',
  back: 'Starting can take up to three minutes on a busy Mac.',
};
const hint = (s, now) => (!s.note && !s.bytes && SLOW[s.id] && now - s.t0 > 10000 ? SLOW[s.id] : '');

const UNCOUNTED = 'The saved logins could not be counted before this (Vault took the call and did not answer), so the check that none went missing was off this time. Run vault list to see what is there.';
// How it ended, in plain words: { good, main, details, more }. `details` are short facts for the same line, `more`
// are full sentences for the lines under it.
export function ending(story, { cmd, version, stopped = '' }) {
  const f = story.facts, secs = took(story.seconds), here = ver(version);
  const bad = (main, ...more) => ({ good: false, main, details: [], more });
  const good = (main, ...details) => ({ good: true, main, details: details.filter(Boolean), more: [] });
  const ran = cmd === 'repair' ? 'vault repair' : 'vault update';
  // Stopped by hand. Up to the point where the old version is stopped, nothing on this Mac has changed. After the
  // part that swaps the versions, a whole Vault is in place and has answered. In between it cannot be stopped at all,
  // unless the root side is an older one that does not hold: then say what to do if it went wrong.
  const early = story.steps.every(s => ['ask', 'download', 'release', 'parts', 'program'].includes(s.id));
  if (stopped) return bad(`Stopped before it finished (${stopped})`, early ? 'Nothing changed.' : story.settled ? 'Vault itself is whole: the part that changes it had finished, and it answers.' : 'If Vault does not answer now, run: vault repair');
  const failed = story.code !== 0;
  switch (story.how) {
    // uncounted: the old version took the call and never said how many logins it held, so nothing was compared afterwards.
    case 'updated': if (!failed) return { ...good(`Updated Vault ${[ver(f.from) || here, ver(f.to)].filter(Boolean).join(' → ')}`, logins(f.logins), secs), more: f.uncounted ? [UNCOUNTED] : [] }; break;
    case 'repaired': if (!failed) return { ...good(`Vault ${ver(f.version) || here} is back in place`, logins(f.logins), secs), more: f.uncounted ? [UNCOUNTED] : [] }; break;
    case 'browser': if (!failed) return good(`Vault ${ver(f.version) || here} is the newest; its browser now has your newer Google Chrome`, logins(f.logins), secs); break;
    case 'newest': if (!failed) return good(`Vault ${ver(f.version) || here} is the newest`, 'nothing to do'); break;
    case 'busy': return bad('Another update or repair is running', 'Nothing was changed by this one. Try again in a few minutes.');
    case 'offline': return bad('GitHub could not be reached', `Nothing changed. Check this Mac's internet, then run ${ran} again.`);
    case 'unsigned': return bad("The release is not signed by Vault's maker, so it was not installed", 'Nothing changed. Vault only installs a release signed with both of its maker\'s keys.');
    case 'mismatch': return bad('The download does not match its signed manifest, so it was not installed', `Nothing changed. Run ${ran} again in a while.`);
    case 'chrome': return bad('Google Chrome on this Mac is too old for this Vault', `Nothing changed. Update Chrome (Chrome menu > About Google Chrome), then run ${ran} again.`);
    case 'kept': return bad(`The update${ver(f.to) ? ' to ' + ver(f.to) : ''} failed, so Vault put ${here ? 'version ' + here : 'the old version'} back`,
      // The count is what the old version answers with now. Fewer than before the update: said, never passed over.
      logins(f.before) && logins(f.logins) && Number(f.logins) < Number(f.before) ? `It is running again, but it answers with ${logins(f.logins)}: there were ${f.before} before the update. Run vault list to see what is there. The lines above say what went wrong.`
        : `It is running again${logins(f.logins) ? ', with your ' + logins(f.logins) : ''}. The lines above say what went wrong.`);
    case 'broken': return bad(`The update${ver(f.to) ? ' to ' + ver(f.to) : ''} failed, and the old version did not start again`, 'Run: vault repair');
  }
  if (!failed) return good(story.steps.length ? 'Done' : `${ran} finished`, story.steps.length ? secs : '');
  if (!story.steps.length) return bad(`${ran} did not start`, 'Nothing changed.');
  return bad(cmd === 'repair' ? 'The repair did not finish' : 'Vault was not updated', 'The lines above say why.');
}

// What is new in the version just installed: the notes in its signed manifest, which the update left readable in
// the program's folder. Cleaned, and never more than a screenful.
export function whatsNew(app, to, cols = 80) {
  try {
    const m = JSON.parse(readFileSync(join(app, 'release/manifest.json'), 'utf8'));
    if (m.version !== to || typeof m.notes !== 'string') return [];
    const n = Math.max(20, Math.min(cols - 5, 76)), out = [];
    for (const para of m.notes.slice(0, 4000).split('\n')) {
      const text = clean(para).trim();
      if (!text) { if (out.length && out[out.length - 1] !== '') out.push(''); continue; }
      out.push(...wrap(text, n));
    }
    while (out.length && out[out.length - 1] === '') out.pop();
    return out.length > 14 ? [...out.slice(0, 13), '… the rest: github.com/udayanwalvekar/vault/releases'] : out;
  } catch { return []; }
}

// ---- drawing ----

// The house's gradient bar, with the part still to come drawn lighter, so it also reads without colour.
function meter(done, w) { const b = bar(done, w), rest = b[b.length - 1]; rest[0] = '░'.repeat([...rest[0]].length); return b; }

// One part as one line: its mark, its words, what was found (cut if the window is narrow), and its time at the right.
function row(s, { W, now, tick }) {
  const mark = s.state === 'run' ? [SPIN[tick % SPIN.length], sky] : s.state === 'ok' ? ['✓', teal] : ['!', amber];
  const time = took(((s.t1 ?? now) - s.t0) / 1000);
  const words = fit(s.words, Math.max(4, W - 4 - 2 - width(time)));
  const room = W - 4 - width(words) - 2 - width(time);
  const found = s.state === 'ok' && s.found && room >= 8 ? '  · ' + fit(s.found, room - 4) : '';   // why a part failed goes under it, whole
  const gap = ' '.repeat(Math.max(2, W - 4 - width(words) - width(found) - width(time)));
  return [['  ', ''], mark, [' ' + words, s.state === 'bad' ? amber : ''], [found, DIM], [gap + time, DIM]];
}

// The lines under a part: for the running one a note or how much has come down; for a failed one, why.
function under(s, story, { W, now, whole }) {
  const out = [];
  if (s.state === 'run') {
    if (s.bytes && !story.wait) {
      const { got, total } = s.bytes, known = total > 0 && got <= total, bw = Math.max(8, Math.min(24, W - 40));
      const words = known ? `${size(got)} of ${size(total)}` : `${size(got)} so far`;
      const lead = s.note && width(s.note) + 2 + (known ? bw + 2 : 0) + width(words) <= W - 4 ? s.note + '  ' : '';   // what is being fetched, if there is room
      out.push([['    ' + lead, DIM], ...(known ? [...meter(got / total, bw), ['  ', '']] : []), [fit(words, W - 6 - (known ? bw : 0)), DIM]]);
    } else {
      const note = story.wait || s.note || (story.errors.length && !story.steps.some(x => x.state === 'bad') ? story.errors[story.errors.length - 1] : '') || hint(s, now);
      if (note) out.push([['    ' + fit(note, W - 4), story.wait ? '' : DIM]]);
    }
  } else if (s.state === 'bad') {
    const first = story.steps.find(x => x.state === 'bad') === s;
    const why = [...(s.found ? [s.found] : []), ...(first ? story.errors.slice(-6) : [])].map(l => l.replace(/^vault: /i, ''));
    for (const l of why) for (const part of whole ? wrap(l, W - 4) : [fit(l, W - 4)]) out.push([['    ' + part, '']]);
  }
  return out;
}

// The whole picture as lines of [text, style] pieces. `whole` is the last one, printed once and left there: long
// reasons are broken over lines, and the progress bar is gone.
export function frame(story, { cols = 80, now = Date.now(), tick = 0, whole = false } = {}) {
  const W = Math.max(24, Math.min(cols - 1, 78)), out = [];
  for (const s of story.steps) { out.push(row(s, { W, now, tick })); out.push(...under(s, story, { W, now, whole })); }
  for (const l of story.loose) for (const part of whole ? wrap(l, W - 4) : [fit(l, W - 4)]) out.push([['    ' + part, '']]);
  const total = story.total;
  if (!whole && total > 1) {
    const done = story.steps.filter(s => s.state !== 'run').length, bw = Math.max(8, Math.min(40, W - 16));
    out.push([], [['  ', ''], ...meter(done / total, bw), [`  ${Math.min(story.steps.length, total)} of ${total}`, DIM]]);
  }
  return out;
}

// The last lines: how it went, and after an update, what is new.
export function closing(end, { cols = 80, notes = [], to = '' } = {}) {
  const W = Math.max(24, Math.min(cols - 1, 78)), out = [], mark = [end.good ? '  ✓ ' : '  ! ', end.good ? teal : amber];
  const facts = end.details.map(d => '  · ' + d).join('');
  if (width(end.main + facts) <= W - 4) out.push([mark, [end.main, BOLD], [facts, DIM]]);
  else wrap(end.main + facts.replace(/  · /g, ' · '), W - 4).forEach((l, i) => out.push([i ? ['    ', ''] : mark, [l, BOLD]]));
  for (const m of end.more) for (const l of wrap(m, W - 4)) out.push([['    ' + l, '']]);
  if (notes.length) { out.push([], [[`  What's new in ${to}`, BOLD]]); for (const l of notes) out.push([['  ' + l, l.startsWith('… ') ? DIM : '']]); }
  return out;
}

// A part of the screen that is drawn again and again in the same place.
class Live {
  constructor(out) { this.out = out; this.n = 0; this.hid = false; }
  draw(rows) {
    // A short window shows the newest lines. Two rows are left free: one for the cursor, and one so the list never
    // starts in the top corner, where clearing it would push a copy into some terminals' history.
    const cols = this.out.columns || 80, room = Math.max(3, (this.out.rows || 24) - 2);
    const shown = rows.length > room ? rows.slice(rows.length - room) : rows;
    let s = this.hid ? '' : '\x1b[?25l'; this.hid = true;
    s += (this.n ? `\x1b[${this.n}A` : '') + '\r\x1b[J' + shown.map(l => paint(l, cols) + '\r\n').join('');
    this.out.write(s); this.n = shown.length;
  }
  wipe() { if (this.n) this.out.write(`\x1b[${this.n}A\r\x1b[J`); this.n = 0; }
  cursor() { if (this.hid) { this.hid = false; try { this.out.write('\x1b[?25h'); } catch {} } }
}

// ---- the command ----

const SIGNALS = { SIGINT: [130, 'Ctrl-C'], SIGTERM: [143, 'it was told to stop'], SIGHUP: [129, 'the window closed'] };

// Runs the root side and shows it. Resolves to the exit code for `vault`.
//   app: the installed program's folder. cmd: update | repair. version: the one installed now.
//   sudo: what runs the root side (tests put a stand-in here).
export function run({ app, cmd, version, sudo = '/usr/bin/sudo' }) {
  const out = process.stdout, errOut = process.stderr;
  const live = watching() && !process.env.NO_COLOR && process.env.TERM !== 'dumb';
  const cols = () => out.columns || 80;   // a terminal with no size set counts as 80
  const put = text => { try { out.write(text + '\n'); } catch {} };
  const say = rows => { for (const l of rows) put(live ? paint(l, cols()) : l.map(p => p[0]).join('').trimEnd()); };
  out.on('error', () => {}); errOut.on('error', () => {});   // a closed pipe on our side must not stop the reading

  let screen = live ? new Live(out) : null, tick = 0, timer = null, lastNote = '', lastBytes = 0;
  const secs = s => { const t = (s.t1 - s.t0) / 1000; return t >= 1 ? ` (${took(t)})` : ''; };
  // A plain line: whole into a pipe or a file, broken at spaces on a terminal (NO_COLOR), so it never runs past the window.
  const tell = (indent, text) => { for (const l of out.isTTY ? wrap(text, Math.max(20, cols() - 1 - indent.length)) : [text]) put(indent + l); };
  const story = new Story({
    on: e => {   // with no screen: one plain line as each thing happens
      if (screen) return;
      if (e.type === 'step') { tell('', e.step.words); lastNote = ''; lastBytes = Date.now(); }
      else if (e.type === 'ok') tell('    ', `${e.step.found || 'done'}${secs(e.step)}`);
      else if (e.type === 'bad') tell('    ', `failed${secs(e.step)}${e.step.found ? ': ' + e.step.found : ''}`);
      else if (e.type === 'note') { if (e.words !== lastNote) tell('    ', e.words); lastNote = e.words; }
      else if (e.type === 'bytes') { if (Date.now() - lastBytes >= 5000) { lastBytes = Date.now(); put(`    ${size(e.step.bytes.got)}${e.step.bytes.total > 0 ? ' of ' + size(e.step.bytes.total) : ''} so far`); } }
      else if (e.type === 'err') tell('    ', e.words);
    },
  });
  const redraw = () => {
    if (!screen || story.began === null) return;
    try { screen.draw(frame(story, { cols: cols(), now: Date.now(), tick })); }
    catch { try { screen.cursor(); } catch {} screen = null; }   // the drawing broke: go on in plain lines
  };

  if (live) say([[['  ✦ ', teal], ['Vault', teal + ';1'], [version ? `  v${version}` : '', DIM], [`  ·  ${cmd}`, DIM]], []]);
  else put(`Vault${version ? ' ' + version : ''}: ${cmd}`);

  return new Promise(resolve => {
    let child, ended = false, stopped = '', code = null;
    const giveBack = () => { if (screen) screen.cursor(); };
    const finish = () => {
      if (ended) return; ended = true;
      clearInterval(timer);
      for (const sig of Object.keys(SIGNALS)) process.off(sig, onSignal[sig]);
      process.off('exit', giveBack); out.off('resize', redraw);
      const status = stopped ? SIGNALS[stopped][0] : code ?? 1;
      try {
        story.close(status);
        const end = ending(story, { cmd, version, stopped: stopped && SIGNALS[stopped][1] });
        const to = end.good && story.how === 'updated' ? ver(story.facts.to) : '';
        const notes = to ? whatsNew(app, to, cols()) : [];
        if (screen) {
          // The one-line endings (the newest already, another one running) need no list above them.
          const list = ['newest', 'busy'].includes(story.how) && !stopped && story.steps.length <= 1 ? [] : frame(story, { cols: cols(), whole: true });
          screen.wipe(); say([...list, ...(list.length ? [[]] : []), ...closing(end, { cols: cols(), notes, to })]);
        } else say(closing(end, { cols: out.isTTY ? cols() : 1000, notes, to }));
        // Said here, so the next command need not say "Vault updated to ..." again.
        if (to) { try { mkdirSync(join(homedir(), '.config/vault'), { recursive: true }); writeFileSync(join(homedir(), '.config/vault/seen-version'), to + '\n'); } catch {} }
      } catch {}
      giveBack();
      resolve(status);
    };
    // Ctrl-C reaches the root side too (the terminal sends it to both), so it ends by itself: wait a moment for that.
    // Anything else that ends us: the cursor goes back, and the root side carries on with nobody reading.
    // While the root side holds (it is swapping the versions and cannot be interrupted), neither does this: it says so
    // once, under the running part, and carries on to the real ending.
    const onSignal = {}; for (const sig of Object.keys(SIGNALS)) onSignal[sig] = () => {
      if (stopped) return;
      // (On a terminal the plain line starts with a return, so it lands over the ^C the terminal shows.)
      if (story.held && code === null) { if (!story.wait) { story.wait = HELD; if (screen) redraw(); else tell(out.isTTY ? '\r    ' : '    ', HELD); } return; }
      stopped = sig; if (sig === 'SIGINT' && child && code === null) setTimeout(finish, 1500); else finish();
    };
    for (const sig of Object.keys(SIGNALS)) process.on(sig, onSignal[sig]);
    process.on('exit', giveBack);

    const gone = e => { if (ended) return; ended = true; clearInterval(timer); giveBack(); errOut.write(`vault: could not run sudo (${e.code || e.message}). Nothing changed.\n`); resolve(1); };
    // Some failures to start come as an error at once (not allowed to run it), the rest as an event.
    try { child = spawn(sudo, [join(app, 'bin/vault-root'), cmd, '--screen'], { stdio: ['inherit', 'pipe', 'pipe'] }); } catch (e) { return gone(e); }
    child.on('error', gone);

    const first = () => { if (screen && !timer) { timer = setInterval(() => { tick++; redraw(); }, 100); out.on('resize', redraw); } };
    const o = lines(l => { try { story.out(l); first(); redraw(); } catch {} });
    const e = lines(l => { try { story.err(l); first(); redraw(); } catch {} });
    child.stdout.on('data', d => o.push(d)); child.stdout.on('end', () => o.end()); child.stdout.on('error', () => {});
    child.stderr.on('data', d => e.push(d)); child.stderr.on('end', () => e.end()); child.stderr.on('error', () => {});
    // Its exit says how it went. What is still on its way through the pipes gets a moment to arrive.
    child.on('exit', (c, sig) => { code = c ?? (sig ? 1 : 0); setTimeout(finish, 400); });
    child.on('close', () => { if (code !== null) finish(); });
  });
}
