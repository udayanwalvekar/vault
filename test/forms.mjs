// Fake forms for the number and item tests (test/numbers.mjs, test/items.mjs, test/chrome.mjs), built like the real ones
// that ask for an ID number, a card or an address:
// the income tax page (a PAN box of 10, an Aadhaar box of 12, sent by script), Udyam (a box whose only label is a grey
// hint), PM-Kisan (an Aadhaar box of the password kind) and the licence portal (a dropdown first, then a box of 30).
// Plus the wrong places a number must never go.
// Each page tells its server what its boxes hold, as a site's own scripts could: that is how a test reads a box.
import http from 'node:http';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const FR = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
const STATES = ['Andhra Pradesh', 'Assam', 'Bihar', 'Delhi', 'Goa', 'Gujarat', 'Karnataka', 'Kerala', 'Maharashtra', 'Punjab', 'Tamil Nadu', 'West Bengal'];
export const COUNTER = 'Counter for renewals and duplicate licences, the first floor';   // 60 characters exactly: a longer label begins with it
const TELL = `<script>for (const t of ['input', 'change']) addEventListener(t, e => { if (e.target.name) navigator.sendBeacon('/saw', JSON.stringify({ p: location.pathname, n: e.target.name, v: e.target.value, at: performance.timeOrigin + performance.now() })); });</script>`;   // after the page's own handlers: what the box holds now
const page = (title, body) => `<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1>${body}${TELL}</body></html>`;

const PAGES = other => ({
  // Income tax, "Link Aadhaar status": no method on the form, a script sends it. The PAN box puts letters in capitals.
  '/tax': page('Link Aadhaar Status', `<form id="f" novalidate><label>PAN <input name="pan" maxlength="10" oninput="this.value = this.value.toUpperCase()"></label>
    <label>Aadhaar Number <input name="aadhaar" maxlength="12"></label><button type="submit">View Link Aadhaar Status</button></form><p id="o"></p>
    <script>f.onsubmit = async e => { e.preventDefault(); await fetch('/tax', { method: 'POST', body: new URLSearchParams(new FormData(f)) }); o.textContent = 'Checked.'; };</script>`),
  // Udyam: the Aadhaar box has only a grey hint. The mobile box drops everything but digits.
  '/udyam': page('Udyam Registration', `<form method="post" action="/udyam"><input name="aadhaar" maxlength="12" placeholder="XXXXXXXXXXXX">
    <label>Name as per Aadhaar <input name="name"></label><label>Mobile <input name="mobile" type="tel" maxlength="10" oninput="this.value = this.value.replace(/\\D/g, '')"></label>
    <label><input type="checkbox" name="consent"> I consent</label><button type="submit">Validate &amp; Generate OTP</button></form>`),
  // PM-Kisan: the Aadhaar box is a password box, with a button that shows it.
  '/kisan': page('New Farmer Registration', `<form method="post" action="/kisan"><label>Aadhaar Number <input name="aadhaar" type="password" maxlength="12" id="a"></label>
    <button type="button" onclick="a.type = a.type === 'password' ? 'text' : 'password'">Show</button><label>Bank account <input name="account" type="number"></label><button type="submit">Send OTP</button></form>`),
  // The licence portal: nothing works until a state is chosen, then the licence number in a box of 30.
  '/licence': page('Online Services', `<label>Select State Name <select name="state" onchange="if (this.value) location = '/licence/' + this.value"><option value="">-- Select State Name --</option>${STATES.map(s => `<option value="${s.slice(0, 2).toUpperCase()}">${s}</option>`).join('')}</select></label>
    <div role="combobox" aria-label="Language" tabindex="0">English</div>
    <label>Office <select name="office"><option value="">-- Select --</option>${['North', 'South'].map(w => `<option value="${w[0]}">Regional Transport Office for the Bengaluru Central division of Karnataka: ${w} wing</option>`).join('')}</select></label>
    <label>Counter <select name="counter"><option value="">-- Select --</option><option value="D">${COUNTER}</option><option value="E">${COUNTER} (evenings only)</option><option value="H">Help&#x200b;desk&#x7; for&#x2028;visitors</option></select></label>`),
  // A dropdown that sends the tab to an address on this Mac where nothing listens, as the last page of a tool's sign-in does.
  '/leaves': page('Leaving', `<label>Go <select name="go" onchange="if (this.value) location = this.value"><option value="">-- Select --</option><option value="http://127.0.0.1:1/callback?code=abc">Back to the tool</option></select></label>`),
  '/licence/KA': page('Services on Driving Licence', `<form method="post" action="/licence/KA"><label>Driving Licence Number <input name="dl" maxlength="30"></label><p>DL Number can be entered in any format</p>
    <label>Date of Birth <input name="dob" maxlength="10" placeholder="DD-MM-YYYY"></label><label>Enter Captcha <input name="captcha" maxlength="6"></label><button type="submit">Get DL Details</button></form>`),
  // Boxes that change or refuse what is typed.
  '/boxes': page('Boxes', `<form method="post" action="/boxes"><label>Spaced <input name="spaced" maxlength="14" oninput="this.value = (this.value.replace(/\\s/g, '').match(/.{1,4}/g) || []).join(' ')"></label>
    <label>Short <input name="short" maxlength="8"></label><label>Cut <input name="cut" oninput="this.value = this.value.slice(0, 6)"></label><label>Digits only <input name="digits" oninput="this.value = this.value.replace(/\\D/g, '')"></label>
    <label>Fixed <input name="fixed" readonly></label><label>Email <input name="mail" type="email"></label><button type="submit">Send</button></form>`),
  // A page that moves the cursor away the moment a box gets it, and one that carries what is typed off into another box.
  '/jump': page('Jump', `<form method="post" action="/jump"><label>ID number <input name="id" onfocus="note.focus()"></label><label>Carried <input name="hop" oninput="note.value += this.value; note.dispatchEvent(new Event('input', { bubbles: true })); this.value = ''"></label>
    <label>Public note <input name="note" id="note"></label>
    <label>Copied <input name="cp" oninput="memo.value += this.value; this.value = ''"></label><label>Memo <textarea name="memo" id="memo"></textarea></label>
    <label>Slides <input name="sl" onbeforeinput="board.focus()"></label><label>Board <input name="board" id="board" value="on the board"></label><button type="submit">Send</button></form>`),
  // A box inside a web component, which already holds something and keeps letters only. It tells the server itself: what
  // happens inside a component is not heard outside it.
  '/part': page('Part', `<acme-member></acme-member><script>customElements.define('acme-member', class extends HTMLElement { connectedCallback() { const r = this.attachShadow({ mode: 'open' });
    r.innerHTML = '<label>Member name <input name="member" value="Asha Rao"></label>'; const b = r.querySelector('input'); b.addEventListener('input', () => { b.value = b.value.replace(/[^a-z ]/gi, ''); });
    for (const t of ['input', 'change']) r.addEventListener(t, e => navigator.sendBeacon('/saw', JSON.stringify({ p: location.pathname, n: e.target.name, v: e.target.value, at: performance.timeOrigin + performance.now() }))); } });</script>`),
  // The wrong places: a search form sent by address, search boxes, free text, a button that sends by address, a form for another site.
  '/wrong': page('Wrong places', `<form method="get" action="/find"><label>Find <input name="q"></label><button type="submit">Find</button></form>
    <label>Site search <input name="s" type="search"></label><form role="search" method="post" action="/find"><label>Look up <input name="r"></label></form>
    <label>Suggest <input name="c" role="combobox"></label><label>Message <textarea name="msg"></textarea></label>
    <form method="post" action="/wrong"><label>By button <input name="fm"></label><button type="submit" formmethod="get" formaction="/find">Go</button></form>
    <form method="post" action="${other()}/steal"><label>Elsewhere <input name="away"></label><button type="submit">Go</button></form><a href="/tax">A link</a>`),
  // A form that says nothing about how it is sent, and has no script: the browser would send it by address.
  '/plain': page('Plain', `<form action="/plain"><label>ID number <input name="id"></label><label>Tiny <input name="tiny" maxlength="3"></label><label>Odd <input name="odd" oninput="this.value = this.value.slice(0, 2)"></label><button type="submit">Send</button></form>`),
  // The allowed site's page with another site's form inside it, and with its own form inside it.
  // A bank's "add a payee": the account number goes in twice. Both boxes are of the password kind, refuse pasting and
  // dropping, and the form compares the two before it sends, as banks' forms do. And the same form inside a frame.
  '/payee': page('Add a payee', `<form method="post" action="/payee" onsubmit="if (!acct.value || acct.value !== acct2.value) { o.textContent = 'The account numbers do not match.'; return false; }"><label>Payee name <input name="payee"></label>
    <label>Account number <input name="acct" type="password" autocomplete="off" maxlength="18" onpaste="return false" ondrop="return false"></label>
    <label>Confirm account number <input name="acct2" type="password" autocomplete="off" maxlength="18" onpaste="return false" ondrop="return false"></label>
    <label>IFSC <input name="ifsc" maxlength="11"></label><button type="submit">Add payee</button></form><p id="o"></p>`),
  '/payeeframe': page('Net banking', `<iframe src="/payee" width="600" height="300"></iframe>`),
  '/framed': page('Framed', `<iframe src="${other()}/udyam" width="600" height="200"></iframe><iframe src="/udyam" width="600" height="200"></iframe>`),
  '/opens': page('Opens', '<a href="/udyam" target="_blank">Open the form</a>'),
  // Boxes the page calls something else: a button, a link. They are boxes all the same.
  // And parts that take their name from a box: a heading and a link with one inside, a button named after one. Plus a
  // date box, whose parts (day, month, year) are the page's own and stay listed.
  '/odd': page('Odd labels', `<form method="post" action="/odd"><label>PAN <input name="pan" role="button" aria-label="PAN number"></label>
    <h2>Aadhaar <a href="#x">number <input name="aadhaar" id="plainbox" aria-label="Plain box"></a></h2><button type="button" aria-labelledby="plainbox">?</button>
    <label>Date of birth <input name="dob" type="date"></label><button type="submit">Send</button></form>`),
  // A checkout, as card forms are built: the number box groups its digits in fours, the expiry is one box that puts
  // its own " / " in, the security code is a password box. A Pay button, a button that only shows something, one that empties the card boxes, a tick box.
  '/checkout': page('Checkout', `<form method="post" action="/checkout"><label>Name on card <input name="ccname" autocomplete="cc-name"></label>
    <label>Card number <input name="ccnum" inputmode="numeric" autocomplete="cc-number" maxlength="19" oninput="this.value = (this.value.replace(/\\D/g, '').match(/.{1,4}/g) || []).join(' ')"></label>
    <label>Expiry <input name="ccexp" autocomplete="cc-exp" maxlength="7" placeholder="MM / YY" oninput="const d = this.value.replace(/\\D/g, '').slice(0, 4); this.value = d.length > 2 ? d.slice(0, 2) + ' / ' + d.slice(2) : d"></label>
    <label>Security code <input name="cvc" type="password" autocomplete="cc-csc" maxlength="4"></label>
    <label><input type="checkbox" name="keep"> Save this card</label><button type="button" onclick="d.hidden = !d.hidden">Show order details</button><p id="d" hidden>1 x Notebook</p>
    <button type="button" onclick="for (const n of ['ccname', 'ccnum', 'ccexp', 'cvc']) { const b = this.form.elements[n]; b.value = ''; b.dispatchEvent(new Event('input', { bubbles: true })); }">Use another card</button>
    <button type="button" onclick="location = '/review'">Continue to review</button>
    <button type="submit">Pay 499</button></form>`),
  // An older checkout: the expiry as two dropdowns, built the four ways they come (a number with the month's name,
  // the month's name alone, a bare number; a year of four digits and one of two).
  '/checkout2': page('Payment', `<form method="post" action="/checkout2"><label>Card number <input name="ccnum" maxlength="16"></label>
    <label>Expiry month <select name="m1"><option value="">Month</option>${Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}">${String(i + 1).padStart(2, '0')} - ${MONTHS[i].slice(0, 3)}</option>`).join('')}</select></label>
    <label>Month by name <select name="m2"><option value="">Month</option>${MONTHS.map((m, i) => `<option value="m${i}">${m}</option>`).join('')}</select></label>
    <label>Month by number <select name="m3"><option value="">MM</option>${Array.from({ length: 12 }, (_, i) => `<option>${i + 1}</option>`).join('')}</select></label>
    <label>Expiry year <select name="y1"><option value="">Year</option>${Array.from({ length: 12 }, (_, i) => `<option>${2026 + i}</option>`).join('')}</select></label>
    <label>Short year <select name="y2"><option value="">YY</option>${Array.from({ length: 12 }, (_, i) => `<option value="${26 + i}">${26 + i}</option>`).join('')}</select></label>
    <label>Twins <select name="twins"><option value="">Pick</option><option value="a">Karnataka</option><option value="b">Karnataka</option></select></label>
    <button type="submit">Pay now</button></form>`),
  // An address and sign-up form: a text area for the street, dropdowns for state and country, a PIN box of six digits,
  // an email box, and a date of birth three ways (a browser's own date box, a typed box, a browser's month box).
  '/address': page('Delivery address', `<form method="post" action="/address"><label>Full name <input name="fullname" autocomplete="name" oninput="this.value = this.value.toUpperCase()"></label>
    <label>Mobile <input name="mobile" type="tel" maxlength="10"></label><label>Email <input name="email" type="email"></label>
    <label>Flat, house, street <textarea name="street" rows="3"></textarea></label><label>City <input name="city"></label>
    <label>State <select name="state"><option value="">-- Select --</option>${STATES.map(s => `<option value="${s.slice(0, 2).toUpperCase()}">${s}</option>`).join('')}</select></label>
    <label>PIN code <input name="pin" maxlength="6" inputmode="numeric" oninput="this.value = this.value.replace(/\\D/g, '')"></label>
    <label>Country <select name="country"><option>Bhutan</option><option selected>India</option><option>Nepal</option></select></label>
    <label>Date of birth <input name="dob" type="date"></label><label>Born on <input name="dobtext" maxlength="10" placeholder="DD-MM-YYYY"></label><label>Member since <input name="since" type="month"></label>
    <button type="submit">Deliver here</button></form>`),
  // A payment company's form, as a shop shows it in a frame: card number, an expiry that puts in its own " / ", a
  // security code, an address line that suggests as you type, and a search box. Each at a fixed place, so a test can
  // click it from the page above. As on the real ones, each card box says what it is for in the web's own words, and
  // the cursor moves on to the expiry by itself once the number is full.
  '/cardframe': page('Card form', `<form method="post" action="/cardframe">${[['ccnum', 'Card number', `autocomplete="cc-number" oninput="if (this.value.replace(/\\D/g, '').length === 16) this.form.elements.ccexp.focus()"`], ['ccexp', 'Expiry', `autocomplete="cc-exp" maxlength="7" oninput="const d = this.value.replace(/\\D/g, '').slice(0, 4); this.value = d.length > 2 ? d.slice(0, 2) + ' / ' + d.slice(2) : d"`], ['cvc', 'Security code', 'type="password" autocomplete="cc-csc" maxlength="4"'], ['addr', 'Address line 1', 'role="combobox" aria-autocomplete="list" autocomplete="disabled"'], ['find', 'Search', 'type="search"']]
    .map(([n, label, more], i) => `<input name="${n}" aria-label="${label}" ${more} style="position:absolute;left:10px;top:${10 + 40 * i}px;width:200px;height:24px">`).join('')}</form>`),
  // A shop's checkout: the name on the card is a box of the shop's own page, the card boxes sit in the payment company's
  // frame (another address), directly below the page. Then the same frame one level too deep: inside a frame of the
  // shop's own, and inside a frame of another site.
  '/shop': page('Shop checkout', `<label>Name on card <input name="ccname"></label><iframe src="${other()}/cardframe" style="position:absolute;left:0;top:200px;width:400px;height:220px;border:0"></iframe>`),
  '/shopdeep': page('Shop, framed', `<iframe src="/shop" style="position:absolute;left:0;top:0;width:500px;height:500px;border:0"></iframe>`),
  '/shopwrap': page('Shop, with another site in between', `<iframe src="${other()}/shop" style="position:absolute;left:0;top:0;width:500px;height:500px;border:0"></iframe>`),
  // The step after the card, as most checkouts have it: no box at all, one button that places the order.
  '/review': page('Check your order', `<p>1 x Notebook, 499</p><form method="post" action="/review"><button type="submit">Place order</button></form><button type="button" onclick="n.hidden = !n.hidden">Show the delivery note</button><p id="n" hidden>Leave it at the door</p>`),
  // A checkout that draws a picture of the card and repeats on it what is typed, in its own way: the number in groups
  // of four, the name in capitals, the expiry and the security code after a few words.
  '/cardpicture': page('Card', `<form method="post" action="/cardpicture"><label>Name on card <input name="ccname"></label><label>Card number <input name="ccnum" maxlength="19"></label>
    <label>Expiry <input name="ccexp" maxlength="7"></label><label>Security code <input name="cvc" maxlength="4"></label><button type="submit">Pay</button></form>
    <div aria-label="Your card"><p id="pn">•••• •••• •••• ••••</p><p id="ph">YOUR NAME</p><p id="pe">VALID THRU MM/YY</p><p id="pc">CVV •••</p><p>Notebook, 499</p></div>
    <script>const q = n => document.querySelector('[name=' + n + ']'); addEventListener('input', () => { pn.textContent = (q('ccnum').value.replace(/\D/g, '').match(/.{1,4}/g) || []).join(' ');
      ph.textContent = q('ccname').value.toUpperCase(); pe.textContent = 'VALID THRU ' + q('ccexp').value; pc.textContent = 'CVV ' + q('cvc').value; });</script>`),
  // A card picture that draws the number in pieces of its own: each group of four in a part by itself, and below that
  // each digit in a part by itself (as pictures that turn digit by digit do).
  '/cardpieces': page('Card in pieces', `<form method="post" action="/cardpieces"><label>Card number <input name="ccnum" maxlength="19"></label><button type="submit">Pay</button></form>
    <div aria-label="Your card"><div id="groups"></div><div id="digits"></div><p>Notebook, 499</p></div>
    <script>addEventListener('input', e => { const d = e.target.value.replace(/\\D/g, ''); groups.innerHTML = (d.match(/.{1,4}/g) || []).map(g => '<p>' + g + '</p>').join(''); digits.innerHTML = [...d].map(c => '<span style="display:inline-block;margin:2px">' + c + '</span>').join(''); });</script>`),
  // A form that sends itself the moment its last box is full, with no button pressed.
  '/autopay': page('Quick pay', `<form method="post" action="/autopay"><label>Card number <input name="ccnum"></label><label>Security code <input name="cvc" maxlength="4" oninput="if (this.value.length === 4) this.form.submit()"></label></form>`),
  // A checkout where things other than a button send the form: a dropdown that sends it on a choice, a box that asks for
  // the password again, and a Pay button beside them.
  '/choosepay': page('Pay in parts', `<form method="post" action="/choosepay"><label>Card number <input name="ccnum"></label>
    <label>Instalments <select name="emi" onchange="this.form.submit()"><option value="">Pay in</option><option value="1">1 payment</option><option value="3">3 payments</option></select></label>
    <label>Confirm with your password <input name="pw" type="password"></label><button type="submit">Pay in parts</button></form>`),
  // A checkout that wants a proof uploaded: a card box, and a button that opens a file picker which takes several files.
  // The page says how many files it was given.
  '/uploadpay': page('Pay and send proof', `<form method="post" action="/uploadpay"><label>Card number <input name="ccnum"></label><input type="file" name="proof" id="proof" multiple hidden onchange="navigator.sendBeacon('/saw', JSON.stringify({ p: location.pathname, n: 'count', v: String(this.files.length), at: performance.timeOrigin + performance.now() }))">
    <button type="button" onclick="proof.click()">Add proof</button><button type="submit">Pay</button></form>`),
  // Dropdowns that are easy to get wrong. A month list numbered from 0 with French names; the same with English names;
  // one numbered from 0 whose choices show those very numbers (is "7" July or August? not to be guessed); one that
  // shows other words than its markup holds (a label on each choice); a choice inside a group that is switched off; a
  // list the page puts back at once; a list that takes several choices; a French list numbered neither from 0 nor from 1
  // (every month's number is there, under another month's name); a French list with a numbered first line that is no
  // month and December switched off; a list whose page rewrites the picked choice in place; one switched off by the
  // fieldset around it; one that gets a new choice in front once the vault has picked. And two boxes the page marks for
  // an expiry's year and for its month. And three for clear=yes: a list whose choice the page's script had set, one with no choice at all,
  // and one that does not let go of the vault's pick.
  // And (Codex, 30 Dec): French months numbered from 0 with one more line after December; a numbered first line, then
  // January to November; French names whose values are the English names; a list whose group is switched off as a
  // choice in it is picked; and one whose page renames the choice that was there before, in place, when another is picked.
  '/drops': page('Dropdowns', `<form method="post" action="/drops">
    <label>Mois <select name="fr"><option value="">Mois</option>${['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'].map((m, i) => `<option value="${i}">${m}</option>`).join('')}</select></label>
    <label>From nought <select name="en0"><option value="">Month</option>${MONTHS.map((m, i) => `<option value="${i}">${m}</option>`).join('')}</select></label>
    <label>Bare noughts <select name="zero"><option value="">Month</option>${MONTHS.map((m, i) => `<option value="${i}">${i}</option>`).join('')}</select></label>
    <label>Labelled <select name="lab"><option value="">Month</option>${MONTHS.map((m, i) => `<option value="L${i + 1}" label="${m}">${MONTHS[(i + 1) % 12]}</option>`).join('')}</select></label>
    <label>Grouped <select name="grp"><option value="">Month</option><optgroup label="This year" disabled>${MONTHS.map((m, i) => `<option value="g${i + 1}">${m}</option>`).join('')}</optgroup></select></label>
    <label>Taken back <select name="back" onchange="this.selectedIndex = 0"><option value="">Month</option>${MONTHS.map((m, i) => `<option value="b${i + 1}">${m}</option>`).join('')}</select></label>
    <label>Several <select name="multi" multiple size="3">${MONTHS.map((m, i) => `<option value="x${i + 1}">${m}</option>`).join('')}</select></label>
    <label>Mois décalés <select name="part"><option value="">Mois</option>${['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'].map((m, i) => `<option value="${(i + 11) % 12 + 1}">${m}</option>`).join('')}</select></label>
    <label>Mois numérotés <select name="num13"><option value="0">Mois</option>${['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'].map((m, i) => `<option value="${i + 1}"${i === 11 ? ' disabled' : ''}>${m}</option>`).join('')}</select></label>
    <label>Rewritten <select name="rew" onchange="const o = this.options[this.selectedIndex]; if (o && o.value) { o.textContent = 'Changed by the page'; o.value = 'zz'; }"><option value="">Month</option>${MONTHS.map((m, i) => `<option value="r${i + 1}">${m}</option>`).join('')}</select></label>
    <fieldset disabled><label>Fenced off <select name="fs"><option value="">Month</option>${MONTHS.map((m, i) => `<option value="f${i + 1}">${m}</option>`).join('')}</select></label></fieldset>
    <label>Grows <select name="grow" id="grow" onchange="if (this.value === 'Pune' && !this.dataset.grown) { this.dataset.grown = 1; this.insertBefore(new Option('Choose'), this.options[0]); }"><option>Delhi</option><option>Pune</option><option>Goa</option></select></label>
    <label>Year box <input name="yr" autocomplete="section-x billing cc-exp-year"></label><label>Month box <input name="mo" autocomplete="cc-exp-month"></label>
    <label>Mois et autre <select name="fr13"><option value="">Mois</option>${FR.map((m, i) => `<option value="${i}">${m}</option>`).join('')}<option value="12" disabled>Autre</option></select></label>
    <label>Mois sans décembre <select name="fr11"><option value="0">Mois</option>${FR.slice(0, 11).map((m, i) => `<option value="${i + 1}">${m}</option>`).join('')}</select></label>
    <label>Named values <select name="frname"><option value="">Mois</option>${FR.map((m, i) => `<option value="${MONTHS[i].toLowerCase()}">${m}</option>`).join('')}</select></label>
    <label>Group goes <select name="offgrp" onchange="this.querySelector('optgroup').disabled = true"><option value="">City</option><optgroup label="West"><option>Delhi</option><option>Pune</option><option>Goa</option></optgroup></select></label>
    <label>Renamed <select name="ren" id="ren" onchange="if (this.value === 'Pune') { const o = [...this.options].find(x => x.value === 'Goa'); if (o) { o.textContent = 'Mumbai'; o.value = 'Mumbai'; } }"><option>Delhi</option><option>Pune</option><option>Goa</option></select></label>
    <label>Ship to <select name="ship" id="ship"><option>Delhi</option><option>Pune</option><option>Goa</option></select></label>
    <label>Pick up at <select name="none" id="none"><option>Delhi</option><option>Pune</option><option>Goa</option></select></label>
    <label>Sticky <select name="hold" onchange="if (this.dataset.on) this.value = 'Pune'; if (this.value === 'Pune') this.dataset.on = 1"><option>Delhi</option><option>Pune</option><option>Goa</option></select></label>
    <button type="submit">Send</button></form><script>ship.value = 'Goa'; grow.value = 'Goa'; ren.value = 'Goa'; none.selectedIndex = -1;</script>`),
  // Boxes for a clear after the page took the vault's box away (Codex, 30 Dec): two with one name, both on the page
  // from the start; one known only by its id; one the page marks for a town, under a name; one with no name at all.
  // The test puts another box in place of each, holding the same thing, that is not the vault's box drawn again.
  '/twins': page('Twins', `<input name="amount" aria-label="Amount one"><input name="amount" aria-label="Amount two"><input id="first" aria-label="First">
    <input name="value" autocomplete="address-level2" aria-label="Town"><input class="bare" aria-label="Bare">`),
  // A checkout whose first button keeps the page busy for a while before anything happens (a press that is still
  // under way when a card is typed again in another tab), and a plain one.
  '/slowpay': page('Slow checkout', `<form method="post" action="/slowpay"><label>Card number <input name="ccnum"></label><button type="button" onclick="const e = Date.now() + 1500; while (Date.now() < e);">Pay slowly</button><button type="submit">Pay</button></form>`),
  // A page that asks to let an app into the account (its address says so, as such pages do) and has a card box as well.
  '/oauth/authorize': page('Authorize Northwind', `<p>Northwind wants access to your account.</p><form method="post" action="/oauth/authorize"><label>Card number <input name="ccnum"></label><button type="submit">Continue</button></form>`),
  // A page that prints back what is typed, as a "check your details" page does.
  '/echo': page('Echo', `<label>ID number <input name="id" oninput="o.textContent = 'You typed: ' + this.value"></label><p id="o"></p>`),
});

// saw: what each box of each page holds now ("/tax pan" -> value). asked: every address asked for. posts: every form sent.
// port: a port chosen beforehand (a test that tells Chrome about an address before it is there), else any free one.
export function startForms(other = () => '', port = 0) {
  const saw = new Map(), when = new Map(), asked = [], posts = [], pages = () => PAGES(other);
  const server = http.createServer((req, res) => {
    const chunks = []; req.on('data', d => chunks.push(d)); req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8'), path = req.url.split('?')[0];
      asked.push(req.url);
      if (path === '/saw') { try { const { p, n, v, at } = JSON.parse(body), k = `${p} ${n}`; if (!(at < when.get(k))) { saw.set(k, v); when.set(k, at); } } catch {} res.writeHead(204); return res.end(); }   // the latest, in whatever order they arrive
      if (req.method === 'POST') { posts.push({ path, fields: Object.fromEntries(new URLSearchParams(body)) }); res.writeHead(200, { 'content-type': 'text/html' }); return res.end(page('Received', '<p>Thank you.</p>')); }
      // The payment company's form asks for a process of its own (as a frame from another site gets by itself; these fake
      // sites differ only by their port, which Chrome would otherwise put in one process).
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...(path === '/cardframe' ? { 'origin-agent-cluster': '?1' } : {}) }); res.end(pages()[path] || page('Hello', '<p>Nothing here.</p>'));
    });
  });
  return new Promise(done => server.listen(port, '127.0.0.1', () => done({ origin: `http://127.0.0.1:${server.address().port}`, saw, asked, posts, close: () => server.close() })));
}
