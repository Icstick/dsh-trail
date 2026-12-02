#!/usr/bin/env bash
# Run every test file on its own under a given node binary and print the ones that
# are not clean. Useful when the full run is red but a single file is green: it
# separates "this file is broken" from "this file breaks some other file".
#
#   scripts/audit-node-version.sh "$(which node)"
#   scripts/audit-node-version.sh ~/tooling/node-v22.20.0-linux-x64/bin/node
set -u
NODE_BIN="$1"
cd "$(dirname "$0")/.." || exit 1
echo "pwd: $(pwd)"
count=0
for f in test/*.test.mjs; do
  count=$((count+1))
  ISO=$(mktemp -d)
  out=$(DSH_HOME=$ISO/h DSH_TRAIL_CONFIG=$ISO/c.toml DSH_TRAIL_CACHE=$ISO/c "$NODE_BIN" --test "$f" 2>&1 | grep -E '^# (pass|fail|cancelled)' | tr '\n' ' ')
  case "$out" in
    *'fail 0'*'cancelled 0'*) ;;
    *) echo "$(basename "$f") :: ${out:-NO OUTPUT}" ;;
  esac
  rm -rf "$ISO"
done
echo "files checked: $count"