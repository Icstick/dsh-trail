#!/usr/bin/env bash
# Launcher for cloud-server: the Host here lives under ~/.dsh-kokonoe on port 3080.
# Override DSH_HOME to point at another instance (e.g. ~/.dsh).
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export DSH_HOME="${DSH_HOME:-$HOME/.dsh-kokonoe}"
export DSH_TRAIL_CONFIG="${DSH_TRAIL_CONFIG:-$here/config.toml}"
exec node "$here/src/main.mjs" "$@"
