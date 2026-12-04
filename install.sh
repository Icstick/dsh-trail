#!/bin/sh
# Install dsh-trail without a package manager.
#
#   curl -fsSL https://raw.githubusercontent.com/Icstick/dsh-trail/master/install.sh | sh
#
# Pin a version:   ... | sh -s -- 0.4.0
# Custom prefix:   ... | sh -s -- --prefix "$HOME/.local"
# Remove:          ... | sh -s -- --uninstall
set -eu

REPO="Icstick/dsh-trail"
BIN_NAME="dsh-trail"
VERSION="latest"
PREFIX=""
UNINSTALL=0

while [ $# -gt 0 ]; do
  case "$1" in
    --prefix) PREFIX="${2:?--prefix needs a value}"; shift 2 ;;
    --uninstall) UNINSTALL=1; shift ;;
    -*) echo "unknown option: $1" >&2; exit 2 ;;
    *) VERSION="$1"; shift ;;
  esac
done

[ -n "$PREFIX" ] || PREFIX="$HOME/.local"
BIN_DIR="$PREFIX/bin"
TARGET_BIN="$BIN_DIR/$BIN_NAME"

if [ "$UNINSTALL" -eq 1 ]; then
  rm -f "$TARGET_BIN"
  echo "removed $TARGET_BIN"
  exit 0
fi

case "$(uname -s)" in
  Linux)  OS="linux" ;;
  Darwin) OS="darwin" ;;
  *) echo "unsupported OS: $(uname -s)" >&2; exit 1 ;;
esac

case "$(uname -m)" in
  x86_64|amd64) ARCH="x64" ;;
  arm64|aarch64) ARCH="arm64" ;;
  *) echo "unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac

TARGET="${OS}-${ARCH}"

need() {
  command -v "$1" >/dev/null 2>&1 || { echo "missing required command: $1" >&2; exit 1; }
}
need curl
need tar
need mktemp

if [ "$VERSION" = "latest" ]; then
  echo "Resolving the latest release..."
  # No jq assumed: the tag is the first "tag_name" value in the payload.
  VERSION="$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" \
    | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' \
    | head -n 1)"
  VERSION="${VERSION#v}"
  [ -n "$VERSION" ] || { echo "could not resolve the latest release" >&2; exit 1; }
fi

ASSET="dsh-trail-${TARGET}.tar.gz"
URL="https://github.com/$REPO/releases/download/v${VERSION}/${ASSET}"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM

echo "Downloading $ASSET ($VERSION)..."
curl -fsSL "$URL" -o "$TMP/$ASSET"

echo "Extracting to $BIN_DIR"
mkdir -p "$BIN_DIR"
# Unpack into its own directory: the archive is still sitting in $TMP, and a
# find over $TMP would happily pick the .tar.gz itself as "the binary".
STAGE="$TMP/stage"
mkdir -p "$STAGE"
tar -xzf "$TMP/$ASSET" -C "$STAGE"
# The archive names the binary after its target; the command should not change
# name with the platform it came from.
BUILT="$(find "$STAGE" -maxdepth 2 -type f -perm -u+x -name "$BIN_NAME-*" | head -n 1)"
[ -n "$BUILT" ] || { echo "no $BIN_NAME executable inside $ASSET" >&2; exit 1; }
install -m 0755 "$BUILT" "$TARGET_BIN"
for extra in config.example.toml LICENSE; do
  { [ -f "$STAGE/$extra" ] && cp "$STAGE/$extra" "$BIN_DIR/"; } || true
done

echo "  \$ dsh-trail --version"
"$TARGET_BIN" --version

echo ""
echo "dsh-trail $VERSION installed to $TARGET_BIN"
case ":${PATH}:" in
  *":$BIN_DIR:"*) echo "Run: dsh-trail doctor" ;;
  *) echo "Add $BIN_DIR to PATH, then run: dsh-trail doctor" ;;
esac
