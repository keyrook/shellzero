#!/usr/bin/env sh
set -eu

# End-user installer for shellzero-host (macOS & Linux).
# Downloads the prebuilt binary from GitHub Releases, verifies SHA-256,
# installs into ~/.local/bin/shellzero-host (no Go, no sudo required), and
# registers Native Messaging for Chrome, Edge, Brave, Chromium, and/or Firefox.
#
# Usage:
#   curl -fsSL https://keyrook.com/shellzero/install.sh | sh -s -- --chrome-id <32-char-id>
#   curl -fsSL https://keyrook.com/shellzero/install.sh | sh -s -- --firefox

HOST_NAME="com.keyrook.shellzero.host"
RELEASE_BASE="${SHELLZERO_RELEASE_BASE:-https://github.com/keyrook/shellzero/releases/latest/download}"
INSTALL_DIR="${HOME}/.local/bin"
BIN_PATH="${INSTALL_DIR}/shellzero-host"

CHROME_ID=""
INSTALL_FIREFOX=0

while [ $# -gt 0 ]; do
  case "$1" in
    --chrome-id)
      CHROME_ID="$2"
      shift 2
      ;;
    --firefox)
      INSTALL_FIREFOX=1
      shift
      ;;
    *)
      echo "Usage: install.sh [--chrome-id <extension-id>] [--firefox]" >&2
      exit 1
      ;;
  esac
done

UNAME_S="$(uname -s)"
UNAME_M="$(uname -m)"

case "${UNAME_S}" in
  Darwin) OS="darwin" ;;
  Linux)  OS="linux" ;;
  *)
    echo "Unsupported OS: ${UNAME_S}" >&2
    exit 1
    ;;
esac

case "${UNAME_M}" in
  arm64|aarch64) ARCH="arm64" ;;
  x86_64|amd64)  ARCH="amd64" ;;
  *)
    echo "Unsupported CPU architecture: ${UNAME_M}" >&2
    exit 1
    ;;
esac

ARTIFACT="shellzero-host-${OS}-${ARCH}"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TMP_DIR}"' EXIT

echo "==> Downloading ${ARTIFACT} and SHA256SUMS..."
curl -fsSL --retry 3 -o "${TMP_DIR}/${ARTIFACT}" "${RELEASE_BASE}/${ARTIFACT}"
curl -fsSL --retry 3 -o "${TMP_DIR}/SHA256SUMS" "${RELEASE_BASE}/SHA256SUMS"

EXPECTED="$(awk -v f="${ARTIFACT}" '$2 == f { print $1 }' "${TMP_DIR}/SHA256SUMS")"
if [ -z "${EXPECTED}" ]; then
  echo "error: ${ARTIFACT} not found in SHA256SUMS" >&2
  exit 1
fi

if command -v shasum >/dev/null 2>&1; then
  ACTUAL="$(shasum -a 256 "${TMP_DIR}/${ARTIFACT}" | awk '{print $1}')"
elif command -v sha256sum >/dev/null 2>&1; then
  ACTUAL="$(sha256sum "${TMP_DIR}/${ARTIFACT}" | awk '{print $1}')"
else
  echo "error: neither shasum nor sha256sum found" >&2
  exit 1
fi

if [ "${ACTUAL}" != "${EXPECTED}" ]; then
  echo "error: SHA-256 verification failed for ${ARTIFACT}" >&2
  exit 1
fi

mkdir -p "${INSTALL_DIR}"
install -m 0755 "${TMP_DIR}/${ARTIFACT}" "${BIN_PATH}"
echo "==> Installed ${BIN_PATH} (SHA-256 verified)"

write_chromium_manifest() {
  dir="$1"
  mkdir -p "${dir}"
  cat > "${dir}/${HOST_NAME}.json" <<EOF
{
  "name": "${HOST_NAME}",
  "description": "ShellZero Native Messaging Host (Local PTY & SSH2)",
  "path": "${BIN_PATH}",
  "type": "stdio",
  "allowed_origins": [
    "chrome-extension://${CHROME_ID}/"
  ]
}
EOF
  echo "    Registered: ${dir}/${HOST_NAME}.json"
}

write_firefox_manifest() {
  dir="$1"
  mkdir -p "${dir}"
  cat > "${dir}/${HOST_NAME}.json" <<EOF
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
  echo "    Registered: ${dir}/${HOST_NAME}.json"
}

if [ -n "${CHROME_ID}" ]; then
  if [ "${OS}" = "darwin" ]; then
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
  if [ "${OS}" = "darwin" ]; then
    write_firefox_manifest "${HOME}/Library/Application Support/Mozilla/NativeMessagingHosts"
  else
    write_firefox_manifest "${HOME}/.mozilla/native-messaging-hosts"
  fi
fi

echo ""
echo "Done! Switch back to your browser — ShellZero will connect automatically."
