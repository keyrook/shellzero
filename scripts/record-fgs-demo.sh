#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${ROOT_DIR}/.tmp/fgs-demo"
mkdir -p "${OUT_DIR}"

APK="${ROOT_DIR}/android/app/build/outputs/apk/release/app-release.apk"
if [[ ! -f "${APK}" ]]; then
  echo "Release APK not found: ${APK}" >&2
  exit 1
fi

# Helper: find the center (x y) of the first UI node whose text or content-desc
# matches any of the given case-insensitive substrings via uiautomator dump.
find_node() {
  adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 || return 1
  adb shell cat /sdcard/ui.xml 2>/dev/null | python3 - "$@" <<'PY'
import re, sys, xml.etree.ElementTree as ET
needles = [a.lower() for a in sys.argv[1:]]
raw = sys.stdin.read()
idx = raw.find('<?xml')
if idx < 0:
    sys.exit(1)
root = ET.fromstring(raw[idx:])
for node in root.iter('node'):
    txt = (node.attrib.get('text') or '').lower()
    desc = (node.attrib.get('content-desc') or '').lower()
    bounds = node.attrib.get('bounds') or ''
    for n in needles:
        if n in txt or n in desc:
            m = re.match(r'\[(\d+),(\d+)\]\[(\d+),(\d+)\]', bounds)
            if m:
                x1, y1, x2, y2 = map(int, m.groups())
                print(f"{(x1 + x2) // 2} {(y1 + y2) // 2}")
                sys.exit(0)
sys.exit(1)
PY
}

tap_node() {
  local tries="${1}"
  shift
  for _ in $(seq 1 "${tries}"); do
    if coords="$(find_node "$@")"; then
      echo "Tapping [$*] at ${coords}"
      adb shell input tap ${coords}
      return 0
    fi
    sleep 0.6
  done
  echo "Node [$*] not found after ${tries} tries" >&2
  return 1
}

echo "==> Installing clean R8 Release APK"
adb uninstall com.keyrook.shellzero >/dev/null 2>&1 || true
adb install -r "${APK}"
adb logcat -c

# Clear any existing system notifications before recording
adb shell service call notification 1 >/dev/null 2>&1 || true
adb shell settings put global window_animation_scale 0.5 || true
adb shell settings put global transition_animation_scale 0.5 || true
adb shell settings put global animator_duration_scale 0.5 || true

echo "==> Starting screenrecord on Pixel 6 Android 15 (720x1600, 3 Mbps)"
adb shell rm -f /sdcard/fgs-demo.mp4
adb shell "screenrecord --size 720x1600 --bit-rate 3000000 --time-limit 55 /sdcard/fgs-demo.mp4" &
REC_PID=$!
sleep 1.2

# Scene 1: Cold launch on local shell — verify NO foreground service notification
echo "==> Scene 1: Cold launch on Local Shell (no FGS notification)"
adb shell am start -W -n com.keyrook.shellzero/.MainActivity
sleep 2.8
adb exec-out screencap -p > "${OUT_DIR}/01-cold-launch.png"

FGS_BEFORE="$(adb shell dumpsys activity services com.keyrook.shellzero | grep -i 'isForeground=true' || true)"
if [[ -n "${FGS_BEFORE}" ]]; then
  echo "ERROR: Service unexpectedly in foreground on cold launch!" >&2
  exit 1
fi

adb shell cmd statusbar expand-notifications
sleep 2.2
adb exec-out screencap -p > "${OUT_DIR}/02-shade-no-fgs.png"
adb shell cmd statusbar collapse
sleep 1.0

# Scene 2: Initiate SSH2 connection via terminal command -> pre-filled SSH sheet
echo "==> Scene 2: Type ssh -p 2222 shellzero@10.0.2.2 and connect"
adb shell input text "ssh%s-p%s2222%sshellzero@10.0.2.2"
sleep 0.6
adb shell input keyevent 66
sleep 2.0
adb exec-out screencap -p > "${OUT_DIR}/03-ssh-sheet-prefilled.png"

# Password field is auto-focused on prefill; enter password and tap Connect SSH
adb shell input text "ci-test-password"
sleep 0.8
tap_node 8 "Connect SSH" "Connect"
sleep 1.5

# Handle runtime POST_NOTIFICATIONS permission dialog + SSH2 TOFU Trust & Save (either order)
for _ in 1 2 3; do
  if coords="$(find_node "Allow" "While using")"; then
    echo "Granting POST_NOTIFICATIONS at ${coords}"
    adb shell input tap ${coords}
    sleep 1.2
  fi
  if coords="$(find_node "Trust & Save" "Trust")"; then
    echo "Confirming SSH host key TOFU at ${coords}"
    adb shell input tap ${coords}
    sleep 1.5
  fi
done
sleep 2.0

# Scene 3: Verify live SSH2 session & run a command
echo "==> Scene 3: Live SSH2 session active"
adb shell input text "uname%s-a"
adb shell input keyevent 66
sleep 2.0
adb exec-out screencap -p > "${OUT_DIR}/04-ssh-connected.png"

FGS_ACTIVE="$(adb shell dumpsys activity services com.keyrook.shellzero | grep -i 'isForeground=true' || true)"
echo "FGS active check: ${FGS_ACTIVE}"
if [[ -z "${FGS_ACTIVE}" ]]; then
  echo "ERROR: Expected ShellZeroService to be in foreground during active SSH2 session!" >&2
  adb shell dumpsys activity services com.keyrook.shellzero >&2
  exit 1
fi

# Scene 4: Show persistent FGS notification in Android notification shade
echo "==> Scene 4: Expand notification shade showing ShellZero SSH notification"
adb shell cmd statusbar expand-notifications
sleep 1.8
# If Disconnect All action is collapsed under IMPORTANCE_LOW, swipe down on the notification to expand it
if ! find_node "Disconnect All" >/dev/null 2>&1; then
  if ncoords="$(find_node "ShellZero SSH" "active SSH session")"; then
    nx="$(echo "${ncoords}" | awk '{print $1}')"
    ny="$(echo "${ncoords}" | awk '{print $2}')"
    adb shell input swipe "${nx}" "${ny}" "${nx}" "$((ny + 220))" 300
    sleep 1.2
  fi
fi
sleep 1.5
adb exec-out screencap -p > "${OUT_DIR}/05-fgs-notification.png"
adb shell cmd statusbar collapse
sleep 0.8

# Scene 5: Switch away to Home screen (background) and return with SSH session still alive
echo "==> Scene 5: Switch to Home screen, wait 2.5s, return to live SSH session"
adb shell input keyevent 3
sleep 2.6
adb exec-out screencap -p > "${OUT_DIR}/06-home-backgrounded.png"
adb shell am start -W -n com.keyrook.shellzero/.MainActivity
sleep 1.5
adb shell input text "echo%ssession-alive-after-background"
adb shell input keyevent 66
sleep 2.0
adb exec-out screencap -p > "${OUT_DIR}/07-resumed-alive.png"

# Scene 6: Pull down notification shade and tap "Disconnect All" -> immediate FGS stop
echo "==> Scene 6: Tap Disconnect All in notification shade -> notification disappears"
adb shell cmd statusbar expand-notifications
sleep 1.5
if ! find_node "Disconnect All" >/dev/null 2>&1; then
  if ncoords="$(find_node "ShellZero SSH" "active SSH session")"; then
    nx="$(echo "${ncoords}" | awk '{print $1}')"
    ny="$(echo "${ncoords}" | awk '{print $2}')"
    adb shell input swipe "${nx}" "${ny}" "${nx}" "$((ny + 220))" 300
    sleep 1.0
  fi
fi
tap_node 6 "Disconnect All"
sleep 2.5
adb exec-out screencap -p > "${OUT_DIR}/08-after-disconnect.png"
adb shell cmd statusbar collapse
sleep 1.0

FGS_AFTER="$(adb shell dumpsys activity services com.keyrook.shellzero | grep -i 'isForeground=true' || true)"
if [[ -n "${FGS_AFTER}" ]]; then
  echo "ERROR: Service remained in foreground after Disconnect All!" >&2
  exit 1
fi

echo "==> Stopping screenrecord and pulling /sdcard/fgs-demo.mp4"
adb shell pkill -2 screenrecord || true
wait "${REC_PID}" || true
sleep 1.5
adb pull /sdcard/fgs-demo.mp4 "${OUT_DIR}/fgs-demo.mp4"
ls -lh "${OUT_DIR}/"
echo "FGS demo recording complete and verified!"
