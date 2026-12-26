#!/bin/sh
# Installs what blood-dm needs to build and to run its tests on Debian or Ubuntu, for x86-64 PCs:
#
#     tools/linux/setup.sh [--no-tests] [WGPU_ARCHIVE]
#
# These are packages of the system, and the pinned wgpu-native in /usr/local, which draws the window and which no
# distribution has. An already downloaded archive may be given; its hash is still checked. The packages for the tests are
# a desktop without a screen, a graphics driver without a graphics card, ffmpeg and a private D-Bus. It asks for sudo
# when it is not run as root. What is already there stays.
set -eu

WGPU_VERSION="29.0.1.1"
WGPU_SHA256="95a4d90c071005a98d03eab348beaa6b07e16eb00d1dcdb9f8348f75eb97ec5a"

BUILD="clang-19 libcurl4-openssl-dev libssl-dev libdbus-1-dev libwayland-dev libxkbcommon-dev libxcb1-dev libxcb-randr0-dev
    libfreetype-dev libharfbuzz-dev libfontconfig-dev libvulkan1 curl ca-certificates unzip"
TESTS="ffmpeg dbus python3-dbus python3-gi xvfb openbox xdotool wmctrl x11-utils imagemagick mesa-vulkan-drivers fonts-dejavu-core"

packages="$BUILD $TESTS"
if [ "${1:-}" = --no-tests ]; then
    packages="$BUILD"
    shift
fi
archive="${1:-}"

as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo "$@"; fi; }

if [ "$(uname -m)" != x86_64 ]; then
    echo "Only x86-64 PCs are supported so far." >&2
    exit 1
fi

# shellcheck disable=SC2086 # One word for each package.
if ! dpkg -s $packages > /dev/null 2>&1; then
    if ! command -v apt-get > /dev/null; then
        echo "This is no Debian or Ubuntu. Install the counterparts of these packages: $packages" >&2
        exit 1
    fi
    as_root apt-get update -qq
    as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends $packages
fi

marker=/usr/local/share/blood-dm/wgpu-native.version
if [ -f /usr/local/lib/libwgpu_native.so ] && [ "$(cat "$marker" 2> /dev/null)" = "$WGPU_VERSION" ]; then
    echo "wgpu-native $WGPU_VERSION is already in /usr/local."
    exit 0
fi

work="$(mktemp -d)"
trap 'rm -r "$work"' EXIT
if [ -z "$archive" ]; then
    archive="$work/wgpu.zip"
    curl -fsSL --retry 3 -o "$archive" \
        "https://github.com/gfx-rs/wgpu-native/releases/download/v$WGPU_VERSION/wgpu-linux-x86_64-release.zip"
fi
if ! echo "$WGPU_SHA256  $archive" | sha256sum --check --status; then
    echo "$archive is not wgpu-native $WGPU_VERSION: its SHA-256 differs." >&2
    exit 1
fi
unzip -q "$archive" -d "$work/wgpu"
# Not the static library: the linker would take the name of either.
as_root install -D -m 755 "$work/wgpu/lib/libwgpu_native.so" /usr/local/lib/libwgpu_native.so
as_root install -D -m 644 -t /usr/local/include/webgpu "$work/wgpu/include/webgpu/webgpu.h" "$work/wgpu/include/webgpu/wgpu.h"
echo "$WGPU_VERSION" > "$work/version"
as_root install -D -m 644 "$work/version" "$marker"
echo "wgpu-native $WGPU_VERSION is in /usr/local."
