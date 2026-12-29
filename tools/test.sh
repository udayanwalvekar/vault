#!/bin/bash
# Every check that needs no administrator: build vaultkey, then encryption, release signatures, authenticator codes, codes between
# two Macs, the Chrome sorter, the update screen (with the real setup scripts run in a stand-in Mac),
# and the gateway against a fake website and fake forms (ID numbers, a checkout, an address). Uses Node from NODE (default: node on PATH; the release pins Node 26).
# Each runs with its own folder and ports, as many at the same time as half this Mac's cores (AT_ONCE); what each said is
# printed at the end.
set -euo pipefail
cd "$(dirname "$0")/.."
NODE=${NODE:-node}
swiftc -O gateway/vaultkey.swift -o gateway/vaultkey & swiftc -O cli/chrome-setup.swift -o cli/chrome-setup; wait $!
T=$(mktemp -d /tmp/vt.XXXXXX)   # short: a Mac's socket paths stop at 103 characters
names=(); pids=()
AT_ONCE=${AT_ONCE:-$(( $(sysctl -n hw.ncpu) / 2 ))}   # more than this and a busy Mac makes the timed checks unsure
run() { while [ "$(jobs -rp | wc -l)" -ge "$AT_ONCE" ]; do sleep 0.3; done; local n=$1; shift; names+=("$n"); ( "$@" ) > "$T/$n.log" 2>&1 & pids+=($!); }
for p in 1 2 3 4 5; do run "gateway-$p" env PART=$p TEST_DIR="$T/g$p" "$NODE" test/run.mjs "$@"; done
run hostile env TEST_DIR="$T/h" "$NODE" test/hostile.mjs
run attach env TEST_DIR="$T/d" "$NODE" test/attach.mjs
run answers env TEST_DIR="$T/n" "$NODE" test/answers.mjs
run numbers env TEST_DIR="$T/nu" "$NODE" test/numbers.mjs
run items env TEST_DIR="$T/it" "$NODE" test/items.mjs
run import-details env TEST_DIR="$T/im" "$NODE" test/import-details.mjs   # a real Chrome, hidden, saves a made-up card and address; the import reads them
for p in 1 2 3 4 5 6 7; do run "chrome-$p" env PART=$p TEST_DIR="$T/a$p" "$NODE" test/chrome.mjs; done
run outside env TEST_DIR="$T/o" "$NODE" test/outside.mjs
run vaultkey env TEST_DIR="$T/k" "$NODE" test/vaultkey.mjs
run release env TEST_DIR="$T/r" "$NODE" test/release.mjs
run totp "$NODE" test/totp.mjs
run codes env TEST_DIR="$T/c" "$NODE" test/codes.mjs
run sites "$NODE" test/sites.mjs
run owner "$NODE" test/owner.mjs
run agents "$NODE" test/agents.mjs
for p in 1 2 3; do run "screen-$p" env PART=$p TEST_DIR="$T/s$p" "$NODE" test/screen.mjs; done
GC="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"; [ -x "$GC" ] || GC=''   # in a profile of its own, out of sight
run update env CHROME="$GC" TEST_DIR="$T/u" "$NODE" test/update.mjs
fail=0
for i in "${!pids[@]}"; do
  if wait "${pids[$i]}"; then ok=passed; else ok=FAILED; fail=1; fi
  echo "== ${names[$i]}: $ok"; cat "$T/${names[$i]}.log"
done
rm -rf "$T"
[ $fail = 0 ] && echo "ALL CHECKS PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
