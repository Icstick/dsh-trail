#!/usr/bin/env bash
# Print the failing cases of the named test files, one file at a time.
set -u
NODE_BIN="$1"; shift
cd "$(dirname "$0")/.." || exit 1
for f in "$@"; do
  ISO=$(mktemp -d)
  echo "===== $f ====="
  # Isolated per file: a shared hard-coded root leaks state between files and
  # can collide with whatever already lives in /tmp.
  DSH_HOME="$ISO/home" DSH_TRAIL_CONFIG="$ISO/config.toml" DSH_TRAIL_CACHE="$ISO/cache" "$NODE_BIN" --test "$f" 2>&1 | grep -A7 '^not ok' | head -20
  rm -rf "$ISO"
done