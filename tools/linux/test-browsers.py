#!/usr/bin/env python3
"""Checks tools/linux/register-browsers.sh in a home folder of its own, and asks the real host as each browser does.

    python3 tools/linux/test-browsers.py target/blood-dm-host

It builds nothing: give it the program. The browsers of the real user are never touched.
"""

import json
import os
import pathlib
import shutil
import stat
import struct
import subprocess
import sys
import tempfile

SCRIPT = pathlib.Path(__file__).with_name("register-browsers.sh")
NAME = "com.blood_dm.host.json"
CHROMIUM = [f"{d}/NativeMessagingHosts" for d in
            ("google-chrome", "chromium", "microsoft-edge", "BraveSoftware/Brave-Browser", "vivaldi", "opera")]


def expect(what: str, ok: bool, detail: object = "") -> None:
    if not ok:
        raise SystemExit(f"FAILED: {what} {detail}")
    print(f"  ok: {what}")


def files_in(home: pathlib.Path) -> dict[str, bytes]:
    return {str(p.relative_to(home)): p.read_bytes() for p in sorted(home.rglob("*")) if p.is_file()}


def run(home: pathlib.Path, action: str, host: str, **more: str) -> subprocess.CompletedProcess:
    env = {"PATH": f"{home.parent}/bin:/usr/bin:/bin", "HOME": str(home), **more}
    return subprocess.run([SCRIPT, action, host], env=env, capture_output=True, text=True, check=False)


def ask(home: pathlib.Path, manifest: pathlib.Path) -> dict:
    """Starts the host of a manifest the way its browser does: one message each way, with its length in front."""
    told = json.loads(manifest.read_text())
    wish = {"type": "connect", "start": False}
    if "allowed_origins" in told:
        words = [told["path"], told["allowed_origins"][0]]
    else:
        words = [told["path"], str(manifest), told["allowed_extensions"][0]]
        wish["origin"] = "moz-extension://01234567-89ab-cdef-0123-456789abcdef"
    body = json.dumps(wish).encode()
    env = {"PATH": f"{home.parent}/bin:/usr/bin:/bin", "HOME": str(home)}
    done = subprocess.run(words, input=struct.pack("=I", len(body)) + body, env=env, capture_output=True, timeout=20, check=False)
    if done.returncode != 0 or len(done.stdout) < 4:
        raise SystemExit(f"FAILED: {manifest}: code {done.returncode}, {done.stderr.decode()}")
    size = struct.unpack("=I", done.stdout[:4])[0]
    assert len(done.stdout) == size + 4
    return json.loads(done.stdout[4:])


def check(work: pathlib.Path, program: str) -> None:
    home = work / "home ü"
    home.mkdir()
    # Quotes, a backslash and a dollar sign: all of them are allowed in a name on Linux.
    lib = work / "it's \"a\\b\" $HOME"
    lib.mkdir()
    host = lib / "blood-dm-host"
    shutil.copy2(program, host)
    fake = work / "bin" / "flatpak-spawn"
    fake.parent.mkdir()
    fake.write_text('#!/bin/sh\n[ "$1" = --host ] || exit 9\nshift\nexec "$@"\n')
    fake.chmod(0o755)

    print("A home folder without a browser")
    done = run(home, "install", str(host))
    expect("it works and says nothing", done.returncode == 0 and not done.stdout and not done.stderr, done)
    usual = sorted([f".config/{d}/{NAME}" for d in CHROMIUM] + [f".mozilla/native-messaging-hosts/{NAME}"])
    expect("the usual browsers have their manifest", sorted(files_in(home)) == usual, files_in(home).keys())
    expect("only the user can look into the folders", stat.S_IMODE((home / ".config/google-chrome").stat().st_mode) == 0o700)
    for name in usual:
        told = json.loads((home / name).read_text())
        assert told["path"] == str(host) and told["type"] == "stdio" and told["name"] == "com.blood_dm.host"
        assert ask(home, home / name) == {"error": "not_running"}, name
    expect("the real host answers behind each of them", True)
    done = run(home, "uninstall", str(host))
    expect("nothing stays behind", done.returncode == 0 and not list(home.glob(".mozilla")) and not list((home / ".config").iterdir()))

    print("Another copy of blood-dm, and files of others")
    other = work / "other" / "blood-dm-host"
    other.parent.mkdir()
    shutil.copy2(program, other)
    (home / ".mozilla/native-messaging-hosts").mkdir(parents=True)
    (home / ".mozilla/native-messaging-hosts/org.other.json").write_text("{}")
    run(home, "install", str(other))
    before = files_in(home)
    run(home, "uninstall", str(host))
    expect("the manifests of the other copy stay", files_in(home) == before)
    run(home, "install", str(host))
    run(home, "uninstall", str(host))
    expect("a file of another program stays", files_in(home) == {".mozilla/native-messaging-hosts/org.other.json": b"{}"})

    print("XDG_CONFIG_HOME, the relatives of Firefox, Flatpak and Snap")
    config = home / "settings"
    for name in ("settings/mozilla", ".librewolf", ".waterfox", ".var/app/com.google.Chrome", ".var/app/org.mozilla.firefox",
                 ".var/app/app.zen_browser.zen", "snap/chromium"):
        (home / name).mkdir(parents=True)
    done = run(home, "install", str(host), XDG_CONFIG_HOME=str(config))
    found = files_in(home)
    for name in (f"settings/google-chrome/NativeMessagingHosts/{NAME}", f"settings/mozilla/native-messaging-hosts/{NAME}",
                 f".mozilla/native-messaging-hosts/{NAME}", f".librewolf/native-messaging-hosts/{NAME}", f".waterfox/native-messaging-hosts/{NAME}",
                 f".var/app/com.google.Chrome/config/google-chrome/NativeMessagingHosts/{NAME}",
                 f".var/app/org.mozilla.firefox/.mozilla/native-messaging-hosts/{NAME}"):
        assert name in found, name
        assert ask(home, home / name) == {"error": "not_running"}, name
    expect("each of them has a manifest, and the host answers", not (home / ".config/google-chrome").exists())
    expect("the user reads how to open a Flatpak", "--talk-name=org.freedesktop.Flatpak com.google.Chrome" in done.stdout and "org.mozilla.firefox" in done.stdout, done.stdout)
    expect("and what cannot work", "Flatpak app.zen_browser.zen cannot" in done.stdout and "Snap of chromium cannot" in done.stdout)
    run(home, "uninstall", str(host), XDG_CONFIG_HOME=str(config))
    expect("everything goes away again", list(files_in(home)) == [".mozilla/native-messaging-hosts/org.other.json"], files_in(home).keys())
    expect("folders of the browsers stay", (home / ".var/app/com.google.Chrome").is_dir() and (home / ".librewolf").is_dir())

    print("Wrong calls")
    for words in (["install", "relative/host"], ["install", str(work / "missing")], ["remove", str(host)], ["install", str(host) + "\n"]):
        assert run(home, *words).returncode == 1, words
    expect("they change nothing", list(files_in(home)) == [".mozilla/native-messaging-hosts/org.other.json"])


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    work = tempfile.mkdtemp(prefix="blood-dm-browsers-")
    try:
        check(pathlib.Path(work), os.path.abspath(sys.argv[1]))
    finally:
        shutil.rmtree(work, ignore_errors=True)
    print("All checks passed.")


if __name__ == "__main__":
    main()
