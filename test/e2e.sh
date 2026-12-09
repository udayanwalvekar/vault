#!/bin/bash
# End to end: the real installer, then the installed product, on a second test copy of Vault (vault-t: its own
# account, folders and daemons) that never touches a real vault. Test releases are signed with throwaway keys.
# Two Mac password / Touch ID prompts: the installer's, then the checks that need administrator.
#   test/e2e.sh
set -euo pipefail
cd "$(dirname "$0")/.."
W=$(mktemp -d "${TMPDIR:-/tmp}/vault-e2e.XXXXXX")
K=$W/keys
for v in 0.0.1 0.0.2 0.0.6; do tools/release.sh "$v" --test "$K" --out "$W/rel" >/dev/null; done
tools/release.sh 0.0.3 --test "$K" --out "$W/rel" --broken >/dev/null
cp "$W/rel/download/v0.0.1/manifest.json" "$W/rel/download/v0.0.1/manifest.sig" "$W/rel/latest/download/"   # the installer gets 0.0.1
tools/release.sh 0.0.4 --test "$W/otherkeys" --out "$W/other" >/dev/null
mkdir "$W/tampered"; cp "$W/rel/download/v0.0.6/"* "$W/tampered/"
sed -i '' 's/"version":"0.0.6"/"version":"0.0.7"/' "$W/tampered/manifest.json"   # changed after signing
echo "== the real installer, as a person would run it"
VAULT_INSTANCE=t VAULT_RELEASES="file://$W/rel" VAULT_TEST_KEYS="$K.pub" bash install.sh
echo
rc=0; /usr/bin/sudo /bin/bash test/e2e-root.sh "$W" || rc=$?
rm -rf "$W" "$HOME/.config/vault/seen-version"
exit $rc
