#!/usr/bin/env bash
# APK를 에뮬레이터에 설치하고 열어서, 비서실 로그인 화면이 주소창 없이 뜨는지 확인한다. (GitHub Actions용)
set -euo pipefail
APK="$1"; SHOTS="$2"; PKG=com.jinchaejapchae.aioffice
IMG="system-images;android-35;google_apis;x86_64"
mkdir -p "$SHOTS"
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
export ANDROID_AVD_HOME="$HOME/.android/avd"; mkdir -p "$ANDROID_AVD_HOME"
sdkmanager --install "$IMG" emulator platform-tools >/dev/null
echo no | avdmanager create avd -n t -k "$IMG" -d pixel_7 --force >/dev/null
emulator -avd t -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect -memory 3072 >"$SHOTS/emulator.log" 2>&1 &
trap 'adb emu kill >/dev/null 2>&1 || true' EXIT
sleep 5; kill -0 $! || { cat "$SHOTS/emulator.log"; exit 1; }
timeout 120 adb wait-for-device
timeout 240 adb shell 'while [ "$(getprop sys.boot_completed)" != 1 ]; do sleep 2; done'

shot() { adb exec-out screencap -p > "$SHOTS/$1.png"; }
ui() { adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 && adb exec-out cat /sdcard/ui.xml || true; }
open_app() {
  adb shell am force-stop com.android.chrome; adb shell am force-stop "$PKG"
  adb logcat -c || true
  adb shell am start -W -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n "$PKG/com.google.androidbrowserhelper.trusted.LauncherActivity"
}
wait_text() {
  for _ in $(seq 1 15); do ui > "$SHOTS/ui.xml"; grep -q "$1" "$SHOTS/ui.xml" && ! grep -q nexuslauncher "$SHOTS/ui.xml" && return 0; sleep 3; done
  return 1
}

# Chrome 첫 실행 안내를 건너뛰고, 사이트 소유 확인(assetlinks.json)은 통과한 것으로 친다
adb shell 'echo "chrome --disable-fre --no-first-run --no-default-browser-check --disable-digital-asset-link-verification-for-url=https://jinchaejapchae.github.io" > /data/local/tmp/chrome-command-line'
adb shell am set-debug-app --persistent com.android.chrome
adb install -r "$APK" >/dev/null
adb shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS

open_app
sleep 3; shot open3; sleep 6; shot open9
adb logcat -d > "$SHOTS/logcat.txt"; adb shell dumpsys activity activities > "$SHOTS/activities.txt"
wait_text "AI 비서실" || { shot fail; echo "비서실 화면이 뜨지 않음"; exit 1; }
sleep 4; shot login; ui > "$SHOTS/ui.xml"
adb shell dumpsys activity activities | grep -m1 -E "topResumedActivity" | tee "$SHOTS/top.txt"
if grep -q 'text="[^"]*github.io' "$SHOTS/ui.xml"; then echo "주소창이 보임"; exit 1; fi
adb shell pm list packages | grep -q "$PKG"
echo "OK: 설치와 실행 확인"
