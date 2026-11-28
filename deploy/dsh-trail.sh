#!/usr/bin/env bash
# Generic launcher for dsh-trail (SEA binary, bundled CLI, source, or PATH).
# Override DSH_HOME / DSH_TRAIL_CONFIG / DSH_TRAIL_CACHE as needed.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export DSH_HOME="${DSH_HOME:-$HOME/.dsh}"

if [[ -x "$here/../dist/dsh-trail" ]]; then
  exec "$here/../dist/dsh-trail" "$@"
elif [[ -f "$here/../dist/dsh-trail.mjs" ]]; then
  exec node "$here/../dist/dsh-trail.mjs" "$@"
elif [[ -f "$here/../src/main.mjs" ]]; then
  exec node "$here/../src/main.mjs" "$@"
elif command -v dsh-trail >/dev/null 2>&1; then
  exec "$(command -v dsh-trail)" "$@"
else
  echo "dsh-trail: no executable found (checked dist/dsh-trail, dist/dsh-trail.mjs, src/main.mjs, PATH)" >&2
  exit 1
fi
