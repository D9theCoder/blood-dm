#!/usr/bin/env python3
"""Installs the archive of tools/linux/package.sh in a home folder of its own, uses it, and uninstalls it again.

    python3 tools/linux/test-install.py ARCHIVE.tar.gz

The real home folder is never touched. With Xvfb it also looks at the window of the installed app.
"""

import json
import os
import pathlib
import shutil
import struct
import subprocess
import sys
import tempfile

NAME = "com.blood_dm.host.json"
HERE = pathlib.Path(__file__).resolve().parent


def expect(what: str, ok: bool, detail: object = "") -> None:
    if not ok:
        raise SystemExit(f"FAILED: {what} {detail}")
    print(f"  ok: {what}")


def files_in(home: pathlib.Path) -> set[str]:
    return {str(p.relative_to(home)) for p in home.rglob("*") if p.is_file() or p.is_symlink()}


def exec_line(program: str, more: str = "") -> str:
    """As the app writes it, see system/linux/src/startup.blood."""
    for char in ("\\", '"', "`", "$"):
        program = program.replace(char, "\\\\" + ("\\\\" if char == "\\" else char))
    return f'Exec="{program.replace("%", "%%")}"{more}'


def ask(manifest: pathlib.Path, env: dict) -> dict:
    told = json.loads(manifest.read_text())
    wish = {"type": "connect", "start": False}
    if "allowed_origins" in told:
        words = [told["path"], told["allowed_origins"][0]]
    else:
        words = [told["path"], str(manifest), told["allowed_extensions"][0]]
        wish["origin"] = "moz-extension://01234567-89ab-cdef-0123-456789abcdef"
    body = json.dumps(wish).encode()
    done = subprocess.run(words, input=struct.pack("=I", len(body)) + body, env=env, capture_output=True, timeout=20, check=False)
    return json.loads(done.stdout[4:] or b"{}")


def check(work: pathlib.Path, archive: str) -> None:
    subprocess.run(["tar", "-xzf", archive, "-C", work], check=True)
    folder = next(work.glob("blood-dm-*"))
    home = work / 'home ü $a `b` "c" 100% \\d'
    home.mkdir()
    # What was there before stays.
    other = home / ".local/share/applications/other.desktop"
    other.parent.mkdir(parents=True)
    other.write_text("[Desktop Entry]\n")
    before = files_in(home)
    env = {"PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": str(home), "XDG_RUNTIME_DIR": str(work), "LANG": "C.UTF-8"}
    target = home / ".local/lib/blood-dm"

    def run(program: pathlib.Path, *args: str) -> subprocess.CompletedProcess:
        return subprocess.run([program, *args], env=env, capture_output=True, text=True, timeout=120, check=False)

    done = run(folder / "install.sh")
    expect("install.sh works", done.returncode == 0 and "Installed blood-dm" in done.stdout, done.stdout + done.stderr)
    expect("it asks for nothing on a PC that has it all", "lacks" not in done.stdout, done.stdout)
    menu = home / ".local/share/applications/blood-dm.desktop"
    expect("the menu entry starts the app", exec_line(str(target / "blood-dm")) in menu.read_text().splitlines(), menu.read_text())
    if shutil.which("desktop-file-validate"):
        told = subprocess.run(["desktop-file-validate", menu], capture_output=True, text=True, check=False).stdout
        expect("the menu entry follows the rules", told == "", told)
    expect("the icons are there", (home / ".local/share/icons/hicolor/48x48/apps/blood-dm.png").is_file())
    said = run(home / ".local/bin/blood-dm", "--version").stdout.strip()
    expect("the app starts through its link", said.startswith("blood-dm "), said)
    usage = run(home / ".local/bin/blood-dm-cli")
    expect("the command line program starts through its link", "usage:" in usage.stdout + usage.stderr, usage)
    for where in (".config/google-chrome/NativeMessagingHosts", ".mozilla/native-messaging-hosts"):
        answer = ask(home / where / NAME, env)
        expect(f"the host answers for {where}", answer.get("error") == "not_running" or "port" in answer, answer)

    # An update.
    stale = target / "extension/chromium/stale.js"
    stale.write_text("")
    done = run(folder / "install.sh")
    expect("an update removes old extension files", done.returncode == 0 and not stale.exists(), done.stderr)
    expect("no half files stay", not any(".new." in name for name in files_in(home)))
    done = run(target / "install.sh")
    expect("the installed copy does not install itself", done.returncode != 0 and "already installed" in done.stderr, done.stderr)

    if shutil.which("Xvfb"):
        done = subprocess.run([sys.executable, HERE / "check-window.py", target / "blood-dm"], capture_output=True, text=True, timeout=150, check=False)
        expect("the installed app opens its window", done.returncode == 0, done.stdout + done.stderr)

    # As the switch in the settings of the app does.
    autostart = home / ".config/autostart/blood-dm.desktop"
    autostart.parent.mkdir(parents=True)
    autostart.write_text(f"[Desktop Entry]\n{exec_line(str(target / 'blood-dm'), ' --tray')}\n")
    data = home / ".local/share/blood-dm/blood-dm.db"
    data.parent.mkdir(exist_ok=True)
    data.write_text("mine")
    done = run(target / "install.sh", "--uninstall")
    expect("the uninstaller works", done.returncode == 0, done.stdout + done.stderr)
    left = files_in(home) - before
    expect("it removes what it installed and keeps the data", left == {".local/share/blood-dm/blood-dm.db"}, left)
    expect("its folder is gone", not target.exists())

    # Another copy of blood-dm that registered itself later keeps its entries.
    run(folder / "install.sh")
    menu.write_text(f"[Desktop Entry]\n{exec_line('/opt/other/blood-dm')}\n")
    autostart.write_text(f"[Desktop Entry]\n{exec_line('/opt/other/blood-dm', ' --tray')}\n")
    run(target / "install.sh", "--uninstall")
    expect("the entries of another copy stay", menu.is_file() and autostart.is_file())


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    with tempfile.TemporaryDirectory(prefix="bdm-install-") as work:
        check(pathlib.Path(work).resolve(), os.path.abspath(sys.argv[1]))
    print("The archive works.")


main()
