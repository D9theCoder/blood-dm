#!/bin/bash
# Installs blood-dm for the current user from the folder of a release, and connects it to the browsers. Needs no root.
#
#   ./install.sh
#   ./install.sh --uninstall
#
# The programs go to ~/.local/lib/blood-dm, with links in ~/.local/bin. It never touches the downloads or the data folder
# of the app, ~/.local/share/blood-dm.
set -eu

fail() { echo "$*" >&2; exit 1; }

case "${HOME:-}" in /?*) ;; *) fail "HOME is not set." ;; esac
case "$HOME" in *[[:cntrl:]]*) fail "The path of your home folder has a character that no menu entry can hold." ;; esac
[ -z "${SUDO_USER:-}" ] || fail "Run this script without sudo. It installs blood-dm only for the user who runs it."
# As freedesktop.org says, a path that is not absolute does not count.
case "${XDG_DATA_HOME:-}" in /*) data="$XDG_DATA_HOME" ;; *) data="$HOME/.local/share" ;; esac
case "${XDG_CONFIG_HOME:-}" in /*) config="$XDG_CONFIG_HOME" ;; *) config="$HOME/.config" ;; esac

source="$(cd "$(dirname "$0")" && pwd -P)"
target="$HOME/.local/lib/blood-dm"
bin="$HOME/.local/bin"
menu="$data/applications/blood-dm.desktop"
autostart="$config/autostart/blood-dm.desktop"
icons="$data/icons/hicolor"

PROGRAMS="blood-dm blood-dm-cli blood-dm-host"
FILES="libwgpu_native.so wgpu-native-LICENSE.txt LICENSE install.sh register-browsers.sh"
FONTS="Inter-LICENSE.txt OpenMono-Medium.ttf OpenMono-Bold.ttf OpenMono-LICENSE.txt linux/Inter-Medium.ttf linux/Inter-SemiBold.ttf linux/Inter-Digits.ttf"
SIZES="16x16 22x22 24x24 32x32 48x48 64x64 128x128 256x256"

# The programs know themselves by their path without links.
real="$target"
[ ! -d "$target" ] || real="$(cd "$target" && pwd -P)"

# The line that starts blood-dm in a menu entry. Inside the quotes four characters need a backslash, and each backslash is
# doubled once more, as in all texts of such a file. A percent sign would name a file or a link.
exec_line() {
  local text="$real/blood-dm" out="" char i
  for ((i = 0; i < ${#text}; i++)); do
    char="${text:i:1}"
    case "$char" in
    '"' | '`' | '$') out+="\\\\$char" ;;
    \\) out+="\\\\\\\\" ;;
    %) out+=%% ;;
    *) out+="$char" ;;
    esac
  done
  printf 'Exec="%s"%s\n' "$out" "${1:-}"
}

assert_not_running() {
  local exe
  for exe in /proc/[0-9]*/exe; do
    [ "$(readlink "$exe" 2> /dev/null)" != "$real/blood-dm" ] ||
      fail "blood-dm is running. Click its icon near the clock and choose Quit, or run 'pkill -x blood-dm', then run this script again."
  done
}

remove_extension() {
  local folder="${target:?}/extension"
  [ ! -L "$folder" ] || fail "'$folder' is a link to another folder. Remove the link, then run this script again."
  if [ -d "$folder" ]; then
    find "${folder:?}" -depth -mindepth 1 -delete
    rmdir "${folder:?}"
  fi
}

# Best effort: desktops also look for new files by themselves.
refresh_menu() {
  if command -v gtk-update-icon-cache > /dev/null && [ -f "$icons/index.theme" ]; then gtk-update-icon-cache -q -t "$icons" || true; fi
}

# Removes FOLDER and the folders above it while they are empty, up to STOP.
prune() {
  local folder="$1"
  while [ "$folder" != "$2" ] && rmdir "${folder:?}" 2> /dev/null; do folder="$(dirname "$folder")"; done
}

uninstall() {
  local name size
  assert_not_running
  if [ -x "$target/register-browsers.sh" ]; then "$target/register-browsers.sh" uninstall "$real/blood-dm-host" || true; fi
  for name in $PROGRAMS; do
    if [ -L "$bin/$name" ] && [ "$(readlink "$bin/$name")" = "$target/$name" ]; then rm -f "${bin:?}/${name:?}"; fi
  done
  # Another copy of blood-dm can own these two. The switch in the settings of the app writes the second one.
  if grep -qsxF -- "$(exec_line)" "$menu"; then
    rm -f "${menu:?}"
    for size in $SIZES; do rm -f "${icons:?}/${size:?}/apps/blood-dm.png"; done
    refresh_menu
  fi
  if grep -qsxF -- "$(exec_line ' --tray')" "$autostart"; then rm -f "${autostart:?}"; fi
  remove_extension
  for name in $PROGRAMS $FILES; do rm -f "${target:?}/${name:?}"; done
  for name in $FONTS; do rm -f "${target:?}/fonts/${name:?}"; done
  if [ -d "$target/fonts/linux" ]; then prune "$target/fonts/linux" "$target"; fi
  if [ -d "$target" ]; then prune "$target" "$HOME"; fi
  echo "Removed blood-dm from '$target'. Your downloads and settings in '$data/blood-dm' are kept."
}

# Names the libraries that this PC does not have. The programs say it too, but only one at a time.
check_libraries() {
  local missing
  missing="$({ ldd "$target/blood-dm"; ldd "$target/blood-dm-cli"; } 2>&1 | grep -E 'not found' | sed -E 's/^[[:space:]]*//' | sort -u || true)"
  if ! { ldconfig -p || /sbin/ldconfig -p; } 2> /dev/null | grep 'libvulkan\.so\.1' > /dev/null; then
    missing="$missing${missing:+$'\n'}libvulkan.so.1 => not found"
  fi
  [ -n "$missing" ] || return 0
  echo
  echo "blood-dm does not start yet, because this PC lacks:"
  while read -r line; do echo "  $line"; done <<< "$missing"
  case "$missing" in *GLIBC*) echo "It needs a system with glibc 2.38 or newer, such as Ubuntu 24.04, Debian 13 or Fedora 39." ;; esac
  echo "Install these packages:"
  echo "  Debian, Ubuntu:  sudo apt install libcurl4t64 libssl3t64 libdbus-1-3 libwayland-client0 libxkbcommon0 libxcb1 libxcb-randr0 libharfbuzz0b libfontconfig1 libfreetype6 libvulkan1 mesa-vulkan-drivers"
  echo "  Fedora:          sudo dnf install libcurl openssl-libs dbus-libs libwayland-client libxkbcommon libxcb harfbuzz fontconfig freetype vulkan-loader mesa-vulkan-drivers"
  echo "  Arch:            sudo pacman -S curl openssl dbus wayland libxkbcommon libxcb harfbuzz fontconfig freetype2 vulkan-icd-loader and the Vulkan driver of your graphics card"
}

# put FROM TO MODE: in one step, so a program that still runs keeps its old file.
put() {
  mkdir -p "$(dirname "$2")"
  cp "$1" "$2.new.$$" && chmod "$3" "$2.new.$$" && mv -f "$2.new.$$" "$2"
}

install_all() {
  local name size
  for name in $PROGRAMS $FILES extension/chromium/manifest.json extension/firefox/manifest.json; do
    [ -f "$source/$name" ] || fail "Missing '$source/$name'. Extract the whole archive, then run install.sh in its folder."
  done
  for name in $FONTS; do [ -f "$source/fonts/$name" ] || fail "Missing '$source/fonts/$name'. Extract the whole archive."; done
  [ "$source" != "$real" ] || fail "blood-dm is already installed here. Run install.sh in the folder of the new release."
  assert_not_running
  mkdir -p "$target"
  real="$(cd "$target" && pwd -P)"
  for name in $PROGRAMS; do put "$source/$name" "$target/$name" 755; done
  for name in $FILES; do
    case "$name" in *.sh) put "$source/$name" "$target/$name" 755 ;; *) put "$source/$name" "$target/$name" 644 ;; esac
  done
  for name in $FONTS; do put "$source/fonts/$name" "$target/fonts/$name" 644; done
  remove_extension
  cp -R "$source/extension" "$target/extension"

  mkdir -p "$bin"
  for name in blood-dm blood-dm-cli; do
    if [ -e "$bin/$name" ] && [ ! -L "$bin/$name" ]; then
      echo "'$bin/$name' is a file of somebody else, so it stays."
    else
      ln -sfn "$target/$name" "$bin/$name"
    fi
  done

  for size in $SIZES; do put "$source/icons/hicolor/$size/apps/blood-dm.png" "$icons/$size/apps/blood-dm.png" 644; done
  mkdir -p "$(dirname "$menu")"
  {
    printf '[Desktop Entry]\nType=Application\nName=blood-dm\nGenericName=Download manager\n'
    printf 'Comment=Downloads files with many connections\n'
    exec_line
    # The name that the window tells the desktop, which finds the icon by it.
    printf 'Icon=blood-dm\nTerminal=false\nCategories=Network;FileTransfer;\nKeywords=download;\nStartupWMClass=blood-dm\n'
  } > "$menu.new.$$"
  mv -f "$menu.new.$$" "$menu"
  refresh_menu

  echo "Installed blood-dm in '$target'. It is in the menu of your desktop."
  "$target/register-browsers.sh" install "$real/blood-dm-host" || true
  echo "Load the extension in each browser that you use:"
  echo "  Chrome, Chromium, Edge, Brave: open chrome://extensions, turn on Developer mode, choose 'Load unpacked' and '$target/extension/chromium'."
  echo "  Firefox: open about:debugging, choose 'This Firefox', 'Load Temporary Add-on' and '$target/extension/firefox/manifest.json'."
  case ":${PATH:-}:" in *":$bin:"*) ;; *) echo "'$bin' is not in your PATH, so type '$bin/blood-dm-cli' for the command line program." ;; esac
  check_libraries
}

case "${1:-}" in
"") install_all ;;
--uninstall) uninstall ;;
*) fail "usage: install.sh [--uninstall]" ;;
esac
