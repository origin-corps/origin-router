#!/usr/bin/env bash
# OriginRouter installer (macOS / Linux)
# Usage: curl -fsSL https://raw.githubusercontent.com/origin-corps/origin-router/main/install.sh | bash
#
# Installs the portable build from the release, verified against the .sha256
# published next to it. No package registry and no admin rights.

set -euo pipefail

REPO="origin-corps/origin-router"
API="https://api.github.com/repos/${REPO}/releases/latest"

echo "==> Installing OriginRouter"

# ── the portable build: no registry, no admin rights ──────────────────────────
# The release ships a native build per architecture: the unsuffixed names are
# the x64 builds, the arm64 builds carry an -arm64 suffix (on macOS the
# unsuffixed name is also built on an ARM runner today, and the same bytes
# are published under the explicit -mac-arm64 name). Detect this machine and
# prefer its native asset, falling back to the unsuffixed one for releases
# that predate the arm64 assets.
case "$(uname -s)" in
  Darwin) LEGACY_ASSET="OriginRouter-mac-portable.zip"; ARM64_ASSET="OriginRouter-mac-arm64-portable.zip"; TARGET="$HOME/Applications/OriginRouter" ;;
  Linux)  LEGACY_ASSET="OriginRouter-linux-portable.zip"; ARM64_ASSET="OriginRouter-linux-arm64-portable.zip"; TARGET="$HOME/.local/opt/origin-router" ;;
  *)
    echo "This script installs on macOS and Linux. On Windows use install.ps1." >&2
    exit 1
    ;;
esac

case "$(uname -m)" in
  arm64|aarch64) ARCH="arm64" ;;
  *)             ARCH="x64" ;;
esac
if [ "$ARCH" = "arm64" ]; then
  CANDIDATES="$ARM64_ASSET $LEGACY_ASSET"
else
  CANDIDATES="$LEGACY_ASSET"
fi

echo "==> Looking for the latest release"
RELEASE_JSON="$(curl -fsSL "$API")"
ASSET=""
URL=""
for CANDIDATE in $CANDIDATES; do
  URL="$(printf '%s' "$RELEASE_JSON" | grep -o '"browser_download_url": *"[^"]*'"$CANDIDATE"'"' | head -1 | cut -d'"' -f4)"
  if [ -n "$URL" ]; then
    ASSET="$CANDIDATE"
    break
  fi
done
if [ -z "$URL" ]; then
  echo "No portable build for this platform/architecture found in the latest release." >&2
  exit 1
fi
if [ "$ASSET" != "$ARM64_ASSET" ] && [ "$ARCH" = "arm64" ]; then
  echo "    No $ARM64_ASSET in this release - using $ASSET instead"
fi
SHA_URL="$(printf '%s' "$RELEASE_JSON" | grep -o '"browser_download_url": *"[^"]*'"$ASSET"'.sha256"' | head -1 | cut -d'"' -f4)"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "==> Downloading $(basename "$URL")"
curl -fsSL "$URL" -o "$TMP/$ASSET"

if [ -n "$SHA_URL" ]; then
  echo "==> Verifying the checksum"
  EXPECTED="$(curl -fsSL "$SHA_URL" | awk '{print $1}' | tr 'A-Z' 'a-z')"
  if command -v sha256sum >/dev/null 2>&1; then
    ACTUAL="$(sha256sum "$TMP/$ASSET" | awk '{print $1}')"
  else
    ACTUAL="$(shasum -a 256 "$TMP/$ASSET" | awk '{print $1}')"
  fi
  if [ "$EXPECTED" != "$ACTUAL" ]; then
    echo "The checksum does not match - the download was damaged. Nothing was installed." >&2
    exit 1
  fi
  echo "    SHA256 matches"
fi

echo "==> Unpacking into $TARGET"
mkdir -p "$TARGET"
unzip -oq "$TMP/$ASSET" -d "$TARGET"
chmod +x "$TARGET/originrouter" 2>/dev/null || true

echo
echo "Done. Start it with:"
echo "  $TARGET/originrouter"
echo "Dashboard: http://localhost:20128/dashboard"
echo "Your keys and settings live in $HOME/.or"
