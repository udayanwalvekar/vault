// What the vault knows about the fields of an item: four types, how a value of each is checked when it is saved, and how
// it is made ready to be typed. Nothing here knows a category by name, so a new category never needs a change of the program.
const TYPES = ['text', 'number', 'date', 'month'];
// The web's own words for what a box is for (the HTML standard's autofill field names, the autocomplete attribute): a
// fixed list, the same on every site. A field in a category's data may name the ones it fits ("autofill"); a box that
// declares another one is not typed into (gateway/fill.mjs MARKED). Nothing here knows a category by name.
export const AUTOFILL = ['name', 'honorific-prefix', 'given-name', 'additional-name', 'family-name', 'honorific-suffix', 'nickname', 'username', 'new-password', 'current-password', 'one-time-code', 'organization-title', 'organization',
  'street-address', 'address-line1', 'address-line2', 'address-line3', 'address-level4', 'address-level3', 'address-level2', 'address-level1', 'country', 'country-name', 'postal-code',
  'cc-name', 'cc-given-name', 'cc-additional-name', 'cc-family-name', 'cc-number', 'cc-exp', 'cc-exp-month', 'cc-exp-year', 'cc-csc', 'cc-type', 'transaction-currency', 'transaction-amount', 'language',
  'bday', 'bday-day', 'bday-month', 'bday-year', 'sex', 'url', 'photo', 'tel', 'tel-country-code', 'tel-national', 'tel-area-code', 'tel-local', 'tel-local-prefix', 'tel-local-suffix', 'tel-extension', 'email', 'impp'];

// "name[:type][:hidden]", as vault categories add takes it -> { name, type, hidden? }, or { error }.
// plain: the vault's rule for a name that is shown to the owner (gateway/server.mjs plainName).
export function fieldSpec(spec, plain) {
  const [name, ...marks] = String(spec).split(':').map(x => x.trim()), f = { name, type: 'text' };
  if (!name || name.length > 30 || !plain(name) || name === '-' || ['off', '__proto__'].includes(name.toLowerCase())) return { error: `"${String(spec).slice(0, 40)}" is not a field: give a plain name of up to 30 characters, then if needed :number, :date or :month, and :hidden (like "card number:number:hidden")` };
  for (const m of marks) { const w = m.toLowerCase(); if (w === 'hidden') f.hidden = true; else if (TYPES.includes(w)) f.type = w; else return { error: `"${m.slice(0, 20)}" is not a kind of field. The kinds: ${TYPES.join(', ')}; and hidden, for one that is never shown as it is typed` }; }
  // A field called "number" is a number, always: it is kept and typed as a document's number is, whatever the item.
  if (name.toLowerCase() === 'number') { if (marks.some(m => TYPES.includes(m.toLowerCase()) && m.toLowerCase() !== 'number')) return { error: 'a field called "number" is always a number: give a date or a month another name (like "expiry")' }; f.type = 'number'; }
  return f;
}
export const fieldOf = (category, name) => category.fields.find(f => f.name.toLowerCase() === String(name ?? 'number').trim().toLowerCase()) || null;

const real = (y, m, d = 1) => { const t = new Date(Date.UTC(y, m - 1, d)); return y >= 1900 && y <= 2200 && t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d; };
const two = n => String(n).padStart(2, '0');
// What is saved for a value the owner typed (or an agent passed on): { value }, or { error: what such a field takes }.
// A date and a month are kept one way (YYYY-MM-DD, YYYY-MM) however they were typed, so each form can have them its way.
// unseen: the characters that can't be seen or that break a line (UNSEEN in gateway/server.mjs).
export function toSave(type, raw, unseen) {
  const v = String(raw ?? '').trim();
  if (type === 'number') return /^[A-Za-z0-9 ./-]{1,40}$/.test(v) && /[A-Za-z0-9]/.test(v) ? { value: v } : { error: 'only letters, digits, spaces, dots, dashes or slashes (40 at most)' };
  if (type === 'date') {
    const a = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(v), b = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v), [y, m, d] = a ? [a[3], a[2], a[1]] : b ? [b[1], b[2], b[3]] : [];
    return y && real(+y, +m, +d) ? { value: `${y}-${two(m)}-${two(d)}` } : { error: 'a real date, typed as DD-MM-YYYY' };
  }
  if (type === 'month') {
    const a = /^(\d{1,2}) ?[-/.] ?(\d{2}|\d{4})$/.exec(v), b = /^(\d{4})-(\d{1,2})$/.exec(v), [y, m] = b ? [b[1], b[2]] : a ? [a[2].length === 2 ? '20' + a[2] : a[2], a[1]] : [];
    return y && real(+y, +m) ? { value: `${y}-${two(m)}` } : { error: 'a month and a year, typed as MM/YY' };
  }
  return v && v.length <= 200 && !unseen.test(v) ? { value: v } : { error: 'one line of up to 200 characters, with nothing in it that can\'t be seen' };
}
// Does it read as a payment card's number: 12 to 19 digits (spaces and dashes aside) that carry a card number's check sum.
// The digits are read out of the value first: a number saved with dots or slashes between its groups, with a letter
// after it or with words around it is a card number all the same (third security read, 30 Dec). Each run of digits
// with only spaces, dots, dashes or slashes inside it is looked at by itself; min: the fewest digits that count.
export function cardLike(v, min = 12) {
  return (String(v ?? '').match(/\d(?:[\s.\/-]*\d)*/g) || []).some(run => {
    const n = run.replace(/\D/g, ''); if (n.length < min || n.length > 19) return false;
    let sum = 0; for (let i = 0; i < n.length; i++) { let x = +n[n.length - 1 - i]; if (i % 2) { x *= 2; if (x > 9) x -= 9; } sum += x; }
    return sum % 10 === 0;
  });
}
export const HINT = { number: '', text: '', date: 'DD-MM-YYYY', month: 'MM/YY' };

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
// Between two parts: nothing, one of - / . (a space may stand on either side of it: "MM / YY"), or one space.
const PART = 'YYYY|YY|MM|M|DD|D', PATTERN = new RegExp(`^(?:${PART})(?:(?: ?[-/.] ?| )?(?:${PART}))*$`);
// What is typed for a saved value: { s, how }, or { error }. s goes into a box. how tells the page how to put it there
// and how to look afterwards (gateway/fill.mjs VALUE): kind (number: letters and digits count; text: as saved; date:
// digits count), iso (what a browser's own date or month box takes), picks (what a dropdown's choice may read) and
// loose (a part of a date: a choice made only of those words fits, like "08 - Aug"), month (the month alone, 1 to 12:
// a dropdown of all twelve is then picked by place, whatever language it is in or number it starts from) and plain (a
// document's number: plain boxes only, as it always was).
// as: for a number, only "saved" (exactly as saved, not just its letters and digits). For a date or a month, a pattern
// of DD, D, MM, M, YYYY and YY with - / . or a space between them, each of day, month and year at most once ("MMM"
// would read as the month twice and type digits nobody saved).
// hidden: the field is one never shown as it is typed. Words that are not hidden may also go into a box that suggests
// as you type (how.combo): an address line is often one. A number, a date and a hidden field never do.
export function toType(type, saved, as, hidden = false) {
  if (type === 'number' || type === 'text') {
    if (as !== undefined && as !== 'saved') return { error: 'as= takes only saved here (exactly as the owner saved it). A pattern like as=DD-MM-YYYY is for a date or a month' };
    const s = type === 'text' || as === 'saved' ? saved : saved.replace(/[^A-Za-z0-9]/g, '');
    return { s, how: { kind: type, picks: [...new Set([s, saved])], ...(type === 'text' && !hidden ? { combo: true } : {}) } };
  }
  const [y, m, d] = saved.split('-'), p = as === undefined ? (type === 'month' ? 'MM/YY' : 'DD/MM/YYYY') : String(as);
  const units = (p.match(new RegExp(PART, 'g')) || []).map(u => u[0]);
  if (!PATTERN.test(p) || (type === 'month' && p.includes('D')) || new Set(units).size !== units.length) return { error: `as= takes a pattern of ${type === 'month' ? 'MM, M, YYYY and YY' : 'DD, D, MM, M, YYYY and YY'} for this field, with - / . or a space between them, the way the box wants it (like ${type === 'month' ? 'as=MM/YYYY' : 'as=DD-MM-YYYY'})` };
  const part = { YYYY: y, YY: y.slice(2), MM: m, M: String(+m), DD: d, D: String(+d) }, s = p.replace(new RegExp(PART, 'g'), t => part[t]);
  const one = new RegExp(`^(?:${PART})$`).test(p) ? p[0] : '';
  const picks = one === 'M' ? [m, String(+m), MONTHS[+m - 1], MONTHS[+m - 1].slice(0, 3)] : one === 'D' ? [d, String(+d)] : one === 'Y' ? [y, y.slice(2)] : [s];
  // part: the one part that was asked for alone (D, M or Y), or nothing for a whole date or month. A box that the page
  // marks for a year is no place for a month: the field's words are narrowed by it (gateway/server.mjs).
  return { s, how: { kind: 'date', iso: saved, picks, loose: !!one, ...(one === 'M' ? { month: +m } : {}), ...(one ? { part: one } : {}) } };
}
