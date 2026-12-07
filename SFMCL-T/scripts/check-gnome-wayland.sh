#!/usr/bin/env bash
set -euo pipefail

project=$(cd "$(dirname "$0")/.." && pwd)
executable=$(realpath "${1:?expected an installed executable or AppImage}")
mkdir -p "${2:?expected an evidence directory}"
evidence=$(realpath "$2")
edition=${3:-}
case "$edition" in
    '') ;;
    vanilla|fabric) : "${JAVA_HOME:?set JAVA_HOME to the test JDK}" ;;
    *) echo 'Expected vanilla or fabric for a Minecraft check' >&2; exit 2 ;;
esac
rootful=${SFMCL_TEST_GNOME_ROOTFUL:-0}
case "$rootful" in
    0) ;;
    1) : "${edition:?rootful XWayland requires a game check}" ;;
    *) echo 'SFMCL_TEST_GNOME_ROOTFUL must be 0 or 1' >&2; exit 2 ;;
esac
runtime=$(mktemp -d)
trap 'rm -rf -- "$runtime"' EXIT

unset DISPLAY WAYLAND_DISPLAY SWAYSOCK APPIMAGE_EXTRACT_AND_RUN
export XDG_RUNTIME_DIR="$runtime" XDG_CONFIG_HOME="$runtime/config" XDG_DATA_HOME="$runtime/data"
export XDG_CURRENT_DESKTOP=GNOME XDG_SESSION_TYPE=wayland
export LIBGL_ALWAYS_SOFTWARE=1 WEBKIT_DISABLE_DMABUF_RENDERER=1

dbus-run-session -- bash -se -- "$project" "$executable" "$evidence" "$edition" "$rootful" <<'SESSION'
set -u -o pipefail
project=$1
executable=$2
evidence=$3
edition=$4
rootful=$5
gsettings set org.gnome.desktop.interface toolkit-accessibility true
gsettings set org.gnome.desktop.session idle-delay 0
shell_args=(--wayland --headless --virtual-monitor 1280x900)
if [[ -z $edition || $rootful == 1 ]]; then
    shell_args+=(--no-x11)
fi
if [[ -n $edition ]]; then
    export XWAYLAND_NO_GLAMOR=1
fi
gnome-shell "${shell_args[@]}" > "$evidence/compositor.log" 2>&1 &
shell_pid=$!
cleanup() {
    if [[ -n ${wm_pid:-} ]]; then kill "$wm_pid" 2>/dev/null || true; fi
    if [[ -n ${rootful_pid:-} ]]; then kill "$rootful_pid" 2>/dev/null || true; fi
    kill "$shell_pid" 2>/dev/null || true
    # An active XWayland child can keep a headless Mutter session alive on exit.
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
gdbus wait --session --timeout=30 org.gnome.Shell
# The bus name appears before the Shell object is exported on slower hosts.
for ((attempt=0; attempt<100; attempt++)); do
    if gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell \
        --method org.freedesktop.DBus.Properties.Set org.gnome.Shell OverviewActive '<false>' 2>/dev/null; then
        break
    fi
    sleep 0.2
done
(( attempt < 100 )) || { echo 'GNOME Shell overview did not become available' >&2; exit 1; }
for ((attempt=0; attempt<100; attempt++)); do
    socket=$(find "$XDG_RUNTIME_DIR" -maxdepth 1 -type s -name 'wayland-*' -print -quit)
    if [[ -n $socket ]]; then
        export WAYLAND_DISPLAY="${socket##*/}"
        break
    fi
    sleep 0.2
done
: "${WAYLAND_DISPLAY:?GNOME Shell did not create a Wayland socket; see compositor.log}"
watcher=$(gdbus call --session --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus \
    --method org.freedesktop.DBus.NameHasOwner org.kde.StatusNotifierWatcher)
{
    gnome-shell --version
    printf 'Wayland socket: %s\nStatusNotifierWatcher: %s\n' "$WAYLAND_DISPLAY" "$watcher"
} > "$evidence/desktop-environment.log"
[[ $watcher == '(false,)' ]]
export GDK_BACKEND=wayland SFMCL_TEST_NO_TRAY=1
if [[ -z $edition ]]; then
    node "$project/scripts/check-native-desktop.mjs" "$executable" "$evidence"
    exit
fi
if [[ $rootful == 1 ]]; then
    # Start a dedicated X server inside a single Wayland window.
    export XAUTHORITY="$XDG_RUNTIME_DIR/game-xauthority"
    touch "$XAUTHORITY"
    cookie=$(mcookie)
    xauth add :0 . "$cookie"
    Xwayland -auth "$XAUTHORITY" -nolisten tcp -displayfd 3 -geometry 1280x900 \
        3>"$XDG_RUNTIME_DIR/game-display" >"$evidence/xserver.log" 2>&1 &
    rootful_pid=$!
    for ((attempt=0; attempt<200; attempt++)); do
        if [[ -s $XDG_RUNTIME_DIR/game-display ]]; then break; fi
        kill -0 "$rootful_pid" || break
        sleep 0.2
    done
    read -r number < "$XDG_RUNTIME_DIR/game-display" && [[ $number =~ ^[0-9]+$ ]] || {
        echo 'Dedicated XWayland server did not provide a display; see xserver.log' >&2; exit 1;
    }
    export DISPLAY=":$number"
    xauth add "$DISPLAY" . "$cookie"
    GDK_BACKEND=x11 openbox > "$evidence/openbox.log" 2>&1 &
    wm_pid=$!
    printf 'Rootful XWayland pid %s, display %s\n' "$rootful_pid" "$DISPLAY" > "$evidence/xwayland.log"
else
    # Read this Mutter session's display and authority from its own XWayland child.
    for ((attempt=0; attempt<100; attempt++)); do
        xpid=$(pgrep -P "$shell_pid" -x Xwayland || true)
        if [[ $xpid =~ ^[0-9]+$ && -r /proc/$xpid/cmdline ]]; then
            mapfile -d '' xargs < "/proc/$xpid/cmdline"
            display=${xargs[1]:-}
            for ((i=2; i+1<${#xargs[@]}; i++)); do
                if [[ ${xargs[i]} == -auth ]]; then authority=${xargs[i+1]}; break; fi
            done
            if [[ $display =~ ^:[0-9]+$ && -f ${authority:-} ]]; then break; fi
        fi
        sleep 0.2
    done
    [[ ${display:-} =~ ^:[0-9]+$ && -f ${authority:-} ]] || { echo 'Mutter did not provide an XWayland display' >&2; exit 1; }
    export DISPLAY="$display" XAUTHORITY="$authority"
    printf 'Mutter XWayland pid %s, display %s\n' "$xpid" "$DISPLAY" > "$evidence/xwayland.log"
fi
if ! timeout 120 xdotool getdisplaygeometry >> "$evidence/xwayland.log"; then
    echo 'XWayland did not answer the geometry check; see xwayland.log and compositor.log' >&2
    exit 1
fi
node "$project/scripts/check-game-world.mjs" "$executable" "$evidence" "$edition"
SESSION
