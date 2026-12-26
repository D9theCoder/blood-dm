#!/bin/bash
# Builds the release programs for Linux and packs them, with everything that install.sh needs. The sibling for Windows is
# tools/package-release.ps1.
#
#   tools/linux/package.sh VERSION [OUT]
#
# VERSION is a release tag such as v0.7.0, or v0.0.<number> to try the archive. OUT is dist by default. The archive and its
# SHA-256 land in OUT/VERSION. Run tools/linux/setup.sh --no-tests once before.
set -eu

repo="$(cd "$(dirname "$0")/../.." && pwd)"
version="${1:?usage: tools/linux/package.sh VERSION [OUT]}"
out="${2:-$repo/dist}"
[[ "$version" =~ ^v([0-9]+\.[0-9]+\.[0-9]+)(-[0-9A-Za-z.-]+)?$ ]] || { echo "'$version' is not a version such as v0.4.0." >&2; exit 1; }
number="${BASH_REMATCH[1]}"
own="$(sed -n 's/^pub const VERSION: str = "\([^"]*\)"$/\1/p' "$repo/engine/src/version.blood")"
# CI packs v0.0.<run> to try the archive, and never publishes it.
if [ "$number" != "$own" ] && [[ "$number" != 0.0.* ]]; then
  echo "The programs say version $own, not $number. Change engine/src/version.blood and both extension manifests first." >&2
  exit 1
fi
wgpu=/usr/local/lib/libwgpu_native.so
[ -f "$wgpu" ] || { echo "Missing '$wgpu'. Run tools/linux/setup.sh --no-tests first." >&2; exit 1; }

mkdir -p "$out/$version"
out="$(cd "$out/$version" && pwd)"
name="blood-dm-$version-linux-x64"
bundle="$out/$name"
if [ -d "$bundle" ]; then find "${bundle:?}" -mindepth 1 -delete; fi
mkdir -p "$bundle/fonts/linux"

export BLOOD_CC="$repo/tools/linux/blood-cc"
cd "$repo"
blood build app.main --release -o "$bundle/blood-dm"
blood build cli.main --release -o "$bundle/blood-dm-cli"
blood build host.main --release -o "$bundle/blood-dm-host"

install -m 755 "$wgpu" "$bundle/libwgpu_native.so"
install -m 755 tools/linux/install.sh tools/linux/register-browsers.sh "$bundle/"
install -m 644 LICENSE assets/linux/wgpu-native-LICENSE.txt "$bundle/"
install -m 644 assets/fonts/Inter-LICENSE.txt assets/fonts/OpenMono-* "$bundle/fonts/"
install -m 644 assets/fonts/linux/*.ttf "$bundle/fonts/linux/"
mkdir -p "$bundle/icons"
cp -R assets/linux/hicolor "$bundle/icons/hicolor"
tools/linux/extension.sh "$bundle/extension" "$version" > /dev/null

cat > "$bundle/README.txt" <<TEXT
blood-dm $version (Linux x86-64)
================================

Install for your user, without root, and connect the browsers:
  ./install.sh

Then load the browser extension:
- Chrome, Chromium, Edge, Brave: chrome://extensions -> Developer mode -> Load unpacked ->
  ~/.local/lib/blood-dm/extension/chromium
- Firefox: about:debugging -> This Firefox -> Load Temporary Add-on ->
  ~/.local/lib/blood-dm/extension/firefox/manifest.json

Or run it without an installation: ./blood-dm, or ./blood-dm-cli for the command line. Keep the other files beside it.

Uninstall, and keep your downloads and settings:
  ~/.local/lib/blood-dm/install.sh --uninstall

It needs glibc 2.38 or newer (Ubuntu 24.04, Debian 13, Fedora 39 or later), a graphics driver with Vulkan, and libcurl 7.85
or newer. install.sh names what is missing.
TEXT

archive="$out/$name.tar.gz"
# The same files give the same archive, whoever packs them.
tar --sort=name --owner=0 --group=0 --numeric-owner --mtime="@$(git -C "$repo" log -1 --format=%ct)" -C "$out" -cf - "$name" | gzip -9n > "$archive"
(cd "$out" && sha256sum "$name.tar.gz" > SHA256SUMS-linux.txt)
echo "$archive"
