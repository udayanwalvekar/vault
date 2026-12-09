#!/bin/bash
# Vault installer. Paste into Terminal:
#   curl -fsSL https://raw.githubusercontent.com/udayanwalvekar/vault/main/install.sh | bash
# It downloads the newest signed release, checks it, then asks for your Mac password (or Touch ID) once to set up
# the walled-off vault account. Run it again any time: it repairs or updates. Remove with: vault uninstall
#
# Needs: a Mac with Apple silicon on macOS 26 or newer, and Google Chrome in /Applications.
# There is deliberately no EXIT trap: on macOS's bash 3.2 a trap makes a cut-short download exit 0.
set -euo pipefail

REPO=udayanwalvekar/vault
INST=${VAULT_INSTANCE:-}            # tests only: a second copy under its own names
RELEASES=https://github.com/$REPO/releases
if [ -n "$INST" ] && [ -n "${VAULT_RELEASES:-}" ]; then RELEASES=$VAULT_RELEASES; fi

# The maker's public keys. Every release must carry signatures from both, or nothing is installed.
read -r -d '' KEYS <<'KEYS' || true
# Vault release keys: ML-DSA-65 (post-quantum) + P-256. A release installs only if both signatures check.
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
KEYS

say() { printf '  %s\n' "$*"; }
stop() { say "$*" >&2; [ -n "${TMP:-}" ] && rm -rf "$TMP"; exit 1; }

[ "$(uname -s)" = Darwin ] || stop "Vault runs on macOS only."
[ "$(uname -m)" = arm64 ] || stop "Vault needs a Mac with Apple silicon (its encryption lives in the chip's Secure Enclave)."
MAJOR=$(sw_vers -productVersion | cut -d. -f1)
[ "$MAJOR" -ge 26 ] || stop "Vault needs macOS 26 or newer (for its post-quantum encryption). This Mac has $(sw_vers -productVersion)."
[ -d "/Applications/Google Chrome.app" ] || stop "Vault needs Google Chrome in /Applications: its own browser is a copy of it."
[ "$(id -u)" != 0 ] || stop "Run this as yourself, not with sudo. It asks for your password when it needs it."

SFX=${INST:+-$INST}
APP=/Library/AgentVault$SFX
TMP=$(mktemp -d "${TMPDIR:-/tmp}/vault-install.XXXXXX")
get() { curl -fsSL --proto '=https,file' --proto-redir '=https' --max-time 600 -o "$2" "$1"; }

echo
say "Vault: your agents sign in to websites with your saved passwords, without ever seeing one."
echo
get "$RELEASES/latest/download/manifest.json" "$TMP/manifest.json" || stop "Could not reach $RELEASES."
get "$RELEASES/latest/download/manifest.sig" "$TMP/manifest.sig" || stop "Could not reach $RELEASES."
V=$(plutil -extract version raw -o - "$TMP/manifest.json" 2>/dev/null || true)
case "$V" in [0-9]*.[0-9]*.[0-9]*) ;; *) stop "The newest release has no proper version." ;; esac
get "$RELEASES/download/v$V/vault-${V}.tar.gz" "$TMP/vault-${V}.tar.gz" || stop "Could not download Vault $V."
[ "$(shasum -a 256 "$TMP/vault-${V}.tar.gz" | awk '{print $1}')" = "$(plutil -extract sha256 raw -o - "$TMP/manifest.json")" ] \
  || stop "The download does not match its manifest. Nothing was installed."
if [ -n "$INST" ] && [ -n "${VAULT_TEST_KEYS:-}" ]; then cp "$VAULT_TEST_KEYS" "$TMP/keys.pub"; else printf '%s\n' "$KEYS" > "$TMP/keys.pub"; fi
mkdir "$TMP/x"; tar -xzf "$TMP/vault-${V}.tar.gz" -C "$TMP/x" setup/apply.sh gateway/vaultkey
"$TMP/x/gateway/vaultkey" release-verify "$TMP/keys.pub" "$TMP/manifest.json" "$TMP/manifest.sig" >/dev/null \
  || stop "Vault $V is not signed by its maker's keys. Nothing was installed."
say "Vault $V downloaded, and its signatures check."
echo
say "Next, as administrator (your Mac password or Touch ID, once), it will:"
say "  - make a hidden account, _agentvault${INST:+_$INST}, that nobody logs in to: the vault and its browser live there"
say "  - install the program in $APP (with its own copies of Node.js and Google Chrome)"
say "  - start it at boot, and check once a day for a newer release signed by its maker"
say "  - add the vault command to /usr/local/bin"
echo
ARGS=(--release "$TMP" --keys "$TMP/keys.pub")
if [ -n "$INST" ]; then ARGS+=(--instance "$INST" --releases "$RELEASES"); fi
/usr/bin/sudo /bin/bash "$TMP/x/setup/apply.sh" "${ARGS[@]}" </dev/null || stop "Setup stopped. Nothing else was changed after the step above."

# Your agents' skill: how to use Vault. Only where Claude Code or Codex lives, never over one you wrote yourself.
if [ -z "$INST" ]; then
  for base in "$HOME/.claude/skills" "$HOME/.codex/skills"; do
    [ -d "$(dirname "$base")" ] || continue
    d=$base/vault
    if [ -e "$d" ] && [ ! -e "$d/.from-vault" ]; then say "Skipped the agents' skill in $d: one is already there."; continue; fi
    mkdir -p "$d" && cp "$APP/skill/SKILL.md" "$d/SKILL.md" && : > "$d/.from-vault"
  done
fi
rm -rf "$TMP"

# The welcome, and the offer to bring in your Chrome passwords. Only when someone is watching.
if [ -t 1 ] && { : </dev/tty; } 2>/dev/null; then
  VAULT_APP="$APP" VAULT_SOCK="/Library/AgentVault$SFX-run/gateway.sock" "$APP/node" "$APP/cli/setup.mjs" welcome </dev/tty || stty sane </dev/tty 2>/dev/null || true
else
  VAULT_APP="$APP" VAULT_SOCK="/Library/AgentVault$SFX-run/gateway.sock" "$APP/node" "$APP/cli/setup.mjs" welcome </dev/null || true
fi
