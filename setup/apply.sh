#!/bin/bash
# Puts a signed Vault release in place, as root. The first install, every update and `vault repair` come through here.
#   apply.sh --release <dir> [--keys <file>] [--instance <name>] [--releases <url>] [--repair]
# <dir> holds manifest.json, manifest.sig and the tarball the manifest names.
#
# Nothing changes unless the manifest's two signatures check against the pinned keys (an installed vault's own; on a
# first install, the keys the installer carries), the tarball matches the manifest, the version is newer (the same
# only with --repair), and Node.js and Google Chrome carry their makers' signatures (Chrome's checked before the vault's
# copy gets its own name). If the new gateway doesn't answer with every login still there, the old version is put back.
#
# What it makes: a hidden account (_agentvault) nobody logs in to, and a group with only you in it;
# /Library/AgentVault (the program, root-owned), /Library/AgentVault-data (the vault, the browser profile and the
# log: the vault account only), /Library/AgentVault-run (the socket agents talk to: the vault account and your
# group), /Library/AgentVault-update (self-update state: root only); two launch daemons (the gateway, and the
# hourly check for a signed update); and the `vault` command in /usr/local/bin.
set -euo pipefail
# Root's own home and a neutral folder: nothing from the owner's home (~/.curlrc, ~/.magic) may steer what root does.
export PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME=/var/root
cd /
umask 022
fail() { echo "Vault: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || fail "run as root"

REL='' KEYS_ARG='' INST='' RELEASES_ARG='' REPAIR=''
while [ $# -gt 0 ]; do
  case "$1" in
    --release) REL=$2; shift 2 ;;
    --keys) KEYS_ARG=$2; shift 2 ;;
    --instance) INST=$2; shift 2 ;;
    --releases) RELEASES_ARG=$2; shift 2 ;;
    --repair) REPAIR=1; shift ;;
    *) fail "unknown option $1" ;;
  esac
done
[ -n "$REL" ] || fail "--release <dir> is required"
[[ -z "$INST" || "$INST" =~ ^[a-z][a-z0-9]{0,11}$ ]] || fail "bad instance name"

# A second, test copy uses its own names everywhere (--instance test), so it never touches the real one.
SFX=${INST:+-$INST}
APP=/Library/AgentVault$SFX
CONFIG=$APP/config
if [ -f "$CONFIG" ]; then
  [ "$(stat -f %u "$CONFIG")" = 0 ] || fail "$CONFIG is not owned by root"
  . "$CONFIG"
else
  OWNER=${SUDO_USER:-}
  [ -n "$OWNER" ] && [ "$OWNER" != root ] || fail "run the installer from your own account (it asks for sudo itself)"
  ACCT=_agentvault${INST:+_$INST}
  USERS_GROUP=_agentvaultusers${INST:+_$INST}
  DATA=/Library/AgentVault$SFX-data
  RUN=/Library/AgentVault$SFX-run
  STATE=/Library/AgentVault$SFX-update
  LABEL=club.udayan.agent-vault${INST:+.$INST}
  LINK=vault${INST:+-$INST}
  RELEASES=https://github.com/udayanwalvekar/vault/releases
  if [ -n "$INST" ]; then RELEASES=file:///Library/AgentVault-testrel; fi   # tests only: a folder only root can write
fi
PLIST=/Library/LaunchDaemons/$LABEL.plist
UPLIST=/Library/LaunchDaemons/$LABEL.update.plist
CHROME_APP="/Applications/Google Chrome.app"
GOOGLE_TEAM=EQHXZ8M8AV
NODE_TEAM=HX7739G8FX

team_of() { codesign -dv "$1" 2>&1 | awk -F= '/^TeamIdentifier=/{print $2}'; }
chrome_version() { plutil -extract CFBundleShortVersionString raw -o - "$1/Contents/Info.plist" 2>/dev/null || echo 0; }
version_lt() {   # is dotted version $1 below $2? (any number of parts)
  local IFS=.; local -a a=($1) b=($2); local i
  for i in 0 1 2 3; do
    [ "${a[i]:-0}" -lt "${b[i]:-0}" ] && return 0
    [ "${a[i]:-0}" -gt "${b[i]:-0}" ] && return 1
  done
  return 1
}
field() { plutil -extract "$1" raw -o - "$2" 2>/dev/null; }
sha() { shasum -a 256 "$1" | awk '{print $1}'; }
links_inside() {   # does every link in folder $1 point to something inside it? (Chrome's own app has a few, all inside)
  local d l t; d=$(cd "$1" && pwd -P) || return 1
  while IFS= read -r -d '' l; do
    t=$(readlink -f "$l" 2>/dev/null || true)
    case "$t" in "$d"/*) ;; *) return 1 ;; esac
  done < <(find "$d" -type l -print0)
}
newer() {   # is version $1 above $2?
  local a1 a2 a3 b1 b2 b3
  IFS=. read -r a1 a2 a3 <<<"$1"; IFS=. read -r b1 b2 b3 <<<"$2"
  [ "$a1" -gt "$b1" ] && return 0; [ "$a1" -lt "$b1" ] && return 1
  [ "$a2" -gt "$b2" ] && return 0; [ "$a2" -lt "$b2" ] && return 1
  [ "$a3" -gt "$b3" ]
}
free_id() {   # a number from 450-499 used by no user and no group
  local n
  for n in $(seq 450 499); do
    if [ -z "$(dscl . -search /Users UniqueID "$n" 2>/dev/null)" ] && [ -z "$(dscl . -search /Groups PrimaryGroupID "$n" 2>/dev/null)" ]; then echo "$n"; return 0; fi
  done
  return 1
}
stop() {
  if launchctl print "system/$1" >/dev/null 2>&1; then
    launchctl bootout "system/$1" 2>/dev/null || true
    for _ in $(seq 1 30); do launchctl print "system/$1" >/dev/null 2>&1 || break; sleep 0.5; done
  fi
}
status_of() { VAULT_SOCK="$RUN/gateway.sock" "$1/node" "$1/cli/vault.mjs" status 2>/dev/null || true; }

STAGE=$(mktemp -d /Library/.AgentVault-stage.XXXXXX)   # root only (mktemp makes it 700)
trap 'rm -rf "$STAGE"' EXIT

echo "1/6 checking the release"
for f in manifest.json manifest.sig; do [ -f "$REL/$f" ] || fail "the release is missing $f"; cp "$REL/$f" "$STAGE/$f"; done
V=$(field version "$STAGE/manifest.json" || true)
[[ "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "the release has no proper version"
TARBALL=vault-$V.tar.gz
[ -f "$REL/$TARBALL" ] || fail "the release is missing $TARBALL"
cp "$REL/$TARBALL" "$STAGE/$TARBALL"
[ "$(sha "$STAGE/$TARBALL")" = "$(field sha256 "$STAGE/manifest.json")" ] || fail "the download does not match its manifest. Nothing changed."
mkdir "$STAGE/src"
if [ -f "$CONFIG" ] && [ -f "$APP/release-keys.pub" ]; then
  # Installed: the root-owned checker and the keys pinned at install. Checked before anything is unpacked.
  "$APP/gateway/vaultkey" release-verify "$APP/release-keys.pub" "$STAGE/manifest.json" "$STAGE/manifest.sig" >/dev/null \
    || fail "this release is not signed by Vault's maker. Nothing changed."
  tar -xzf "$STAGE/$TARBALL" -C "$STAGE/src" --no-same-owner
  CUR=$(cat "$APP/VERSION" 2>/dev/null || echo 0.0.0)
  if newer "$V" "$CUR"; then :; elif [ -n "$REPAIR" ] && [ "$V" = "$CUR" ]; then :; else fail "$V is not newer than the installed $CUR. Nothing changed."; fi
else
  # First install (or a vault from before releases): the keys the installer carries. Like any installer, this
  # first step trusts the download; every update after it needs the maker's signature.
  [ -n "$KEYS_ARG" ] && [ -f "$KEYS_ARG" ] || fail "no release keys to check against"
  cp "$KEYS_ARG" "$STAGE/keys.pub"
  tar -xzf "$STAGE/$TARBALL" -C "$STAGE/src" --no-same-owner
  "$STAGE/src/gateway/vaultkey" release-verify "$STAGE/keys.pub" "$STAGE/manifest.json" "$STAGE/manifest.sig" >/dev/null \
    || fail "this release is not signed by Vault's maker. Nothing changed."
fi
[ -z "$(find "$STAGE/src" -type l)" ] || fail "the release contains links. Nothing changed."
for f in gateway/server.mjs gateway/vaultkey cli/vault.mjs cli/vault-admin.mjs cli/chrome-setup setup/apply.sh setup/vault-root.sh skill/SKILL.md addon/manifest.json release-keys.pub; do
  [ -f "$STAGE/src/$f" ] || fail "the release is missing $f. Nothing changed."
done
file "$STAGE/src/gateway/vaultkey" | grep -q 'Mach-O 64-bit executable arm64' || fail "vaultkey is not an Apple silicon program. Nothing changed."

echo "2/6 Node.js and Google Chrome, each with its maker's signature"
mkdir -p "$STAGE/app/bin" "$STAGE/app/setup" "$STAGE/app/release"
NV=$(field node.version "$STAGE/manifest.json"); NURL=$(field node.url "$STAGE/manifest.json"); NSHA=$(field node.sha256 "$STAGE/manifest.json")
[[ "$NURL" == https://nodejs.org/dist/* ]] || fail "the release names Node.js from somewhere other than nodejs.org"
if [ -x "$APP/node" ] && [ "$("$APP/node" --version 2>/dev/null)" = "$NV" ]; then
  cp "$APP/node" "$STAGE/app/node"
else
  curl -q -fsSL --proto '=https' --max-time 900 -o "$STAGE/node.tar.gz" "$NURL" || fail "could not download Node.js. Nothing changed."
  [ "$(sha "$STAGE/node.tar.gz")" = "$NSHA" ] || fail "the Node.js download does not match. Nothing changed."
  NB=$(basename "$NURL" .tar.gz)
  tar -xzf "$STAGE/node.tar.gz" -C "$STAGE" --no-same-owner "$NB/bin/node"
  mv "$STAGE/$NB/bin/node" "$STAGE/app/node"; rm -rf "$STAGE/node.tar.gz" "${STAGE:?}/$NB"
fi
codesign --verify --strict "$STAGE/app/node" && [ "$(team_of "$STAGE/app/node")" = "$NODE_TEAM" ] || fail "Node.js is not the signed Node.js build. Nothing changed."
[ -d "$CHROME_APP" ] || fail "Google Chrome is not in /Applications. Install it, then run this again."
# The vault's browser never goes back to an older Chrome than the one it has, or than the release's signed minimum:
# /Applications is writable by your account, so an old (still Google-signed) Chrome could be put there.
MINC=$(field min_chrome "$STAGE/manifest.json" || echo 0); SYSC=$(chrome_version "$CHROME_APP")
# The vault's copy goes by its own name. Under Chrome's own name (com.google.Chrome), macOS took the hidden browser for
# yours and handed it links you clicked in WhatsApp, Slack or Terminal, so they never opened (16 Dec 2026). Renaming
# means re-sealing the app's outer layer ourselves; Google's signed program inside (framework, helpers) stays as it is.
CHROME_ID="$LABEL.chrome"
bundle_id() { plutil -extract CFBundleIdentifier raw -o - "$1/Contents/Info.plist" 2>/dev/null; }
google_inside() { [ "$(team_of "$1/Contents/Frameworks/Google Chrome Framework.framework")" = "$GOOGLE_TEAM" ]; }
google_chrome_ok() { codesign --verify --deep --strict "$1" 2>/dev/null && [ "$(team_of "$1")" = "$GOOGLE_TEAM" ]; }   # Google's build, untouched
vault_chrome_ok() {   # the vault's renamed copy: our name, our seal unbroken since, Google's signed program inside
  [ "$(bundle_id "$1")" = "$CHROME_ID" ] && codesign --verify --deep --strict "$1" 2>/dev/null && google_inside "$1"
}
OWNC="$APP/chrome/Google Chrome.app"; KEEP_CHROME=''; FROM="$CHROME_APP"
if [ -d "$OWNC" ] && ! version_lt "$(chrome_version "$OWNC")" "$SYSC"; then
  # The vault's own copy is as new as the one in /Applications, or newer: keep that very copy (it moves across at the
  # swap). A new copy would make macOS check Chrome again, in a "Verifying Google Chrome" window, at every update.
  if links_inside "$APP/chrome" && vault_chrome_ok "$OWNC"; then KEEP_CHROME=1
  elif links_inside "$APP/chrome" && google_chrome_ok "$OWNC"; then FROM="$OWNC"   # a copy from before the rename: rename a clone of it
  elif version_lt "$SYSC" "$(chrome_version "$OWNC")"; then fail "the vault's own Chrome is damaged and the one in /Applications is older. Update Chrome, then run vault repair."
  fi
fi
if [ -n "$KEEP_CHROME" ]; then
  version_lt "$(chrome_version "$OWNC")" "$MINC" && fail "Google Chrome is older than $MINC. Update Chrome, then run this again."
  echo "  (keeping the vault's own Chrome $(chrome_version "$OWNC"))"
else
  version_lt "$(chrome_version "$FROM")" "$MINC" && fail "Google Chrome is older than $MINC. Update Chrome, then run this again."
  NEWC="$STAGE/app/chrome/Google Chrome.app"
  mkdir -p "$STAGE/app/chrome"; cp -Rc "$FROM" "$STAGE/app/chrome/"   # a copy-on-write clone: no extra disk until Chrome updates
  xattr -cr "$NEWC"                                                   # Finder and provenance tags fail the strict check
  google_chrome_ok "$NEWC" || fail "Chrome is not Google's signed build. Nothing changed."
  plutil -replace CFBundleIdentifier -string "$CHROME_ID" "$NEWC/Contents/Info.plist" \
    && codesign --force --sign - --identifier "$CHROME_ID" "$NEWC" 2>/dev/null && vault_chrome_ok "$NEWC" \
    || fail "could not give the vault's Chrome its own name. Nothing changed."
fi
while IFS= read -r -d '' l; do   # no link may point outside the staged copy
  t=$(readlink -f "$l" 2>/dev/null || true)
  case "$t" in "$STAGE"/*) ;; *) fail "refusing a link that leaves the install: $l" ;; esac
done < <(find "$STAGE/app" -type l -print0)

echo "3/6 the program, version $V"
cp -R "$STAGE/src/gateway" "$STAGE/src/cli" "$STAGE/src/skill" "$STAGE/src/addon" "$STAGE/app/"
cp "$STAGE/src/setup/apply.sh" "$STAGE/src/setup/vault-root.sh" "$STAGE/app/setup/"
cp "$STAGE/src/setup/vault-root.sh" "$STAGE/app/bin/vault-root"
if [ -f "$STAGE/keys.pub" ]; then cp "$STAGE/keys.pub" "$STAGE/app/release-keys.pub"   # a first install pins the installer's keys
else cp "$STAGE/src/release-keys.pub" "$STAGE/app/release-keys.pub"; fi                  # an update signed by them may carry new ones
cp "$STAGE/manifest.json" "$STAGE/manifest.sig" "$STAGE/$TARBALL" "$STAGE/app/release/"   # for vault repair
printf '%s\n' "$V" > "$STAGE/app/VERSION"
printf '#!/bin/bash\nVAULT_APP=%q VAULT_SOCK=%q exec %q --disable-sigusr1 %q "$@"\n' "$APP" "$RUN/gateway.sock" "$APP/node" "$APP/cli/vault.mjs" > "$STAGE/app/bin/vault"
for k in OWNER ACCT USERS_GROUP DATA RUN STATE LABEL LINK RELEASES INST; do printf '%s=%q\n' "$k" "${!k}"; done > "$STAGE/app/config"
chown -R root:wheel "$STAGE/app"; chmod -R a-st,go-w "$STAGE/app"
chmod 755 "$STAGE/app/bin/vault" "$STAGE/app/bin/vault-root" "$STAGE/app/gateway/vaultkey" "$STAGE/app/cli/chrome-setup" "$STAGE/app/node"
chmod 600 "$STAGE/app/config"

echo "4/6 the vault account and your group"
if ! dscl . -read "/Groups/$ACCT" PrimaryGroupID >/dev/null 2>&1; then
  ID=$(free_id) || fail "no free account number between 450 and 499"
  dscl . -create "/Groups/$ACCT"; dscl . -create "/Groups/$ACCT" PrimaryGroupID "$ID"; dscl . -create "/Groups/$ACCT" RealName "Agent Vault"
fi
GID=$(dscl . -read "/Groups/$ACCT" PrimaryGroupID | awk '{print $2}')
if ! dscl . -read "/Users/$ACCT" UniqueID >/dev/null 2>&1; then
  UIDN=$GID; [ -z "$(dscl . -search /Users UniqueID "$UIDN" 2>/dev/null)" ] || UIDN=$(free_id)
  dscl . -create "/Users/$ACCT"; dscl . -create "/Users/$ACCT" UniqueID "$UIDN"
fi
# Each setting is written only if it isn't already right: changing an account makes macOS ask "Terminal would like to
# administer your computer", which an update or a repair has no reason to cause (and a background update can't answer).
attr() { dscl . -read "/Users/$ACCT" "$1" 2>/dev/null | sed "1s/^[^ ]*$1://" | tr -d '\n' | sed 's/^ *//'; }
set_attr() { [ "$(attr "$1")" = "$2" ] || dscl . -create "/Users/$ACCT" "$1" "$2"; }
set_attr PrimaryGroupID "$GID"
set_attr UserShell /usr/bin/false
set_attr NFSHomeDirectory "$DATA/home"
set_attr RealName "Agent Vault"
set_attr Password '*'
set_attr IsHidden 1
if ! dscl . -read "/Groups/$USERS_GROUP" PrimaryGroupID >/dev/null 2>&1; then
  UG=$(free_id) || fail "no free group number between 450 and 499"
  dscl . -create "/Groups/$USERS_GROUP"; dscl . -create "/Groups/$USERS_GROUP" PrimaryGroupID "$UG"; dscl . -create "/Groups/$USERS_GROUP" RealName "Agent Vault users"
fi
dsmemberutil checkmembership -U "$OWNER" -G "$USERS_GROUP" 2>/dev/null | grep -q 'is a member' || dseditgroup -o edit -a "$OWNER" -t user "$USERS_GROUP"

echo "5/6 put in place"
bootstrap_gw() {   # launchd can refuse for a moment right after a stop: try for 10 seconds
  local i; for i in $(seq 1 10); do launchctl bootstrap system "$PLIST" 2>/dev/null && return 0; sleep 1; done
  launchctl bootstrap system "$PLIST"
}
answers() {   # wait up to a minute for the gateway to answer, with version $1 (or any version if empty)
  local i; for i in $(seq 1 60); do
    OUT=$(status_of "$APP")
    if [ -n "$1" ]; then printf '%s' "$OUT" | grep -q "\"version\":\"$1\"" && return 0
    else printf '%s' "$OUT" | grep -q '"logins":' && return 0; fi
    sleep 1
  done
  return 1
}
rollback() {
  echo "The new version did not answer with every login (before: ${BEFORE:-none}, after: ${AFTER:-none}). Its last errors:" >&2
  tail -5 "$DATA/gateway.err" >&2 2>/dev/null || true
  if [ -d "$STAGE/old" ]; then
    echo "Putting the old version back." >&2
    stop "$LABEL"; rm -rf "$STAGE/failed"
    if [ -e "$APP" ]; then mv "$APP" "$STAGE/failed" || true; fi
    if [ -n "$KEEP_CHROME" ] && [ ! -e "$STAGE/old/chrome" ]; then   # the kept Chrome goes back with the old version
      for c in "$STAGE/failed/chrome" "$STAGE/app/chrome"; do if [ -e "$c" ]; then mv "$c" "$STAGE/old/chrome" || true; break; fi; done
    fi
    mv "$STAGE/old" "$APP"
    bootstrap_gw || true
    if answers "$(cat "$APP/VERSION" 2>/dev/null || true)"; then echo "The old version is running again." >&2
    else echo "The old version did not answer either. Run: vault repair" >&2; fi
  fi
  exit 1
}
BEFORE=$(status_of "$APP" | sed -n 's/.*"logins":\([0-9]*\).*/\1/p')
AFTER=''
stop "$LABEL"
if [ -d "$APP" ]; then mv "$APP" "$STAGE/old"; fi
{ [ -z "$KEEP_CHROME" ] || mv "$STAGE/old/chrome" "$STAGE/app/chrome"; } && mv "$STAGE/app" "$APP" || rollback
# From here on, anything that goes wrong puts the old version back.
# Folders: made and handed over the first time; after that only their own owner and mode are set, never anything
# inside them (the vault account could have put links there).
mkfolder() {   # path owner group mode
  if [ ! -e "$1" ]; then mkdir "$1" && chown "$2:$3" "$1" && chmod "$4" "$1"; return; fi
  [ -d "$1" ] && [ ! -L "$1" ] || return 1
  chown "$2:$3" "$1" && chmod "$4" "$1"
}
# $DATA/home sits inside a folder the vault account owns, so once it exists root leaves it alone (no link games).
{ mkfolder "$DATA" "$ACCT" "$ACCT" 700 && { [ -e "$DATA/home" ] || mkfolder "$DATA/home" "$ACCT" "$ACCT" 700; } &&
  mkfolder "$RUN" "$ACCT" "$USERS_GROUP" 750 && mkfolder "$STATE" root wheel 700; } || rollback
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>UserName</key><string>$ACCT</string>
  <key>ProgramArguments</key><array><string>$APP/node</string><string>$APP/gateway/server.mjs</string></array>
  <key>EnvironmentVariables</key><dict>
    <key>HOME</key><string>$DATA/home</string>
    <key>VAULT_DIR</key><string>$DATA</string>
    <key>VAULT_SOCK</key><string>$RUN/gateway.sock</string>
    <key>VAULT_SOCK_GROUP</key><string>1</string>
    <key>VAULT_CHROME</key><string>$APP/chrome/Google Chrome.app/Contents/MacOS/Google Chrome</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>Umask</key><integer>63</integer>
  <key>StandardOutPath</key><string>$DATA/gateway.out</string>
  <key>StandardErrorPath</key><string>$DATA/gateway.err</string>
</dict></plist>
EOF
{ chown root:wheel "$PLIST" && chmod 644 "$PLIST"; } || rollback
bootstrap_gw || rollback

echo "6/6 checking the new version answers"
OUT=''
answers "$V" || rollback
AFTER=$(printf '%s' "$OUT" | sed -n 's/.*"logins":\([0-9]*\).*/\1/p')
if [ -n "$BEFORE" ] && [ "${AFTER:-0}" -lt "$BEFORE" ]; then rollback; fi

# The hourly self-update check. Its plist never changes, and it is never restarted here, because an update runs
# inside it.
if [ ! -f "$UPLIST" ]; then
  cat > "$UPLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL.update</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$APP/bin/vault-root</string><string>update</string><string>--background</string></array>
  <key>StartInterval</key><integer>3600</integer>
  <key>RunAtLoad</key><false/>
  <key>StandardOutPath</key><string>$STATE/update.out</string>
  <key>StandardErrorPath</key><string>$STATE/update.out</string>
</dict></plist>
EOF
  chown root:wheel "$UPLIST"; chmod 644 "$UPLIST"
fi
launchctl print "system/$LABEL.update" >/dev/null 2>&1 || launchctl bootstrap system "$UPLIST" || echo "Note: the self-update job did not start; vault repair starts it."

# The command, where every shell already looks, unless something else already has the name.
L=/usr/local/bin/$LINK
if [ -L "$L" ] && [ "$(readlink "$L")" = "$APP/bin/vault" ]; then :
elif [ ! -e "$L" ] && [ ! -L "$L" ]; then mkdir -p /usr/local/bin && ln -s "$APP/bin/vault" "$L" || echo "Note: could not add $L; Vault's command is $APP/bin/vault"
else echo "Note: $L is another program, so Vault's command is $APP/bin/vault"
fi
# The owner's agents follow the new version: the skill, and the note and check that make them use Vault by themselves
# (cli/agents.mjs). Done as the owner, never as root, in the owner's own files; whatever happens there, the update stands.
if [ -z "$INST" ] && [ -n "${OWNER:-}" ] && [ "$OWNER" != root ] && id "$OWNER" >/dev/null 2>&1; then
  OWNER_HOME=$(dscl . -read "/Users/$OWNER" NFSHomeDirectory 2>/dev/null | awk '{print $2}') || OWNER_HOME=''
  if [ -n "$OWNER_HOME" ] && [ -d "$OWNER_HOME" ] && [ -f "$APP/cli/agents.mjs" ]; then
    ( cd / && sudo -u "$OWNER" env HOME="$OWNER_HOME" VAULT_APP="$APP" "$APP/node" "$APP/cli/agents.mjs" sync --quiet </dev/null >/dev/null 2>&1 ) || true
  fi
fi
echo "Vault $V is in place: ${AFTER:-0} saved logins."
