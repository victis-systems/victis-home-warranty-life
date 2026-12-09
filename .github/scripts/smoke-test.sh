#!/usr/bin/env bash
# Installs the debug APK on the emulator, opens it, and checks that the web
# app actually loads, then walks through adding an item and reading a real
# receipt photo with the offline receipt reader inside the real WebView
# (webview-flow.mjs), with the emulator's network cut off so it proves the app
# works offline. Then checks
# that Back steps back inside the app and, at the top, sends the app to the
# background without closing it. The emulator runs with no audio (silent).
# Saves screenshots, the screen's text and the log for anyone who wants to look.
set -u
APK="$1"
PKG=$(node -p "require('./android-app/capacitor.config.json').appId")
echo "App ID: $PKG"
OUT=smoke
mkdir -p "$OUT"
fail() { echo "::error::$1"; adb logcat -d > "$OUT/logcat.txt" 2>/dev/null || true; exit 1; }

# A slow emulator sometimes shows "Pixel Launcher isn't responding" over
# everything. Hide those dialogs, and tap Wait if one still shows.
adb shell settings put global hide_error_dialogs 1 || true
dismiss_anr() {
  grep -qE "isn('|&apos;)t responding" "$OUT/ui.xml" 2>/dev/null || return 1
  local b
  b=$(grep -o 'text="Wait"[^>]*bounds="\[[0-9]*,[0-9]*\]\[[0-9]*,[0-9]*\]"' "$OUT/ui.xml" | grep -o '\[[0-9]*,[0-9]*\]\[[0-9]*,[0-9]*\]' | head -1)
  if [ -n "$b" ]; then
    set -- $(echo "$b" | tr '[],' '   ')
    adb shell input tap $(( ($1 + $3) / 2 )) $(( ($2 + $4) / 2 ))
  else
    adb shell input keyevent KEYCODE_BACK
  fi
  echo "Dismissed a system 'isn't responding' dialog."
  sleep 2
  adb shell am start -n "$PKG/.MainActivity" >/dev/null 2>&1 || true
  return 0
}

adb install -r "$APK" || fail "install failed"
# Allow notifications up front, as the person would when they turn reminders on.
adb shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS || true
adb logcat -c
adb shell am start -W -n "$PKG/.MainActivity" || fail "could not start the app"

# Give the page time to start (the emulator is slow), then read the screen.
ok=0
for i in $(seq 1 18); do
  sleep 5
  adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 || continue
  adb pull /sdcard/ui.xml "$OUT/ui.xml" >/dev/null 2>&1 || continue
  dismiss_anr && continue
  texts=$(grep -o 'text="[^"]\+"' "$OUT/ui.xml" | wc -l)
  if ! grep -q 'Loading…' "$OUT/ui.xml" && [ "$texts" -ge 5 ]; then ok=1; break; fi
done
adb exec-out screencap -p > "$OUT/screen.png" || true
adb logcat -d > "$OUT/logcat.txt"

echo "Text on screen:"
grep -o 'text="[^"]\+"' "$OUT/ui.xml" | head -40 || true

grep -qi 'Webpage not available\|net::ERR_' "$OUT/ui.xml" && fail "the WebView showed an error page"
grep -q 'App start failed' "$OUT/logcat.txt" && fail "the page logged 'App start failed'"
[ "$ok" = 1 ] || fail "the app did not finish loading (still on the loading screen or blank)"

# Walk through the app in the real WebView, offline.
adb shell svc wifi disable >/dev/null 2>&1 || true
adb shell svc data disable >/dev/null 2>&1 || true
PID=$(adb shell pidof "$PKG" | tr -d '\r')
[ -n "$PID" ] || fail "the app isn't running"
adb forward tcp:9333 "localabstract:webview_devtools_remote_$PID" || fail "couldn't reach the WebView's DevTools socket"
node .github/scripts/webview-flow.mjs 9333 "$OUT" || fail "the walk-through in the WebView failed (see the steps above)"
adb exec-out screencap -p > "$OUT/after-flow.png" || true

# Back inside a screen goes back home; open one first.
node .github/scripts/webview-flow.mjs 9333 "$OUT" open-form || fail "couldn't open the item form"
adb shell input keyevent KEYCODE_BACK
sleep 2
adb shell pidof "$PKG" >/dev/null || fail "Back inside a screen closed the app"
node .github/scripts/webview-flow.mjs 9333 "$OUT" expect-home || fail "Back inside a screen didn't go back home"

# Back at the top level should background the app, not kill it.
adb shell input keyevent KEYCODE_BACK
sleep 3
adb shell pidof "$PKG" >/dev/null || fail "Back closed the app instead of sending it to the background"

# Reminders (the app's own Android code): a test reminder a few seconds away must be posted.
adb shell am start -n "$PKG/.MainActivity" >/dev/null 2>&1
sleep 3
node .github/scripts/webview-flow.mjs 9333 "$OUT" reminders || fail "couldn't turn reminders on"
posted=0
for i in $(seq 1 20); do
  sleep 3
  adb shell dumpsys notification --noredact > "$OUT/notifications.txt" 2>/dev/null || true
  if grep -q "Home and Warranty Life test reminder" "$OUT/notifications.txt"; then posted=1; break; fi
done
if [ "$posted" != 1 ]; then
  adb shell dumpsys alarm | grep -A4 "$PKG" | head -40 || true
  adb logcat -d | grep -iE "homewarranty|ReminderReceiver|AlarmManager" | tail -30 || true
  fail "the test reminder wasn't posted"
fi
echo "ok   a reminder was posted by the app's own alarm"
adb shell dumpsys alarm > "$OUT/alarms-before.txt" 2>/dev/null || true

# Tapping a reminder opens its item (same intent the notification carries).
ITEM=$(node .github/scripts/webview-flow.mjs 9333 "$OUT" item-id 2>/dev/null | tail -1)
adb shell am start -n "$PKG/.MainActivity" --es systems.victis.homewarrantylife.ACTION "item:$ITEM" >/dev/null 2>&1
sleep 3
node .github/scripts/webview-flow.mjs 9333 "$OUT" expect-item || fail "opening a reminder didn't show its item"

node .github/scripts/webview-flow.mjs 9333 "$OUT" restore-sync || fail "couldn't set the real reminders again"
sleep 2
adb shell dumpsys alarm > "$OUT/alarms.txt" 2>/dev/null || true
grep -q "$PKG" "$OUT/alarms.txt" || fail "no alarm is set for the next reminder"
echo "ok   the next reminder's alarm is set"
adb shell pidof "$PKG" >/dev/null || fail "the app stopped running during the checks"
adb logcat -d > "$OUT/logcat.txt"
# Print every crash in the log, so the job log shows it. Only a crash in this app fails the test;
# the emulator's own apps sometimes crash on the software GPU, and that isn't the app's fault.
if grep -q "FATAL EXCEPTION" "$OUT/logcat.txt"; then
  grep -A 15 "FATAL EXCEPTION" "$OUT/logcat.txt" | head -80
  grep -A 2 "FATAL EXCEPTION" "$OUT/logcat.txt" | grep -q "Process: $PKG" && fail "the log shows a crash in the app"
  echo "note another process crashed on the emulator, not this app (shown above)"
fi
echo "Smoke test passed."
