#!/usr/bin/env bash
set -euo pipefail

launcher=(cargo run --locked -p sfmcl-t --)
if [[ -n ${SFMCL_TEST_LAUNCHER:-} ]]; then launcher=("$SFMCL_TEST_LAUNCHER"); fi

check_channel_fixtures() {
    cargo test --locked -p sfmcl-t-core --lib vault::channels::tests::reads_runner_channel_fixtures -- --ignored --exact
}

# Use one disposable login store for the CLI, account refresh and backup tests.
exercise() {
    cargo test --locked -p sfmcl-t-core --lib vault::native::tests::system_keyring_round_trip -- --ignored --exact
    cargo test --locked -p sfmcl-t-core --lib accounts::yggdrasil::tests:: -- --include-ignored
    cargo test --locked -p sfmcl-t-core --lib local_data::tests:: -- --include-ignored
    cargo test --locked -p sfmcl-t-core --lib config::tests::unix_cache_respects_existing_and_independent_profiles -- --exact
    printf 'fixture-client\n' > "$TMPDIR/littleskin.txt"
    printf 'fixture-key\n' > "$TMPDIR/curseforge.txt"
    printf '{"api_url":"https://rooms.invalid","shared_node_urls":[]}\n' > "$TMPDIR/rooms.json"
    for channel in littleskin curseforge playtogether; do
        input="$TMPDIR/$channel.txt"
        if [[ "$channel" == playtogether ]]; then input="$TMPDIR/rooms.json"; fi
        "${launcher[@]}" --import-channel "$channel" "$input"
    done
    if [[ "$(uname -s)" == Darwin ]]; then
        # The CLI owns these items. Reading passwords from another unsigned test
        # binary would require interactive Keychain consent.
        for channel in littleskin curseforge playtogether; do
            security find-generic-password -s com.sfmcl-t.minecraft-launcher.channels -a "$channel" "$keychain" >/dev/null
        done
    else
        check_channel_fixtures
    fi
}

collection_locked() {
    gdbus call --session --dest org.freedesktop.secrets \
        --object-path /org/freedesktop/secrets/collection/login \
        --method org.freedesktop.DBus.Properties.Get org.freedesktop.Secret.Collection Locked
}

if [[ ${1:-} == dbus-session || ${1:-} == dbus-reopen ]]; then
    printf '%s' "$keyring_password" | gnome-keyring-daemon --unlock --components=secrets >/dev/null
    gnome-keyring-daemon --start --components=secrets >/dev/null
    if [[ $1 == dbus-reopen ]]; then
        test "$(collection_locked)" = '(<false>,)'
        check_channel_fixtures
        echo 'The reopened login collection retained the original channels.'
        exit
    fi
    exercise
    gdbus call --session --dest org.freedesktop.secrets \
        --object-path /org/freedesktop/secrets --method org.freedesktop.Secret.Service.Lock \
        "[objectpath '/org/freedesktop/secrets/collection/login']" >/dev/null
    test "$(collection_locked)" = '(<true>,)'
    printf 'fixture-replacement\n' > "$TMPDIR/replacement.txt"
    status=0
    timeout 30s "${launcher[@]}" --import-channel curseforge "$TMPDIR/replacement.txt" > "$TMPDIR/locked.log" 2>&1 || status=$?
    if [[ $status != 1 ]] || ! grep -Fq '请启动桌面的 Secret Service 并解锁密钥环后重试' "$TMPDIR/locked.log"; then
        cat "$TMPDIR/locked.log" >&2
        echo "Expected a locked-keyring error, got command status $status." >&2
        exit 1
    fi
    echo 'The locked login collection refused the channel replacement.'
    exit
fi

scratch=$(mktemp -d "${RUNNER_TEMP:?}/sfmcl-credentials.XXXXXX")
cleanup() {
    local status=$?
    if [[ -n ${previous:-} ]]; then
        if ! security default-keychain -d user -s "$previous"; then exit 1; fi
    fi
    if [[ -n ${keychain:-} ]]; then
        if ! security delete-keychain "$keychain"; then exit 1; fi
    fi
    rm -rf -- "$scratch" || exit 1
    exit "$status"
}
trap cleanup EXIT
export TMPDIR="$(cd "$scratch" && pwd -P)"
keyring_password=$(openssl rand -hex 24)
case "$(uname -s)" in
    Linux)
        export XDG_DATA_HOME="$TMPDIR/data" keyring_password
        mkdir -m 700 -p "$XDG_DATA_HOME" "$TMPDIR/run" "$TMPDIR/reopen"
        # Run headless so a locked collection cannot wait for an interactive prompt.
        unset DISPLAY WAYLAND_DISPLAY
        XDG_RUNTIME_DIR="$TMPDIR/run" dbus-run-session -- bash "$0" dbus-session
        XDG_RUNTIME_DIR="$TMPDIR/reopen" dbus-run-session -- bash "$0" dbus-reopen
        ;;
    Darwin)
        previous=$(security default-keychain -d user | sed -E 's/^[[:space:]]*"//;s/"$//')
        test -n "$previous"
        security create-keychain -p "$keyring_password" "$TMPDIR/fixture.keychain-db"
        keychain="$TMPDIR/fixture.keychain-db"
        security default-keychain -d user -s "$keychain"
        security unlock-keychain -p "$keyring_password" "$keychain"
        exercise
        ;;
    *) exit 2 ;;
esac
