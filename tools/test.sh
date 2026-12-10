#!/bin/bash
# Every check that needs no administrator: build vaultkey, then encryption, release signatures, authenticator codes, codes between
# two Macs, the Chrome sorter,
# and the gateway against a fake website. Uses Node from NODE (default: node on PATH; the release pins Node 26).
set -euo pipefail
cd "$(dirname "$0")/.."
NODE=${NODE:-node}
swiftc -O gateway/vaultkey.swift -o gateway/vaultkey
T=$(mktemp -d "${TMPDIR:-/tmp}/vault-test.XXXXXX")
fail=0
TEST_DIR=$T/k "$NODE" test/vaultkey.mjs || fail=1
TEST_DIR=$T/r "$NODE" test/release.mjs || fail=1
"$NODE" test/totp.mjs || fail=1
TEST_DIR=$T/c "$NODE" test/codes.mjs || fail=1
"$NODE" test/sites.mjs || fail=1
TEST_DIR=$T/g "$NODE" test/run.mjs "$@" || fail=1
rm -rf "$T"
[ $fail = 0 ] && echo "ALL CHECKS PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
