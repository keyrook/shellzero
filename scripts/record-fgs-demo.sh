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

REC_PID=""
cleanup() {
  local rc=$?
  if [[ ${rc} -ne 0 ]]; then
    adb exec-out screencap -p > "${OUT_DIR}/99-failure.png" 2>/dev/null || true
    adb shell uiautomator dump /sdcard/ui-fail.xml >/dev/null 2>&1 || true
    adb shell cat /sdcard/ui-fail.xml > "${OUT_DIR}/99-failure-ui.xml" 2>/dev/null || true
    adb shell dumpsys activity services com.keyrook.shellzero > "${OUT_DIR}/99-services.txt" 2>/dev/null || true
  fi
  if [[ -n "${REC_PID}" ]]; then
    adb shell pkill -2 screenrecord >/dev/null 2>&1 || true
    wait "${REC_PID}" 2>/dev/null || true
    sleep 1
    adb pull /sdcard/fgs-demo.mp4 "${OUT_DIR}/fgs-demo.mp4" 2>/dev/null || true
  fi
  exit "${rc}"
}
trap cleanup EXIT

now_ms() {
  python3 -c 'import time; print(int(time.time()*1000))'
}

find_node() {
  adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 || return 1
  adb shell cat /sdcard/ui.xml 2>/dev/null | python3 -c '
import re, sys, xml.etree.ElementTree as ET
needles = [a.lower() for a in sys.argv[1:]]
raw = sys.stdin.read()
idx = raw.find("<?xml")
if idx < 0:
    sys.exit(1)
root = ET.fromstring(raw[idx:])
for n in needles:
    exact = n.startswith("=")
    needle = n[1:] if exact else n
    for want_click in ("true", None):
        for node in root.iter("node"):
            if want_click is not None and node.attrib.get("clickable") != want_click:
                continue
            txt = (node.attrib.get("text") or "").lower()
            desc = (node.attrib.get("content-desc") or "").lower()
            hint = (node.attrib.get("hint") or "").lower()
            bounds = node.attrib.get("bounds") or ""
            matched = (txt == needle or desc == needle or hint == needle) if exact else (needle in txt or needle in desc or needle in hint)
            if matched:
                m = re.match(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", bounds)
                if m:
                    x1, y1, x2, y2 = map(int, m.groups())
                    print(f"{(x1 + x2) // 2} {(y1 + y2) // 2}")
                    sys.exit(0)
sys.exit(1)
' "$@"
}

wait_node() {
  local tries="${1}"
  shift
  for _ in $(seq 1 "${tries}"); do
    if coords="$(find_node "$@")"; then
      echo "${coords}"
      return 0
    fi
    sleep 0.5
  done
  echo "Node [$*] not found after ${tries} tries" >&2
  return 1
}

hide_keyboard() {
  if adb shell dumpsys window InputMethod 2>/dev/null | grep -q 'mHasSurface=true' || \
     adb shell dumpsys input_method 2>/dev/null | grep -q 'mInputShown=true'; then
    adb shell input keyevent 4
    sleep 0.45
  fi
}

echo "==> Installing clean R8 Release APK + enabling Dark Mode"
adb uninstall com.keyrook.shellzero >/dev/null 2>&1 || true
adb install -r "${APK}"
adb logcat -c

# Settle emulator and dismiss any cold-boot launcher ANR ("Close app")
sleep 8
for _ in 1 2 3; do
  if coords="$(find_node "=Close app" "Close app")"; then
    echo "Closing cold-boot ANR dialog at ${coords}"
    adb shell input tap ${coords}
    sleep 2.5
  else
    break
  fi
done

# Enable sleek Android 15 system Dark Mode (dark shade, dark dialogs, dark Gboard)
adb shell cmd uimode night yes
adb shell settings put global window_animation_scale 0.75 || true
adb shell settings put global transition_animation_scale 0.75 || true
adb shell settings put global animator_duration_scale 0.75 || true
adb shell service call notification 1 >/dev/null 2>&1 || true
adb shell input keyevent 3
sleep 2

echo "==> PASS 1 (Unrecorded calibration): discover exact UI coordinates on Pixel 6"
adb shell am start -W -n com.keyrook.shellzero/.MainActivity
sleep 2.0

COORD_SSH="$(wait_node 8 "SSH Hosts" "=SSH")"
echo "COORD_SSH=${COORD_SSH}"
adb shell input tap ${COORD_SSH}
sleep 1.2

COORD_LABEL="$(wait_node 8 "Label (optional")"
adb shell input tap ${COORD_LABEL}
sleep 0.9
# Measure remaining form fields AFTER soft keyboard has raised the sheet
COORD_TARGET="$(wait_node 8 "user@hostname")"
COORD_PORT="$(wait_node 8 "Port (22)" "=22")"
COORD_PW="$(wait_node 8 "Password (optional" "never saved)")"
COORD_CONNECT="$(wait_node 8 "=Connect SSH" "Connect SSH")"
echo "Form coords: LABEL=${COORD_LABEL} TARGET=${COORD_TARGET} PORT=${COORD_PORT} PW=${COORD_PW} CONNECT=${COORD_CONNECT}"

adb shell input text "prod-eu-01"
adb shell input tap ${COORD_TARGET}
adb shell input text "deploy@10.0.2.2"
adb shell input tap ${COORD_PORT}
adb shell input keyevent 123 67 67 67 67
adb shell input text "2222"
adb shell input tap ${COORD_PW}
adb shell input text "demo2026"
adb shell input tap ${COORD_CONNECT}
sleep 1.4

COORD_ALLOW="$(wait_node 8 "=Allow" "While using")"
echo "COORD_ALLOW=${COORD_ALLOW}"
adb shell input tap ${COORD_ALLOW}
sleep 1.4

COORD_TRUST="$(wait_node 8 "=Trust & Save" "Trust & Save")"
echo "COORD_TRUST=${COORD_TRUST}"
adb shell input tap ${COORD_TRUST}
sleep 1.8

FGS_CAL="$(adb shell dumpsys activity services com.keyrook.shellzero | grep -i 'isForeground=true' || true)"
if [[ -z "${FGS_CAL}" ]]; then
  echo "ERROR: Calibration pass did not enter foreground service!" >&2
  exit 1
fi

adb shell cmd statusbar expand-notifications
sleep 1.2
COORD_NOTIF="$(wait_node 6 "ShellZero SSH" "active SSH session")"
echo "COORD_NOTIF=${COORD_NOTIF}"
NOTIF_X="$(echo "${COORD_NOTIF}" | awk '{print $1}')"
NOTIF_Y="$(echo "${COORD_NOTIF}" | awk '{print $2}')"
if ! find_node "=Disconnect All" "Disconnect All" >/dev/null 2>&1; then
  adb shell input swipe "${NOTIF_X}" "${NOTIF_Y}" "${NOTIF_X}" "$((NOTIF_Y + 260))" 280
  sleep 1.0
fi
COORD_DISCONNECT="$(wait_node 6 "=Disconnect All" "Disconnect All")"
echo "COORD_DISCONNECT=${COORD_DISCONNECT}"
adb shell input tap ${COORD_DISCONNECT}
sleep 1.2
adb shell cmd statusbar collapse
sleep 0.8

echo "==> Resetting ShellZero to virgin cold-install state for recorded take"
adb shell am force-stop com.keyrook.shellzero
adb shell pm clear com.keyrook.shellzero
adb shell pm revoke com.keyrook.shellzero android.permission.POST_NOTIFICATIONS 2>/dev/null || true
adb shell input keyevent 3
sleep 1.5

# Pre-launch ShellZero to warm Zygote / ART? No — keep authentic cold launch right at start of recording!
echo "==> PASS 2 (RECORDED TAKE): Full 1080x2400 Dark Mode, 8 Mbps, ZERO uiautomator lag"
adb shell rm -f /sdcard/fgs-demo.mp4
T_START="$(now_ms)"
adb shell "screenrecord --size 1080x2400 --bit-rate 8000000 --time-limit 90 /sdcard/fgs-demo.mp4" &
REC_PID=$!
sleep 0.4

# Phase 1: Cold launch on local shell — verify NO FGS notification
T_PHASE1="$(now_ms)"
adb shell am start -W -n com.keyrook.shellzero/.MainActivity
sleep 1.4
adb exec-out screencap -p > "${OUT_DIR}/01-cold-launch.png"

FGS_BEFORE="$(adb shell dumpsys activity services com.keyrook.shellzero | grep -i 'isForeground=true' || true)"
if [[ -n "${FGS_BEFORE}" ]]; then
  echo "ERROR: Service unexpectedly in foreground on cold launch!" >&2
  exit 1
fi

adb shell cmd statusbar expand-notifications
sleep 1.8
adb exec-out screencap -p > "${OUT_DIR}/02-shade-no-fgs.png"
adb shell cmd statusbar collapse
sleep 1.4

# Phase 2: User taps SSH -> fills prod-eu-01 -> Allow notifications -> Trust & Save TOFU
T_PHASE2="$(now_ms)"
adb shell input tap ${COORD_SSH}
sleep 1.2
adb shell input tap ${COORD_LABEL}
sleep 1.0
adb shell input text "prod-eu-01"
sleep 0.25
adb shell input tap ${COORD_TARGET}
sleep 0.2
adb shell input text "deploy@10.0.2.2"
sleep 0.25
adb shell input tap ${COORD_PORT}
sleep 0.2
adb shell input keyevent 123 67 67 67 67
adb shell input text "2222"
sleep 0.25
adb shell input tap ${COORD_PW}
sleep 0.2
adb shell input text "demo2026"
sleep 0.5
adb exec-out screencap -p > "${OUT_DIR}/03-ssh-sheet-filled.png"
adb shell input tap ${COORD_CONNECT}

# Fast 50ms window-focus poll (zero uiautomator lag) until Android 15 permission dialog is live
for _ in $(seq 1 40); do
  if adb shell dumpsys window 2>/dev/null | grep -q 'GrantPermissionsActivity'; then
    break
  fi
  sleep 0.1
done
sleep 0.8
adb shell input tap ${COORD_ALLOW}

# Wait until permission dialog dismisses and reveals Verify SSH Host Key (TOFU)
for _ in $(seq 1 30); do
  if ! adb shell dumpsys window 2>/dev/null | grep -q 'GrantPermissionsActivity'; then
    break
  fi
  sleep 0.1
done
sleep 0.9
adb exec-out screencap -p > "${OUT_DIR}/04-tofu-verify.png"
adb shell input tap ${COORD_TRUST}
sleep 1.6

# Phase 3: Live SSH2 session active -> hide keyboard -> run docker ps -> show FGS notification
T_PHASE3="$(now_ms)"
sleep 0.5
hide_keyboard
adb shell input text "docker"
adb shell input keyevent 62
adb shell input text "ps"
adb shell input keyevent 66
sleep 1.6
adb exec-out screencap -p > "${OUT_DIR}/05-ssh-connected.png"

FGS_ACTIVE="$(adb shell dumpsys activity services com.keyrook.shellzero | grep -i 'isForeground=true' || true)"
if [[ -z "${FGS_ACTIVE}" ]]; then
  echo "ERROR: Expected ShellZeroService to be in foreground during active SSH2 session!" >&2
  exit 1
fi

adb shell cmd statusbar expand-notifications
sleep 0.9
adb shell input swipe "${NOTIF_X}" "${NOTIF_Y}" "${NOTIF_X}" "$((NOTIF_Y + 260))" 260
sleep 2.2
adb exec-out screencap -p > "${OUT_DIR}/06-fgs-notification.png"
adb shell cmd statusbar collapse
sleep 0.6

# Phase 4: Switch to Home screen -> wait -> return to live SSH2 session & run uptime
T_PHASE4="$(now_ms)"
adb shell input keyevent 3
sleep 2.2
adb exec-out screencap -p > "${OUT_DIR}/07-home-backgrounded.png"
adb shell am start -W -n com.keyrook.shellzero/.MainActivity
sleep 0.7
hide_keyboard
adb shell input text "uptime"
adb shell input keyevent 66
sleep 1.8
adb exec-out screencap -p > "${OUT_DIR}/08-resumed-alive.png"

# Phase 5: Pull down shade -> tap Disconnect All -> notification immediately vanishes
T_PHASE5="$(now_ms)"
adb shell cmd statusbar expand-notifications
sleep 1.1
adb shell input tap ${COORD_DISCONNECT}
sleep 2.2
adb exec-out screencap -p > "${OUT_DIR}/09-after-disconnect.png"
adb shell cmd statusbar collapse
sleep 0.5
T_END="$(now_ms)"

FGS_AFTER="$(adb shell dumpsys activity services com.keyrook.shellzero | grep -i 'isForeground=true' || true)"
if [[ -n "${FGS_AFTER}" ]]; then
  echo "ERROR: Service remained in foreground after Disconnect All!" >&2
  exit 1
fi

echo "==> Stopping screenrecord and saving timestamps.json"
adb shell pkill -2 screenrecord || true
wait "${REC_PID}" || true
REC_PID=""
sleep 1.2
adb pull /sdcard/fgs-demo.mp4 "${OUT_DIR}/fgs-demo.mp4"

python3 - <<PY > "${OUT_DIR}/timestamps.json"
import json
t0 = ${T_START}
data = {
  "phase1_cold": round((${T_PHASE1} - t0) / 1000.0, 3),
  "phase2_ssh": round((${T_PHASE2} - t0) / 1000.0, 3),
  "phase3_fgs": round((${T_PHASE3} - t0) / 1000.0, 3),
  "phase4_bg": round((${T_PHASE4} - t0) / 1000.0, 3),
  "phase5_stop": round((${T_PHASE5} - t0) / 1000.0, 3),
  "total_sec": round((${T_END} - t0) / 1000.0, 3),
}
print(json.dumps(data, indent=2))
PY
cat "${OUT_DIR}/timestamps.json"
ls -lh "${OUT_DIR}/"
echo "Dark-Mode 1080p zero-lag FGS recording complete!"
