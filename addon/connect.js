const $ = id => document.getElementById(id);
// Words with a command in `ticks`, shown in one piece.
const say = (el, text) => el.replaceChildren(...text.split('`').map((t, i) => i % 2 ? Object.assign(document.createElement('code'), { textContent: t }) : t));
const SAID = {
  wrong: 'That code didn’t match. Check it and try again.',
  closed: 'That code has run out. For a new one, run `vault browser chrome` in Terminal.',
  none: 'Vault isn’t answering on this Mac. Run `vault browser chrome` in Terminal, then try again.',
};
async function show() {
  const { secret } = await chrome.storage.local.get('secret'), { up, no } = await chrome.storage.session.get(['up', 'no']);
  $('form').hidden = !!(secret && up);
  if (!secret || (no && !up)) return;   // new here, or the owner disconnected it: a code is all it needs
  $('title').textContent = up ? 'Chrome is connected to Vault' : 'Waiting for Vault';
  say($('lead'), up ? 'You can close this page. To disconnect, run `vault browser chrome off` in Terminal.' : 'Chrome was connected before, but Vault isn’t answering. If you disconnected it, type a new code.');
}
$('form').addEventListener('submit', async e => {
  e.preventDefault(); $('go').disabled = true; $('said').className = ''; $('said').textContent = 'Connecting…';
  const r = await chrome.runtime.sendMessage({ pair: $('code').value });
  $('go').disabled = false;
  if (r === 'paired') { $('said').textContent = $('code').value = ''; for (let i = 0; i < 20 && !(await chrome.storage.session.get('up')).up; i++) await new Promise(y => setTimeout(y, 250)); return show(); }
  $('said').className = 'bad'; say($('said'), SAID[r] || SAID.none); $('code').focus();
});
chrome.storage.onChanged.addListener(show);
show();
