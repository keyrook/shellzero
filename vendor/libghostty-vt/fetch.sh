#!/usr/bin/env bash
set -euo pipefail

# Fetches official prebuilt libghostty-vt 1.1.0 artifacts (MIT license)
# and verifies SHA-256 checksums against the official release manifest.
#
# Usage:
#   ./vendor/libghostty-vt/fetch.sh          # fetch Apple XCFramework + WASM
#   ./vendor/libghostty-vt/fetch.sh --wasm   # fetch WASM only (fast for CI/extension)
#   ./vendor/libghostty-vt/fetch.sh --apple  # fetch Apple XCFramework only

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
VERSION="1.1.0"

APPLE_ARCHIVE="ghostty-vt-${VERSION}.xcframework.zip"
APPLE_URL="https://release.files.ghostty.org/libghostty-vt/${VERSION}/${APPLE_ARCHIVE}"
APPLE_SHA256="b5f38b438b152a9814ecb17b97b8303e61a56533613034f4486af4395def236a"

WASM_FILE="ghostty-vt-${VERSION}-small.wasm"
WASM_URL="https://release.files.ghostty.org/libghostty-vt/${VERSION}/${WASM_FILE}"
WASM_SHA256="88a0576be140e0e2202b8308973f72dc4a218a0802f3223593fadcb816a2101b"

DIST_DIR="${SCRIPT_DIR}/dist"

sha256_file() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    echo "error: neither shasum nor sha256sum found" >&2
    exit 1
  fi
}

verify_sha256() {
  local file="$1"
  local expected="$2"
  local actual
  actual="$(sha256_file "${file}")"
  if [[ "${actual}" != "${expected}" ]]; then
    echo "error: SHA-256 mismatch for ${file}" >&2
    echo "  expected: ${expected}" >&2
    echo "  actual:   ${actual}" >&2
    exit 1
  fi
}

fetch_apple() {
  local marker="${DIST_DIR}/.version"
  if [[ -f "${marker}" ]] && [[ "$(cat "${marker}")" == "${VERSION}" ]]; then
    echo "libghostty-vt ${VERSION} Apple XCFramework already present"
    return
  fi
  local tmp_dir
  tmp_dir="$(mktemp -d "${SCRIPT_DIR}/.fetch.XXXXXX")"
  trap 'rm -rf "${tmp_dir}"' RETURN

  echo "Downloading libghostty-vt ${VERSION} (${APPLE_ARCHIVE})..."
  curl -fL --retry 3 --retry-delay 2 -o "${tmp_dir}/${APPLE_ARCHIVE}" "${APPLE_URL}"
  verify_sha256 "${tmp_dir}/${APPLE_ARCHIVE}" "${APPLE_SHA256}"
  mkdir -p "${DIST_DIR}"
  rm -rf "${DIST_DIR}/ghostty-vt.xcframework"
  unzip -q "${tmp_dir}/${APPLE_ARCHIVE}" -d "${DIST_DIR}"
  printf '%s\n' "${VERSION}" > "${marker}"
  echo "Apple XCFramework verified and extracted."
}

fetch_wasm() {
  local wasm_dir="${DIST_DIR}/wasm"
  local target="${wasm_dir}/${WASM_FILE}"
  mkdir -p "${wasm_dir}"
  if [[ -f "${target}" ]] && [[ "$(sha256_file "${target}")" == "${WASM_SHA256}" ]]; then
    echo "libghostty-vt ${VERSION} WASM already present"
  else
    local tmp_file="${wasm_dir}/.${WASM_FILE}.tmp"
    echo "Downloading libghostty-vt ${VERSION} (${WASM_FILE})..."
    curl -fL --retry 3 --retry-delay 2 -o "${tmp_file}" "${WASM_URL}"
    verify_sha256 "${tmp_file}" "${WASM_SHA256}"
    mv "${tmp_file}" "${target}"
    echo "WASM verified (${WASM_SHA256})."
  fi

  # Sync verified WASM into extension/wasm/ and core/pkg/vt/ if present.
  if [[ -d "${ROOT_DIR}/extension" ]]; then
    mkdir -p "${ROOT_DIR}/extension/wasm"
    cp -f "${target}" "${ROOT_DIR}/extension/wasm/ghostty-vt.wasm"
  fi
  if [[ -d "${ROOT_DIR}/core/pkg/vt" ]]; then
    cp -f "${target}" "${ROOT_DIR}/core/pkg/vt/ghostty-vt.wasm"
  fi
}

case "${1:---all}" in
  --apple)
    fetch_apple
    ;;
  --wasm)
    fetch_wasm
    ;;
  --all)
    if [[ "$(uname -s)" == "Darwin" ]]; then
      fetch_apple
    fi
    fetch_wasm
    ;;
  *)
    echo "Usage: $0 [--all|--apple|--wasm]" >&2
    exit 1
    ;;
esac
