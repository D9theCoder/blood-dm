#!/usr/bin/env python3
"""A desktop for tests: a private D-Bus with small stand-ins for the services that blood-dm talks to on Linux.

    python3 tools/linux/fake_desktop.py ROLE...

It starts a bus of its own and writes the address as its first line. After that it reads one command per line and
answers each with one line. It ends, together with the bus, when its input ends. Roles: login, power, session.
Needs the Ubuntu packages dbus, python3-dbus and python3-gi.
"""

import glob
import os
import select
import shutil
import subprocess
import sys
import tempfile

try:
    import dbus
    import dbus.lowlevel
    import dbus.service
    from dbus.mainloop.glib import DBusGMainLoop
    from gi.repository import GLib
except ImportError:
    # The packages belong to the Python of the distribution, which need not be the first one in the PATH.
    others = [p for p in sorted(glob.glob("/usr/bin/python3.[0-9]*")) if not p.endswith("-config")]
    tried = int(os.environ.get("BDM_FAKE_PYTHON", "0"))
    if tried >= len(others):
        sys.exit("fake_desktop.py needs python3-dbus and python3-gi")
    os.environ["BDM_FAKE_PYTHON"] = str(tried + 1)
    os.execv(others[tried], [others[tried], *sys.argv])

CONFIG = """<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>unix:path={folder}/bus</listen><auth>EXTERNAL</auth>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy>
</busconfig>"""

LOG = []


def note(*words):
    LOG.append(" ".join(str(w) for w in words))


class Role(dbus.service.Object):
    """One bus name with one object. `own` and `drop` let a test start and stop the program behind it."""

    NAME = ""
    PATH = ""

    def __init__(self, bus):
        self.bus = bus
        super().__init__(bus, self.PATH)
        self.own()

    def own(self):
        self.bus.request_name(self.NAME)

    def drop(self):
        self.bus.release_name(self.NAME)


class Login(Role):
    """systemd-logind. A lock lives as long as somebody has the other end of its pipe open."""

    NAME = "org.freedesktop.login1"
    PATH = "/org/freedesktop/login1"

    def __init__(self, bus):
        self.held = []
        super().__init__(bus)

    @dbus.service.method("org.freedesktop.login1.Manager", in_signature="ssss", out_signature="h")
    def Inhibit(self, what, who, why, mode):
        note("login", what, who, why, mode)
        ours, theirs = os.pipe()
        self.held.append((f"{what}:{mode}", ours))
        answer = dbus.types.UnixFd(theirs)
        os.close(theirs)
        return answer

    @dbus.service.signal("org.freedesktop.login1.Manager", signature="b")
    def PrepareForSleep(self, start):
        pass

    def locks(self):
        for lock in list(self.held):
            if select.select([lock[1]], [], [], 0)[0]:
                os.close(lock[1])
                self.held.remove(lock)
        return " ".join(sorted(name for name, _ in self.held)) or "none"


class PowerManager(Role):
    """What KDE, XFCE and MATE have."""

    NAME = "org.freedesktop.PowerManagement"
    PATH = "/org/freedesktop/PowerManagement/Inhibit"

    @dbus.service.method("org.freedesktop.PowerManagement.Inhibit", in_signature="ss", out_signature="u")
    def Inhibit(self, who, why):
        note("power +", who, why)
        return 7

    @dbus.service.method("org.freedesktop.PowerManagement.Inhibit", in_signature="u")
    def UnInhibit(self, cookie):
        note("power -", cookie)


class SessionManager(Role):
    """What GNOME and Cinnamon have."""

    NAME = "org.gnome.SessionManager"
    PATH = "/org/gnome/SessionManager"

    @dbus.service.method("org.gnome.SessionManager", in_signature="susu", out_signature="u")
    def Inhibit(self, who, window, why, flags):
        note("session +", who, window, why, flags)
        return 9

    @dbus.service.method("org.gnome.SessionManager", in_signature="u")
    def Uninhibit(self, cookie):
        note("session -", cookie)


ROLES = {"login": Login, "power": PowerManager, "session": SessionManager}


def answer(roles, words):
    """Does one command and gives the line that goes back."""
    verb, rest = words[0], words[1:]
    if verb == "log":
        text = " | ".join(LOG)
        LOG.clear()
        return text
    if verb == "own":
        roles[rest[0]].own()
        return "ok"
    if verb == "drop":
        roles[rest[0]].drop()
        return "ok"
    if verb == "sleep":
        roles["login"].PrepareForSleep(rest[0] == "1")
        return "ok"
    if verb == "locks":
        return roles["login"].locks()
    return "unknown command"


def main():
    folder = tempfile.mkdtemp(prefix="bdm-desktop-")
    with open(f"{folder}/bus.conf", "w", encoding="utf-8") as config:
        config.write(CONFIG.format(folder=folder))
    daemon = subprocess.Popen(
        ["dbus-daemon", f"--config-file={folder}/bus.conf", "--nofork", "--print-address=1"],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
    )
    try:
        address = daemon.stdout.readline().strip()
        DBusGMainLoop(set_as_default=True)
        bus = dbus.bus.BusConnection(address)
        roles = {name: ROLES[name](bus) for name in sys.argv[1:]}
        loop = GLib.MainLoop()

        waiting = bytearray()

        def on_input(*_):
            part = os.read(0, 65536)
            if not part:
                loop.quit()
                return False
            waiting.extend(part)
            while b"\n" in waiting:
                line, _, rest = bytes(waiting).partition(b"\n")
                waiting[:] = rest
                try:
                    text = answer(roles, line.decode().split())
                except Exception as error:  # A test shows this line.
                    text = f"error {error!r}"
                print(text.replace("\n", "\\n"), flush=True)
            return True

        GLib.io_add_watch(0, GLib.IO_IN | GLib.IO_HUP, on_input)
        print(address, flush=True)
        loop.run()
    finally:
        daemon.terminate()
        daemon.wait()
        shutil.rmtree(folder, ignore_errors=True)


if __name__ == "__main__":
    main()
