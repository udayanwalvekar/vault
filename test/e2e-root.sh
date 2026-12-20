#!/bin/bash
# End to end, as root: the real installer and the installed product, on a second test copy of Vault (instance t: its
# own account, folders, daemons and command, vault-t). Run by test/e2e.sh:
#   sudo /bin/bash test/e2e-root.sh <work dir made by e2e.sh> <repo>
# The test releases (signed with throwaway keys) are copied into /Library/AgentVault-testrel, a folder only root can
# write, which is the only place a test copy takes releases from. Root reads the work dir and never writes to it.
# Checks the walls, a real sign-in on a public practice site, self-updates (newer signed release taken; tampered,
# other-key and older ones refused; a broken one rolled back; waits while an agent works; off switch), repair, the
# installer run again, and that uninstall leaves nothing. The real vault (if any) must be untouched.
set -uo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME=/var/root
cd /
[ "$(id -u)" = 0 ] || { echo "run with sudo"; exit 2; }
W=$(cd "${1:?work dir}" && pwd -P); REPO=$(cd "${2:?repo}" && pwd -P); U=${SUDO_USER:?run with sudo from your account}
UHOME=$(dscl . -read "/Users/$U" NFSHomeDirectory | awk '{print $2}')
APP=/Library/AgentVault-t DATA=/Library/AgentVault-t-data RUN=/Library/AgentVault-t-run STATE=/Library/AgentVault-t-update
LABEL=club.udayan.agent-vault.t ACCT=_agentvault_t GRP=_agentvaultusers_t
TR=/Library/AgentVault-testrel SRC=/Library/AgentVault-testrel-src
SITE=https://the-internet.herokuapp.com TUSER=tomsmith TPASS='SuperSecretPassword!'   # public practice login, printed on that page
ASITE=https://authenticationtest.com AUSER=totp@authenticationtest.com APASS='pa$$w0rd' AKEY=I65VU7K5ZQL7WB4E   # public practice login + authenticator key, printed on its page
PASSES=0 FAILS=0 OUTS=''
check() { if [ "$2" = 0 ]; then PASSES=$((PASSES+1)); echo "PASS $1${3:+  $3}"; else FAILS=$((FAILS+1)); echo "FAIL $1${3:+  $3}"; fi; }
as_user() { sudo -u "$U" "$@"; }
vt() { local o; o=$(as_user /usr/local/bin/vault-t "$@" 2>&1); OUTS+="$o"$'\n'; printf '%s' "$o"; }
ver() { cat "$APP/VERSION" 2>/dev/null; }
serve() { rm -rf "$TR/latest/download"; mkdir -p "$TR/latest/download"; cp "$1/manifest.json" "$1/manifest.sig" "$TR/latest/download/"; rm -f "$STATE/checked"; }
# Whatever happens, the test copy and the test release folders are removed at the end.
trap '[ -d "$APP" ] && /bin/bash "$APP/bin/vault-root" uninstall --yes >/dev/null 2>&1; rm -rf "$TR" "$SRC"' EXIT

# The test releases, into folders only root can write (copied, never linked).
rm -rf "$TR" "$SRC"; mkdir -p "$TR" "$SRC"
cp -R "$W/rel/download" "$TR/"; cp "$W/keys.pub" "$TR/keys.pub"
cp -R "$W/tampered" "$W/other" "$SRC/"
chown -R root:wheel "$TR" "$SRC"; chmod -R go-w "$TR" "$SRC"
serve "$TR/download/v0.0.1"

real_before=''
if [ -x /Library/AgentVault/bin/vault ]; then
  real_before=$(as_user /Library/AgentVault/bin/vault status 2>/dev/null | sed -n 's/.*"logins":\([0-9]*\).*/\1/p')
  real_pid_before=$(launchctl print system/club.udayan.agent-vault 2>/dev/null | awk '/^\tpid = /{print $3}')
fi

echo "== the real installer, run as you"
as_user env HOME="$UHOME" VAULT_INSTANCE=t /bin/bash "$REPO/install.sh" </dev/null
echo "== installed by the real installer"
check "version 0.0.1 installed" "$([ "$(ver)" = 0.0.1 ]; echo $?)" "$(ver)"
check "the program is root's and nobody else can change it" "$([ -z "$(find "$APP" ! -user root -print -quit)" ] && [ -z "$(find "$APP" -perm -o+w ! -type l -print -quit)" ]; echo $?)"
check "the vault folder is the vault account's alone" "$([ "$(stat -f '%Su %Lp' "$DATA")" = "$ACCT 700" ]; echo $?)" "$(stat -f '%Su %Lp' "$DATA")"
check "an agent (you) can't read the vault folder" "$(as_user ls "$DATA" >/dev/null 2>&1; [ $? -ne 0 ]; echo $?)"
check "an agent can't write the program" "$(as_user touch "$APP/gateway/x" 2>/dev/null; [ $? -ne 0 ]; echo $?)"
pids=$(pgrep -u "$ACCT" | paste -sd, -)
check "nothing the vault runs listens on a network port" "$([ -n "$pids" ] && [ -z "$(lsof -nP -a -iTCP -sTCP:LISTEN -p "$pids" 2>/dev/null)" ]; echo $?)" "processes: $pids"
check "the vault command is in /usr/local/bin" "$([ "$(readlink /usr/local/bin/vault-t)" = "$APP/bin/vault" ]; echo $?)"
st=$(vt status); check "you (in its group) reach the gateway" "$(printf '%s' "$st" | grep -q '"version":"0.0.1"'; echo $?)" "$st"
check "the self-update job is loaded" "$(launchctl print "system/$LABEL.update" >/dev/null 2>&1; echo $?)"
chrome_node() { stat -f %i "$APP/chrome/Google Chrome.app" 2>/dev/null || echo none; }
CH0=$(chrome_node)   # the browser copy made at install: updates keep this very copy, so macOS doesn't check Chrome again

echo "== a real sign-in"
printf '%s' "$TPASS" | sudo -u "$ACCT" env VAULT_DIR="$DATA" HOME="$DATA/home" "$APP/node" "$APP/cli/vault-admin.mjs" add "$SITE" "$TUSER" >/dev/null
tab=$(vt open url="$SITE/login" | sed -n 's/.*"tab":\([0-9]*\).*/\1/p')
r=$(vt login tab="$tab"); page=$(vt see tab="$tab")
check "signed in to $SITE by itself" "$(printf '%s' "$r" | grep -q '"result":"signed_in"' && printf '%s' "$page" | grep -q 'secure area'; echo $?)" "$(printf '%s' "$r" | cut -c1-120)"
cpid=$(pgrep -u "$ACCT" -f "$APP/chrome/Google Chrome.app/Contents/MacOS/Google Chrome" | head -1)
check "the vault's browser runs under its own name, so macOS never hands it your links" "$([ -n "$cpid" ] && as_user lsappinfo info -only bundleid "$cpid" | grep -q "\"$LABEL.chrome\""; echo $?)" "pid ${cpid:-none}: $(as_user lsappinfo info -only bundleid "${cpid:-0}" 2>/dev/null)"
check "Google's signed Chrome program is inside it" "$([ "$(codesign -dv "$APP/chrome/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework" 2>&1 | awk -F= '/^TeamIdentifier=/{print $2}')" = EQHXZ8M8AV ]; echo $?)"
ev=$(vt eval tab="$tab" code=1 2>&1); check "no way to run code in the page" "$(printf '%s' "$ev" | grep -q 'no command'; echo $?)"
fo=$(vt open url=file:///etc/hosts); check "file:// refused" "$(printf '%s' "$fo" | grep -q 'only https'; echo $?)"
vt close tab="$tab" >/dev/null; for t in $(vt tabs | grep -o '"tab":[0-9]*' | cut -d: -f2); do vt close tab="$t" >/dev/null; done

echo "== a real sign-in with an authenticator code"
admin_t() { sudo -u "$ACCT" env VAULT_DIR="$DATA" HOME="$DATA/home" "$APP/node" "$APP/cli/vault-admin.mjs" "$@"; }
printf '%s' "$APASS" | admin_t add "$ASITE" "$AUSER" >/dev/null
k=$(printf '%s' "$AKEY" | admin_t 2fa "$ASITE" "$AUSER" 2>&1)
check "the owner saves the site's authenticator key" "$(printf '%s' "$k" | grep -q '^Saved'; echo $?)" "$(printf '%s' "$k" | head -1)"
tab=$(vt open url="$ASITE/totpChallenge/" | sed -n 's/.*"tab":\([0-9]*\).*/\1/p')
r=$(vt login tab="$tab"); page=$(vt see tab="$tab")
check "signed in with password and authenticator code, typed by the vault" "$(printf '%s' "$r" | grep -q '"result":"signed_in"' && printf '%s' "$r" | grep -q '"two_step"' && printf '%s' "$page" | grep -q 'Login Success'; echo $?)" "$(printf '%s' "$r" | cut -c1-140) | page: $(printf '%s' "$page" | grep -oi '[^"]\{0,30\}success[^"]\{0,30\}' | head -1)"
vt close tab="$tab" >/dev/null

echo "== codes between two Macs, over Tailscale (this Mac plays both)"
TS=''; for b in /usr/local/bin/tailscale /opt/homebrew/bin/tailscale /Applications/Tailscale.app/Contents/MacOS/Tailscale; do [ -x "$b" ] && { TS=$b; break; }; done
TSIP=$( [ -n "$TS" ] && sudo -u "$U" "$TS" ip -4 2>/dev/null | head -1 || true)
if [ -z "$TSIP" ]; then echo "  (skipped: Tailscale is not running on this Mac)"; else
  vr() { /bin/bash "$APP/bin/vault-root" "$@" 2>&1; }
  s=$(vr codes serve "$TSIP" "E2E Key Mac"); pc=$(printf '%s' "$s" | grep -oE '[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}' | head -1)
  printf '%s' "$AKEY" | admin_t 2fa "$ASITE" "$AUSER" >/dev/null   # saved again while sharing is on: now shared
  check "the key Mac listens on its Tailscale address, from the hidden account" "$(lsof -nP -a -u "$ACCT" -iTCP@"$TSIP":47465 -sTCP:LISTEN >/dev/null 2>&1; echo $?)" "$TSIP, pairing code ${pc:+shown}"
  p=$(printf '%s' "${pc:-none}" | admin_t codes from "$TSIP" "E2E Agent Mac" 2>&1)   # vault codes from asks for the code at a prompt
  check "paired over Tailscale; the agents' Mac sees the key kept there" "$(printf '%s' "$p" | grep -q 'Paired with E2E Key Mac. It keeps 1 authenticator key'; echo $?)" "$(printf '%s' "$p" | head -1)"
  st=$(vr codes)
  check "vault codes shows both sides" "$(printf '%s' "$st" | grep -q 'shares 1 authenticator key with E2E Agent Mac' && printf '%s' "$st" | grep -q 'gets codes from E2E Key Mac'; echo $?)" "$(printf '%s' "$st" | head -1 | cut -c1-100)"
  s=$(vr codes serve "$TSIP" "E2E Key Mac"); pc=$(printf '%s' "$s" | grep -oE '[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}' | head -1)
  x=$("$APP/node" "$REPO/test/e2e-codes.mjs" "$TSIP" "${pc:-none}" "$ASITE" "$AUSER" "$AKEY" 2>&1)
  check "a stand-in other Mac gets the right code over Tailscale, and only the code" "$(printf '%s' "$x" | grep -q '"match":true'; echo $?)" "$x"
  g=$(grep -c '"codes code".*"given"' "$DATA/log.jsonl" 2>/dev/null || true)
  x=$(vr codes stop)
  check "codes stop: the key Mac stops listening and logged the code it gave" "$(printf '%s' "$x" | grep -q 'no longer gives codes' && ! lsof -nP -iTCP@"$TSIP":47465 -sTCP:LISTEN >/dev/null 2>&1 && [ "${g:-0}" -ge 1 ]; echo $?)" "$(printf '%s' "$x" | head -1); codes logged: ${g:-0}"
  OUTS="${OUTS:-}$s$p$st$x"
fi

echo "== documents"
# A document goes in through the owner's command (files read as you), is listed to agents by name only, and opens
# byte for byte into a folder of yours that deletes itself (a test copy never pops Preview up).
DD=$(as_user mktemp -d /tmp/vault-e2e-docs.XXXXXX); DMARK="e2e-doc-$RANDOM$RANDOM"
as_user /bin/sh -c "printf '%%PDF-1.4\n%% $DMARK\n%%%%EOF\n' > '$DD/card.pdf'"
a=$(/bin/bash "$APP/bin/vault-root" docs add "E2E card" me 2031-01-31 0 "$DD/card.pdf" 2>&1)
l=$(vt docs)
check "the owner seals a document; agents see its name only" "$(printf '%s' "$a" | grep -q '^Saved E2E card: 1 file' && printf '%s' "$l" | grep -q '"name":"E2E card"' && ! printf '%s' "$l" | grep -qF "$DMARK"; echo $?)" "$(printf '%s' "$a" | head -1)"
o=$(/bin/bash "$APP/bin/vault-root" docs open "E2E card" - 2>&1); df=$(printf '%s' "$o" | sed -n 's/^Folder: //p')
check "opened byte for byte, into a private folder of yours" "$([ -n "$df" ] && [ "$(stat -f '%Su %Lp' "$df")" = "$U 700" ] && cmp -s "$df/E2E card.pdf" "$DD/card.pdf"; echo $?)" "$(printf '%s' "$o" | head -1) ${df:+($(stat -f '%Su %Lp' "$df"))}"
g1=$(vt docs add "E2E filed by an agent" "$DD/card.pdf"); g2=$(vt docs add "E2E filed by an agent" "$DD/card.pdf")
check "an agent files a new document with no Touch ID, and can't replace it" "$(printf '%s' "$g1" | grep -q '^Saved E2E filed by an agent' && printf '%s' "$g2" | grep -q 'already a document'; echo $?)" "$(printf '%s' "$g1" | head -1 | cut -c1-80)"
/bin/bash "$APP/bin/vault-root" docs remove "E2E filed by an agent" - >/dev/null 2>&1
sleep 9
r=$(/bin/bash "$APP/bin/vault-root" docs remove "E2E card" - 2>&1)
sealed=0; grep -rlF "$DMARK" "$DATA" >/dev/null 2>&1 && sealed=1
check "the copies delete themselves; sealed on disk; removed" "$([ -n "$df" ] && [ ! -e "$df" ] && [ "$sealed" = 0 ] && printf '%s' "$r" | grep -q 'Removed E2E card' && vt docs | grep -q '"documents":\[\]'; echo $?)" "copies left: $([ -n "$df" ] && [ -e "$df" ] && echo yes || echo no); plain on disk: $sealed"
rm -rf "$DD"

echo "== downloads"
# A real file from a public https site, downloaded by the vault's browser on an agent's ask, then moved out by you.
DLURL=https://github.com/udayanwalvekar/vault/releases/download/v0.5.0/manifest.json
o=$(vt open url=https://github.com/udayanwalvekar/vault/releases); tab=$(printf '%s' "$o" | sed -n 's/.*"tab":\([0-9]*\).*/\1/p')
d=$(vt download tab="$tab" url="$DLURL"); id=$(printf '%s' "$d" | sed -n 's/.*"download":\([0-9]*\).*/\1/p')
f=''; for _ in $(seq 1 60); do l=$(vt downloads); f=$(printf '%s' "$l" | sed -n 's/.*"state":"done"[^}]*"file":"\([^"]*\)".*/\1/p' | head -1); [ -n "$f" ] && break; sleep 1; done
DT=$(as_user mktemp -d /tmp/vault-e2e-dl.XXXXXX); want=$(curl -fsSL "$DLURL" | shasum -a 256 | awk '{print $1}')
fl=$([ -n "$f" ] && stat -f '%Su:%Sg %Lp' "$f" 2>&1; [ -n "$f" ] && stat -f '%Su:%Sg %Lp' "$(dirname "$f")" 2>&1 | sed 's/^/dir /')
mv_ok=1; mv_err=''; [ -n "$f" ] && { mv_err=$(as_user mv "$f" "$DT/" 2>&1) && mv_ok=0; }
got=$(as_user shasum -a 256 "$DT/$(basename "${f:-none}")" 2>/dev/null | awk '{print $1}')
check "an agent downloads a file in the vault's browser; you can move it out, byte for byte" "$([ "$mv_ok" = 0 ] && [ -n "$got" ] && [ "$got" = "$want" ]; echo $?)" "file: ${f:-none} [$(printf '%s' "$fl" | tr '\n' ' ')] mv: ${mv_err:-ok}; hash ${got:0:12} vs ${want:0:12}"
vt downloads clear="${id:-0}" >/dev/null; vt close tab="$tab" >/dev/null; rm -rf "$DT"

echo "== self-update"
serve "$TR/download/v0.0.2"; out=$(/bin/bash "$APP/bin/vault-root" update 2>&1)
check "a newer signed release is installed" "$([ "$(ver)" = 0.0.2 ]; echo $?)" "$(ver)"
check "the update kept the vault's own Chrome copy (no new macOS check)" "$([ "$(chrome_node)" = "$CH0" ]; echo $?)" "$CH0 -> $(chrome_node)"
st=$(vt status); check "every login kept across the update" "$(printf '%s' "$st" | grep -q '"logins":2,'; echo $?)" "$st"
tab=$(vt open url="$SITE/login" | sed -n 's/.*"tab":\([0-9]*\).*/\1/p'); r=$(vt login tab="$tab"); vt close tab="$tab" >/dev/null
check "signing in still works after the update" "$(printf '%s' "$r" | grep -q '"result":"signed_in"'; echo $?)" "$(printf '%s' "$r" | cut -c1-80)"
serve "$SRC/tampered"; out=$(/bin/bash "$APP/bin/vault-root" update 2>&1)
check "a tampered release is refused" "$([ "$(ver)" = 0.0.2 ] && printf '%s' "$out" | grep -q 'not signed'; echo $?)" "$(printf '%s' "$out" | tail -1)"
serve "$SRC/other/download/v0.0.4"; out=$(/bin/bash "$APP/bin/vault-root" update 2>&1)
check "a release signed by other keys is refused" "$([ "$(ver)" = 0.0.2 ] && printf '%s' "$out" | grep -q 'not signed'; echo $?)" "$(printf '%s' "$out" | tail -1)"
serve "$TR/download/v0.0.1"; out=$(/bin/bash "$APP/bin/vault-root" update 2>&1)
check "an older signed release is not installed" "$([ "$(ver)" = 0.0.2 ]; echo $?)" "$(printf '%s' "$out" | tail -1)"
out=$(/bin/bash "$APP/setup/apply.sh" --release "$TR/download/v0.0.1" --instance t 2>&1)
check "apply refuses a downgrade outright" "$([ "$(ver)" = 0.0.2 ] && printf '%s' "$out" | grep -q 'not newer'; echo $?)" "$(printf '%s' "$out" | tail -1)"
serve "$TR/download/v0.0.3"; out=$(/bin/bash "$APP/bin/vault-root" update 2>&1)
st=$(vt status)
check "a broken release is rolled back, the old one answers" "$([ "$(ver)" = 0.0.2 ] && printf '%s' "$st" | grep -q '"version":"0.0.2"'; echo $?)" "$(printf '%s' "$out" | grep -iE 'old version|broken' | tr '\n' ' ' | cut -c1-160)"

echo "== self-update in the background"
serve "$TR/download/v0.0.6"
tab=$(vt open url="$SITE/login" | sed -n 's/.*"tab":\([0-9]*\).*/\1/p')
/bin/bash "$APP/bin/vault-root" update --background >/dev/null 2>&1
check "waits while an agent has a tab open and is active" "$([ "$(ver)" = 0.0.2 ]; echo $?)"
vt close tab="$tab" >/dev/null; /bin/bash "$APP/bin/vault-root" updates off >/dev/null; rm -f "$STATE/checked"
/bin/bash "$APP/bin/vault-root" update --background >/dev/null 2>&1
check "updates off: the background check does nothing" "$([ "$(ver)" = 0.0.2 ]; echo $?)"
/bin/bash "$APP/bin/vault-root" updates on >/dev/null; rm -f "$STATE/checked"
/bin/bash "$APP/bin/vault-root" update --background >/dev/null 2>&1
check "with no tab open, the background check updates" "$([ "$(ver)" = 0.0.6 ]; echo $?)" "$(ver)"
check "after a rollback and another update, still the same Chrome copy" "$([ "$(chrome_node)" = "$CH0" ] && [ -x "$APP/chrome/Google Chrome.app/Contents/MacOS/Google Chrome" ]; echo $?)" "$CH0 -> $(chrome_node)"
/bin/bash "$APP/bin/vault-root" update --background >/dev/null 2>&1
check "it checks at most once a day" "$([ -n "$(find "$STATE/checked" -mmin -5)" ] && grep -c 'updated' "$STATE/update.log" | grep -q '^2$'; echo $?)" "$(tail -2 "$STATE/update.log" | tr '\n' ' ')"
out=$(/bin/bash "$APP/bin/vault-root" repair 2>&1); st=$(vt status)
check "repair puts the same version back and keeps every login" "$(printf '%s' "$st" | grep -q '"version":"0.0.6","locked":false,"logins":2'; echo $?)" "$st"
[ "$FAILS" = 0 ] || printf '%s\n' "$out" | tail -8

echo "== the installer, run again"
out=$(as_user env HOME="$UHOME" VAULT_INSTANCE=t /bin/bash "$REPO/install.sh" </dev/null 2>&1); st=$(vt status)
check "run again on the newest version: repairs, every login kept" "$(printf '%s' "$out" | grep -q 'repairing' && printf '%s' "$st" | grep -q '"version":"0.0.6","locked":false,"logins":2'; echo $?)" "$st"

echo "== the password never leaves the vault"
leaks=0
for f in "$DATA/log.jsonl" "$DATA/gateway.out" "$DATA/gateway.err" "$STATE/update.log" "$STATE/update.out"; do [ -f "$f" ] && grep -qF "$TPASS" "$f" && { echo "  found in $f"; leaks=1; }; done
printf '%s' "$OUTS" | grep -qF "$TPASS" && { echo "  found in command output"; leaks=1; }
for f in "$DATA/log.jsonl" "$DATA/gateway.out" "$DATA/gateway.err"; do [ -f "$f" ] && grep -qF "$AKEY" "$f" && { echo "  authenticator key found in $f"; leaks=1; }; done
printf '%s' "$OUTS" | grep -qF "$AKEY" && { echo "  authenticator key found in command output"; leaks=1; }
# The practice page prints its own test password, so Chrome's page cache holds it; everything else must not.
grep -rlF "$TPASS" "$DATA/profile" 2>/dev/null | grep -vE '/(Cache|Code Cache)/' | head -3 | sed 's/^/  found in /' | grep . && leaks=1
check "not in any reply, log or browser file" "$leaks"

echo "== uninstall"
/bin/bash "$APP/bin/vault-root" uninstall --yes >/dev/null 2>&1
left=$(ls -d /Library/AgentVault-t* "/Library/LaunchDaemons/$LABEL.plist" "/Library/LaunchDaemons/$LABEL.update.plist" /usr/local/bin/vault-t 2>/dev/null | grep -vxF -e "$TR" -e "$SRC"; dscl . -read "/Users/$ACCT" >/dev/null 2>&1 && echo "account $ACCT"; dscl . -read "/Groups/$GRP" >/dev/null 2>&1 && echo "group $GRP"; launchctl print "system/$LABEL" >/dev/null 2>&1 && echo "daemon")
check "uninstall leaves nothing" "$([ -z "$left" ]; echo $?)" "$(printf '%s' "$left" | tr '\n' ' ')"
if [ -n "$real_before" ]; then
  real_after=$(as_user /Library/AgentVault/bin/vault status 2>/dev/null | sed -n 's/.*"logins":\([0-9]*\).*/\1/p')
  real_pid_after=$(launchctl print system/club.udayan.agent-vault 2>/dev/null | awk '/^\tpid = /{print $3}')
  check "the real vault was untouched" "$([ "$real_after" = "$real_before" ] && [ "$real_pid_after" = "$real_pid_before" ]; echo $?)" "logins $real_before -> $real_after, gateway pid $real_pid_before -> $real_pid_after"
fi
echo; echo "$PASSES passed, $FAILS failed"
[ "$FAILS" = 0 ]
