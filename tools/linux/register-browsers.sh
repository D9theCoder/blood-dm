#!/bin/bash
# Tells the browsers of this user where the native messaging host of blood-dm is, or takes that back. Needs no root.
#
#   register-browsers.sh install /full/path/of/blood-dm-host
#   register-browsers.sh uninstall /full/path/of/blood-dm-host
#
# Where the folders come from:
#   Chrome, Chromium   https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging: `NativeMessagingHosts`
#                      in the folder of the profiles. Edge, Brave, Vivaldi and Opera are Chromium with their own folder.
#   Firefox            https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_manifests, and from
#                      version 164 on also $XDG_CONFIG_HOME/mozilla (https://bugzilla.mozilla.org/show_bug.cgi?id=2005167).
#                      Zen and Floorp read the folder of Firefox (https://github.com/bitwarden/clients/issues/24601).
#   LibreWolf,         https://github.com/keepassxreboot/keepassxc-browser/wiki/Troubleshooting-guide
#   Waterfox
#   Snap               Firefox asks a service outside of its sandbox, which reads the folder of Firefox. The one of Ubuntu asks
#                      the user once (https://source.firefox.dev/docs/toolkit/components/extensions/webextensions/native-messaging-portal-design.html).
#                      Other browsers have no such way (https://bugs.kde.org/show_bug.cgi?id=422635).
#   Flatpak            Each browser sees its own folder in ~/.var/app only, and starts programs outside of its sandbox only when
#                      the user allows that.
set -u
# A browser keeps the folder that it finds, with its rights, and puts the profiles there.
umask 077

NAME=com.blood_dm.host
# Both are in ipc/src/ipc.blood, and extension/test/manifest.test.mjs compares them.
CHROMIUM_ID=jfkpkoffdaclggofoacehilaefkdgjib
FIREFOX_ID=blood-dm@blood-dm.local

fail() { echo "$*" >&2; exit 1; }

[ $# = 2 ] || fail "usage: register-browsers.sh install|uninstall /full/path/of/blood-dm-host"
action="$1"
host="$2"
case "$action" in install | uninstall) ;; *) fail "'$action' is neither install nor uninstall." ;; esac
case "$host" in /*) ;; *) fail "'$host' is not a full path." ;; esac
case "$host" in *[[:cntrl:]]*) fail "The path of the host has a character that no manifest can hold." ;; esac
[ "$action" = uninstall ] || [ -x "$host" ] || fail "There is no program '$host'."
case "${HOME:-}" in /*) ;; *) fail "HOME is not set." ;; esac
# As freedesktop.org says, a path that is not absolute does not count.
case "${XDG_CONFIG_HOME:-}" in /*) config="$XDG_CONFIG_HOME" ;; *) config="$HOME/.config" ;; esac
failed=0

# The text as a JSON string.
quoted() {
  local text="${1//\\/\\\\}"
  printf '"%s"' "${text//\"/\\\"}"
}

# A manifest of ours has this line and nothing else on it.
path_line() { printf '  "path": %s,' "$(quoted "$1")"; }

# manifest KIND PROGRAM
manifest() {
  local callers
  if [ "$1" = firefox ]; then callers="\"allowed_extensions\": [\"$FIREFOX_ID\"]"; else callers="\"allowed_origins\": [\"chrome-extension://$CHROMIUM_ID/\"]"; fi
  printf '{\n  "name": "%s",\n  "description": "Connects the browser with blood-dm",\n%s\n  "type": "stdio",\n  %s\n}\n' \
    "$NAME" "$(path_line "$2")" "$callers"
}

# write FILE MODE: puts stdin there in one step.
write() {
  local new="$1.new.$$"
  mkdir -p "$(dirname "$1")" && cat > "$new" && chmod "$2" "$new" && mv -f "$new" "$1" && return
  rm -f "$new"
  echo "Could not write '$1'." >&2
  failed=1
  return 1
}

# Removes FOLDER and the folders above it while they are empty, up to STOP.
prune() {
  local folder="$1"
  while [ "$folder" != "$2" ] && [ "$folder" != / ] && rmdir "$folder" 2> /dev/null; do folder="$(dirname "$folder")"; done
}

# browser KIND FOLDER PROGRAM STOP
browser() {
  local file="$2/$NAME.json"
  if [ "$action" = install ]; then
    manifest "$1" "$3" | write "$file" 644
  elif [ -f "$file" ] && grep -qxF -- "$(path_line "$3")" "$file"; then
    # Another copy of blood-dm can have registered itself after this one, and then the file stays.
    rm -f "$file" || failed=1
    prune "$2" "$4"
  fi
}

# Only when the browser was there once: nobody expects a folder of a browser that is rare.
known() { if [ -d "$2" ]; then browser "$1" "$2/$3" "$host" "$2"; fi; }

# These may come later, so they get their manifest in any case. No browser takes the folder for one of its profiles.
for folder in google-chrome chromium microsoft-edge BraveSoftware/Brave-Browser vivaldi opera; do
  browser chromium "$config/$folder/NativeMessagingHosts" "$host" "$config"
done
browser firefox "$HOME/.mozilla/native-messaging-hosts" "$host" "$HOME"

for folder in google-chrome-beta google-chrome-unstable google-chrome-canary google-chrome-for-testing microsoft-edge-beta \
  microsoft-edge-dev BraveSoftware/Brave-Browser-Beta BraveSoftware/Brave-Browser-Nightly vivaldi-snapshot opera-beta \
  opera-developer; do
  known chromium "$config/$folder" NativeMessagingHosts
done
for folder in "$config/mozilla" "$HOME/.librewolf" "$config/librewolf" "$HOME/.waterfox" "$config/waterfox"; do
  known firefox "$folder" native-messaging-hosts
done

# The program that a browser in a Flatpak starts: it only starts the host outside of the sandbox.
wrapper() {
  printf '#!/bin/sh\n# %s\nexec flatpak-spawn --host %s "$@"\n' "Made by blood-dm." "'${host//\'/\'\\\'\'}'"
}

closed=""
# flatpak KIND APP FOLDER
flatpak_browser() {
  local app="$HOME/.var/app/$2"
  [ -d "$app" ] || return 0
  local start="$app/data/blood-dm/blood-dm-host"
  if [ "$action" = install ]; then
    wrapper | write "$start" 755 || return 0
    browser "$1" "$app/$3" "$start" "$app"
    # What the user allowed already, for this browser or for all.
    if ! { flatpak info --show-permissions "$2"; flatpak override --user --show "$2"; } 2> /dev/null | grep -qx 'org.freedesktop.Flatpak=talk'; then
      closed="$closed $2"
    fi
  elif [ -f "$start" ] && [ "$(cat "$start")" = "$(wrapper)" ]; then
    browser "$1" "$app/$3" "$start" "$app"
    rm -f "$start" || failed=1
    prune "$app/data/blood-dm" "$app"
  fi
}
flatpak_browser chromium com.google.Chrome config/google-chrome/NativeMessagingHosts
flatpak_browser chromium org.chromium.Chromium config/chromium/NativeMessagingHosts
flatpak_browser chromium com.microsoft.Edge config/microsoft-edge/NativeMessagingHosts
flatpak_browser chromium com.brave.Browser config/BraveSoftware/Brave-Browser/NativeMessagingHosts
flatpak_browser chromium com.vivaldi.Vivaldi config/vivaldi/NativeMessagingHosts
flatpak_browser chromium com.opera.Opera config/opera/NativeMessagingHosts
flatpak_browser firefox org.mozilla.firefox .mozilla/native-messaging-hosts
flatpak_browser firefox io.gitlab.librewolf-community .librewolf/native-messaging-hosts
flatpak_browser firefox net.waterfox.waterfox .waterfox/native-messaging-hosts

if [ "$action" = install ]; then
  if [ -n "$closed" ]; then
    echo "These browsers are Flatpaks, whose sandbox keeps them away from blood-dm:$closed"
    echo "You can allow it. The browser may then start any program on this computer, so blood-dm does not do it for you:"
    for app in $closed; do echo "  flatpak override --user --talk-name=org.freedesktop.Flatpak $app"; done
  fi
  for app in app.zen_browser.zen one.ablaze.floorp; do
    [ ! -d "$HOME/.var/app/$app" ] || echo "The Flatpak $app cannot reach blood-dm. Use the package of your system or the one of its makers."
  done
  for snap in chromium brave opera vivaldi; do
    [ ! -d "$HOME/snap/$snap" ] || echo "The Snap of $snap cannot reach blood-dm: Snap has no way for it. Use another package of this browser."
  done
fi
exit "$failed"
