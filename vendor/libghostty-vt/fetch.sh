#!/usr/bin/env bash
set -euo pipefail

# Fetches the official prebuilt libghostty-vt XCFramework (MIT license)
# and verifies its SHA-256 checksum against the official release manifest.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VERSION="1.1.0"
ARCHIVE="ghostty-vt-${VERSION}.xcframework.zip"
URL="https://release.files.ghostty.org/libghostty-vt/${VERSION}/${ARCHIVE}"
EXPECTED_SHA256="b5f38b438b152a9814ecb17b97b8303e61a56533613034f4486af4395def236a"

DIST_DIR="${SCRIPT_DIR}/dist"
MARKER="${DIST_DIR}/.version"

if [[ -f "${MARKER}" ]] && [[ "$(cat "${MARKER}")" == "${VERSION}" ]]; then
  echo "libghostty-vt ${VERSION} already present in ${DIST_DIR}"
  exit 0
fi

TMP_DIR="$(mktemp -d "${SCRIPT_DIR}/.fetch.XXXXXX")"
trap 'rm -rf "${TMP_DIR}"' EXIT

echo "Downloading libghostty-vt ${VERSION} (${ARCHIVE})..."
curl -fL --retry 3 --retry-delay 2 -o "${TMP_DIR}/${ARCHIVE}" "${URL}"

if command -v shasum >/dev/null 2>&1; then
  ACTUAL_SHA256="$(shasum -a 256 "${TMP_DIR}/${ARCHIVE}" | awk '{print $1}')"
elif command -v sha256sum >/dev/null 2>&1; then
  ACTUAL_SHA256="$(sha256sum "${TMP_DIR}/${ARCHIVE}" | awk '{print $1}')"
else
  echo "error: neither shasum nor sha256sum found" >&2
  exit 1
fi

if [[ "${ACTUAL_SHA256}" != "${EXPECTED_SHA256}" ]]; then
  echo "error: SHA-256 mismatch for ${ARCHIVE}" >&2
  echo "  expected: ${EXPECTED_SHA256}" >&2
  echo "  actual:   ${ACTUAL_SHA256}" >&2
  exit 1
fi

echo "SHA-256 verified (${ACTUAL_SHA256}). Extracting..."
rm -rf "${DIST_DIR}"
mkdir -p "${DIST_DIR}"
unzip -q "${TMP_DIR}/${ARCHIVE}" -d "${DIST_DIR}"
printf '%s\n' "${VERSION}" > "${MARKER}"

echo "Ready: ${DIST_DIR}"
