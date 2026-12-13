#!/usr/bin/env bash
set -euo pipefail

# Builds shellzero-host and registers the Native Messaging Host manifest for
# Chrome, Chromium, Brave, Edge, and/or Firefox on macOS/Linux.
# Can be invoked from ANY working directory.
#
# Usage:
#   ~/Documents/shellzero/scripts/install-host.sh --chrome-id <32-char-extension-id>
#   ~/Documents/shellzero/scripts/install-host.sh --firefox

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HOST_NAME="com.keyrook.shellzero.host"
BIN_DIR="${ROOT_DIR}/dist"
BIN_PATH="${BIN_DIR}/shellzero-host"

CHROME_ID=""
INSTALL_FIREFOX=0

while [[ $# -gt 0 ]]; do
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
      echo "Usage: $0 [--chrome-id <extension-id>] [--firefox]" >&2
      exit 1
      ;;
  esac
done

mkdir -p "${BIN_DIR}"
echo "==> Building shellzero-host..."
(cd "${ROOT_DIR}/core" && CGO_ENABLED=0 go build -ldflags="-s -w" -o "${BIN_PATH}" ./cmd/shellzero-host)
ls -lh "${BIN_PATH}"

if [[ -z "${CHROME_ID}" && "${INSTALL_FIREFOX}" -eq 0 ]]; then
  echo "Built ${BIN_PATH}."
  echo "Register with Chrome/Edge/Brave: $0 --chrome-id <extension-id>"
  echo "Register with Firefox:           $0 --firefox"
  echo "Or run loopback WebSocket mode:  ${BIN_PATH} --ws 127.0.0.1:47321"
  exit 0
fi

OS="$(uname -s)"

write_chromium_manifest() {
  local dir="$1"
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
  local dir="$1"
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

echo "==> Registering Native Messaging Host (${HOST_NAME})..."
if [[ -n "${CHROME_ID}" ]]; then
  if [[ "${OS}" == "Darwin" ]]; then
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

if [[ "${INSTALL_FIREFOX}" -eq 1 ]]; then
  if [[ "${OS}" == "Darwin" ]]; then
    write_firefox_manifest "${HOME}/Library/Application Support/Mozilla/NativeMessagingHosts"
  else
    write_firefox_manifest "${HOME}/.mozilla/native-messaging-hosts"
  fi
fi

echo ""
echo "Done! Switch back to your browser — ShellZero will connect automatically within 2 seconds."
