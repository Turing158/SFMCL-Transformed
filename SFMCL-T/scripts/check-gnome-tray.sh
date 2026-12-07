#!/usr/bin/env bash
set -euo pipefail
project=$(cd "$(dirname "$0")/.." && pwd)
executable=$(realpath "${1:?expected installed executable}")
evidence=$(realpath -m "${2:?expected evidence directory}")
mode=${3:-fixture}
case "$mode" in
  fixture) ;;
  minecraft|minecraft-menu|minecraft-exit)
    : "${JAVA_HOME:?set JAVA_HOME to the test JDK}"
    for tool in Xwayland xdotool openbox xauth mcookie; do command -v "$tool" >/dev/null; done
    ;;
  *) echo 'Expected fixture, minecraft, minecraft-menu or minecraft-exit' >&2; exit 2 ;;
esac
for tool in node python3 WebKitWebDriver gnome-shell gnome-extensions gnome-screenshot gsettings gdbus gjs; do
  command -v "$tool" >/dev/null || { echo "Missing GNOME tray test dependency: $tool" >&2; exit 1; }
done
python3 -c 'import dbus, gi, pyatspi'
extension=ubuntu-appindicators@ubuntu.com
test -f "/usr/share/gnome-shell/extensions/$extension/metadata.json" || {
  echo 'Install gnome-shell-extension-appindicator from Ubuntu' >&2; exit 1;
}
mkdir -p "$evidence"
runtime=$(mktemp -d)
trap 'rm -rf -- "$runtime"' EXIT
unset DISPLAY WAYLAND_DISPLAY SWAYSOCK
export XDG_RUNTIME_DIR="$runtime" XDG_CONFIG_HOME="$runtime/config" XDG_DATA_HOME="$runtime/data"
export XDG_CURRENT_DESKTOP=GNOME XDG_SESSION_TYPE=wayland GNOME_SHELL_SESSION_MODE=user
export LIBGL_ALWAYS_SOFTWARE=1 WEBKIT_DISABLE_DMABUF_RENDERER=1
export SFMCL_TEST_PRIVATE_TRAY_BUS=1 SFMCL_TEST_GNOME_TRAY="$extension" SFMCL_TEST_TRAY_SCOPE=restoration
unset SFMCL_TEST_NO_TRAY
dbus-run-session -- bash -se -- "$project" "$executable" "$evidence" "$mode" <<'SESSION'
set -euo pipefail
project=$1
executable=$2
evidence=$3
mode=$4
gsettings set org.gnome.desktop.interface toolkit-accessibility true
gsettings set org.gnome.desktop.interface enable-animations false
# The panel pointer locates its origin at the top-left of the virtual output.
gsettings set org.gnome.desktop.interface enable-hot-corners false
gsettings set org.gnome.desktop.session idle-delay 0
gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.shell enabled-extensions "['$SFMCL_TEST_GNOME_TRAY']"
shell_args=(--wayland --headless --virtual-monitor 1280x900@30 --no-x11)
if [[ $mode == minecraft* ]]; then export XWAYLAND_NO_GLAMOR=1; fi
gnome-shell "${shell_args[@]}" > "$evidence/compositor.log" 2>&1 &
shell_pid=$!
cleanup() {
  if [[ -n ${wm_pid:-} ]]; then kill "$wm_pid" 2>/dev/null || true; wait "$wm_pid" || true; fi
  if [[ -n ${game_xpid:-} ]]; then kill "$game_xpid" 2>/dev/null || true; wait "$game_xpid" || true; fi
  kill "$shell_pid" 2>/dev/null || true
  for ((attempt=0; attempt<20; attempt++)); do
    if ! kill -0 "$shell_pid" 2>/dev/null; then break; fi
    sleep 0.25
  done
  if kill -0 "$shell_pid" 2>/dev/null; then
    pkill -KILL -P "$shell_pid" -x Xwayland 2>/dev/null || true
    kill -KILL "$shell_pid" 2>/dev/null || true
  fi
  wait "$shell_pid" || true
}
trap cleanup EXIT
gdbus wait --session --timeout=60 org.gnome.Shell
for ((attempt=0; attempt<150; attempt++)); do
  if gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell \
      --method org.freedesktop.DBus.Properties.Set org.gnome.Shell OverviewActive '<false>' 2>/dev/null; then break; fi
  sleep 0.2
done
(( attempt < 150 )) || { echo 'GNOME overview is not ready' >&2; exit 1; }
for ((attempt=0; attempt<150; attempt++)); do
  socket=$(find "$XDG_RUNTIME_DIR" -maxdepth 1 -type s -name 'wayland-*' -print -quit)
  if [[ -n $socket ]]; then export WAYLAND_DISPLAY="${socket##*/}"; break; fi
  sleep 0.2
done
: "${WAYLAND_DISPLAY:?GNOME did not create its Wayland socket}"
gdbus wait --session --timeout=60 org.kde.StatusNotifierWatcher
gdbus wait --session --timeout=60 org.gnome.Mutter.RemoteDesktop
{
  gnome-shell --version
  gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell \
      --method org.gnome.Shell.Extensions.GetExtensionInfo "$SFMCL_TEST_GNOME_TRAY"
  printf 'Wayland socket: %s\n' "$WAYLAND_DISPLAY"
  printf 'Virtual output: 1280x900 at 30 Hz; GNOME animations and hot corners disabled; software rendering\n'
} > "$evidence/desktop-environment.log"
export GDK_BACKEND=wayland
if [[ $mode == fixture ]]; then
  node "$project/scripts/check-native-tray.mjs" "$executable" "$evidence"
else
  case "$mode" in
    minecraft) export SFMCL_TEST_MINECRAFT_TRAY_SCOPE=all ;;
    minecraft-menu) export SFMCL_TEST_MINECRAFT_TRAY_SCOPE=menu ;;
    minecraft-exit) export SFMCL_TEST_MINECRAFT_TRAY_SCOPE=exit ;;
  esac
  # Reuse the dedicated XWayland path of check-gnome-wayland.sh. A headless
  # Shell without gnome-session can leave its default rootless server waiting.
  export XAUTHORITY="$XDG_RUNTIME_DIR/game-xauthority" SFMCL_TEST_GNOME_ROOTFUL=1
  touch "$XAUTHORITY"
  cookie=$(mcookie)
  xauth add :0 . "$cookie"
  Xwayland -auth "$XAUTHORITY" -nolisten tcp -displayfd 3 -geometry 1280x900 \
    3>"$XDG_RUNTIME_DIR/game-display" >"$evidence/xserver.log" 2>&1 &
  game_xpid=$!
  for ((attempt=0; attempt<200; attempt++)); do
    if [[ -s $XDG_RUNTIME_DIR/game-display ]]; then break; fi
    kill -0 "$game_xpid" || break
    sleep 0.2
  done
  read -r number < "$XDG_RUNTIME_DIR/game-display" && [[ $number =~ ^[0-9]+$ ]] || {
    echo 'Dedicated XWayland did not provide a display' >&2; exit 1;
  }
  export DISPLAY=":$number"
  xauth add "$DISPLAY" . "$cookie"
  GDK_BACKEND=x11 openbox > "$evidence/openbox.log" 2>&1 &
  wm_pid=$!
  printf 'Dedicated XWayland pid %s, display %s, Openbox pid %s\n' "$game_xpid" "$DISPLAY" "$wm_pid" > "$evidence/xwayland.log"
  timeout 120 xdotool getdisplaygeometry >> "$evidence/xwayland.log"
  node "$project/scripts/check-game-world.mjs" "$executable" "$evidence" tray
fi
SESSION
