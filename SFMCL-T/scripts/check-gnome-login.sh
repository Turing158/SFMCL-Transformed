#!/usr/bin/env bash
# Run as the desktop user in an active GDM GNOME Wayland login session.
set -euo pipefail

project=$(cd "$(dirname "$0")/.." && pwd)
executable=$(realpath "${1:?expected an installed executable or AppImage}")
mkdir -p "${2:?expected an evidence directory}"
evidence=$(realpath "$2")
edition=${3:-desktop}
case "$edition" in
    desktop) ;;
    vanilla|fabric) : "${JAVA_HOME:?set JAVA_HOME to the test JDK}" ;;
    *) echo 'Expected desktop, vanilla or fabric' >&2; exit 2 ;;
esac
(( UID != 0 )) || { echo 'Run as the ordinary desktop user' >&2; exit 1; }
session=$(loginctl show-user "$UID" -p Display --value)
[[ -n $session ]]
property() { loginctl show-session "$session" -p "$1" --value; }
[[ $(property User) == "$UID" && $(property Class) == user ]]
[[ $(property Type) == wayland && $(property Seat) == seat0 ]]
[[ $(property Remote) == no && $(property Active) == yes ]]
[[ $(property LockedHint) == no ]] || { echo 'Unlock the GNOME desktop before running acceptance' >&2; exit 1; }
case "$(property Service)" in
    gdm-password|gdm-autologin) ;;
    *) echo 'Expected a GDM login session' >&2; exit 1 ;;
esac

# The user service manager holds the display/authentication environment imported
# by this login. Select only display variables, preserving the caller's settings.
while IFS= read -r variable; do
    case "$variable" in
        DISPLAY=*|WAYLAND_DISPLAY=*|XAUTHORITY=*|XDG_CURRENT_DESKTOP=*) export "$variable" ;;
    esac
done < <(systemctl --user show-environment)
[[ :${XDG_CURRENT_DESKTOP:-}: == *:GNOME:* ]]
[[ ${XDG_RUNTIME_DIR:-} == "/run/user/$UID" && -S $XDG_RUNTIME_DIR/${WAYLAND_DISPLAY:-missing} ]]
shell_pid=$(pgrep -u "$UID" -x gnome-shell)
[[ $shell_pid =~ ^[0-9]+$ ]]
mapfile -d '' shell_args < "/proc/$shell_pid/cmdline"
for argument in "${shell_args[@]}"; do
    case "$argument" in
        --headless|--nested|--virtual-monitor*) echo 'Expected a native display session' >&2; exit 1 ;;
    esac
done
{
    loginctl show-session "$session" -p Id -p Name -p User -p Class -p Type -p Seat -p Remote -p Active -p LockedHint -p Service -p Desktop
    gnome-shell --version
    printf 'Shell PID: %s\nWayland: %s\nDisplay: %s\n' "$shell_pid" "$WAYLAND_DISPLAY" "${DISPLAY:-}"
    printf 'Shell command: '; printf '%s ' "${shell_args[@]}"; printf '\n'
    ls -l /dev/dri
} > "$evidence/login-session.log"

old_accessibility=$(gsettings get org.gnome.desktop.interface toolkit-accessibility)
old_idle=$(gsettings get org.gnome.desktop.session idle-delay)
old_lock=$(gsettings get org.gnome.desktop.screensaver lock-enabled)
restore_preferences() {
    gsettings set org.gnome.desktop.interface toolkit-accessibility "$old_accessibility"
    gsettings set org.gnome.desktop.session idle-delay "$old_idle"
    gsettings set org.gnome.desktop.screensaver lock-enabled "$old_lock"
}
trap restore_preferences EXIT
gsettings set org.gnome.desktop.interface toolkit-accessibility true
gsettings set org.gnome.desktop.session idle-delay 0
gsettings set org.gnome.desktop.screensaver lock-enabled false
gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell \
    --method org.freedesktop.DBus.Properties.Set org.gnome.Shell OverviewActive '<false>' >/dev/null
export GDK_BACKEND=wayland
unset SWAYSOCK APPIMAGE_EXTRACT_AND_RUN
if [[ $edition == desktop ]]; then
    unset DISPLAY
    node "$project/scripts/check-native-desktop.mjs" "$executable" "$evidence"
else
    : "${DISPLAY:?GDM session did not provide its default XWayland display}"
    : "${XAUTHORITY:?GDM session did not provide its X authority file}"
    timeout 120 xdotool getdisplaygeometry > "$evidence/xwayland.log"
    xpid=$(pgrep -P "$shell_pid" -x Xwayland)
    [[ $xpid =~ ^[0-9]+$ ]]
    mapfile -d '' xargs < "/proc/$xpid/cmdline"
    [[ ${xargs[1]:-} == "$DISPLAY" ]]
    [[ " ${xargs[*]} " == *' -rootless '* ]]
    {
        printf 'Mutter XWayland PID: %s\n' "$xpid"
        printf '%s ' "${xargs[@]}"; printf '\n'
        glxinfo -B
    } >> "$evidence/xwayland.log"
    node "$project/scripts/check-game-world.mjs" "$executable" "$evidence" "$edition"
fi
