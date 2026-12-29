#!/bin/bash
# Builds a Vault release, signs it, checks the signature, and publishes it.
#   tools/release.sh 0.1.0 --notes "what changed"     the real thing: signed with the maker's key (one Touch ID),
#                                                     uploaded to GitHub Releases from a clean, pushed main. The
#                                                     notes also go into the signed manifest, and `vault update`
#                                                     shows them as "What's new": plain words, for the people who use it
#   tools/release.sh 0.0.1 --test <keydir> --out <dir> a test release, signed with throwaway keys, written to <dir>
#                                                     laid out like GitHub (<dir>/latest/download, <dir>/download/v…)
set -euo pipefail
cd "$(dirname "$0")/.."
fail() { echo "release: $*" >&2; exit 1; }
V=${1:-}; [ $# -gt 0 ] && shift
[[ "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "usage: tools/release.sh <x.y.z> [--notes text | --test <keydir> --out <dir>]"
KEYDIR="$HOME/.config/vault-release" OUT='' TEST='' NOTES='' BROKEN=''
while [ $# -gt 0 ]; do
  case "$1" in
    --test) TEST=1; KEYDIR=$2; shift 2 ;;
    --out) OUT=$2; shift 2 ;;
    --notes) NOTES=$2; shift 2 ;;
    --broken) BROKEN=1; shift ;;
    *) fail "unknown option $1" ;;
  esac
done
. tools/node.pin
if [ -z "$TEST" ]; then
  [ -z "$(git status --porcelain)" ] || fail "commit everything first"
  [ "$(git rev-parse --abbrev-ref HEAD)" = main ] || fail "release from main"
  git fetch -q origin main && [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || fail "main is not the same as GitHub's"
  [ -n "$NOTES" ] || fail "give --notes"
else
  [ -n "$OUT" ] || fail "--test needs --out"
fi

B=$(mktemp -d "${TMPDIR:-/tmp}/vault-release.XXXXXX")
# A real release is built from the commit that is on GitHub (git archive), never from loose files in the folder.
# Tests build from the folder as it is.
SRC=$B/src; mkdir -p "$SRC"
if [ -z "$TEST" ]; then COMMIT=$(git rev-parse HEAD); git archive "$COMMIT" | tar -x -C "$SRC"
else COMMIT=test; cp -R gateway cli setup skill addon tools LICENSE release-keys.pub "$SRC/"; fi
mkdir -p "$B/pkg/gateway" "$B/pkg/cli" "$B/pkg/setup" "$B/pkg/skill"
swiftc -O "$SRC/gateway/vaultkey.swift" -o "$B/pkg/gateway/vaultkey"
swiftc -O "$SRC/cli/chrome-setup.swift" -o "$B/pkg/cli/chrome-setup"
cp "$SRC"/gateway/*.mjs "$SRC"/gateway/*.json "$B/pkg/gateway/"; cp "$SRC"/cli/*.mjs "$B/pkg/cli/"
cp "$SRC/setup/apply.sh" "$SRC/setup/vault-root.sh" "$B/pkg/setup/"; cp "$SRC/skill/SKILL.md" "$B/pkg/skill/"
cp "$SRC/LICENSE" "$B/pkg/"; cp -R "$SRC/addon" "$B/pkg/addon"
sed -i '' "s/\"version\": \"[0-9.]*\"/\"version\": \"$V\"/" "$B/pkg/addon/manifest.json"   # so a Chrome that has it loaded starts the new one
if [ -n "$TEST" ]; then   # throwaway keys, made once; the test installer is handed <keydir>.pub
  mkdir -p "$(dirname "$KEYDIR")"; [ -f "$KEYDIR/mldsa.key" ] || "$B/pkg/gateway/vaultkey" release-keygen "$KEYDIR" test > "$KEYDIR.pub"
  cp "$KEYDIR.pub" "$B/pkg/release-keys.pub"
else cp "$SRC/release-keys.pub" "$B/pkg/release-keys.pub"; fi
# Tests only: a release whose gateway can't start, to prove an update that fails is rolled back.
[ -n "$TEST" ] && [ -n "$BROKEN" ] && echo "throw new Error('broken on purpose (test release)');" >> "$B/pkg/gateway/server.mjs"
printf '%s\n' "$V" > "$B/pkg/VERSION"
T=vault-$V.tar.gz
COPYFILE_DISABLE=1 tar --no-mac-metadata --uid 0 --gid 0 -czf "$B/$T" -C "$B/pkg" gateway cli setup skill addon release-keys.pub LICENSE VERSION
SHA=$(shasum -a 256 "$B/$T" | awk '{print $1}')
[[ "${NODE_SIZE:-0}" =~ ^[0-9]+$ ]] || fail "NODE_SIZE in tools/node.pin is not a number"
printf '{"name":"vault","version":"%s","commit":"%s","tarball":"%s","sha256":"%s","min_chrome":"%s","node":{"version":"%s","url":"https://nodejs.org/dist/%s/node-%s-darwin-arm64.tar.gz","sha256":"%s","size":%s}}\n' \
  "$V" "$COMMIT" "$T" "$SHA" "$CHROME_MIN" "$NODE_VERSION" "$NODE_VERSION" "$NODE_VERSION" "$NODE_SHA256" "${NODE_SIZE:-0}" > "$B/manifest.json"
# What is new, in the signed manifest too: `vault update` shows it after the update (cli/update.mjs). plutil writes
# the words in as proper JSON, whatever is in them. Everything that reads the manifest takes single fields by name
# (plutil in vault-root.sh, apply.sh and install.sh), so one more field changes nothing for an older install.
if [ -n "$NOTES" ]; then plutil -insert notes -string "$NOTES" "$B/manifest.json" || fail "could not put the notes into the manifest"; fi
[ "$(plutil -extract version raw -o - "$B/manifest.json")" = "$V" ] && [ "$(plutil -extract sha256 raw -o - "$B/manifest.json")" = "$SHA" ] || fail "the manifest does not read back"
[ -n "$TEST" ] || echo "Touch ID: sign Vault $V, commit ${COMMIT:0:7}, tarball ${SHA:0:12}"
"$B/pkg/gateway/vaultkey" release-sign "$KEYDIR" "$B/manifest.json" > "$B/manifest.sig"
"$B/pkg/gateway/vaultkey" release-verify "$B/pkg/release-keys.pub" "$B/manifest.json" "$B/manifest.sig" >/dev/null || fail "the signature does not check"
[ -n "$TEST" ] || "$B/pkg/gateway/vaultkey" release-verify release-keys.pub "$B/manifest.json" "$B/manifest.sig" >/dev/null || fail "not signed by the keys in the repo"

if [ -n "$TEST" ]; then
  mkdir -p "$OUT/latest/download" "$OUT/download/v$V"
  cp "$B/$T" "$B/manifest.json" "$B/manifest.sig" "$OUT/download/v$V/"
  cp "$B/manifest.json" "$B/manifest.sig" "$OUT/latest/download/"
  echo "test release $V in $OUT"
else
  GH_TOKEN=$(gh auth token --user udayanwalvekar) gh release create "v$V" "$B/$T" "$B/manifest.json" "$B/manifest.sig" \
    --repo udayanwalvekar/vault --title "Vault $V" --notes "$NOTES" --target main
  echo "released $V"
  # The repo's one-line description on GitHub is the README's opening line, so it keeps up as features are added:
  # change that line in the same pull request as the feature, and each release copies it across.
  LINE=$(awk 'NR>1 && NF {print; exit}' README.md); ABOUT="$LINE"
  if [[ -z "$LINE" || "$LINE" =~ ^[[:space:]]*[\[\!\<\#\`\|\>] ]]; then
    echo "release: the README's opening line is not a plain sentence, so the GitHub description was left as it is" >&2
  else
    GH_TOKEN=$(gh auth token --user udayanwalvekar) gh api -X PATCH repos/udayanwalvekar/vault -f description="$ABOUT" >/dev/null \
      && echo "GitHub description: $ABOUT" || echo "release: could not set the GitHub description; set it to: $ABOUT" >&2
  fi
fi
rm -rf "$B"
