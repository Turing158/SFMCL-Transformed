#!/usr/bin/env bash
# The optional macOS destination keeps a copy of the app after detaching the DMG.
set -euo pipefail
export LC_ALL=C
root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"
arch=${1:?expected x64 or arm64}
if [[ -n ${3:-} && ( $3 != --distribution || $(uname -s) != Darwin ) ]]; then
  echo "The --distribution check requires macOS" >&2
  exit 2
fi
config=./SFMCL-T/src-tauri/tauri.conf.json
read_config() { node -p 'require(process.argv[1])[process.argv[2]]' "$config" "$1"; }
product=$(read_config productName)
binary=$(read_config mainBinaryName)
if [[ $(uname -s) == Linux ]]; then
  binary=$(node -p 'require(process.argv[1]).mainBinaryName ?? require(process.argv[2]).mainBinaryName' \
    ./SFMCL-T/src-tauri/tauri.linux.conf.json "$config")
fi
version=$(read_config version)
resources="$root/SFMCL-T/src-tauri/resources"
work=$(mktemp -d)
mounted=false
cleanup() {
  if $mounted; then hdiutil detach "$work/mount" || return 1; fi
  rm -rf "$work"
}
trap cleanup EXIT

verify_resources() {
  for resource in forge-install.jar java-wrapper.jar UNRAR-LICENSE.txt; do
    cmp "$resources/$resource" "$1/$resource"
  done
}

verify_digest() {
  if [[ ${2:-} == --distribution ]]; then
    (cd release && shasum -a 256 "$1" | cmp - "$1.sha256")
  else
    (cd release && shasum -a 256 -c "$1.sha256")
  fi
  local digest size
  digest=$(cut -d ' ' -f 1 "release/$1.sha256")
  size=$(wc -c < "release/$1" | tr -d '[:space:]')
  echo "$1 · $size bytes · SHA-256 $digest" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
}

verify_elf() {
  local header
  header=$(readelf -h "$1")
  grep -Eq 'Class: *ELF64$' <<< "$header"
  grep -Eq "Machine: *$machine$" <<< "$header"
}

verify_linux_tree() {
  test -x "$1/usr/bin/$binary"
  verify_elf "$1/usr/bin/$binary"
  test -s "$1/usr/share/applications/$product.desktop"
  grep -Eq "^Exec=(/usr/bin/)?${binary}([[:space:]].*)?$" "$1/usr/share/applications/$product.desktop"
  grep -Fx "Icon=$binary" "$1/usr/share/applications/$product.desktop" > /dev/null
  test -s "$1/usr/share/icons/hicolor/256x256/apps/$binary.png"
  verify_resources "$1/usr/lib/$product/resources"
}

case "$(uname -s)/$arch" in
  Linux/x64) machine='Advanced Micro Devices X86-64'; deb_arch=amd64 ;;
  Linux/arm64) machine=AArch64; deb_arch=arm64 ;;
  Darwin/x64) mac_cpu=x86_64 ;;
  Darwin/arm64) mac_cpu=arm64 ;;
  *) echo "Unsupported verification host or architecture: $(uname -s)/$arch" >&2; exit 1 ;;
esac

if [[ $(uname -s) == Linux ]]; then
  prefix="${product}_v${version}_linux_$arch"
  verify_digest "$prefix.deb"
  deb="$root/release/$prefix.deb"
  test "$(dpkg-deb -f "$deb" Architecture)" = "$deb_arch"
  test "$(dpkg-deb -f "$deb" Version)" = "$version"
  dpkg-deb -f "$deb" Recommends | tr ',' '\n' | grep -Ex '[[:space:]]*fonts-noto-cjk[[:space:]]*' > /dev/null
  dpkg-deb -x "$deb" "$work/deb"
  verify_linux_tree "$work/deb"

else
  dmg="${product}_v${version}_macos_$arch.dmg"
  verify_digest "$dmg" "${3:-}"
  mkdir "$work/mount"
  hdiutil attach -readonly -nobrowse -mountpoint "$work/mount" "release/$dmg"
  mounted=true
  app="$work/mount/$product.app/Contents"
  plist="$app/Info.plist"
  test "$(plutil -extract CFBundleExecutable raw "$plist")" = "$binary"
  test "$(plutil -extract CFBundleShortVersionString raw "$plist")" = "$version"
  test "$(plutil -extract LSMinimumSystemVersion raw "$plist")" = '14.0'
  test -x "$app/MacOS/$binary"
  test "$(lipo -archs "$app/MacOS/$binary")" = "$mac_cpu"
  test -s "$app/Resources/$(plutil -extract CFBundleIconFile raw "$plist")"
  verify_resources "$app/Resources/resources"
  if [[ $arch == arm64 ]]; then
    codesign --verify --deep --strict --verbose=2 "$work/mount/$product.app"
  fi
  if [[ ${3:-} == --distribution ]]; then
    [[ ${APPLE_TEAM_ID:-} =~ ^[A-Z0-9]{10}$ ]] || { echo "Expected the Developer ID team ID" >&2; exit 1; }
    requirement="anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = \"$APPLE_TEAM_ID\""
    codesign --verify --strict --verbose=2 -R "=$requirement" "release/$dmg"
    xcrun stapler validate "release/$dmg"
    spctl --assess --type open --context context:primary-signature --verbose=4 "release/$dmg"
    codesign --verify --deep --strict --verbose=2 -R "=$requirement and identifier \"$(read_config identifier)\"" "$work/mount/$product.app"
    xcrun stapler validate "$work/mount/$product.app"
    spctl --assess --type execute --verbose=4 "$work/mount/$product.app"
    if [[ -n ${GITHUB_OUTPUT:-} ]]; then echo "dmg=release/$dmg" >> "$GITHUB_OUTPUT"; fi
  fi
  if [[ -n ${2:-} ]]; then
    mkdir -p "$2"
    test ! -e "$2/$product.app"
    ditto "$work/mount/$product.app" "$2/$product.app"
    verify_resources "$2/$product.app/Contents/Resources/resources"
  fi
fi
