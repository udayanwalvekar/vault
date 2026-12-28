#!/bin/bash
# Vault installer. Paste into Terminal:
#   curl -fsSL https://raw.githubusercontent.com/udayanwalvekar/vault/main/install.sh | bash
# It asks for your Mac password (or Touch ID) once, then downloads the newest release as administrator and sets up
# the walled-off vault account. Run it again any time: it updates, or repairs what is there. Remove with: vault uninstall
# Like any installer, a first install trusts GitHub: its signature check runs with the program it downloaded, so it
# proves the download is whole and matches the keys below, not who made it. From then on the installed copy checks
# every update against the keys below, which only the maker's Touch ID can sign with.
#
# Needs: a Mac with Apple silicon on macOS 26 or newer, and Google Chrome in /Applications.
# Everything that runs as administrator is in this file and handed to sudo whole, so nothing in a folder another
# program could change runs as root. No EXIT trap: on macOS's bash 3.2 a trap makes a cut-short download exit 0.
set -euo pipefail

# The maker's public keys. Every release must carry signatures from both, or nothing is installed. A first install
# pins these; every update after that must be signed by them.
read -r -d '' KEYS <<'KEYS' || true
# Vault release keys: ML-DSA-65 (post-quantum) + P-256. A release installs only if both signatures check.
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
KEYS

say() { printf '  %s\n' "$*"; }
stop() { say "$*" >&2; exit 1; }

[ "$(uname -s)" = Darwin ] || stop "Vault runs on macOS only."
[ "$(uname -m)" = arm64 ] || stop "Vault needs a Mac with Apple silicon (its encryption lives in the chip's Secure Enclave)."
MAJOR=$(sw_vers -productVersion | cut -d. -f1)
[ "$MAJOR" -ge 26 ] || stop "Vault needs macOS 26 or newer (for its post-quantum encryption). This Mac has $(sw_vers -productVersion)."
[ -d "/Applications/Google Chrome.app" ] || stop "Vault needs Google Chrome in /Applications: its own browser is a copy of it."
[ "$(id -u)" != 0 ] || stop "Run this as yourself, not with sudo. It asks for your password when it needs it."
INST=${VAULT_INSTANCE:-}   # tests only: a second copy, which reads its releases from a folder root owns
case "$INST" in ''|[a-z]|[a-z][a-z0-9]|[a-z][a-z0-9][a-z0-9]) ;; *) stop "VAULT_INSTANCE must be a short lowercase name." ;; esac

echo
say "Vault: your agents sign in to websites with your saved passwords and"
say "authenticator codes, without ever seeing them."
echo
if [ -f "/Library/AgentVault${INST:+-$INST}/config" ]; then
  # An agent running this again must not make the Mac ask out of nowhere (an agent's own shell has no terminal).
  [ -n "$INST" ] || { : </dev/tty; } 2>/dev/null || stop "Vault is already installed here, and updates itself. Updating or repairing it now asks for the owner's Mac password or Touch ID, so it runs only in their own Terminal. Nothing was asked and nothing changed."
  say "Vault is already installed here: this updates it, or repairs it if it is the newest."
else
  say "As administrator (your Mac password or Touch ID, once), this will:"
  say "  - download the newest Vault release and check it is signed by its maker"
  say "  - make a hidden account, _agentvault${INST:+_$INST}, that nobody logs in to: the vault and its browser live there"
  say "  - install the program in /Library/AgentVault${INST:+-$INST}, with its own copies of Node.js and Google Chrome"
  say "  - start it at boot, and check once a day for a newer release signed by its maker"
  say "  - add the vault command to /usr/local/bin"
  say "  - tell your agents about it: a skill, a short note and one small check in Claude Code and Codex, in your own"
  say "    account (no administrator needed), so they use Vault at a login page by themselves. vault nudges off undoes it"
  say ""
  say "  macOS may then ask to let your terminal app \"administer your computer\": that is for making the hidden"
  say "  account, so allow it. A \"Verifying Google Chrome\" window may also show for a moment, for Vault's own copy."
  say ""
  say "  Then one question: bring in your Chrome passwords? If you say yes, macOS asks for your Mac password once more."
  say "  After that your agents sign in, and Vault updates itself, without asking you."
fi
echo

read -r -d '' ROOT <<'ROOT' || true
set -euo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME=/var/root
cd /; umask 022
INST=$1 KEYS=$2
fail() { echo "  $*" >&2; exit 1; }
APP=/Library/AgentVault${INST:+-$INST}
if [ -n "$INST" ]; then
  # A test copy: releases and keys only from a folder that root owns and nobody else can write.
  T=/Library/AgentVault-testrel
  [ -d "$T" ] && [ ! -L "$T" ] && [ -z "$(find "$T" \( ! -user root -o -perm -g+w -o -perm -o+w \) -print -quit)" ] || fail "no root-owned test releases in $T"
  RELEASES=file://$T PROTO='=file' KEYS=$(cat "$T/keys.pub")
else
  RELEASES=https://github.com/udayanwalvekar/vault/releases PROTO='=https'
fi
# Installed already: its own root-owned updater does it (a newer signed release, or a repair).
if [ -f "$APP/config" ] && [ "$(stat -f %u "$APP/config")" = 0 ] && [ -f "$APP/bin/vault-root" ] && [ "$(stat -f %u "$APP/bin/vault-root")" = 0 ]; then
  exec /bin/bash "$APP/bin/vault-root" update --or-repair
fi
# A first install (or a vault from before releases): download into a folder only root can open, check, apply.
D=$(mktemp -d /Library/.AgentVault-download.XXXXXX)
trap 'rm -rf "$D"' EXIT
get() { curl -q -fsSL --proto "$PROTO" --proto-redir '=https' --max-time 900 -o "$2" "$1"; }
get "$RELEASES/latest/download/manifest.json" "$D/manifest.json" && get "$RELEASES/latest/download/manifest.sig" "$D/manifest.sig" || fail "Could not reach $RELEASES."
V=$(plutil -extract version raw -o - "$D/manifest.json" 2>/dev/null || true)
[[ "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "The newest release has no proper version."
get "$RELEASES/download/v$V/vault-$V.tar.gz" "$D/vault-$V.tar.gz" || fail "Could not download Vault $V."
[ "$(shasum -a 256 "$D/vault-$V.tar.gz" | awk '{print $1}')" = "$(plutil -extract sha256 raw -o - "$D/manifest.json")" ] || fail "The download does not match its manifest. Nothing was installed."
printf '%s\n' "$KEYS" > "$D/keys.pub"
mkdir "$D/x"; tar -xzf "$D/vault-$V.tar.gz" -C "$D/x" --no-same-owner setup/apply.sh gateway/vaultkey
"$D/x/gateway/vaultkey" release-verify "$D/keys.pub" "$D/manifest.json" "$D/manifest.sig" >/dev/null || fail "Vault $V is not signed by its maker's keys. Nothing was installed."
echo "  Vault $V downloaded."
/bin/bash "$D/x/setup/apply.sh" --release "$D" --keys "$D/keys.pub" ${INST:+--instance "$INST"}
ROOT
/usr/bin/sudo /bin/bash -c "$ROOT" vault-setup "$INST" "$KEYS" </dev/null || stop "Setup stopped. Its last line above says why."

APP=/Library/AgentVault${INST:+-$INST}
SOCK=/Library/AgentVault${INST:+-$INST}-run/gateway.sock
# Your agents: the skill that explains Vault, and what makes them use it by themselves (a note in front of every
# Claude Code and Codex chat, and a check in Claude Code). Only where Claude Code or Codex lives, never over a skill
# you wrote yourself. vault nudges off takes the note and the check out again.
if [ -z "$INST" ]; then
  for base in "$HOME/.claude/skills" "$HOME/.codex/skills"; do
    [ -d "$(dirname "$base")" ] || continue
    d=$base/vault
    if [ -e "$d" ] && [ ! -e "$d/.from-vault" ]; then say "Skipped the agents' skill in $d: one is already there."; continue; fi
    mkdir -p "$d" && cp "$APP/skill/SKILL.md" "$d/SKILL.md" && : > "$d/.from-vault"
  done
  # (An installer newer than the release it installs finds no such file, and skips this.)
  if [ -f "$APP/cli/agents.mjs" ]; then VAULT_APP="$APP" "$APP/node" "$APP/cli/agents.mjs" sync </dev/null || true; fi
fi

# The welcome, and the offer to bring in your Chrome passwords. Only when someone is watching.
if [ -t 1 ] && { : </dev/tty; } 2>/dev/null; then
  VAULT_APP="$APP" VAULT_SOCK="$SOCK" "$APP/node" "$APP/cli/setup.mjs" welcome </dev/tty || stty sane </dev/tty 2>/dev/null || true
else
  VAULT_APP="$APP" VAULT_SOCK="$SOCK" "$APP/node" "$APP/cli/setup.mjs" welcome </dev/null || true
fi
