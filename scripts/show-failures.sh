#!/usr/bin/env bash
# Print the failing cases of the named test files, one file at a time.
set -u
NODE_BIN="$1"; shift
cd "$(dirname "$0")/.." || exit 1
for f in "$@"; do
  ISO=$(mktemp -d)
  echo "===== $f ====="
  DSH_HOME="/tmp/x1" DSH_TRAIL_CONFIG="/tmp/x1/c.toml" DSH_TRAIL_CACHE="/tmp/x1/c" "$NODE_BIN" --test "$f" 2>&1 | grep -A7 '^not ok' | head -20
  rm -rf "$ISO"
done