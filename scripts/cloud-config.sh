# What Claude Code cloud sessions (Linux) need to know about this project. Read by cloud-setup.sh and cloud-build.sh.
# The functions run in the root of a checkout.
#
# Linux is a partial gate. The Win32 packages do not link here, so Windows CI stays the finish gate.

# The compiler version has one pin, in workspace.blood.
BLOOD_VERSION="$(sed -n 's/.*toolchain: "\([0-9.]*\)".*/\1/p' workspace.blood)"

# Packages whose tests need Win32. Every other workspace member is tested, so a new package is picked up by itself.
WINDOWS_ONLY="disk/win32 ipc/win32 smoke/ffi system/win32"

# Without it the packages with a window do not build. See the file for why.
export BLOOD_CC="$PWD/tools/linux/blood-cc"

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

tools() {
  sh tools/linux/setup.sh || return 1
  if ! "$HOME/.blood/bin/blood" --version 2> /dev/null | grep -qE "^blood $BLOOD_VERSION($| )"; then
    local dir
    dir="$(mktemp -d)"
    # The commit of v0.0.30. The script checks the SHA-256 of what it installs.
    curl -fsSL --retry 5 -o "$dir/install.sh" https://raw.githubusercontent.com/anomalyco/blood/c28f09053cb2fdabfd3bd6ee6aa8222ad3614309/tools/install/install.sh &&
      sh "$dir/install.sh" --version "$BLOOD_VERSION" || return 1
    rm -rf "$dir"
  fi
  if [ "$(id -u)" -eq 0 ]; then
    ln -sfn "$HOME/.blood/bin/blood" /usr/local/bin/blood
  elif command -v sudo > /dev/null 2>&1 && sudo -n true 2> /dev/null; then
    sudo ln -sfn "$HOME/.blood/bin/blood" /usr/local/bin/blood
  fi
  export PATH="$HOME/.blood/bin:$PATH"
  if [ -n "${GITHUB_PATH:-}" ]; then echo "$HOME/.blood/bin" >> "$GITHUB_PATH"; fi
}

packages() { blood pkg fetch; }

# Cheap checks first. Tests use the default --dev profile: --release belongs to the finish gate.
build() {
  python3 tools/check-guardrails.py &&
    node --test "extension/test/*.test.mjs" &&
    blood check &&
    blood lint &&
    blood lint --dead &&
    blood test --all-reaching $(test_targets)
}

# The real command line program against a small server, the real host behind the manifests of all browsers, and the real
# app on a screen that nobody sees. Python 3 and openssl are on every Ubuntu.
end_to_end() {
  blood build cli.main -o target/blood-dm-cli &&
    python3 tools/linux/test-cli.py --https "" target/blood-dm-cli &&
    blood build host.main -o target/blood-dm-host &&
    python3 tools/linux/test-browsers.py target/blood-dm-host &&
    blood build app.main -o target/blood-dm &&
    python3 tools/linux/check-window.py target/blood-dm target/window.png
}

# The archive of a release, installed in a home folder of its own.
archive() {
  tools/linux/package.sh "$1" target/ci-dist &&
    python3 tools/linux/test-install.py "target/ci-dist/$1/blood-dm-$1-linux-x64.tar.gz"
}
