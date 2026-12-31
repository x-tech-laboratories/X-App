#!/usr/bin/env bash
# Runs the phone daemon's checks on the connected emulator and writes <results>/summary.md, with logcat per step.
#
# Usage: tests/android-daemon/run.sh <app.apk> <runtime.apk> <results>
#
# The app is a release build: shrunk, not debuggable, signed with a throwaway key, as an app is published.
#
# 1. Without the X-Tech Node runtime: the page reports not_installed and shows the Install screen.
# 2. With the released runtime: the page starts the test app's own daemon (bundled by x-app-android), gets its port and
#    token, reads /health, a request without the token is refused, the page's calls and event stream reach it through
#    web_api, and render_app draws the app; the daemon runs in the :daemon process and has the app's own Java handler.
#    Its sync node listens on the app's port and answers a connection from outside the phone.
#    It lists itself to other devices as a phone.
# 3. The daemon keeps answering after the app's own process ends.
# 4. Opened again after the daemon was killed, with its daemon.json left behind: a new daemon answers and the app draws.
# 5. Told to stop, Node's start returns and the :daemon process ends.
# 6. A daemon that cannot start: the page says so with the reason and Try again, which works once the cause is gone.
# 7. The contacts permission, asked for by the page: each answer in Android's dialog, a grant while the app's settings are
#    open and a revoke, seen by the page and by the daemon.
# 8. Data an older version kept in the page: a new daemon takes it over, starts again on it, and the app draws it.
# 9. The notification question refused: it comes once, and the app draws with its daemon running.
# 10. A notice set ahead: its alarm outlives an update of the app and the end of the daemon, is set again when the phone has
#     started, and rings while the phone sleeps with neither the app nor its daemon running. The next daemon does not show
#     the same notice again, and sets a new one though the file they are kept in is damaged.
# Every step also fails on an uncaught error in the page's console or a crash of the app.
set -uo pipefail

APK=$1
RUNTIME_APK=$2
RES=$3
APP=com.xtechlaboratories.xappdaemontest
RUNTIME=com.xtechlaboratories.noderuntime
# The test app's sync port, `ports.peer` in app/src/test_app.ts.
PEER_PORT=27795
HERE=$(cd "$(dirname "$0")" && pwd)
mkdir -p "${RES}"
SUMMARY="${RES}/summary.md"
FAILED=0

sh_() { adb shell "$@" | tr -d '\r'; }

adb wait-for-device
# Root reads the app's own files, since a release build allows no run-as; Google APIs images allow it.
adb root > /dev/null 2>&1
sleep 3
adb wait-for-device
{
  echo "## API $(sh_ getprop ro.build.version.sdk) ($(sh_ getprop ro.build.version.release)), ABIs \`$(sh_ getprop ro.product.cpu.abilist)\`"
  echo
  echo "| check | expected | got |"
  echo "|---|---|---|"
} > "${SUMMARY}"

# record <check> <expected> <got> [must]
record() {
  local got
  got=$(printf '%s' "$3" | tr '|\n' '/ ' | cut -c1-500)
  printf '| %s | %s | %s |\n' "$1" "$2" "${got}" >> "${SUMMARY}"
  echo "== $1: expected $2, got ${got}"
  if [ "${4:-}" = must ] && ! printf '%s' "$3" | grep -qF -- "$2"; then FAILED=1; fi
}

finish() {
  cat "${SUMMARY}"
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then cat "${SUMMARY}" >> "${GITHUB_STEP_SUMMARY}"; fi
  exit "${FAILED}"
}

# The emulator now and then ends the app's process when a Google service it uses restarts; it is opened again.
reopen_if_gone() {
  if [ -n "$(sh_ pidof "${APP}")" ]; then return 0; fi
  echo "== the app's process is gone; opening it again"
  adb shell am start -n "${APP}/.MainActivity" > /dev/null
}

# The page's line for one step, waiting up to <seconds> for it: "XAPP_TEST <step> <json>" from Capacitor's console.
page_line() {
  local step=$1 seconds=$2 line
  for _ in $(seq "${seconds}"); do
    line=$(adb logcat -d -s Capacitor/Console:* 2> /dev/null | tr -d '\r' | grep -o "XAPP_TEST ${step} .*" | tail -n1)
    if [ -n "${line}" ]; then
      printf '%s' "${line#XAPP_TEST "${step}" }"
      return 0
    fi
    reopen_if_gone >&2
    sleep 1
  done
  return 1
}

open_app() {
  adb shell am force-stop "${APP}"
  adb logcat -c
  adb shell am start -W -n "${APP}/.MainActivity" > /dev/null
}

# record_none <check> <text>: fails when there is any text.
record_none() {
  printf '| %s | none | %s |\n' "$1" "$(printf '%s' "$2" | tr '|\n' '/ ' | cut -c1-500)" >> "${SUMMARY}"
  echo "== $1: ${2:-none}"
  if [ -n "$2" ]; then FAILED=1; fi
}

# A file in the app's data folder.
app_file() { sh_ cat "/data/data/${APP}/files/$1" 2> /dev/null; }

# The page's address, text and console through the WebView's DevTools socket, as JSON; empty while there is none.
page_text() {
  local pid
  pid=$(sh_ pidof "${APP}" | awk '{print $1}')
  [ -n "${pid}" ] || return 0
  adb forward tcp:19222 "localabstract:webview_devtools_remote_${pid}" > /dev/null
  timeout 20 node "${HERE}/page_text.mjs" "$@" 19222 2> /dev/null || true
}

# check_page <step> <check> <text> <seconds>: the page shows the text in time, with no uncaught error and no crash.
check_page() {
  local seen="" until=$((SECONDS + $4))
  while [ "${SECONDS}" -lt "${until}" ]; do
    reopen_if_gone
    seen=$(page_text)
    if printf '%s' "${seen}" | grep -qF -- "$3"; then break; fi
    sleep 2
  done
  printf '%s\n' "${seen}" > "${RES}/$1-page.json"
  adb exec-out screencap -p > "${RES}/$1.png"
  save_log "$1"
  record "$2" "$3" "${seen:-no page}" must
  record_none "$1: uncaught errors in the page" "$(printf '%s' "${seen}" | grep -oE '"Uncaught: [^"]*' | head -n 3; grep -F 'Capacitor/Console' "${RES}/$1.log" | grep -F 'Uncaught' | head -n 3)"
  record_none "$1: the app crashed" "$(grep -A1 'FATAL EXCEPTION' "${RES}/$1.log" | grep -F "Process: ${APP}" | head -n 2)"
}

# tap <resource id> <seconds>: taps the element Android shows with that id, such as a button of its permission dialog.
tap() {
  local bounds until=$((SECONDS + $2))
  while [ "${SECONDS}" -lt "${until}" ]; do
    adb shell uiautomator dump /data/local/tmp/window.xml > /dev/null 2>&1
    bounds=$(sh_ cat /data/local/tmp/window.xml 2> /dev/null | grep -o "resource-id=\"$1\"[^>]*" | grep -o 'bounds="[^"]*"' | grep -oE '[0-9]+' | tr '\n' ' ')
    if [ -n "${bounds}" ]; then
      # shellcheck disable=SC2086 # The four numbers are words of their own.
      set -- ${bounds}
      adb shell input tap $((($1 + $3) / 2)) $((($2 + $4) / 2))
      return 0
    fi
    sleep 1
  done
  adb exec-out screencap -p > "${RES}/no-$(basename "$1").png"
  echo "== nothing on the screen with the id $1"
  return 1
}

# check_daemon_permission <check> <text>: what the daemon last wrote of its permissions, heard within ten seconds.
check_daemon_permission() {
  local seen=""
  for _ in $(seq 10); do
    seen=$(app_file x-app-data/permissions-check.json)
    if printf '%s' "${seen}" | grep -qF -- "$2"; then break; fi
    sleep 1
  done
  record "$1" "$2" "${seen:-no permissions-check.json}" must
}

save_log() { adb logcat -d > "${RES}/$1.log" 2>&1; }

case ",$(sh_ getprop ro.product.cpu.abilist)," in
  *,arm64-v8a,*) ;;
  *)
    record "arm64 code runs here" "yes" "no arm64-v8a in the ABI list" must
    finish
    ;;
esac

adb uninstall "${RUNTIME}" > /dev/null 2>&1 || true
adb uninstall "${APP}" > /dev/null 2>&1 || true
adb install -r "${APK}" | tail -n1
record_none "the app is debuggable" "$(sh_ dumpsys package "${APP}" | grep -E 'flags=\[.* DEBUGGABLE ' | head -n1)"
# The service's notification on Android 13 and later, granted ahead so the start does not wait for the dialog.
adb shell pm grant "${APP}" android.permission.POST_NOTIFICATIONS 2> /dev/null || true

# ── 1. No runtime ────────────────────────────────────────────────────────────

open_app
state=$(page_line runtime 60 || echo "no line")
record "runtime state without the runtime" '"state":"not_installed"' "${state}" must
screen=$(page_line screen 30 || echo "no line")
record "runtime screen" '{"heading":"Install the X-Tech Node runtime","buttons":["Install"]}' "${screen}" must
check_page 1-not-installed "the Install screen is what the page shows" "Install the X-Tech Node runtime" 30

# ── 2. Released runtime ──────────────────────────────────────────────────────

adb install -r "${RUNTIME_APK}" | tail -n1
open_app
state=$(page_line runtime 60 || echo "no line")
record "runtime state with the released runtime" '"state":"ok"' "${state}" must
check=$(page_line check 180 || echo "no line")
record "page reached the daemon's /health" '"answered":true' "${check}" must
record "health has process.versions.mobile" '"mobile":"' "${check}" must
record "health names the app's database in its data folder" "/files/x-app-data/x-app-daemon-test.db" "${check}" must
record "WebView request without the token" "401" "$(page_line no_token 30 || echo "no line")" must
record "page's calls through web_api with the token" '"from the page"' "$(page_line calls 60 || echo "no line")" must
record "another window heard the change on its event stream" '"heard":true' "$(page_line event 60 || echo "no line")" must
main_pid=$(sh_ pidof "${APP}")
daemon_pid=$(sh_ pidof "${APP}:daemon")
record "daemon runs in its own process" "${APP}:daemon" "$( [ -n "${daemon_pid}" ] && [ "${daemon_pid}" != "${main_pid}" ] && echo "${APP}:daemon pid ${daemon_pid}, app pid ${main_pid}" || echo "app pid '${main_pid}', daemon pid '${daemon_pid}'")" must
bridge=$(app_file x-app-data/bridge-check.json || echo "no bridge-check.json")
echo "${bridge}" > "${RES}/2-bridge.json"
record "daemon called Java over the bridge" '"echo":{"word":"hi"}' "${bridge}" must
record "bridge: device.info" '"package":"'"${APP}"'"' "${bridge}" must
record "bridge: the app's own handler" '"greeting":"hello daemon"' "${bridge}" must
record "bridge: multicast lock held" '"multicast":true' "${bridge}" must
record "bridge: unknown handler refused" '"missing":{"error":' "${bridge}" must
record "bridge: the state of an undeclared permission refused" '"undeclared":{"error":"the app does not declare android.permission.READ_SMS' "${bridge}" must
record "bridge: event from Java reached the daemon" '"event":{"n":1}' "${bridge}" must
record "bridge: notice shown" '"notice":true' "${bridge}" must
# Android lists a notice a moment after it was posted.
for _ in $(seq 15); do
  listed=$(sh_ dumpsys notification --noredact | grep -o 'Bridge check' | head -n1)
  if [ -n "${listed}" ]; then break; fi
  sleep 1
done
record "the notice is in Android's list" "Bridge check" "${listed:-not found}" must
app_file x-app-daemon-run/last_exit.json > "${RES}/2-last-exit.json" 2> /dev/null
app_file x-app-daemon-run/node.log > "${RES}/2-node.log" 2> /dev/null
if [ -s "${RES}/2-node.log" ]; then echo "== Node's output:"; cat "${RES}/2-node.log"; fi
check_page 2-runtime "render_app drew the app with the daemon's notes" "Note: from the page" 60
record_none "Java handlers the daemon could not load" "$(grep -F 'could not register the handlers of' "${RES}/2-runtime.log" | head -n 3)"

# ── 3. After the app's own process ends ──────────────────────────────────────

handshake=$(app_file x-app-daemon-run/daemon.json)
port=$(printf '%s' "${handshake}" | grep -o '"port":[0-9]*' | cut -d: -f2)
token=$(printf '%s' "${handshake}" | grep -o '"token":"[0-9a-f]*"' | cut -d'"' -f4)
adb forward tcp:18765 "tcp:${port}" > /dev/null
health() { curl -s -m 10 -o /dev/null -w '%{http_code}' "$@" http://127.0.0.1:18765/health; }
record "health from the computer with the token" "200" "$(health -H "Authorization: Bearer ${token}")" must
record "health from the computer without the token" "401" "$(health)" must
# The sync node, which the daemon starts before it writes daemon.json: its own word, its log, and a libp2p greeting over the port.
listening=$(curl -s -m 10 -X POST -H "Authorization: Bearer ${token}" -H "Content-Type: application/json" -d '[]' http://127.0.0.1:18765/api/peer_listening/get_peer_listening || echo "no answer")
record "the sync node listens on the app's port" "/tcp/${PEER_PORT}/p2p/" "${listening}" must
record "the sync node reports no error" '"error":""' "${listening}" must
record_none "the daemon's log says it does not listen for sync" "$(app_file x-app-daemon-run/node.log | grep -F 'sync node is not listening')"
adb forward tcp:18766 "tcp:${PEER_PORT}" > /dev/null
greeting=$(timeout 10 bash -c 'exec 3<> /dev/tcp/127.0.0.1/18766 && printf "\x13/multistream/1.0.0\n" >&3 && head -c 20 <&3' | tail -c +2)
record "the sync node answers a connection from the computer" "/multistream/1.0.0" "${greeting:-no answer}" must
record "other devices are told it is a phone" '"kind":"phone"' "$(curl -s -m 10 -X POST -H "Authorization: Bearer ${token}" -H "Content-Type: application/json" -d '[]' http://127.0.0.1:18765/api/device/get_sync_status || echo "no answer")" must
if [ -n "${main_pid}" ]; then sh_ kill "${main_pid}"; fi
sleep 5
record "daemon after the app's process ended" "200" "$(health -H "Authorization: Bearer ${token}") (daemon pid now $(sh_ pidof "${APP}:daemon"))" must
save_log 3-app-closed

# ── 4. A daemon.json left by a daemon that was killed ────────────────────────

adb shell am force-stop "${APP}"
sleep 2
left=$(app_file x-app-daemon-run/daemon.json)
record "daemon.json is left behind by the killed daemon" "${handshake}" "${left:-gone}" must
open_app
check=$(page_line check 180 || echo "no line")
record "a new daemon answered, not the one daemon.json named" '"answered":true' "${check}" must
check_page 4-left-behind "render_app drew the app again" "Note: from the page" 60

# ── 5. Stopping ──────────────────────────────────────────────────────────────

handshake=$(app_file x-app-daemon-run/daemon.json)
port=$(printf '%s' "${handshake}" | grep -o '"port":[0-9]*' | cut -d: -f2)
token=$(printf '%s' "${handshake}" | grep -o '"token":"[0-9a-f]*"' | cut -d'"' -f4)
adb forward tcp:18765 "tcp:${port}" > /dev/null
stopped_pid=$(sh_ pidof "${APP}:daemon")
curl -s -m 10 -X POST -H "Authorization: Bearer ${token}" -H "Content-Type: application/json" -d '[]' http://127.0.0.1:18765/api/daemon/stop_daemon > /dev/null
sleep 20
record "daemon process after it was told to stop" "ended" "$([ -n "${stopped_pid}" ] && [ "$(sh_ pidof "${APP}:daemon")" != "${stopped_pid}" ] && echo ended || echo "pid ${stopped_pid} still runs")" must
save_log 5-stopped

# ── 6. A daemon that cannot start ────────────────────────────────────────────

adb shell am force-stop "${APP}"
# A file where the daemon's data folder belongs, so Node ends at once with an error.
adb shell "mv /data/data/${APP}/files/x-app-data /data/data/${APP}/files/kept && touch /data/data/${APP}/files/x-app-data"
open_app
check_page 6-cannot-start "the page says the daemon did not start" "X-App daemon test's daemon did not start" 200
record "the page shows the daemon's own error" "/files/x-app-data" "$(cat "${RES}/6-cannot-start-page.json")" must
record "the page offers Try again" "Try again" "$(cat "${RES}/6-cannot-start-page.json")" must
adb shell "rm /data/data/${APP}/files/x-app-data && mv /data/data/${APP}/files/kept /data/data/${APP}/files/x-app-data"
page_text --click "Try again" > /dev/null
check_page 6-tried-again "Try again started the daemon and drew the app" "Note: from the page" 180

# ── 7. A run-time permission ─────────────────────────────────────────────────

CONTACTS=android.permission.READ_CONTACTS
DIALOG=com.android.permissioncontroller:id
check_page 7-not-asked "a permission nobody asked for" "Contacts: not_asked." 60
check_daemon_permission "the daemon: not asked" "\"now\":{\"android.permission.ACCESS_NETWORK_STATE\":\"granted\",\"${CONTACTS}\":\"not_asked\"}"
page_text --click "Ask for messages" > /dev/null
check_page 7-undeclared "a permission the app does not declare is refused" "does not declare android.permission.READ_SMS" 30

page_text --click "Ask for contacts" > /dev/null
tap "${DIALOG}/permission_deny_button" 60
check_page 7-denied "refused once in Android's dialog" "Contacts: denied." 30
check_daemon_permission "the daemon hears it was denied" "\"event\":{\"android.permission.ACCESS_NETWORK_STATE\":\"granted\",\"${CONTACTS}\":\"denied\"},\"now\""

page_text --click "Ask for contacts" > /dev/null
tap "${DIALOG}/permission_deny_and_dont_ask_again_button" 60
check_page 7-denied-for-good "refused for good in Android's dialog" "Contacts: denied_for_good." 30
check_daemon_permission "the daemon hears it was denied for good" "\"event\":{\"android.permission.ACCESS_NETWORK_STATE\":\"granted\",\"${CONTACTS}\":\"denied_for_good\"},\"now\""

page_text --click "Open settings" > /dev/null
sleep 5
record "the app's page in Android's settings is open" "com.android.settings" "$(sh_ dumpsys activity activities | grep -E 'topResumedActivity|mResumedActivity' | head -n1)" must
adb shell pm grant "${APP}" "${CONTACTS}"
adb shell am start -n "${APP}/.MainActivity" > /dev/null
check_page 7-granted "granted while the settings were open" "Contacts: granted." 30
check_daemon_permission "the daemon hears it was granted" "\"event\":{\"android.permission.ACCESS_NETWORK_STATE\":\"granted\",\"${CONTACTS}\":\"granted\"},\"now\""

# Android ends the app when a permission is taken away.
adb shell pm revoke "${APP}" "${CONTACTS}"
sleep 3
open_app
check_page 7-revoked "revoked again" "Contacts: denied" 120
check_daemon_permission "the daemon after the revoke" "\"now\":{\"android.permission.ACCESS_NETWORK_STATE\":\"granted\",\"${CONTACTS}\":\"denied"

# ── 8. Data an older version kept in the page ────────────────────────────────

page_text --click "Keep in the page" > /dev/null
check_page 8-in-page "a note is kept in the page's own storage" "Kept a note in the page." 60
adb shell am force-stop "${APP}"
sleep 2
# The daemon as it is on the first start after such an update, with nothing of its own.
adb shell "rm -r /data/data/${APP}/files/x-app-data"
open_app
check_page 8-taken-over "the app draws the note the page had kept" "Note: kept in the page" 180
record "the daemon says where the page's data went" '"taken":"in_use"' "$(app_file x-app-data/page-data.json || echo "no page-data.json")" must
record "a copy is among the backups" "notes-" "$(sh_ ls "/data/data/${APP}/files/x-app-data/backups" 2> /dev/null || echo "none")" must
open_app
check_page 8-again "the next start draws it again" "Note: kept in the page" 180

# ── 9. Notifications refused ─────────────────────────────────────────────────

NOTIFICATIONS=android.permission.POST_NOTIFICATIONS
adb shell am force-stop "${APP}"
adb shell pm revoke "${APP}" "${NOTIFICATIONS}"
# As on a phone that was never asked.
adb shell pm clear-permission-flags "${APP}" "${NOTIFICATIONS}" user-set user-fixed
sleep 3
open_app
record "Android asks to show notifications" "asked" "$(tap "${DIALOG}/permission_deny_button" 120 > /dev/null && echo asked || echo "no question")" must
# A second question would hold the page back, so the app would not be drawn.
check_page 9-refused "refused once, the app draws with its daemon running" "Note: kept in the page" 180
record_none "Android's question is on the screen again" "$(sh_ dumpsys activity activities | grep -E 'topResumedActivity|mResumedActivity' | grep -F GrantPermissionsActivity | head -n1)"

# ── 10. A notice set ahead ───────────────────────────────────────────────────

# wait_for_file <file> <seconds>: a file the test's daemon writes in its data folder.
wait_for_file() {
  local text=""
  for _ in $(seq "$2"); do
    text=$(app_file "x-app-data/$1")
    if [ -n "${text}" ]; then break; fi
    sleep 1
  done
  printf '%s' "${text}"
}
# ask_daemon <json>: what the test's daemon does at its next start.
ask_daemon() {
  adb shell am force-stop "${APP}"
  adb shell "echo '$1' > /data/data/${APP}/files/x-app-data/alarm-request.json && chmod 666 /data/data/${APP}/files/x-app-data/alarm-request.json"
  open_app
}
# Told to stop, since Android starts a daemon that was killed again; the app's own process ends first, or its page would start one.
end_app_and_daemon() {
  local port token
  for process in $(sh_ pidof "${APP}"); do sh_ kill "${process}"; done
  for _ in $(seq 90); do
    port=$(app_file x-app-daemon-run/daemon.json | grep -o '"port":[0-9]*' | cut -d: -f2)
    token=$(app_file x-app-daemon-run/daemon.json | grep -o '"token":"[0-9a-f]*"' | cut -d'"' -f4)
    adb forward tcp:18765 "tcp:${port:-1}" > /dev/null
    if curl -sf -m 10 -X POST -H "Authorization: Bearer ${token}" -H "Content-Type: application/json" -d '[]' http://127.0.0.1:18765/api/daemon/stop_daemon > /dev/null; then break; fi
    sleep 1
  done
  for _ in $(seq 30); do
    if [ -z "$(sh_ pidof "${APP}:daemon")" ]; then break; fi
    sleep 1
  done
}
# The app's waiting alarm: Android prints "RTC_WAKEUP #1: Alarm{... <package>}" and under it "tag=*walarm*:<action>".
alarm_line() { sh_ dumpsys alarm | awk -v app=" ${APP}}" '/Alarm\{/ { own = index($0, app); next } own && /^ *tag=.*xlibs\.NOTICE_ALARM/ { print; exit } { own = 0 }'; }
# wait_for_alarm <seconds>
wait_for_alarm() {
  local line=""
  for _ in $(seq "$1"); do
    line=$(alarm_line)
    if [ -n "${line}" ]; then break; fi
    sleep 1
  done
  printf '%s' "${line:-no alarm}"
}

adb shell pm grant "${APP}" "${NOTIFICATIONS}"
ask_daemon '{"in_ms":300000}'
at=$(wait_for_file alarm-check.json 180 | grep -oE '[0-9]+')
record "Android holds an alarm for the notice set ahead" "NOTICE_ALARM" "$(wait_for_alarm 15)" must
adb install -r "${APK}" | tail -n1
record "the alarm is there after an update of the app" "NOTICE_ALARM" "$(wait_for_alarm 15)" must
# The daemon that ran before the update runs again after it.
end_app_and_daemon
record "the alarm is there after the daemon stopped" "NOTICE_ALARM" "$(alarm_line)" must
# A restart of the phone, without one: a force-stop drops the app's alarms as a restart does, and the receiver alone is told that the phone started.
adb shell am force-stop "${APP}"
for _ in $(seq 15); do
  if [ -z "$(alarm_line)" ]; then break; fi
  sleep 1
done
record_none "an alarm is left after the force-stop" "$(alarm_line)"
adb shell am broadcast --include-stopped-packages -a android.intent.action.BOOT_COMPLETED -n "${APP}/com.xtechlaboratories.xlibs.NoticeAlarms" > /dev/null
record "the alarm is set again when the phone has started" "NOTICE_ALARM" "$(wait_for_alarm 15)" must
adb shell dumpsys battery unplug > /dev/null
adb shell input keyevent KEYCODE_SLEEP
adb shell dumpsys deviceidle force-idle > /dev/null
record_none "the notice shows before its moment" "$(sh_ dumpsys notification --noredact | grep -o 'Alarm check' | head -n1)"
rang=""
while [ "$(sh_ date +%s)" -lt $((${at:-0} / 1000 + 30)) ]; do
  rang=$(sh_ dumpsys notification --noredact | grep -o 'Alarm check' | head -n1)
  if [ -n "${rang}" ]; then break; fi
  sleep 1
done
record "the notice rang within 30 seconds of its moment while the phone slept" "Alarm check" "${rang:-not shown}" must
record "seconds after its moment" "0 to 30" "$(($(sh_ date +%s) - ${at:-0} / 1000))"
record_none "Node ran when it rang" "$(sh_ dumpsys activity services "${APP}" | grep -F 'DaemonService' | head -n1)"
adb shell dumpsys deviceidle unforce > /dev/null
adb shell dumpsys battery reset > /dev/null
adb shell input keyevent KEYCODE_WAKEUP
adb shell wm dismiss-keyguard
save_log 10-alarm

ask_daemon "{\"again_at\":${at:-0}}"
record "the next daemon asks to show the same notice" '"answered":true' "$(wait_for_file alarm-again.json 180)" must
sleep 3
record_none "the notice was shown twice" "$(sh_ dumpsys notification --noredact | grep -o 'Alarm shown twice' | head -n1)"

# As a power loss could leave it.
adb shell am force-stop "${APP}"
adb shell "echo '{\"waiting\":[1' > /data/data/${APP}/no_backup/x-app-notices.json"
ask_daemon '{"in_ms":3600000}'
record "a daemon that finds the file damaged sets its notices again" "NOTICE_ALARM" "$(wait_for_alarm 180)" must
save_log 10-damaged

finish
