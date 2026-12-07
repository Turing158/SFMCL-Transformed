#!/usr/bin/env bash
set -euo pipefail

project=$(cd "$(dirname "$0")/.." && pwd)
executable=$(realpath "${1:?expected an installed executable or AppImage}")
evidence=${2:?expected an evidence directory}
edition=${3:-}
case "$edition" in
    ''|webkit|monitors|vanilla|fabric|native-java21) ;;
    *) echo "Expected webkit, monitors, vanilla, fabric or native-java21 for an additional check" >&2; exit 2 ;;
esac
if [[ $edition == vanilla || $edition == fabric || $edition == native-java21 ]]; then
    : "${JAVA_HOME:?set JAVA_HOME to the test JDK}"
fi
mkdir -p "$evidence"

runtime=$(mktemp -d)
sway_pid=
cleanup() {
    if [[ -n $sway_pid ]]; then
        kill "$sway_pid" 2>/dev/null || true
        wait "$sway_pid" || true
    fi
    rm -rf -- "$runtime"
}
trap cleanup EXIT

unset DISPLAY WAYLAND_DISPLAY SWAYSOCK APPIMAGE_EXTRACT_AND_RUN
export XDG_RUNTIME_DIR="$runtime" XDG_SESSION_TYPE=wayland
export WLR_BACKENDS=headless WLR_RENDERER=pixman WLR_LIBINPUT_NO_DEVICES=1 WLR_HEADLESS_OUTPUTS=1
if [[ $edition == monitors ]]; then
    export WLR_HEADLESS_OUTPUTS=2
fi
xwayland=disable
if [[ $edition == vanilla || $edition == fabric ]]; then
    xwayland=enable
fi
cat > "$runtime/sway.conf" <<CONF
xwayland $xwayland
output HEADLESS-1 mode 1600x1000
for_window [shell="xdg_shell"] floating enable, border none
for_window [shell="xwayland"] floating enable, border none
CONF
if [[ $edition == monitors ]]; then
    cat >> "$runtime/sway.conf" <<CONF
output HEADLESS-1 position 0 0 scale 1
output HEADLESS-2 mode 2560x1600 position 1600 0 scale 2
workspace 1 output HEADLESS-1
workspace 2 output HEADLESS-2
workspace 1
CONF
fi
sway -c "$runtime/sway.conf" > "$evidence/compositor.log" 2>&1 &
sway_pid=$!

for ((attempt=0; attempt<100; attempt++)); do
    display=$(find "$runtime" -maxdepth 1 -type s -name 'wayland-*' -print -quit)
    ipc=$(find "$runtime" -maxdepth 1 -type s -name 'sway-ipc.*.sock' -print -quit)
    if [[ -n $display && -n $ipc ]]; then
        export WAYLAND_DISPLAY="${display##*/}" SWAYSOCK="$ipc"
        break
    fi
    if ! kill -0 "$sway_pid" 2>/dev/null; then
        cat "$evidence/compositor.log" >&2
        exit 1
    fi
    sleep 0.2
done
: "${SWAYSOCK:?Sway failed to start; see compositor.log}"
swaymsg -t get_outputs -r > "$evidence/outputs.json"

export GDK_BACKEND=wayland SFMCL_TEST_NO_TRAY=1
export WEBKIT_DISABLE_DMABUF_RENDERER=1 LIBGL_ALWAYS_SOFTWARE=1
if [[ $edition == webkit || $edition == native-java21 ]]; then
    # A headless compositor has no input capabilities until a device connects.
    # Build the fixture that delivers input through the native Wayland protocol.
    protocol="$project/scripts/lib/wlr-virtual-pointer-unstable-v1.xml"
    wayland-scanner client-header "$protocol" "$runtime/virtual-pointer-client.h"
    wayland-scanner private-code "$protocol" "$runtime/virtual-pointer-code.c"
    protocol="$project/scripts/lib/virtual-keyboard-unstable-v1.xml"
    wayland-scanner client-header "$protocol" "$runtime/virtual-keyboard-client.h"
    wayland-scanner private-code "$protocol" "$runtime/virtual-keyboard-code.c"
    cc -Wall -Wextra -Werror -I"$runtime" "$project/scripts/lib/native-wayland-pointer.c" \
        "$runtime/virtual-pointer-code.c" "$runtime/virtual-keyboard-code.c" -o "$runtime/pointer" \
        $(pkg-config --cflags --libs wayland-client xkbcommon)
    export SFMCL_TEST_WAYLAND_POINTER="$runtime/pointer"
    export SFMCL_TEST_WAYLAND_INPUT="$runtime/pointer"
fi
if [[ -z $edition ]]; then
    node "$project/scripts/check-native-desktop.mjs" "$executable" "$evidence"
elif [[ $edition == monitors ]]; then
    export GTK_MODULES="${GTK_MODULES:+$GTK_MODULES:}atk-bridge" NO_AT_BRIDGE=0
    node "$project/scripts/check-native-monitors.mjs" "$executable" "$evidence"
elif [[ $edition == webkit ]]; then
    node "$project/scripts/check-native-webkit.mjs" "$executable" "$evidence"
elif [[ $edition == native-java21 ]]; then
    export SFMCL_TEST_NATIVE_WAYLAND_GAME=1
    node "$project/scripts/check-game-world.mjs" "$executable" "$evidence" java21
else
    # Sway sets DISPLAY in its own children when it starts XWayland.
    swaymsg exec "printenv DISPLAY > '$runtime/xwayland-display'" >/dev/null
    for ((attempt=0; attempt<80; attempt++)); do
        if [[ -s $runtime/xwayland-display ]]; then break; fi
        sleep 0.25
    done
    read -r DISPLAY < "$runtime/xwayland-display"
    [[ $DISPLAY =~ ^:[0-9]+$ ]]
    export DISPLAY
    node "$project/scripts/check-game-world.mjs" "$executable" "$evidence" "$edition"
fi
