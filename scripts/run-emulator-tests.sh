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
adb shell input keyevent 4
sleep 1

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
