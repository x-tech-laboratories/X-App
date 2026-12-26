#!/usr/bin/env bash
# Runs the phone daemon's checks on the connected emulator and writes <results>/summary.md, with logcat per step.
#
# Usage: tests/android-daemon/run.sh <app.apk> <runtime.apk> <results>
#
# 1. Without the X-Tech Node runtime: the page reports not_installed and shows the Install screen.
# 2. With the released runtime: the page starts the test app's own daemon (bundled by x-app-android), gets its port and
#    token, reads /health, a request without the token is refused, and the page's calls and event stream reach it
#    through web_api; the daemon runs in the :daemon process.
# 3. The daemon keeps answering after the app's own process ends.
# 4. After the daemon is told to stop: Node's start returns, and whether it can start twice in one process (recorded,
#    never failed).
set -uo pipefail

APK=$1
RUNTIME_APK=$2
RES=$3
APP=com.xtechlaboratories.xappdaemontest
RUNTIME=com.xtechlaboratories.noderuntime
mkdir -p "${RES}"
SUMMARY="${RES}/summary.md"
FAILED=0

sh_() { adb shell "$@" | tr -d '\r'; }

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

# The page's line for one step, waiting up to <seconds> for it: "XAPP_TEST <step> <json>" from Capacitor's console.
page_line() {
  local step=$1 seconds=$2 line
  for _ in $(seq "${seconds}"); do
    line=$(adb logcat -d -s Capacitor/Console:* 2> /dev/null | tr -d '\r' | grep -o "XAPP_TEST ${step} .*" | tail -n1)
    if [ -n "${line}" ]; then
      printf '%s' "${line#XAPP_TEST "${step}" }"
      return 0
    fi
    sleep 1
  done
  return 1
}

open_app() {
  adb shell am force-stop "${APP}"
  adb logcat -c
  adb shell am start -W -n "${APP}/.MainActivity" > /dev/null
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
# The service's notification on Android 13 and later, granted ahead so the start does not wait for the dialog.
adb shell pm grant "${APP}" android.permission.POST_NOTIFICATIONS 2> /dev/null || true

# ── 1. No runtime ────────────────────────────────────────────────────────────

open_app
state=$(page_line runtime 60 || echo "no line")
record "runtime state without the runtime" '"state":"not_installed"' "${state}" must
screen=$(page_line screen 30 || echo "no line")
record "runtime screen" '{"heading":"Install the X-Tech Node runtime","buttons":["Install"]}' "${screen}" must
save_log 1-not-installed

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
bridge=$(sh_ run-as "${APP}" cat files/x-app-data/bridge-check.json 2> /dev/null || echo "no bridge-check.json")
echo "${bridge}" > "${RES}/2-bridge.json"
record "daemon called Java over the bridge" '"echo":{"word":"hi"}' "${bridge}" must
record "bridge: device.info" '"package":"'"${APP}"'"' "${bridge}" must
record "bridge: the app's own handler" '"greeting":"hello daemon"' "${bridge}" must
record "bridge: multicast lock held" '"multicast":true' "${bridge}" must
record "bridge: unknown handler refused" '"missing":{"error":' "${bridge}" must
record "bridge: event from Java reached the daemon" '"event":{"n":1}' "${bridge}" must
record "bridge: notice shown" '"notice":true' "${bridge}" must
record "the notice is in Android's list" "Bridge check" "$(sh_ dumpsys notification --noredact | grep -o 'Bridge check' | head -n1 || echo "not found")" must
sh_ run-as "${APP}" cat files/x-app-daemon-run/last_exit.json > "${RES}/2-last-exit.json" 2> /dev/null
sh_ run-as "${APP}" cat files/x-app-daemon-run/node.log > "${RES}/2-node.log" 2> /dev/null
if [ -s "${RES}/2-node.log" ]; then echo "== Node's output:"; cat "${RES}/2-node.log"; fi
save_log 2-runtime

# ── 3. After the app's own process ends ──────────────────────────────────────

handshake=$(sh_ run-as "${APP}" cat files/x-app-daemon-run/daemon.json)
port=$(printf '%s' "${handshake}" | grep -o '"port":[0-9]*' | cut -d: -f2)
token=$(printf '%s' "${handshake}" | grep -o '"token":"[0-9a-f]*"' | cut -d'"' -f4)
adb forward tcp:18765 "tcp:${port}" > /dev/null
health() { curl -s -m 10 -o /dev/null -w '%{http_code}' "$@" http://127.0.0.1:18765/health; }
record "health from the computer with the token" "200" "$(health -H "Authorization: Bearer ${token}")" must
record "health from the computer without the token" "401" "$(health)" must
if [ -n "${main_pid}" ]; then sh_ run-as "${APP}" kill "${main_pid}"; fi
sleep 5
record "daemon after the app's process ended" "200" "$(health -H "Authorization: Bearer ${token}") (daemon pid now $(sh_ pidof "${APP}:daemon"))" must
save_log 3-app-closed

# ── 4. A second start in one process ─────────────────────────────────────────

adb logcat -c
first_pid=$(sh_ pidof "${APP}:daemon")
sh_ run-as "${APP}" touch files/x-app-daemon-run/try_second_start
curl -s -m 10 -X POST -H "Authorization: Bearer ${token}" -H "Content-Type: application/json" -d '[]' http://127.0.0.1:18765/api/daemon/stop_daemon > /dev/null
sleep 20
save_log 4-second-start
second=$(grep -E 'XAppDaemon|Fatal signal|Abort message|F DEBUG' "${RES}/4-second-start.log" | grep -E 'second start|node::Start|Fatal signal|Abort message|Check failed' | head -n 8 | sed 's/^.*\(XAppDaemon\|libc\|DEBUG\)/\1/')
record "Node started a second time in one process (pid ${first_pid})" "recorded" "${second:-no lines}"
record "daemon process after the second start" "recorded" "pid now '$(sh_ pidof "${APP}:daemon")'"

finish
