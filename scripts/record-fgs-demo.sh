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

# Verified deterministic Pixel 6 (1080x2400 @ 420dpi, API 35 Dark Mode) UI coordinates
COORD_SSH="656 195"
COORD_LABEL="540 1318"
COORD_TARGET="540 734"
COORD_PORT="212 881"
COORD_PW="540 1175"
COORD_CONNECT="890 1418"
COORD_ALLOW="540 1312"
COORD_TRUST="893 2238"
NOTIF_X="587"
NOTIF_Y="860"
COORD_DISCONNECT="295 1037"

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

find_node_once() {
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
            bounds = node.attrib.get("bounds") or ""
            matched = (txt == needle or desc == needle) if exact else (needle in txt or needle in desc)
            if matched:
                m = re.match(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", bounds)
                if m:
                    x1, y1, x2, y2 = map(int, m.groups())
                    print(f"{(x1 + x2) // 2} {(y1 + y2) // 2}")
                    sys.exit(0)
sys.exit(1)
' "$@"
}

hide_keyboard() {
  if adb shell dumpsys window InputMethod 2>/dev/null | grep -q 'mHasSurface=true' || \
     adb shell dumpsys input_method 2>/dev/null | grep -q 'mInputShown=true'; then
    adb shell input keyevent 4
    sleep 0.45
  fi
}

echo "==> Installing clean R8 Release APK + enabling Android 15 Dark Mode"
adb uninstall com.keyrook.shellzero >/dev/null 2>&1 || true
adb install -r "${APK}"
adb logcat -c

# Settle emulator and dismiss any cold-boot launcher ANR ("Close app")
sleep 8
for _ in 1 2 3; do
  if coords="$(find_node_once "=Close app" "Close app")"; then
    echo "Closing cold-boot ANR dialog at ${coords}"
    adb shell input tap ${coords}
    sleep 2.5
  else
    break
  fi
done

adb shell cmd uimode night yes
adb shell settings put global window_animation_scale 0.75 || true
adb shell settings put global transition_animation_scale 0.75 || true
adb shell settings put global animator_duration_scale 0.75 || true
adb shell service call notification 1 >/dev/null 2>&1 || true
adb shell input keyevent 3
sleep 2

echo "==> RECORDED TAKE: Full 1080x2400 Dark Mode, 8 Mbps, ZERO uiautomator lag"
adb shell rm -f /sdcard/fgs-demo.mp4
T_START="$(now_ms)"
adb shell "screenrecord --size 1080x2400 --bit-rate 8000000 --time-limit 90 /sdcard/fgs-demo.mp4" &
REC_PID=$!
sleep 0.4

# Phase 1: Cold launch on local shell — hide IME so full terminal shows, verify NO FGS
T_PHASE1="$(now_ms)"
adb shell am start -W -n com.keyrook.shellzero/.MainActivity
sleep 1.6
hide_keyboard
sleep 0.5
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
sleep 1.2

# Phase 2: User taps SSH -> fills prod-eu-01 -> Allow notifications -> Trust & Save TOFU
T_PHASE2="$(now_ms)"
adb shell input tap ${COORD_SSH}
sleep 1.1
adb shell input tap ${COORD_LABEL}
sleep 0.9
adb shell input text "prod-eu-01"
sleep 0.2
adb shell input tap ${COORD_TARGET}
sleep 0.2
adb shell input text "deploy@10.0.2.2"
sleep 0.2
adb shell input tap ${COORD_PORT}
sleep 0.2
adb shell input keyevent 123 67 67 67 67
adb shell input text "2222"
sleep 0.2
adb shell input tap ${COORD_PW}
sleep 0.2
adb shell input text "demo2026"
sleep 0.5
adb exec-out screencap -p > "${OUT_DIR}/03-ssh-sheet-filled.png"

# Tap Connect SSH ONCE (never double-tap, or a second tap lands on the Verify SSH Host Key scrim!)
# Note: openSsh() connects to localhost in ~50ms so Verify SSH Host Key opens immediately underneath,
# while Android 15 PermissionController launches GrantPermissionsActivity on top ~1.5-3.5s later.
adb shell input tap ${COORD_CONNECT}
GRANT_SEEN=0
for _ in $(seq 1 80); do
  if adb shell dumpsys window 2>/dev/null | grep -Eq 'mCurrentFocus=.*GrantPermissionsActivity'; then
    GRANT_SEEN=1
    break
  fi
  sleep 0.1
done

if [[ "${GRANT_SEEN}" -eq 1 ]]; then
  # Let Android 15 notification permission dialog animate & stay legible, then tap Allow
  sleep 0.9
  for attempt in 1 2; do
    if ! adb shell dumpsys window 2>/dev/null | grep -Eq 'mCurrentFocus=.*GrantPermissionsActivity'; then
      break
    fi
    adb shell input tap ${COORD_ALLOW}
    for _ in $(seq 1 25); do
      if ! adb shell dumpsys window 2>/dev/null | grep -Eq 'mCurrentFocus=.*GrantPermissionsActivity'; then
        break 2
      fi
      sleep 0.1
    done
  done
fi

# Hold Verify SSH Host Key (TOFU) so reviewer sees SHA-256 fingerprint verification, then Trust & Save
sleep 1.1
adb exec-out screencap -p > "${OUT_DIR}/04-tofu-verify.png"
adb shell input tap ${COORD_TRUST}

# Wait (fast 100ms dumpsys poll) for live SSH2 foreground service promotion
FGS_ACTIVE=""
for i in $(seq 1 60); do
  FGS_ACTIVE="$(adb shell dumpsys activity services com.keyrook.shellzero | grep -i 'isForeground=true' || true)"
  if [[ -n "${FGS_ACTIVE}" ]]; then
    break
  fi
  if [[ "${i}" -eq 25 ]]; then
    if trust_fb="$(find_node_once "=Trust & Save" "Trust & Save" 2>/dev/null)"; then
      echo "Retrying Trust & Save at live coordinates ${trust_fb}"
      adb shell input tap ${trust_fb}
    fi
  fi
  sleep 0.1
done
if [[ -z "${FGS_ACTIVE}" ]]; then
  echo "ERROR: Expected ShellZeroService to be in foreground during active SSH2 session!" >&2
  exit 1
fi

# Phase 3: Live SSH2 session active -> run docker ps -> hide keyboard for full OLED view -> show FGS notification
T_PHASE3="$(now_ms)"
sleep 0.6
adb shell input text "docker"
adb shell input keyevent 62
adb shell input text "ps"
adb shell input keyevent 66
sleep 0.6
hide_keyboard
sleep 1.4
adb exec-out screencap -p > "${OUT_DIR}/05-ssh-connected.png"

adb shell cmd statusbar expand-notifications
sleep 0.9
DISCONNECT_COORDS="$(find_node_once "=Disconnect All" "Disconnect All" 2>/dev/null || true)"
if [[ -z "${DISCONNECT_COORDS}" ]]; then
  if live_notif="$(find_node_once "ShellZero SSH" "active SSH session" 2>/dev/null)"; then
    NOTIF_X="$(echo "${live_notif}" | awk '{print $1}')"
    NOTIF_Y="$(echo "${live_notif}" | awk '{print $2}')"
  fi
  adb shell input swipe "${NOTIF_X}" "${NOTIF_Y}" "${NOTIF_X}" "$((NOTIF_Y + 260))" 260
  sleep 0.7
  DISCONNECT_COORDS="$(find_node_once "=Disconnect All" "Disconnect All" 2>/dev/null || echo "${COORD_DISCONNECT}")"
fi
echo "Resolved DISCONNECT_COORDS=${DISCONNECT_COORDS}"
sleep 1.5
adb exec-out screencap -p > "${OUT_DIR}/06-fgs-notification.png"
adb shell cmd statusbar collapse
sleep 0.8

# Phase 4: Switch to Home screen -> wait -> return to live SSH2 session & run uptime
T_PHASE4="$(now_ms)"
adb shell input keyevent 3
sleep 2.0
adb exec-out screencap -p > "${OUT_DIR}/07-home-backgrounded.png"
adb shell am start -W -n com.keyrook.shellzero/.MainActivity
sleep 0.7
adb shell input text "uptime"
adb shell input keyevent 66
sleep 0.6
hide_keyboard
sleep 1.5
adb exec-out screencap -p > "${OUT_DIR}/08-resumed-alive.png"

# Phase 5: Pull down shade -> tap Disconnect All -> notification immediately vanishes -> show disconnected tab
T_PHASE5="$(now_ms)"
adb shell cmd statusbar expand-notifications
sleep 1.0
adb shell input tap ${DISCONNECT_COORDS}
sleep 2.4
adb exec-out screencap -p > "${OUT_DIR}/09-after-disconnect.png"
adb shell cmd statusbar collapse
sleep 1.6
T_END="$(now_ms)"

FGS_AFTER="$(adb shell dumpsys activity services com.keyrook.shellzero | grep -i 'isForeground=true' || true)"
if [[ -n "${FGS_AFTER}" ]]; then
  echo "ERROR: Service remained in foreground after Disconnect All!" >&2
  exit 1
fi

# Flush Android 15 software c2.android.avc.encoder pipeline (~20-30 buffered frames) so every frame
# through Disconnect All + shade collapse + disconnected tab is guaranteed written before SIGINT.
# render-fgs-studio.mjs trims cleanly at timestamps.json total_sec.
echo "==> Flushing software MediaCodec encoder tail before stopping screenrecord"
adb shell input keyevent 3
sleep 0.5
for _ in 1 2 3 4; do
  adb shell input swipe 860 1200 220 1200 320
  sleep 0.25
  adb shell input swipe 220 1200 860 1200 320
  sleep 0.25
done
sleep 0.6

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
