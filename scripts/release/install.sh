#!/usr/bin/env sh
set -eu

# ShellZero Native Host Release Installer (macOS & Linux)
# Downloads the SHA-256 verified shellzero-host binary from GitHub Releases
# and registers the Native Messaging Host manifest for Chromium browsers and/or Firefox.
#
# Usage:
#   curl -fsSL https://keyrook.com/shellzero/install.sh | sh -s -- --chrome-id <32-char-extension-id>
#   curl -fsSL https://keyrook.com/shellzero/install.sh | sh -s -- --firefox

VERSION="${SHELLZERO_VERSION:-0.1.0}"
BASE_URL="${SHELLZERO_RELEASE_BASE:-https://github.com/keyrook/shellzero/releases/download/v${VERSION}}"
HOST_NAME="com.keyrook.shellzero.host"
INSTALL_DIR="${SHELLZERO_INSTALL_DIR:-${HOME}/.local/bin}"
BIN_PATH="${INSTALL_DIR}/shellzero-host"

CHROME_ID=""
INSTALL_FIREFOX=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --chrome-id)
      [ "$#" -ge 2 ] || { echo "Missing value for --chrome-id" >&2; exit 1; }
      CHROME_ID="$2"
      shift 2
      ;;
    --firefox)
      INSTALL_FIREFOX=1
      shift
      ;;
    --version)
      [ "$#" -ge 2 ] || { echo "Missing value for --version" >&2; exit 1; }
      VERSION="$2"
      BASE_URL="${SHELLZERO_RELEASE_BASE:-https://github.com/keyrook/shellzero/releases/download/v${VERSION}}"
      shift 2
      ;;
    -h|--help)
      echo "Usage: install.sh [--chrome-id <extension-id>] [--firefox] [--version <ver>]"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

OS_RAW="$(uname -s)"
case "${OS_RAW}" in
  Darwin) GOOS="darwin" ;;
  Linux)  GOOS="linux" ;;
  *)
    echo "Unsupported OS: ${OS_RAW}. Use install.ps1 on Windows." >&2
    exit 1
    ;;
esac

ARCH_RAW="$(uname -m)"
case "${ARCH_RAW}" in
  arm64|aarch64) GOARCH="arm64" ;;
  x86_64|amd64)  GOARCH="amd64" ;;
  *)
    echo "Unsupported CPU architecture: ${ARCH_RAW}" >&2
    exit 1
    ;;
esac

ASSET="shellzero-host-${GOOS}-${GOARCH}"
TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/shellzero-install.XXXXXX")"
trap 'rm -rf "${TMP_DIR}"' EXIT INT TERM

fetch() {
  url="$1"
  dest="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "${url}" -o "${dest}"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "${dest}" "${url}"
  else
    echo "Neither curl nor wget is installed." >&2
    exit 1
  fi
}

echo "==> Downloading ${ASSET} (v${VERSION})..."
fetch "${BASE_URL}/${ASSET}" "${TMP_DIR}/${ASSET}"
fetch "${BASE_URL}/SHA256SUMS" "${TMP_DIR}/SHA256SUMS"

EXPECTED="$(awk -v name="${ASSET}" '$2 == name || $2 == ("*" name) { print $1; exit }' "${TMP_DIR}/SHA256SUMS")"
if [ -z "${EXPECTED}" ]; then
  echo "Checksum entry for ${ASSET} not found in SHA256SUMS." >&2
  exit 1
fi

if command -v shasum >/dev/null 2>&1; then
  ACTUAL="$(shasum -a 256 "${TMP_DIR}/${ASSET}" | awk '{ print $1 }')"
elif command -v sha256sum >/dev/null 2>&1; then
  ACTUAL="$(sha256sum "${TMP_DIR}/${ASSET}" | awk '{ print $1 }')"
else
  echo "Neither shasum nor sha256sum is available to verify checksum." >&2
  exit 1
fi

if [ "${ACTUAL}" != "${EXPECTED}" ]; then
  echo "SHA-256 mismatch for ${ASSET}!" >&2
  echo "  Expected: ${EXPECTED}" >&2
  echo "  Actual:   ${ACTUAL}" >&2
  exit 1
fi
echo "==> Verified SHA-256 (${ACTUAL})"

mkdir -p "${INSTALL_DIR}"
install -m 0755 "${TMP_DIR}/${ASSET}" "${BIN_PATH}" 2>/dev/null || {
  cp "${TMP_DIR}/${ASSET}" "${BIN_PATH}"
  chmod 0755 "${BIN_PATH}"
}
echo "==> Installed ${BIN_PATH}"

write_chromium_manifest() {
  dir="$1"
  file="${dir}/${HOST_NAME}.json"
  mkdir -p "${dir}"

  # Preserve any previously registered ShellZero extension origins (e.g. Chrome + Edge)
  origins="\"chrome-extension://${CHROME_ID}/\""
  if [ -f "${file}" ]; then
    existing="$(grep -Eo '"chrome-extension://[a-z0-9]+/"' "${file}" 2>/dev/null | grep -v "\"chrome-extension://${CHROME_ID}/\"" || true)"
    if [ -n "${existing}" ]; then
      for orig in ${existing}; do
        origins="${origins},
    ${orig}"
      done
    fi
  fi

  cat > "${file}" <<EOF
{
  "name": "${HOST_NAME}",
  "description": "ShellZero Native Messaging Host (Local PTY & SSH2)",
  "path": "${BIN_PATH}",
  "type": "stdio",
  "allowed_origins": [
    ${origins}
  ]
}
EOF
  echo "    Registered: ${file}"
}

write_firefox_manifest() {
  dir="$1"
  file="${dir}/${HOST_NAME}.json"
  mkdir -p "${dir}"
  cat > "${file}" <<EOF
{
  "name": "${HOST_NAME}",
  "description": "ShellZero Native Messaging Host (Local PTY & SSH2)",
  "path": "${BIN_PATH}",
  "type": "stdio",
  "allowed_extensions": [
    "shellzero@keyrook.com"
  ]
}
EOF
  echo "    Registered: ${file}"
}

if [ -n "${CHROME_ID}" ]; then
  echo "==> Registering Native Messaging Host (${HOST_NAME})..."
  if [ "${GOOS}" = "darwin" ]; then
    write_chromium_manifest "${HOME}/Library/Application Support/Google/Chrome/NativeMessagingHosts"
    write_chromium_manifest "${HOME}/Library/Application Support/Microsoft Edge/NativeMessagingHosts"
    write_chromium_manifest "${HOME}/Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts"
    write_chromium_manifest "${HOME}/Library/Application Support/Chromium/NativeMessagingHosts"
  else
    write_chromium_manifest "${HOME}/.config/google-chrome/NativeMessagingHosts"
    write_chromium_manifest "${HOME}/.config/chromium/NativeMessagingHosts"
    write_chromium_manifest "${HOME}/.config/microsoft-edge/NativeMessagingHosts"
    write_chromium_manifest "${HOME}/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts"
  fi
fi

if [ "${INSTALL_FIREFOX}" -eq 1 ]; then
  echo "==> Registering Firefox Native Messaging Host (${HOST_NAME})..."
  if [ "${GOOS}" = "darwin" ]; then
    write_firefox_manifest "${HOME}/Library/Application Support/Mozilla/NativeMessagingHosts"
  else
    write_firefox_manifest "${HOME}/.mozilla/native-messaging-hosts"
  fi
fi

echo ""
if [ -z "${CHROME_ID}" ] && [ "${INSTALL_FIREFOX}" -eq 0 ]; then
  echo "Installed ${BIN_PATH}. Run '${BIN_PATH} --ws 127.0.0.1:47321' or pass --chrome-id / --firefox."
else
  echo "Done! Switch back to your browser — ShellZero will connect automatically within 2 seconds."
fi
