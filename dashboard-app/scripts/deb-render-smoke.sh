#!/usr/bin/env bash
# Install the built .deb into a clean distro environment (run inside a
# debian/kali container) and verify the app window actually renders.
#
# Catches the "installs fine, launches to a blank window" class of packaging
# bugs (webkit2gtk/DMA-BUF renderer mismatches etc.) that plain build success
# can never see.
#
# Also verifies that the app closed its log directory and log file to other
# users (700 / 600) during that launch.
#
# Usage: deb-render-smoke.sh <path-to-deb>
# Exit 0 = window rendered real content and the log is owner-only; non-zero =
# install/launch/render/permission fail.
set -euo pipefail

DEB_PATH="${1:?usage: deb-render-smoke.sh <path-to-deb>}"
SHOT=/tmp/deb-smoke-shot.png
LOG=/tmp/deb-smoke-app.log
LAUNCH_WAIT="${LAUNCH_WAIT:-30}"
# A blank (uniform) window screenshots to a handful of unique colors; any real
# UI (text antialiasing alone) produces thousands. 500 keeps a wide margin on
# both sides.
MIN_UNIQUE_COLORS="${MIN_UNIQUE_COLORS:-500}"

fail() {
  echo "::error::deb-render-smoke: $1"
  echo "--- app log ---"
  cat "$LOG" 2>/dev/null || true
  exit 1
}

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends \
  xvfb x11-utils x11-xserver-utils imagemagick procps dbus dbus-x11 xauth
# Installing via apt (not dpkg) resolves the deb's webkit2gtk/gtk deps exactly
# the way an end user's install would on this distro.
apt-get install -y -qq "$(realpath "$DEB_PATH")" || fail "deb failed to install"

PKG_NAME="$(dpkg-deb -f "$DEB_PATH" Package)"
# The package ships sidecar CLIs (rozoom-kubectl, rozoom-doggo, ...) into
# /usr/bin alongside the app, so "first entry in /usr/bin" picks the wrong
# binary. The .desktop file's Exec= is the one authoritative pointer to the
# actual app.
DESKTOP_FILE="$(dpkg -L "$PKG_NAME" | grep -m1 '^/usr/share/applications/.*\.desktop$' || true)"
[ -n "$DESKTOP_FILE" ] || fail "no .desktop file found in package $PKG_NAME"
EXEC_CMD="$(sed -n 's/^Exec=//p' "$DESKTOP_FILE" | head -n1 | awk '{print $1}' | tr -d '"')"
[ -n "$EXEC_CMD" ] || fail "no Exec= line in $DESKTOP_FILE"
case "$EXEC_CMD" in
  /*) BIN="$EXEC_CMD" ;;
  *)  BIN="$(command -v "$EXEC_CMD" || true)" ;;
esac
[ -n "$BIN" ] && [ -x "$BIN" ] || fail "Exec target '$EXEC_CMD' from $DESKTOP_FILE not found or not executable"
echo "Package: $PKG_NAME, desktop: $DESKTOP_FILE, binary: $BIN"

Xvfb :99 -screen 0 1280x800x24 &
XVFB_PID=$!
export DISPLAY=:99
for _ in $(seq 1 20); do xdpyinfo >/dev/null 2>&1 && break; sleep 0.5; done
xdpyinfo >/dev/null 2>&1 || fail "Xvfb did not come up"

dbus-run-session -- "$BIN" >"$LOG" 2>&1 &
APP_PID=$!

echo "Waiting ${LAUNCH_WAIT}s for app to launch and render..."
sleep "$LAUNCH_WAIT"

kill -0 "$APP_PID" 2>/dev/null || fail "app process exited during startup"

import -window root "$SHOT"
UNIQUE_COLORS="$(convert "$SHOT" -format '%k' info:)"
echo "Screenshot unique colors: $UNIQUE_COLORS (min required: $MIN_UNIQUE_COLORS)"

# The log plugin creates the log directory and logs.log with the umask (755 /
# 644 for root here); the app closes both during startup. Read on the real
# launch: a unit test cannot see whether that call is still wired into startup.
APP_ID="$(sed -n 's/.*"identifier": *"\([^"]*\)".*/\1/p' "$(dirname "$0")/../src-tauri/tauri.conf.json" | head -n1)"
[ -n "$APP_ID" ] || fail "no identifier in src-tauri/tauri.conf.json"
LOG_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/$APP_ID/logs"
LOG_DIR_MODE="$(stat -c '%a' "$LOG_DIR" 2>/dev/null || echo missing)"
LOG_FILE_MODE="$(stat -c '%a' "$LOG_DIR/logs.log" 2>/dev/null || echo missing)"
echo "Log permissions: $LOG_DIR $LOG_DIR_MODE, logs.log $LOG_FILE_MODE (required: 700 and 600)"

kill "$APP_PID" 2>/dev/null || true
kill "$XVFB_PID" 2>/dev/null || true

if [ "$UNIQUE_COLORS" -lt "$MIN_UNIQUE_COLORS" ]; then
  fail "window looks blank ($UNIQUE_COLORS unique colors on screen)"
fi
if [ "$LOG_DIR_MODE" != "700" ] || [ "$LOG_FILE_MODE" != "600" ]; then
  fail "log is not owner-only: $LOG_DIR is $LOG_DIR_MODE, logs.log is $LOG_FILE_MODE (required: 700 and 600)"
fi

echo "OK: window rendered real content, log is owner-only"
