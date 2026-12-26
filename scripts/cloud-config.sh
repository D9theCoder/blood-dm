# What Claude Code cloud sessions (Linux) need to know about this project. Read by cloud-setup.sh and cloud-build.sh.
# The functions run in the root of a checkout.
#
# Linux is a partial gate. The app and the Win32 packages do not link here, so Windows CI stays the finish gate.

# The compiler version has one pin, in workspace.blood.
BLOOD_VERSION="$(sed -n 's/.*toolchain: "\([0-9.]*\)".*/\1/p' workspace.blood)"

# Packages whose tests need Win32. Every other workspace member is tested, so a new package is picked up by itself.
WINDOWS_ONLY="app disk/win32 ipc/win32 smoke/ffi system/win32"

# What the C code of the Linux packages and their tests need. `tools` installs it.
LINUX_PACKAGES="libcurl4-openssl-dev libdbus-1-dev libssl-dev libwayland-dev libxcb1-dev ffmpeg dbus python3-dbus python3-gi"

# The test targets. `<dir>/src` selects one package only: a bare `system` would also select `system.win32`.
test_targets() {
  local member
  for member in $(sed -n 's/^ *members: \[\(.*\)\]/\1/p' workspace.blood | tr -d '",'); do
    case " $WINDOWS_ONLY " in
      *" $member "*) ;;
      *) echo "$member/src" ;;
    esac
  done
}

# A cloud session is root, and a job on GitHub is not.
as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo "$@"; fi; }

tools() {
  command -v clang > /dev/null || as_root apt-get install -y -qq --no-install-recommends clang || return 1
  # shellcheck disable=SC2086 # One word for each package.
  dpkg -s $LINUX_PACKAGES > /dev/null 2>&1 ||
    { as_root apt-get update -qq && as_root apt-get install -y -qq --no-install-recommends $LINUX_PACKAGES; } || return 1
  if ! "$HOME/.blood/bin/blood" --version 2> /dev/null | grep -q "^blood $BLOOD_VERSION "; then
    local dir
    dir="$(mktemp -d)"
    curl -fsSL --retry 5 -o "$dir/install.sh" https://raw.githubusercontent.com/anomalyco/blood/HEAD/tools/install/install.sh &&
      sh "$dir/install.sh" --version "$BLOOD_VERSION" || return 1
    rm -rf "$dir"
  fi
  ln -sfn "$HOME/.blood/bin/blood" /usr/local/bin/blood
}

packages() { blood pkg fetch; }

# Cheap checks first. Tests use the default --dev profile: --release belongs to the finish gate.
build() {
  python3 tools/check-guardrails.py &&
    node --test "extension/test/*.test.mjs" &&
    blood check &&
    blood lint &&
    blood test --all-reaching $(test_targets)
}

# The real command line program against a small server, and the real host behind the manifests of all browsers. Python 3 and
# openssl are on every Ubuntu.
end_to_end() {
  blood build cli.main -o target/blood-dm-cli &&
    python3 tools/linux/test-cli.py target/blood-dm-cli &&
    blood build host.main -o target/blood-dm-host &&
    python3 tools/linux/test-browsers.py target/blood-dm-host
}
