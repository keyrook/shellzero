#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${ROOT_DIR}/.tmp/emulator-artifacts"
mkdir -p "${OUT_DIR}"

echo "==> 1. Run Android Instrumented Tests (W^X core, Keystore, Live SSH2 TOFU, Multilingual VT, MainActivity)"
(
  cd "${ROOT_DIR}/android"
  GRADLE_USER_HOME="${ROOT_DIR}/.tmp/gradle" ./gradlew connectedDebugAndroidTest \
    -Pandroid.testInstrumentationRunnerArguments.shellzero.ssh.host=10.0.2.2 \
    -Pandroid.testInstrumentationRunnerArguments.shellzero.ssh.port=2222
)

echo "==> 2. Install Debug APK and capture real UI screenshots"
adb install -r "${ROOT_DIR}/android/app/build/outputs/apk/debug/app-debug.apk"
adb logcat -c
adb shell am start -W -n com.keyrook.shellzero/.MainActivity
sleep 4
adb exec-out screencap -p > "${OUT_DIR}/01-launch.png"

# Send commands to the active local shell / playground and capture rendered output
adb shell input text "uname"
adb shell input keyevent 66
sleep 1
adb shell input text "echo%sShellZero-Android-OK"
adb shell input keyevent 66
sleep 2
adb exec-out screencap -p > "${OUT_DIR}/02-terminal-commands.png"

# Open Appearance & Settings Keyrook sheet (top-right settings icon) and capture screenshot
adb shell input tap 1015 180
sleep 2
adb exec-out screencap -p > "${OUT_DIR}/03-settings-sheet.png"
adb shell input keyevent 4
sleep 1

# Open SSH Hosts & Quick Connect Keyrook sheet and capture screenshot
adb shell input tap 655 180
sleep 2
adb exec-out screencap -p > "${OUT_DIR}/04-ssh-sheet.png"

# Helper to find center (x y) of a UI node by exact text or content-desc via uiautomator
tap_ui_node() {
  local want="$1"
  adb shell uiautomator dump /sdcard/sz-ui.xml >/dev/null 2>&1 || return 1
  local coords
  coords="$(adb shell cat /sdcard/sz-ui.xml | python3 -c '
import sys, re, xml.etree.ElementTree as ET
want = sys.argv[1]
raw = sys.stdin.read()
m = re.search(r"<hierarchy.*</hierarchy>", raw, re.S)
if not m:
    sys.exit(1)
root = ET.fromstring(m.group(0))
for node in root.iter("node"):
    t = node.attrib.get("text", "")
    d = node.attrib.get("content-desc", "")
    h = node.attrib.get("hint", "")
    if t == want or d == want or h == want or (want.startswith("~") and want[1:] in t):
        b = node.attrib.get("bounds", "")
        bm = re.match(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", b)
        if bm:
            x = (int(bm.group(1)) + int(bm.group(3))) // 2
            y = (int(bm.group(2)) + int(bm.group(4))) // 2
            print(f"{x} {y}")
            sys.exit(0)
sys.exit(1)
' "$want" 2>/dev/null || true)"
  if [[ -n "${coords}" ]]; then
    adb shell input tap ${coords}
    return 0
  fi
  return 1
}

hide_ime_if_shown() {
  if adb shell dumpsys input_method 2>/dev/null | grep -q "mInputShown=true"; then
    adb shell input keyevent 4
    sleep 0.5
  fi
}

# Connect to mock-ssh (10.0.2.2:2222) and capture real v0.2.0 SSH + SFTP + Port Forwarding screenshots
if tap_ui_node "Label (optional, e.g. prod-eu)"; then
  adb shell input text "prod-eu-01"
  sleep 0.4
  hide_ime_if_shown
  tap_ui_node "user@hostname (e.g. ubuntu@10.0.0.5)" && adb shell input text "shellzero@10.0.2.2"
  sleep 0.4
  hide_ime_if_shown
  if tap_ui_node "22"; then
    adb shell input keyevent 67; adb shell input keyevent 67; adb shell input keyevent 67
    adb shell input text "2222"
    sleep 0.4
    hide_ime_if_shown
  fi
  tap_ui_node "Password (optional, never saved)" && adb shell input text "ci-test-password"
  sleep 0.4
  hide_ime_if_shown
  tap_ui_node "Connect SSH" || true
  sleep 2
  # Accept runtime notification prompt if shown, then accept TOFU host key
  tap_ui_node "Allow" || true
  sleep 1
  tap_ui_node "Trust & Save" || true
  sleep 3
  adb exec-out screencap -p > "${OUT_DIR}/05-ssh-live.png"

  # Open native SFTP File Browser sheet
  if tap_ui_node "Files"; then
    sleep 2
    adb exec-out screencap -p > "${OUT_DIR}/06-sftp-browser.png"
    adb shell input keyevent 4
    sleep 1
  else
    echo "ERROR: Expected 'Files' (SFTP) button after live SSH connect!" >&2
    exit 1
  fi

  # Open SSH Port Forwarding sheet and start a real -L tunnel (127.0.0.1:8080 -> 127.0.0.1:18080)
  if tap_ui_node "Tunnels"; then
    sleep 2
    if tap_ui_node "Local port (e.g. 8080)"; then
      adb shell input text "8080"
      sleep 0.4
      hide_ime_if_shown
    fi
    if tap_ui_node "Target port (e.g. 80)"; then
      adb shell input text "18080"
      sleep 0.4
      hide_ime_if_shown
    fi
    tap_ui_node "Start Tunnel" || true
    sleep 2
    adb exec-out screencap -p > "${OUT_DIR}/07-port-forwarding.png"
    adb shell input keyevent 4
    sleep 1
  else
    echo "ERROR: Expected 'Tunnels' button after live SSH connect!" >&2
    exit 1
  fi
else
  echo "ERROR: Failed to focus SSH Hosts quick-connect form for v0.2.0 screenshot capture!" >&2
  exit 1
fi

# Verify debug app stayed alive with no fatal crash
PID="$(adb shell pidof com.keyrook.shellzero || true)"
echo "Debug app PID: ${PID}"
test -n "${PID}"
adb logcat -d > "${OUT_DIR}/logcat-debug.txt"
if grep -q "FATAL EXCEPTION" "${OUT_DIR}/logcat-debug.txt"; then
  echo "FATAL EXCEPTION found in debug logcat!" >&2
  grep -A 30 "FATAL EXCEPTION" "${OUT_DIR}/logcat-debug.txt" >&2
  exit 1
fi

echo "==> 3. Verify R8-minified Release APK installs and launches cleanly"
adb uninstall com.keyrook.shellzero
adb install -r "${ROOT_DIR}/android/app/build/outputs/apk/release/app-release.apk"
adb logcat -c
adb shell am start -W -n com.keyrook.shellzero/.MainActivity
sleep 6
REL_PID="$(adb shell pidof com.keyrook.shellzero || true)"
echo "R8 Release app PID: ${REL_PID}"
test -n "${REL_PID}"
adb exec-out screencap -p > "${OUT_DIR}/03-release-r8-launch.png"
adb logcat -d > "${OUT_DIR}/logcat-release.txt"

if grep -q "FATAL EXCEPTION" "${OUT_DIR}/logcat-release.txt"; then
  echo "FATAL EXCEPTION found in release logcat!" >&2
  grep -A 30 "FATAL EXCEPTION" "${OUT_DIR}/logcat-release.txt" >&2
  exit 1
fi

ls -lh "${OUT_DIR}/"
echo "All online Android 15 Emulator checks passed!"
