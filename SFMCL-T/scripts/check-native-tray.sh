#!/usr/bin/env bash
set -euo pipefail
project=$(cd "$(dirname "$0")/.." && pwd)
executable=$(realpath "${1:?expected installed executable}")
evidence=$(realpath -m "${2:?expected evidence directory}")
for tool in node python3 WebKitWebDriver dbus-run-session xvfb-run openbox xdotool xprop; do
  command -v "$tool" >/dev/null || { echo "Missing tray test dependency: $tool" >&2; exit 1; }
done
mkdir -p "$evidence"
# Own a separate bus, compositor and protocol host. Never use the user's panel.
exec dbus-run-session -- xvfb-run -a -s '-screen 0 1600x1000x24' bash -ec '
  openbox > "$3/window-manager.log" 2>&1 &
  wm=$!
  trap '\''kill "$wm" 2>/dev/null || true; wait "$wm" || true'\'' EXIT
  export GDK_BACKEND=x11 SFMCL_TEST_PRIVATE_TRAY_BUS=1
  export LIBGL_ALWAYS_SOFTWARE=1 WEBKIT_DISABLE_COMPOSITING_MODE=1
  unset SFMCL_TEST_NO_TRAY
  node "$1/scripts/check-native-tray.mjs" "$2" "$3"
' bash "$project" "$executable" "$evidence"
