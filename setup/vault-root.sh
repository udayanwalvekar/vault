#!/bin/bash
# Vault's owner commands, run as root through sudo by `vault add | import | list | remove | unlock | update |
# updates on|off | repair | uninstall`, and every hour by the self-update job (`update --background`).
# Installed as /Library/AgentVault/bin/vault-root, owned by root, so nothing running as you can change it.
set -euo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
umask 022
fail() { echo "vault: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || fail "run through sudo"
APP=$(cd "$(dirname "$0")/.." && pwd -P)
[ -f "$APP/config" ] && [ "$(stat -f %u "$APP/config")" = 0 ] || fail "$APP is not an installed vault"
. "$APP/config"

admin() { sudo -u "$ACCT" env VAULT_DIR="$DATA" HOME="$DATA/home" "$APP/node" "$APP/cli/vault-admin.mjs" "$@"; }
log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >> "$STATE/update.log"; }
stop() {
  if launchctl print "system/$1" >/dev/null 2>&1; then
    launchctl bootout "system/$1" 2>/dev/null || true
    for _ in $(seq 1 30); do launchctl print "system/$1" >/dev/null 2>&1 || break; sleep 0.5; done
  fi
}
newer() {   # is version $1 above $2?
  local a1 a2 a3 b1 b2 b3
  IFS=. read -r a1 a2 a3 <<<"$1"; IFS=. read -r b1 b2 b3 <<<"$2"
  [ "$a1" -gt "$b1" ] && return 0; [ "$a1" -lt "$b1" ] && return 1
  [ "$a2" -gt "$b2" ] && return 0; [ "$a2" -lt "$b2" ] && return 1
  [ "$a3" -gt "$b3" ]
}
chrome_version() { plutil -extract CFBundleShortVersionString raw -o - "$1/Contents/Info.plist" 2>/dev/null || true; }

update() {
  mkdir -p "$STATE"; chmod 700 "$STATE"
  if [ "${1:-}" = --background ]; then
    [ -f "$STATE/updates-off" ] && return 0
    [ -n "$(find "$STATE/checked" -mmin -1200 2>/dev/null)" ] && return 0   # once a day is enough
    # Never in the middle of an agent's work: only with no tab open, or after 30 minutes with no command.
    local s tabs idle
    s=$(VAULT_SOCK="$RUN/gateway.sock" "$APP/node" "$APP/cli/vault.mjs" status 2>/dev/null || true)
    tabs=$(printf '%s' "$s" | sed -n 's/.*"tabs":\([0-9]*\).*/\1/p'); idle=$(printf '%s' "$s" | sed -n 's/.*"idle":\([0-9]*\).*/\1/p')
    if [ "${tabs:-0}" -gt 0 ] && [ "${idle:-0}" -lt 1800 ]; then return 0; fi
  fi
  if ! mkdir "$STATE/lock" 2>/dev/null; then
    [ -n "$(find "$STATE/lock" -maxdepth 0 -mmin +60 2>/dev/null)" ] || { echo "Another update is running."; return 0; }
    touch "$STATE/lock"   # left by an update that was cut off (a shutdown): take it over
  fi
  W=$(mktemp -d "$STATE/dl.XXXXXX")
  trap 'rm -rf "$W"; rmdir "$STATE/lock" 2>/dev/null || true' EXIT
  local proto='=https'; [ -n "$INST" ] && proto='=https,file'   # a test copy reads its releases from a folder
  get() { curl -fsSL --proto "$proto" --proto-redir '=https' --max-time 600 -A vault-updater -o "$2" "$1"; }
  if ! get "$RELEASES/latest/download/manifest.json" "$W/manifest.json" || ! get "$RELEASES/latest/download/manifest.sig" "$W/manifest.sig"; then
    log "could not reach $RELEASES"; fail "could not reach $RELEASES"
  fi
  touch "$STATE/checked"
  if ! "$APP/gateway/vaultkey" release-verify "$APP/release-keys.pub" "$W/manifest.json" "$W/manifest.sig" >/dev/null 2>&1; then
    log "refused: the latest release is not signed by Vault's maker"; fail "the latest release is not signed by Vault's maker, so it was not installed"
  fi
  local v cur
  v=$(plutil -extract version raw -o - "$W/manifest.json" 2>/dev/null || true); cur=$(cat "$APP/VERSION")
  [[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "the latest release has no proper version"
  if newer "$v" "$cur"; then
    get "$RELEASES/download/v$v/vault-$v.tar.gz" "$W/vault-$v.tar.gz" || { log "could not download $v"; fail "could not download $v"; }
    [ "$(shasum -a 256 "$W/vault-$v.tar.gz" | awk '{print $1}')" = "$(plutil -extract sha256 raw -o - "$W/manifest.json")" ] \
      || { log "refused $v: the download does not match its signed manifest"; fail "the download does not match its signed manifest"; }
    # The new release's own apply step runs (it is signed); it checks everything again against the pinned keys.
    mkdir "$W/x"; tar -xzf "$W/vault-$v.tar.gz" -C "$W/x" --no-same-owner setup/apply.sh
    if /bin/bash "$W/x/setup/apply.sh" --release "$W" ${INST:+--instance "$INST"}; then log "updated $cur -> $v"; else log "update to $v failed; $cur kept"; return 1; fi
  elif [ "$(chrome_version "/Applications/Google Chrome.app")" != "$(chrome_version "$APP/chrome/Google Chrome.app")" ]; then
    # Chrome updated itself: give the vault's browser the same fixes.
    cp "$APP/setup/apply.sh" "$W/apply.sh"
    if /bin/bash "$W/apply.sh" --release "$APP/release" --repair ${INST:+--instance "$INST"}; then log "browser updated to $(chrome_version "$APP/chrome/Google Chrome.app")"; else log "browser update failed"; return 1; fi
  else
    echo "Vault $cur is the newest."
  fi
}

cmd=${1:-}; [ $# -gt 0 ] && shift
case "$cmd" in
  add)
    [ $# -ge 2 ] || fail "usage: vault add https://site.example you@example.com [label]"
    printf 'Password for %s on %s (not shown): ' "$2" "$1" >/dev/tty
    IFS= read -rs secret </dev/tty || secret=''; printf '\n' >/dev/tty
    [ -n "$secret" ] || fail "no password typed; nothing saved"
    printf '%s' "$secret" | admin add "$1" "$2" ${3:+"$3"}; secret=''
    ;;
  list|unlock) admin "$cmd" ;;
  remove) [ $# -eq 2 ] || fail "usage: vault remove https://site.example you@example.com"; admin remove "$1" "$2" ;;
  import)
    # Chrome's list and key are read as you (macOS asks you once), decrypted in memory and piped straight to the
    # vault account. Nothing touches the disk on the way, and nothing is printed but counts.
    [ "${SUDO_USER:-}" = "$OWNER" ] || fail "run vault import from $OWNER's account"
    OWNER_HOME=$(dscl . -read "/Users/$OWNER" NFSHomeDirectory | awk '{print $2}')
    echo "macOS will ask once to let Vault read Chrome's passwords: type your Mac password, then Allow."
    sudo -u "$OWNER" env HOME="$OWNER_HOME" "$APP/node" "$APP/cli/sites.mjs" --export \
      | sudo -u "$OWNER" env HOME="$OWNER_HOME" "$APP/node" "$APP/cli/import-chrome.mjs" \
      | admin import
    ;;
  update) update "${1:-}" ;;
  updates)
    mkdir -p "$STATE"
    case "${1:-}" in
      on) rm -f "$STATE/updates-off"; echo "Self-updates are on." ;;
      off) touch "$STATE/updates-off"; echo "Self-updates are off. vault update still updates when you ask." ;;
      *) fail "usage: vault updates on|off" ;;
    esac
    ;;
  repair)
    W=$(mktemp -d /Library/.AgentVault-repair.XXXXXX); trap 'rm -rf "$W"' EXIT
    cp "$APP/setup/apply.sh" "$W/apply.sh"
    /bin/bash "$W/apply.sh" --release "$APP/release" --repair ${INST:+--instance "$INST"}
    ;;
  uninstall)
    if [ -n "$INST" ] && [ "${1:-}" = --yes ]; then ok=DELETE   # test copies only
    else printf 'This deletes Vault and every password in it. Type DELETE to go on: ' >/dev/tty; IFS= read -r ok </dev/tty || ok=''; fi
    [ "$ok" = DELETE ] || fail "stopped; nothing changed"
    stop "$LABEL"; stop "$LABEL.update"
    rm -f "/Library/LaunchDaemons/$LABEL.plist" "/Library/LaunchDaemons/$LABEL.update.plist"
    L=/usr/local/bin/$LINK
    if [ -L "$L" ] && [ "$(readlink "$L")" = "$APP/bin/vault" ]; then rm -f "$L"; fi
    dseditgroup -o edit -d "$OWNER" -t user "$USERS_GROUP" 2>/dev/null || true
    dscl . -delete "/Users/$ACCT" 2>/dev/null || true
    dscl . -delete "/Groups/$ACCT" 2>/dev/null || true
    dscl . -delete "/Groups/$USERS_GROUP" 2>/dev/null || true
    rm -rf "$DATA" "$RUN" "$STATE" "$APP"
    echo "Vault is removed, with every password that was in it."
    ;;
  *) fail "owner commands: add, import, list, remove, unlock, update, updates on|off, repair, uninstall" ;;
esac
