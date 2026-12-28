#!/bin/bash
# Starts the standalone executable on a fresh data directory and checks that it serves the web app,
# reaches its four services, frees its ports when the app is killed, starts again, resets a password
# while running and stops cleanly.
# Usage: scripts/app/smoke.sh [executable]   (default: dist/miauwatch; its ports must be free)
set -euo pipefail
cd "$(dirname "$0")/../.."
executable=$(realpath "${1:-dist/miauwatch}")
work=$(mktemp -d)
mkdir "$work/tmp"
export TMPDIR="$work/tmp" DATA_DIR="$work/data"
# The services report ready without a VPN; nothing here searches or downloads.
export DISABLE_VPN_CHECK=true
port=${PORT:-3000}
ports=("$port" 3001 3002 3003 3004 "${BUNQUEUE_PORT:-6789}" "${HTTP_PORT:-6790}")
launcher=

fail() {
  echo "FAILED: $*" >&2
  tail -n 80 "$work/app.log" >&2 || true
  exit 1
}

cleanup() {
  if [[ -n "$launcher" ]] && kill -TERM "$launcher" 2>/dev/null; then wait "$launcher" || true; fi
  rm -rf "$work"
}
trap cleanup EXIT

listening() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

# Retries a command every 0.5 s: until <seconds> <command...>
until_ok() {
  local deadline=$((SECONDS + $1))
  shift
  until "$@"; do
    ((SECONDS < deadline)) || return 1
    sleep 0.5
  done
}

ports_free() {
  local candidate
  for candidate in "${ports[@]}"; do
    if listening "$candidate"; then
      busy=$candidate
      return 1
    fi
  done
}

launcher_gone() { ! kill -0 "$launcher" 2>/dev/null; }
healthy() { curl -fs -m 5 "http://127.0.0.1:$port/api/health" 2>/dev/null | grep -q '"service":"miauwatch"'; }
healthy_or_gone() { healthy || launcher_gone; }

# Each service was reached: it is ready, or only lacks settings that a fresh install has not got.
services_connected() {
  curl -fs -m 5 "http://127.0.0.1:$port/api/status" >"$work/status.json" || return 1
  node -e '
    const { services } = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    const connected = name => ["ready", "degraded"].includes(services[name]?.status);
    process.exit(["CATALOG", "LIST", "SOURCES", "MEDIA_LOAD"].every(connected) ? 0 : 1);
  ' "$work/status.json"
}

start() {
  "$executable" >>"$work/app.log" 2>&1 &
  launcher=$!
  until_ok 120 healthy_or_gone || fail 'the app did not become healthy in 120 s'
  if launcher_gone; then fail 'the executable exited while starting'; fi
}

ports_free || fail "port $busy is already in use"

echo 'Starting on an empty data directory'
start
# Through a file: grep -q closing a pipe early would fail curl.
curl -fsS -m 10 "http://127.0.0.1:$port/" -o "$work/index.html" || fail 'the web app is not served'
grep -qi '<!doctype html' "$work/index.html" || fail 'the web app is not served'
until_ok 30 services_connected || fail "a service is not connected: $(cat "$work/status.json")"

echo 'Killing the app: its broker has to stop too'
pid_files=("$TMPDIR"/miauwatch-*/app.pid)
kill -KILL "$(cat "${pid_files[0]}")"
until_ok 15 launcher_gone || fail 'the launcher outlived the app'
until_ok 15 ports_free || fail "port $busy is still in use after the app was killed"

echo 'Starting again on the same data directory'
start

echo 'Creating a password reset link beside the running app'
post() { curl -fsS -m 10 -H 'Content-Type: application/json' -d "$2" "http://127.0.0.1:$port/api/auth/$1"; }
post setup '{"email":"smoke@example.test","password":"smoke-test-1"}' >/dev/null || fail 'no account was created'
"$executable" reset-password smoke@example.test >"$work/reset.txt" || fail 'reset-password failed'
token=$(sed -n 's|^ *\/reset-password#||p' "$work/reset.txt")
[[ -n "$token" ]] || fail "reset-password printed no link: $(cat "$work/reset.txt")"
post password-reset "{\"token\":\"$token\",\"password\":\"smoke-test-2\"}" >/dev/null ||
  fail 'the reset link does not work'

echo 'Stopping'
kill -TERM "$launcher"
until_ok 30 launcher_gone || fail 'the app did not stop in 30 s'
code=0
wait "$launcher" || code=$?
launcher=
((code == 0)) || fail "the app stopped with code $code"
ports_free || fail "port $busy is still in use after the app stopped"
[[ -z "$(ls -A "$TMPDIR")" ]] || fail "files were left in the temp directory: $(ls -A "$TMPDIR")"

echo 'The standalone executable works'
