#!/bin/sh
# Install dsh-trail without a package manager.
#
#   curl -fsSL https://raw.githubusercontent.com/Icstick/dsh-trail/master/install.sh | sh
#
# Pin a version:   ... | sh -s -- 0.4.0
# Custom prefix:   ... | sh -s -- --prefix "$HOME/.local"
# Remove:          ... | sh -s -- --uninstall
#
# Every archive is checked against the SHA256SUMS.txt published with the same
# release before anything is unpacked. A release that does not ship that file is
# refused, not waved through: curl | sh ends with an executable on PATH, and a
# missing checksum file is exactly the shape an attacker who controls the
# download would give a broken one. --allow-unverified accepts that risk on
# purpose (a release older than the checksum, a mirror that strips it).
set -eu

REPO="Icstick/dsh-trail"
BIN_NAME="dsh-trail"
VERSION="latest"
PREFIX=""
UNINSTALL=0
ALLOW_UNVERIFIED=0

while [ $# -gt 0 ]; do
  case "$1" in
    --prefix) PREFIX="${2:?--prefix needs a value}"; shift 2 ;;
    --uninstall) UNINSTALL=1; shift ;;
    --allow-unverified) ALLOW_UNVERIFIED=1; shift ;;
    -*) echo "unknown option: $1" >&2; exit 2 ;;
    # "v0.5.4" and "0.5.4" both name the same tag; the release URL adds the v.
    *) VERSION="${1#v}"; shift ;;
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
need install

# --- checksums ---------------------------------------------------------------
#
# The release job runs "sha256sum dsh-trail*" over the built assets and publishes
# the result as SHA256SUMS.txt next to them: one "<digest>  <file name>" line per
# asset, or "<digest> *<file name>" for sha256sum's binary mode. Nothing below
# trusts a line further than that shape.

# sums_lookup FILE NAME -> prints the digest SHA256SUMS-style FILE records for NAME
#   0: found
#   1: FILE exists but does not list NAME
#   2: FILE is missing, or a line in it cannot be read as "<digest> <name>"
# Those two refusals are kept apart on purpose: "this release does not list the
# archive" and "this file cannot be read at all" are different accidents, and the
# message the user gets should not have to pretend they are the same one.
sums_lookup() {
  _sl_file="$1"
  _sl_want="$2"
  _sl_hit=""
  if [ ! -f "$_sl_file" ]; then
    echo "checksum file not found: $_sl_file" >&2
    return 2
  fi
  _sl_cr="$(printf '\r')"
  while IFS= read -r _sl_line || [ -n "$_sl_line" ]; do
    _sl_line="${_sl_line%"$_sl_cr"}"
    [ -n "$_sl_line" ] || continue
    case "$_sl_line" in
      *' '*) ;;
      *)
        echo "checksum file is malformed, no separator on: $_sl_line" >&2
        return 2
        ;;
    esac
    _sl_digest="${_sl_line%% *}"
    _sl_name="${_sl_line#* }"
    _sl_name="${_sl_name# }"
    _sl_name="${_sl_name#\*}"
    case "$_sl_digest" in
      *[!0-9a-fA-F]*)
        echo "checksum file is malformed, digest is not hex: $_sl_line" >&2
        return 2
        ;;
    esac
    if [ ${#_sl_digest} -ne 64 ] || [ -z "$_sl_name" ]; then
      echo "checksum file is malformed: $_sl_line" >&2
      return 2
    fi
    _sl_digest="$(printf '%s' "$_sl_digest" | tr 'ABCDEF' 'abcdef')"
    if [ "$_sl_name" = "$_sl_want" ]; then
      if [ -n "$_sl_hit" ] && [ "$_sl_hit" != "$_sl_digest" ]; then
        echo "checksum file lists '$_sl_want' twice with different digests" >&2
        return 2
      fi
      _sl_hit="$_sl_digest"
    fi
  done < "$_sl_file"
  [ -n "$_sl_hit" ] || return 1
  printf '%s\n' "$_sl_hit"
}

# sha256_of FILE -> prints the lowercase SHA256 digest of FILE
#   0: success, 3: no usable tool, or the tool did not answer with a digest
sha256_of() {
  _so_file="$1"
  _so_raw=""
  if command -v sha256sum >/dev/null 2>&1; then
    _so_raw="$(sha256sum "$_so_file")" || return 3
    _so_out="${_so_raw%% *}"
  elif command -v shasum >/dev/null 2>&1; then
    _so_raw="$(shasum -a 256 "$_so_file")" || return 3
    _so_out="${_so_raw%% *}"
  elif command -v openssl >/dev/null 2>&1; then
    _so_raw="$(openssl dgst -sha256 "$_so_file")" || return 3
    _so_out="${_so_raw##*= }"
  else
    echo "no SHA256 tool found (need sha256sum, shasum, or openssl)" >&2
    return 3
  fi
  _so_out="$(printf '%s' "$_so_out" | tr 'ABCDEF' 'abcdef')"
  case "$_so_out" in
    *[!0-9a-f]*) _so_out="" ;;
  esac
  if [ ${#_so_out} -ne 64 ]; then
    echo "could not read a SHA256 digest out of: $_so_raw" >&2
    return 3
  fi
  printf '%s\n' "$_so_out"
}

# check_archive SUMS ARCHIVE ASSET -> 0 when ARCHIVE matches the digest SUMS
# records for ASSET. Anything else prints why and returns 1, so the caller can
# stop before a single byte is unpacked.
check_archive() {
  _ca_sums="$1"
  _ca_file="$2"
  _ca_asset="$3"
  _ca_want=""
  _ca_status=0
  _ca_want="$(sums_lookup "$_ca_sums" "$_ca_asset")" || _ca_status=$?
  if [ "$_ca_status" -ne 0 ]; then
    if [ "$_ca_status" -eq 1 ]; then
      echo "error: $_ca_sums has no entry for $_ca_asset; refusing to install it" >&2
    fi
    return 1
  fi
  _ca_actual="$(sha256_of "$_ca_file")" || {
    echo "error: could not compute the SHA256 of $_ca_file" >&2
    return 1
  }
  if [ "$_ca_want" != "$_ca_actual" ]; then
    echo "error: SHA256 mismatch for $_ca_asset" >&2
    echo "  expected: $_ca_want  (SHA256SUMS.txt)" >&2
    echo "  actual:   $_ca_actual" >&2
    echo "  nothing was unpacked. Do not install this download: check the release" >&2
    echo "  page and your proxy, and whether a stale copy is being served." >&2
    return 1
  fi
  return 0
}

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
SUMS_NAME="SHA256SUMS.txt"
SUMS_URL="https://github.com/$REPO/releases/download/v${VERSION}/${SUMS_NAME}"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM

echo "Downloading $ASSET ($VERSION)..."
# -w keeps the status even though -f turns a 404 into exit 22: "this release
# never built that platform" and "the network failed" are different answers.
ARCHIVE_CODE="000"
ARCHIVE_ERROR=0
ARCHIVE_CODE="$(curl -fsSL -o "$TMP/$ASSET" -w '%{http_code}' "$URL")" || ARCHIVE_ERROR=$?
[ -n "$ARCHIVE_CODE" ] || ARCHIVE_CODE="000"
if [ "$ARCHIVE_ERROR" -ne 0 ]; then
  if [ "$ARCHIVE_CODE" = "404" ]; then
    echo "error: release v$VERSION does not publish $ASSET (that platform may not have been built)" >&2
  else
    echo "error: could not download $URL (curl exit $ARCHIVE_ERROR, HTTP $ARCHIVE_CODE)" >&2
  fi
  exit 1
fi

# Verify before anything is created on disk: a failure here has to leave the
# prefix exactly as it was, with no directory and no half-written binary in it.
SUMS="$TMP/$SUMS_NAME"
echo "Checking $ASSET against $SUMS_NAME ($VERSION)..."
SUMS_CODE="000"
SUMS_ERROR=0
# -w keeps the HTTP status even though -f turns a 404 into exit 22: without it
# "the release does not publish it" and "GitHub returned 500" read the same.
SUMS_CODE="$(curl -fsSL -o "$SUMS" -w '%{http_code}' "$SUMS_URL")" || SUMS_ERROR=$?
[ -n "$SUMS_CODE" ] || SUMS_CODE="000"
if [ "$SUMS_ERROR" -eq 0 ]; then
  check_archive "$SUMS" "$TMP/$ASSET" "$ASSET" || exit 1
elif [ "$ALLOW_UNVERIFIED" -eq 1 ]; then
  echo "warning: could not use $SUMS_NAME for v$VERSION (curl exit $SUMS_ERROR), installing an unverified download" >&2
  echo "warning: --allow-unverified was given, so the archive is taken on trust" >&2
else
  if [ "$SUMS_ERROR" -eq 22 ]; then
    echo "error: release v$VERSION does not publish $SUMS_NAME (HTTP $SUMS_CODE), so $ASSET cannot be verified" >&2
  else
    echo "error: could not download $SUMS_URL (curl exit $SUMS_ERROR, HTTP $SUMS_CODE), so $ASSET cannot be verified" >&2
  fi
  echo "error: refusing to install an unverified archive; nothing was unpacked" >&2
  echo "  If this release predates the checksum file and you accept the risk, re-run" >&2
  echo "  the same command with --allow-unverified." >&2
  exit 1
fi

# Unpack into its own directory: the archive is still sitting in $TMP, and a
# find over $TMP would happily pick the .tar.gz itself as "the binary".
echo "Extracting $ASSET"
STAGE="$TMP/stage"
mkdir -p "$STAGE"
tar -xzf "$TMP/$ASSET" -C "$STAGE"
# The archive names the binary after its target; the command should not change
# name with the platform it came from.
BUILT="$(find "$STAGE" -maxdepth 2 -type f -perm -u+x -name "$BIN_NAME-*" | head -n 1)"
[ -n "$BUILT" ] || { echo "no $BIN_NAME executable inside $ASSET" >&2; exit 1; }

echo "Installing to $BIN_DIR"
mkdir -p "$BIN_DIR"
install -m 0755 "$BUILT" "$TARGET_BIN"
# Nothing else goes into $PREFIX/bin: it is a PATH directory, not a package
# directory, and a stray LICENSE or config example there is someone else's to
# clean up later.

echo "  \$ dsh-trail --version"
"$TARGET_BIN" --version

echo ""
echo "dsh-trail $VERSION installed to $TARGET_BIN"
case ":${PATH}:" in
  *":$BIN_DIR:"*) echo "Run: dsh-trail doctor" ;;
  *) echo "Add $BIN_DIR to PATH, then run: dsh-trail doctor" ;;
esac
