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
OFFICIAL_CHROME_ID="apldpcgmenkaknjlljadkkdhldmenkjd"
OFFICIAL_EDGE_ID="fabdpjfkoabbecmceklgdanochghlkab"
BIN_DIR="${ROOT_DIR}/dist"
BIN_PATH="${BIN_DIR}/shellzero-host"

CHROME_ID=""
INSTALL_CHROMIUM=0
INSTALL_FIREFOX=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --chrome-id)
      CHROME_ID="$2"
      INSTALL_CHROMIUM=1
      shift 2
      ;;
    --firefox)
      INSTALL_FIREFOX=1
      shift
      ;;
    --all)
      INSTALL_CHROMIUM=1
      INSTALL_FIREFOX=1
      shift
      ;;
    *)
      echo "Usage: $0 [--chrome-id <extension-id>] [--firefox] [--all]" >&2
      exit 1
      ;;
  esac
done

mkdir -p "${BIN_DIR}"
echo "==> Building shellzero-host..."
(cd "${ROOT_DIR}/core" && CGO_ENABLED=0 go build -ldflags="-s -w" -o "${BIN_PATH}" ./cmd/shellzero-host)
ls -lh "${BIN_PATH}"

if [[ "${INSTALL_CHROMIUM}" -eq 0 && "${INSTALL_FIREFOX}" -eq 0 ]]; then
  echo "Built ${BIN_PATH}."
  echo "Register official Store IDs + Firefox: $0 --all"
  echo "Register with unpacked Chrome/Edge ID: $0 --chrome-id <extension-id>"
  echo "Register with Firefox only:            $0 --firefox"
  echo "Or run loopback WebSocket mode:        ${BIN_PATH} --ws 127.0.0.1:47321"
  exit 0
fi

OS="$(uname -s)"

write_chromium_manifest() {
  local dir="$1"
  local file="${dir}/${HOST_NAME}.json"
  mkdir -p "${dir}"

  local raw_origins=""
  if [[ -n "${CHROME_ID}" ]]; then
    raw_origins="${raw_origins}"$'\n'"chrome-extension://${CHROME_ID}/"
  fi
  raw_origins="${raw_origins}"$'\n'"chrome-extension://${OFFICIAL_CHROME_ID}/"$'\n'"chrome-extension://${OFFICIAL_EDGE_ID}/"
  if [[ -f "${file}" ]]; then
    local existing
    existing="$(grep -Eo 'chrome-extension://[a-z0-9]+/' "${file}" 2>/dev/null || true)"
    if [[ -n "${existing}" ]]; then
      raw_origins="${raw_origins}"$'\n'"${existing}"
    fi
  fi

  local origins_json
  origins_json="$(printf '%s\n' "${raw_origins}" | awk 'NF && !seen[$0]++ { if (n++) printf ",\n"; printf "    \"%s\"", $0 }')"

  cat > "${file}" <<EOF
{
  "name": "${HOST_NAME}",
  "description": "ShellZero Native Messaging Host (Local PTY & SSH2)",
  "path": "${BIN_PATH}",
  "type": "stdio",
  "allowed_origins": [
${origins_json}
  ]
}
EOF
  echo "    Registered: ${file}"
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
if [[ "${INSTALL_CHROMIUM}" -eq 1 ]]; then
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
