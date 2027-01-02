#!/usr/bin/env python3
"""A desktop for tests: a private D-Bus with small stand-ins for the services that blood-dm talks to on Linux.

    python3 tools/linux/fake_desktop.py ROLE...

It starts a bus of its own and writes the address as its first line. After that it reads one command per line and
answers each with one line. It ends, together with the bus, when its input ends. Roles: login, power, session,
watcher, notes, portal, files, launcher and secrets. Needs the Ubuntu packages dbus, python3-dbus and python3-gi.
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


class Watcher(Role):
    """The part of a panel that knows the tray icons. `hosts` says whether a panel shows them."""

    NAME = "org.kde.StatusNotifierWatcher"
    PATH = "/StatusNotifierWatcher"

    def __init__(self, bus):
        self.hosts = True
        self.item = ""
        super().__init__(bus)

    @dbus.service.method("org.kde.StatusNotifierWatcher", in_signature="s")
    def RegisterStatusNotifierItem(self, name):
        self.item = str(name)
        note("item", "org.kde.StatusNotifierItem" if name.startswith("org.kde.StatusNotifierItem-") else name)

    @dbus.service.method("org.freedesktop.DBus.Properties", in_signature="ss", out_signature="v")
    def Get(self, _interface, name):
        return self.hosts if name == "IsStatusNotifierHostRegistered" else 0

    @dbus.service.signal("org.kde.StatusNotifierWatcher")
    def StatusNotifierHostRegistered(self):
        pass

    @dbus.service.signal("org.kde.StatusNotifierWatcher")
    def StatusNotifierHostUnregistered(self):
        pass

    def ask(self, path, interface, method, *args):
        return self.bus.get_object(self.item, path, introspect=False).get_dbus_method(method, interface)(*args)

    def properties(self):
        return self.ask("/StatusNotifierItem", "org.freedesktop.DBus.Properties", "GetAll", "org.kde.StatusNotifierItem")

    def menu(self):
        _, top = self.ask("/MenuBar", "com.canonical.dbusmenu", "GetLayout", 0, -1, dbus.Array([], signature="s"))
        return ", ".join(f"{int(i)}:{p.get('label', '---')}" for i, p, _ in top[2])


class Notes(Role):
    """The notifications of the desktop."""

    NAME = "org.freedesktop.Notifications"
    PATH = "/org/freedesktop/Notifications"
    count = 0

    @dbus.service.method("org.freedesktop.Notifications", out_signature="as")
    def GetCapabilities(self):
        return ["actions", "body", "body-markup", "sound"]

    @dbus.service.method("org.freedesktop.Notifications", in_signature="susssasa{sv}i", out_signature="u")
    def Notify(self, app, replaces, _icon, title, body, actions, hints, wait):
        self.count += 1
        image = hints.get("image-data", [0, 0])
        note("note", app, title, body, "/".join(actions), hints.get("sound-name"), hints.get("desktop-entry"), f"{image[0]}x{image[1]}", *([f"replaces {replaces}"] if replaces else []), *(["stays"] if wait == 0 else []))
        return self.count

    @dbus.service.method("org.freedesktop.Notifications", in_signature="u")
    def CloseNotification(self, number):
        note("note closed", number)

    @dbus.service.signal("org.freedesktop.Notifications", signature="us")
    def ActionInvoked(self, note_id, action):
        pass


class Files(Role):
    """A file manager."""

    NAME = "org.freedesktop.FileManager1"
    PATH = "/org/freedesktop/FileManager1"

    @dbus.service.method("org.freedesktop.FileManager1", in_signature="ass")
    def ShowItems(self, items, _start):
        note("show", *items)


class Launcher(Role):
    """A dock that shows the progress of programs."""

    NAME = "com.canonical.Unity"
    PATH = "/com/canonical/Unity"
    last = "nothing"

    def __init__(self, bus):
        super().__init__(bus)
        bus.add_signal_receiver(self.update, "Update", "com.canonical.Unity.LauncherEntry")

    def update(self, app, entry):
        self.last = f"{app} {float(entry['progress'])} {bool(entry['progress-visible'])}"


class SecretItem(dbus.service.Object):
    """One password of the keyring."""

    def __init__(self, keyring, path, attributes, secret):
        self.keyring, self.path, self.attributes, self.secret = keyring, path, attributes, secret
        super().__init__(keyring.bus, path)

    @dbus.service.method("org.freedesktop.DBus.Properties", in_signature="ss", out_signature="v")
    def Get(self, _interface, name):
        return dbus.Dictionary(self.attributes, signature="ss") if name == "Attributes" else ""

    @dbus.service.method("org.freedesktop.Secret.Item", in_signature="o", out_signature="(oayays)")
    def GetSecret(self, session):
        if self.keyring.locked:
            raise dbus.exceptions.DBusException("locked", name="org.freedesktop.Secret.Error.IsLocked")
        return (session, dbus.ByteArray(b""), dbus.ByteArray(self.secret), "text/plain")

    @dbus.service.method("org.freedesktop.Secret.Item", out_signature="o")
    def Delete(self):
        del self.keyring.items[self.path]
        self.remove_from_connection()
        return "/"


class SecretCollection(dbus.service.Object):
    def __init__(self, keyring):
        self.keyring = keyring
        super().__init__(keyring.bus, Secrets.PATH + "/collection/login")

    @dbus.service.method("org.freedesktop.Secret.Collection", in_signature="a{sv}(oayays)b", out_signature="oo", byte_arrays=True)
    def CreateItem(self, properties, secret, replace):
        if self.keyring.user == "full":
            raise dbus.exceptions.DBusException("no space", name="org.freedesktop.DBus.Error.Failed")
        attributes = {str(k): str(v) for k, v in properties["org.freedesktop.Secret.Item.Attributes"].items()}
        note("secret", attributes["application"], attributes["place"], attributes["user"], secret[3])
        for path, item in self.keyring.items.items():
            if replace and item.attributes == attributes:
                item.secret = bytes(secret[2])
                return path, "/"
        self.keyring.made += 1
        path = f"{Secrets.PATH}/collection/login/{self.keyring.made}"
        self.keyring.items[path] = SecretItem(self.keyring, path, attributes, bytes(secret[2]))
        return path, "/"


class SecretPrompt(dbus.service.Object):
    """The dialog for the password of the keyring. `keyring` says what the user does: open, refuse or nothing.
    With full, the keyring takes no new password."""

    def __init__(self, keyring):
        self.keyring = keyring
        super().__init__(keyring.bus, Secrets.PATH + "/prompt/1")

    @dbus.service.method("org.freedesktop.Secret.Prompt", in_signature="s")
    def Prompt(self, _window):
        note("prompt")
        if self.keyring.user != "nothing":
            GLib.timeout_add(20, self.finish)

    @dbus.service.method("org.freedesktop.Secret.Prompt")
    def Dismiss(self):
        note("dismissed")

    @dbus.service.signal("org.freedesktop.Secret.Prompt", signature="bv")
    def Completed(self, dismissed, result):
        pass

    def finish(self):
        self.keyring.locked = self.keyring.user != "open"
        self.Completed(self.keyring.locked, dbus.Array([], signature="o"))
        return False


class Secrets(Role):
    """The keyring of a desktop."""

    NAME = "org.freedesktop.secrets"
    PATH = "/org/freedesktop/secrets"

    def __init__(self, bus):
        self.items = {}
        self.made = 0
        self.locked = False
        self.user = "open"
        super().__init__(bus)
        self.parts = [SecretCollection(self), SecretPrompt(self)]

    @dbus.service.method("org.freedesktop.Secret.Service", in_signature="sv", out_signature="vo")
    def OpenSession(self, way, _input):
        note("session", way)
        return dbus.String("", variant_level=1), self.PATH + "/session/1"

    @dbus.service.method("org.freedesktop.Secret.Service", in_signature="a{ss}", out_signature="aoao")
    def SearchItems(self, wanted):
        found = dbus.Array([p for p, i in self.items.items() if all(i.attributes.get(k) == v for k, v in wanted.items())], signature="o")
        nothing = dbus.Array([], signature="o")
        return (nothing, found) if self.locked else (found, nothing)

    @dbus.service.method("org.freedesktop.Secret.Service", in_signature="ao", out_signature="aoo")
    def Unlock(self, objects):
        if self.locked:
            return dbus.Array([], signature="o"), self.PATH + "/prompt/1"
        return objects, "/"

    @dbus.service.method("org.freedesktop.Secret.Service", in_signature="s", out_signature="o")
    def ReadAlias(self, _name):
        return self.PATH + "/collection/login"


class Portal(Role):
    """The desktop portal: settings, the folder dialog and opening. `folder` is what the user chooses: an address, or
    1 for "Cancel" and 2 for a portal that cannot show the dialog."""

    NAME = "org.freedesktop.portal.Desktop"
    PATH = "/org/freedesktop/portal/desktop"

    def __init__(self, bus):
        self.folder = "1"
        self.settings = {}
        super().__init__(bus)

    @dbus.service.method("org.freedesktop.portal.Settings", in_signature="ss", out_signature="v")
    def Read(self, space, key):
        if (space, key) not in self.settings:
            raise dbus.exceptions.DBusException("no such key", name="org.freedesktop.portal.Error.NotFound")
        # As the real one does, for the sake of old programs.
        return dbus.types.Boolean(self.settings[space, key], variant_level=2) if isinstance(self.settings[space, key], bool) \
            else self.settings[space, key]

    @dbus.service.signal("org.freedesktop.portal.Settings", signature="ssv")
    def SettingChanged(self, space, key, value):
        pass

    @dbus.service.method("org.freedesktop.portal.OpenURI", in_signature="ssa{sv}", out_signature="o")
    def OpenURI(self, _window, address, _options):
        note("portal page", address)
        return "/org/freedesktop/portal/desktop/request/x/y"

    @dbus.service.method("org.freedesktop.portal.OpenURI", in_signature="sha{sv}", out_signature="o")
    def OpenFile(self, _window, file, _options):
        fd = file.take()
        note("portal file", os.path.basename(os.readlink(f"/proc/self/fd/{fd}")))
        os.close(fd)
        return "/org/freedesktop/portal/desktop/request/x/y"

    def answer_with(self, path):
        code = int(self.folder) if self.folder in ("1", "2") else 0
        signal = dbus.lowlevel.SignalMessage(path, "org.freedesktop.portal.Request", "Response")
        results = {} if code else {"uris": dbus.Array([self.folder], signature="s", variant_level=1)}
        signal.append(dbus.UInt32(code), dbus.Dictionary(results, signature="sv"), signature="ua{sv}")
        self.bus.send_message(signal)
        return False


class Chooser:
    """`OpenFile` of the folder dialog. A class of its own, because `Portal` has another method with this name."""

    def __init__(self, portal):
        self.portal = portal

    def handle(self, _connection, message):
        if message.get_member() != "OpenFile" or message.get_interface() != "org.freedesktop.portal.FileChooser":
            return dbus.lowlevel.HANDLER_RESULT_NOT_YET_HANDLED
        _window, title, options = message.get_args_list(byte_arrays=True)
        start = bytes(options.get("current_folder", b"")).rstrip(b"\0").decode()
        note("dialog", title, "directory" if options.get("directory") else "file", start)
        sender = message.get_sender()[1:].replace(".", "_")
        path = f"{Portal.PATH}/request/{sender}/{options['handle_token']}"
        reply = dbus.lowlevel.MethodReturnMessage(message)
        reply.append(dbus.ObjectPath(path))
        self.portal.bus.send_message(reply)
        GLib.timeout_add(20, self.portal.answer_with, path)
        return dbus.lowlevel.HANDLER_RESULT_HANDLED


ROLES = {
    "login": Login,
    "power": PowerManager,
    "session": SessionManager,
    "watcher": Watcher,
    "notes": Notes,
    "files": Files,
    "portal": Portal,
    "launcher": Launcher,
    "secrets": Secrets,
}


def answer(roles, words):
    """Does one command and gives the line that goes back."""
    verb, rest = words[0], words[1:]
    if verb == "log":
        text = " | ".join(LOG)
        LOG.clear()
        return text
    if verb == "progress":
        return roles["launcher"].last
    if verb == "own":
        roles[rest[0]].own()
    elif verb == "drop":
        roles[rest[0]].drop()
    elif verb == "sleep":
        roles["login"].PrepareForSleep(rest[0] == "1")
    elif verb == "locks":
        return roles["login"].locks()
    elif verb == "host":
        watcher = roles["watcher"]
        watcher.hosts = rest[0] == "1"
        if watcher.hosts:
            watcher.StatusNotifierHostRegistered()
        else:
            watcher.StatusNotifierHostUnregistered()
    elif verb == "menu":
        return roles["watcher"].menu()
    elif verb == "item":
        item = roles["watcher"].properties()
        sizes = "/".join(f"{int(w)}:{len(d)}" for w, _, d in item["IconPixmap"])
        return f"{item['Id']} {item['Status']} {item['Menu']} {bool(item['ItemIsMenu'])} {sizes} {item['ToolTip'][2]}"
    elif verb == "pixel":
        # The bytes of one pixel of a picture: size, x, y.
        size, x, y = (int(w) for w in rest)
        for w, _, data in roles["watcher"].properties()["IconPixmap"]:
            if w == size:
                return bytes(data[(y * size + x) * 4:(y * size + x) * 4 + 4]).hex()
    elif verb == "click":
        roles["watcher"].ask("/StatusNotifierItem", "org.kde.StatusNotifierItem", "Activate", 0, 0)
    elif verb == "choose":
        roles["watcher"].ask("/MenuBar", "com.canonical.dbusmenu", "Event", int(rest[0]), "clicked", dbus.String("", variant_level=1), dbus.UInt32(0))
    elif verb == "action":
        roles["notes"].ActionInvoked(int(rest[0]), rest[1] if rest[1:] else "default")
    elif verb == "keyring":
        # What the user will do, and whether the keyring is locked.
        roles["secrets"].user = rest[0]
        roles["secrets"].locked = rest[1:] == ["locked"]
    elif verb == "folder":
        roles["portal"].folder = rest[0]
    elif verb == "setting":
        space, key, value = rest
        value = {"true": True, "false": False}.get(value, value)
        value = dbus.UInt32(value) if isinstance(value, str) and value.isdigit() and "Factor" not in key else value
        roles["portal"].settings[space, key] = value
        roles["portal"].SettingChanged(space, key, value)
    else:
        return "unknown command"
    return "ok"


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
        if "portal" in roles:
            chooser = Chooser(roles["portal"])
            bus.add_message_filter(chooser.handle)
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
