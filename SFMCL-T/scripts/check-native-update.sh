#!/usr/bin/env bash
# Exercise an update from the old fixture's UI to the byte-identical release package.
set -euo pipefail
[[ ${RUNNER_ENVIRONMENT:-} == github-hosted && ${GITHUB_ACTIONS:-} == true ]]
root=$(mktemp -d "${RUNNER_TEMP:?}/sfmcl-update.XXXXXX")
root=$(cd "$root" && pwd -P)
scripts="$GITHUB_WORKSPACE/SFMCL-T/scripts"
evidence="$RUNNER_TEMP/evidence"
rule=
server=
cleanup() {
  if [[ -n $server ]]; then kill "$server" 2>/dev/null || true; wait "$server" || true; fi
  if [[ -n $rule ]]; then sudo rm -f -- "$rule"; fi
}
trap cleanup EXIT
mkdir "$root/source"
git archive HEAD SFMCL-T | tar -x -C "$root/source"
python3 "$scripts/fixtures/native-update.py" "$root"
export CARGO_TARGET_DIR="$root/build" SFMCL_T_DATA_DIR="$root/profile"
# Only the older fixture is compiled here; the incoming package was already verified.
export CARGO_PROFILE_RELEASE_LTO=off CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16
cd "$root/source/SFMCL-T"
npm ci
if [[ $(uname -s) == Darwin ]]; then bundle=app; else bundle=deb; fi
npm run tauri -- build --ci --bundles "$bundle" -- --locked
python3 -u -m http.server 18767 --bind 127.0.0.1 --directory "$root/feed" >"$evidence/feed.log" 2>&1 &
server=$!
for attempt in {1..20}; do
  if curl -fsS http://127.0.0.1:18767/releases > /dev/null; then break; fi
  sleep 0.25
done
kill -0 "$server"
if [[ $bundle == app ]]; then
  # The old and replacement apps must occupy the same writable installation path.
  installed="$root/Applications/我的 SFMCL-T.app"
  mkdir "$root/Applications"
  ditto "$root/build/release/bundle/macos/SFMCL-T.app" "$installed"
  source_app="$RUNNER_TEMP/Applications/SFMCL-T.app"
  xcrun swift "$scripts/check-macos-desktop.swift" "$installed" "$evidence" --update "$source_app"
else
  old=("$root/build/release/bundle/deb/"*.deb)
  [[ ${#old[@]} == 1 && $(dpkg-deb -f "${old[0]}" Version) == 0.0.0 ]]
  sudo apt-get install -y --no-install-recommends "${old[0]}"
  test "$(dpkg-query -W -f='${Version}' sfmcl-t)" = '0.0.0'
  # The runner has passwordless sudo. Approve only its fixture profile's APT
  # install via the real pkexec, leaving every other polkit request untouched.
  rule="/etc/polkit-1/rules.d/00-sfmcl-update-${root##*.}.rules"
  python3 - "$root" "$(id -un)" <<'PY' > "$root/polkit.rules"
import json, re, sys
directory, user = sys.argv[1:]
command = (r"^/usr/bin/apt-get -y --no-remove --no-install-recommends -o Dpkg::Use-Pty=0 install "
           + re.escape(directory) + r"/profile/launcher-updates/[A-Za-z0-9-]+/payload\.deb$")
print("polkit.addRule(function(action, subject) {")
print("  if (action.id === 'org.freedesktop.policykit.exec' && subject.user === " + json.dumps(user))
print("      && action.lookup('program') === '/usr/bin/apt-get'")
print("      && new RegExp(" + json.dumps(command) + ").test(action.lookup('command_line'))) return polkit.Result.YES;")
print("});")
PY
  sudo install -o root -g root -m 0644 "$root/polkit.rules" "$rule"
  dpkg-deb -x "$PACKAGE" "$root/candidate"
  export GDK_BACKEND=x11 WEBKIT_DISABLE_DMABUF_RENDERER=1 LIBGL_ALWAYS_SOFTWARE=1
  dbus-run-session -- xvfb-run -a -s '-screen 0 1280x900x24' bash -ec '
    openbox &
    wm=$!
    trap '\''kill "$wm" 2>/dev/null || true; wait "$wm" || true'\'' EXIT
    node "$1/check-linux-update.mjs" "$2" "$3"
  ' bash "$scripts" "$root/candidate/usr/bin/sfmcl-t" "$evidence"
fi
grep -F "GET /$(basename "$PACKAGE") " "$evidence/feed.log"
