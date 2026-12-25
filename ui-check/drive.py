"""Drives the built app with real mouse and keyboard input and takes pictures. For the temporary UI check only.

    python drive.py <blood-dm.exe> <out folder>
"""
import ctypes, http.server, importlib.util, json, pathlib, shutil, sqlite3, subprocess, sys, tempfile, threading, time, traceback
from ctypes import wintypes

ctypes.WinDLL("user32").SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
from PIL import ImageGrab
from pywinauto import Desktop, clipboard, keyboard

here = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("measure", here.parent / "tools" / "measure-app.py")
measure = importlib.util.module_from_spec(spec)
spec.loader.exec_module(measure)

u = ctypes.WinDLL("user32", use_last_error=True)
u.FindWindowW.restype = wintypes.HWND
u.FindWindowW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR]
u.GetForegroundWindow.restype = wintypes.HWND
for name in ("SetForegroundWindow", "IsWindowVisible", "IsIconic", "GetDpiForWindow"):
    getattr(u, name).argtypes = [wintypes.HWND]
u.SetWindowPos.argtypes = [wintypes.HWND, wintypes.HWND] + [ctypes.c_int] * 4 + [wintypes.UINT]
u.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
u.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
u.ClientToScreen.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.POINT)]
u.GetClientRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
u.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
u.EnumWindows.argtypes = [measure.WNDENUMPROC, wintypes.LPARAM]
u.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]

exe = str(pathlib.Path(sys.argv[1]).resolve())
out = pathlib.Path(sys.argv[2]).resolve()
out.mkdir(parents=True, exist_ok=True)
log = open(out / "log.txt", "w", encoding="utf-8")
W = H = 0


def say(*words):
    text = " ".join(str(w) for w in words)
    print(text, flush=True)
    log.write(text + "\n")
    log.flush()


def check(good, what):
    say("PASS" if good else "FAIL", what)


def big_screen():
    class Mode(ctypes.Structure):
        _fields_ = [("name", ctypes.c_wchar * 32), ("a", wintypes.WORD * 4), ("fields", wintypes.DWORD), ("b", ctypes.c_byte * 16), ("c", ctypes.c_short * 5),
                    ("form", ctypes.c_wchar * 32), ("log", wintypes.WORD), ("bits", wintypes.DWORD), ("w", wintypes.DWORD), ("h", wintypes.DWORD), ("d", wintypes.DWORD * 10)]
    m = Mode()
    m.a[2] = ctypes.sizeof(Mode)
    seen, i = set(), 0
    while u.EnumDisplaySettingsW(None, i, ctypes.byref(m)):
        seen.add((m.w, m.h))
        i += 1
    u.EnumDisplaySettingsW(None, -1, ctypes.byref(m))
    for size in ((1600, 900), (1920, 1080), (1440, 900), (1280, 1024)):
        if size in seen:
            m.w, m.h = size
            m.fields = 0x80000 | 0x100000
            say("display change", size, u.ChangeDisplaySettingsW(ctypes.byref(m), 0))
            break
    time.sleep(2)
    say("screen", u.GetSystemMetrics(0), u.GetSystemMetrics(1))


def windows():
    found = []

    def look(h, _):
        name = ctypes.create_unicode_buffer(200)
        u.GetClassNameW(h, name, 200)
        pid = wintypes.DWORD()
        u.GetWindowThreadProcessId(h, ctypes.byref(pid))
        if u.IsWindowVisible(h):
            found.append((h, name.value, pid.value))
        return True

    u.EnumWindows(measure.WNDENUMPROC(look), 0)
    return found


def main_window(pid):
    for h, name, owner in windows():
        if owner == pid and "tray" not in name:
            return h
    return None


class App:
    def __init__(self, data, *more):
        self.data = data
        (data / "port").unlink(missing_ok=True)
        self.err = open(out / "stderr.txt", "ab")
        self.p = subprocess.Popen([exe, "--data", str(data), *more], stdout=self.err, stderr=self.err)
        self.h = None
        for _ in range(300):
            self.h = main_window(self.p.pid)
            if self.h and (data / "port").exists():
                break
            time.sleep(0.05)
        time.sleep(1.5)
        if self.h:
            u.SetWindowPos(self.h, None, 60, 40, 0, 0, 0x1 | 0x4)
            self.front()
            time.sleep(1)

    def front(self):
        # Windows lets only the program with the last input change the foreground.
        u.keybd_event(0x12, 0, 0, 0)
        u.keybd_event(0x12, 0, 2, 0)
        u.SetForegroundWindow(self.h)
        time.sleep(0.4)

    def origin(self):
        p = wintypes.POINT(0, 0)
        u.ClientToScreen(self.h, ctypes.byref(p))
        return p.x, p.y

    def size(self):
        r = wintypes.RECT()
        u.GetClientRect(self.h, ctypes.byref(r))
        return r.right, r.bottom

    def tree(self):
        return Desktop(backend="uia").window(handle=self.h)

    def dump(self, name):
        try:
            lines = []
            for c in self.tree().wrapper_object().descendants():
                lines.append(f"{c.element_info.control_type:12} {c.rectangle()} {c.window_text()!r}")
            (out / f"{name}.tree.txt").write_text("\n".join(lines), encoding="utf-8")
        except Exception as e:
            say("no tree", name, repr(e))

    def find(self, text, kind=None, last=False):
        got = [c for c in self.tree().wrapper_object().descendants() if c.window_text().startswith(text) and (kind is None or c.element_info.control_type == kind)]
        if not got:
            raise RuntimeError(f"no {kind or 'element'} {text!r}")
        r = got[-1 if last else 0].rectangle()
        return (r.left + r.right) // 2, (r.top + r.bottom) // 2

    def press(self, text, kind=None, last=False, wait=0.8):
        click(*self.find(text, kind, last))
        time.sleep(wait)


def move(x, y, steps=8):
    p = wintypes.POINT()
    u.GetCursorPos(ctypes.byref(p))
    for i in range(1, steps + 1):
        nx, ny = p.x + (x - p.x) * i // steps, p.y + (y - p.y) * i // steps
        w, h = u.GetSystemMetrics(0), u.GetSystemMetrics(1)
        u.mouse_event(0x8001, (nx * 65536 + w - 1) // w, (ny * 65536 + h - 1) // h, 0, 0)
        time.sleep(0.015)


def click(x, y, times=1):
    move(x, y)
    for _ in range(times):
        u.mouse_event(2, 0, 0, 0, 0)
        time.sleep(0.05)
        u.mouse_event(4, 0, 0, 0, 0)
        time.sleep(0.05)


def wheel(notches):
    for _ in range(abs(notches)):
        u.mouse_event(0x800, 0, 0, ctypes.c_uint32(-120 if notches < 0 else 120), 0)
        time.sleep(0.08)


def keys(text, wait=0.5):
    keyboard.send_keys(text, pause=0.03, with_spaces=True)
    time.sleep(wait)


def shot(name):
    im = ImageGrab.grab()
    im.save(out / f"{name}.png", optimize=True)
    return im.convert("RGB")


def clip():
    try:
        return clipboard.GetData()
    except Exception as e:
        return f"<{e!r}>"


def part(name, body):
    say("==", name)
    try:
        body()
    except Exception:
        say("FAIL", name, "stopped:", traceback.format_exc())
        shot(f"stopped-{name}")


ORIGINAL = "https://downloads.example.com/files/signed-archive.zip?token=0123456789abcdef"


def fill(data, more=()):
    measure.fill(exe, data, 40)
    db = sqlite3.connect(data / "blood-dm.db")
    say("statuses", db.execute("select status, count(*) from downloads group by 1").fetchall())
    for i, (name, status, size, error) in enumerate([
        ("photos-2026.tar.gz", "paused", 640 << 20, ""),
        ("signed-archive.zip", "needs_refresh", 1200 << 20, "The server says that the link has expired (403)."),
        ("driver-package.exe", "failed", 96 << 20, "The disk is full. Free some space, then resume. This is a long sentence, so that it wraps in the panel under the list."),
        ("lecture-notes.pdf", "complete", 3 << 20, ""),
        ("conference-keynote-2160p-with-a-very-long-file-name-that-does-not-fit-into-any-window.mp4", "complete", 840 << 20, ""),
    ]):
        when = 1_766_100_000_000 + i * 60_000
        db.execute("INSERT INTO downloads(source_url, final_url, page_url, dir, name, part_path, size, status, priority, error, created_ms, finished_ms) VALUES(?,'','https://www.example.com/',?,?,'',?,?,0,?,?,?)",
                   (ORIGINAL.replace("signed-archive.zip", name), str(data / "files"), name, size, status, error, when, when if status == "complete" else 0))
    for key, value in more:
        db.execute("INSERT OR REPLACE INTO settings(key, value) VALUES(?, ?)", (key, value))
    db.commit()
    db.close()


def console_part(root):
    """Starts the app as Explorer does, without any handles, and looks for a console window."""
    data = root / "console"
    data.mkdir()
    consoles = lambda: {h for h, name, _ in windows() if name in ("ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS", "PseudoConsoleWindow")}
    before = consoles()
    ctypes.windll.shell32.ShellExecuteW(None, "open", exe, f'--data "{data}" --auto-close 24', str(root), 1)
    seen = set()
    shown = False
    for _ in range(50):
        seen |= consoles() - before
        shown = shown or any(name not in ("Shell_TrayWnd",) and h == u.FindWindowW(None, "blood-dm") for h, name, _ in windows())
        time.sleep(0.1)
    shot("01-start-like-explorer")
    check(shown, "a double-click opens the window")
    check(not seen, f"no console window opens beside it ({len(seen)} seen)")
    time.sleep(5)


def list_part(app):
    x0, y0 = app.origin()
    say("client", app.origin(), app.size(), "dpi", u.GetDpiForWindow(app.h), "classes", [w for w in windows()])
    move(5, 850)
    time.sleep(0.8)
    base = shot("02-list")
    app.dump("02-list")
    colours = len(set(base.crop((x0, y0, x0 + 1000, y0 + 600)).getdata()))
    check(colours > 100, f"the window draws ({colours} colours)")
    row = lambda i: (x0 + 190, y0 + 100 + 72 * i + 36)
    rest = [base.getpixel(row(i)) for i in range(7)]
    say("rows at rest", rest)
    move(x0 + 500, row(3)[1])
    time.sleep(0.8)
    over = shot("03-hover")
    check(over.getpixel(row(3)) != rest[3], f"the row under the pointer lights up {rest[3]} -> {over.getpixel(row(3))}")
    u.SetCursorPos(5, 850)
    time.sleep(1.2)
    gone = shot("04-hover-gone")
    check(gone.getpixel(row(3)) == rest[3], f"the light goes when the pointer jumps out of the window: {gone.getpixel(row(3))}")
    # A button too.
    bx, by = app.find("+ Add Download", "Button")
    probe = (bx - 58, by - 10)
    cold = gone.getpixel(probe)
    move(bx, by)
    time.sleep(0.8)
    hot = shot("05-button-hover").getpixel(probe)
    u.SetCursorPos(5, 850)
    time.sleep(1.2)
    after = shot("06-button-hover-gone").getpixel(probe)
    check(after == cold, f"the button goes back too: {cold} {hot} {after}")
    # The wheel, first with a pointer that comes from outside without a move message.
    u.SetCursorPos(x0 + 600, y0 + 300)
    wheel(-5)
    time.sleep(1.2)
    down = shot("07-wheel-list")
    strip = lambda im: im.crop((x0 + 200, y0 + 100, x0 + 700, y0 + 660)).tobytes()
    side = lambda im: im.crop((x0, y0 + 100, x0 + 180, y0 + 660)).tobytes()
    check(strip(down) != strip(base), "the wheel scrolls the list under the pointer")
    check(side(down) == side(base), "the sidebar stays where it is")
    u.SetCursorPos(x0 + 90, y0 + 300)
    time.sleep(0.4)
    a = shot("tmp")
    wheel(-3)
    time.sleep(1.0)
    b = shot("08-wheel-sidebar")
    check(strip(a) == strip(b), "the wheel over the sidebar does not move the list")
    u.SetCursorPos(x0 + 600, y0 + 300)
    wheel(60)
    time.sleep(1.2)
    move(5, 850)
    time.sleep(0.8)
    check(strip(shot("09-wheel-back")) == strip(base), "the wheel goes back to the top")


def text_part(app):
    x0, y0 = app.origin()
    app.press("Search downloads", "Edit")
    keys("keynote")
    time.sleep(0.6)
    shot("10-search")
    app.dump("10-search")
    keys("^a")
    shot("11-search-marked")
    keys("^c")
    check(clip() == "keynote", f"Ctrl+A and Ctrl+C copy the text of a field: {clip()!r}")
    put_clip("photos ü 2026")
    keys("^a^v")
    time.sleep(0.4)
    keys("^a^c")
    check(clip() == "photos ü 2026", f"Ctrl+V pastes: {clip()!r}")
    keys("^x")
    keys("{BACKSPACE}")
    time.sleep(0.5)
    shot("12-search-empty")


def put_clip(text):
    subprocess.run(["powershell", "-NoProfile", "-Command", "Set-Clipboard -Value ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + __import__("base64").b64encode(text.encode()).decode() + "')))"], check=True)
    time.sleep(0.3)


def dialog_part(app):
    x0, y0 = app.origin()
    app.press("+ Add Download", "Button")
    time.sleep(0.5)
    keys("https://downloads.example.com/a/b.zip")
    app.press("More options", "Button")
    time.sleep(1.5)
    shot("13-add-dialog")
    app.dump("13-add-dialog")
    keys("{TAB 2}")
    app.press("Browse", "Button")
    time.sleep(4)
    shot("14-folder-dialog")
    top = [n for _, n, p in windows() if n == "#32770"]
    check(bool(top), "Browse opens the folder dialog of Windows")
    keys("{ESC}")
    time.sleep(1.5)
    say("dialogs", [(n, p, title(h)) for h, n, p in windows() if n == "#32770"], "front", title(u.GetForegroundWindow()))
    check(not [n for _, n, p in windows() if n == "#32770" and p == app.p.pid], "Esc closes the folder dialog")
    app.front()
    app.press("Cancel", "Button")
    shot("15-dialog-closed")
    app.press("Batch add", "Button")
    keys("https://downloads.example.com/part-[01..05].zip")
    time.sleep(0.8)
    shot("16-batch-dialog")
    app.dump("16-batch-dialog")
    keys("{ESC}")
    time.sleep(0.8)
    move(x0 + 500, y0 + 136)
    shot("17-batch-closed")
    app.press("Remove", "Button")
    time.sleep(0.6)
    shot("18-remove-dialog")
    keys("{ESC}")
    time.sleep(0.6)


def panel_part(app):
    x0, y0 = app.origin()
    app.press("Search downloads", "Edit")
    keys("driver")
    click(x0 + 420, y0 + 136)
    time.sleep(1.2)
    shot("19-panel-failed")
    app.dump("19-panel-failed")
    ex, ey = app.find("The disk is full", None, last=True)
    r = [c for c in app.tree().wrapper_object().descendants() if c.window_text().startswith("The disk is full")][-1].rectangle()
    move(r.left + 2, r.top + 8)
    u.mouse_event(2, 0, 0, 0, 0)
    move(r.left + 120, r.top + 8, 12)
    time.sleep(0.2)
    u.mouse_event(4, 0, 0, 0, 0)
    time.sleep(0.5)
    shot("20-error-marked")
    keys("^c")
    got = clip()
    check(got and "The disk is full. Free some space".startswith(got[:20]) and len(got) < 60, f"marked text of an error is copied: {got!r}")
    app.press("Search downloads", "Edit")
    keys("^a{BACKSPACE}")
    keys("{ESC}")


def settings_part(app):
    x0, y0 = app.origin()
    app.press("Settings", "Button")
    time.sleep(0.8)
    for i, tab in enumerate(("General", "Files", "Queue", "Network", "Video")):
        try:
            app.press(tab)
        except RuntimeError as e:
            say("no tab", tab, e)
        shot(f"2{i + 1}-settings-{tab.lower()}")
        if tab == "General":
            app.dump("21-settings")
        if tab == "Network":
            # The page fits into the usual window.
            u.SetWindowPos(app.h, None, 60, 40, 300, 300, 0x4)
            time.sleep(1)
            u.SetCursorPos(x0 + 500, y0 + 400)
            time.sleep(0.8)
            top = lambda im: im.crop((x0 + 10, y0 + 60, x0 + 300, y0 + 470)).tobytes()
            a = shot("26-settings-small")
            wheel(-6)
            time.sleep(1)
            b = shot("26-settings-small-scrolled")
            check(top(a) != top(b), "the wheel scrolls the settings of a small window")
            wheel(20)
            time.sleep(1)
            check(top(shot("tmp")) == top(a), "and back")
            u.SetWindowPos(app.h, None, 60, 40, 1116, 719, 0x4)
            time.sleep(1)
    app.press("Settings", "Button")


def active_part(app, port):
    x0, y0 = app.origin()
    measure.Stream.bps = 400_000
    measure.add(app.data, f"http://127.0.0.1:{port}/file", "stream.bin")
    time.sleep(3)
    app.press("Search downloads", "Edit")
    keys("stream")
    click(x0 + 420, y0 + 136)
    time.sleep(3)
    a = shot("27-active-strands")
    app.dump("27-active")
    time.sleep(2)
    b = shot("28-active-later")
    check(a.tobytes() != b.tobytes(), "a running download moves in the window")
    bx, by = [((c.rectangle().left + c.rectangle().right) // 2, (c.rectangle().top + c.rectangle().bottom) // 2) for c in app.tree().wrapper_object().descendants() if c.window_text() == "Pause"][0]
    click(bx, by)
    time.sleep(2)
    shot("29-paused")
    db = sqlite3.connect(app.data / "blood-dm.db", timeout=2) if False else None
    check(any(c.window_text() == "Resume" for c in app.tree().wrapper_object().descendants()), "Pause turns into Resume")
    app.dump("29-paused")


def window_part(app):
    u.ShowWindow(app.h, 6)
    time.sleep(2)
    check(bool(u.IsIconic(app.h)), "the window minimizes")
    shot("30-minimized")
    u.ShowWindow(app.h, 9)
    time.sleep(1.5)
    app.front()
    shot("31-restored")
    check(app.size()[0] > 900 and not u.IsIconic(app.h), f"it comes back {app.size()}")
    u.ShowWindow(app.h, 3)
    time.sleep(1.5)
    shot("32-maximized")
    u.ShowWindow(app.h, 9)
    time.sleep(1)
    u.SetWindowPos(app.h, None, 60, 40, 300, 300, 0x4)
    time.sleep(1.5)
    shot("33-smallest")
    say("smallest size", app.size())
    u.SetWindowPos(app.h, None, 60, 40, 1116, 719, 0x4)
    time.sleep(1)


def tray_part(app):
    right = wintypes.RECT()
    u.GetWindowRect(wintypes.HWND(app.h), ctypes.byref(right))
    click(right.right - 24, right.top + 14)
    time.sleep(2)
    shot("34-closed-to-tray")
    check(app.p.poll() is None and not u.IsWindowVisible(app.h), "the X hides the window and the app goes on")
    tray = u.FindWindowW("blood-dm-tray", None)
    part("real icon", real_icon)
    check(bool(tray), "the icon near the clock has its window")
    # As Windows sends a right click on the icon.
    u.PostMessageW(tray, 0x8001, (600 << 16) | 700, (1 << 16) | 0x7B)
    time.sleep(1.5)
    shot("35-tray-menu")
    check(bool(u.FindWindowW("#32768", None)), "the menu of the icon opens")
    keys("{DOWN}{ENTER}", 2)
    check(bool(u.IsWindowVisible(app.h)), "Open blood-dm brings the window back")
    shot("36-back-from-tray")
    u.PostMessageW(tray, 0x8001, (600 << 16) | 700, (1 << 16) | 0x7B)
    time.sleep(1)
    keys("{UP}{ENTER}", 1)
    try:
        code = app.p.wait(15)
    except subprocess.TimeoutExpired:
        code = "still running"
    check(code == 0, f"Quit in the menu ends the app: {code}")


def real_icon():
    """Finds the icon behind the arrow of the taskbar and uses its own menu."""
    bar = Desktop(backend="uia").window(class_name="Shell_TrayWnd").wrapper_object()
    texts = [(c.window_text(), c) for c in bar.descendants(control_type="Button")]
    say("taskbar", [t for t, _ in texts])
    arrow = [c for t, c in texts if "hidden icons" in t.lower()][0].rectangle()
    click((arrow.left + arrow.right) // 2, (arrow.top + arrow.bottom) // 2)
    time.sleep(1.5)
    shot("34b-tray-icons")
    icon = None
    for w in Desktop(backend="uia").windows():
        for c in w.descendants(control_type="Button"):
            if c.window_text().startswith("blood-dm"):
                say("icon", repr(c.window_text()), w.class_name(), c.rectangle())
                icon = c.rectangle()
    x, y = (icon.left + icon.right) // 2, (icon.top + icon.bottom) // 2
    move(x, y)
    time.sleep(1.2)
    shot("34c-tray-tip")
    u.mouse_event(8, 0, 0, 0, 0)
    time.sleep(0.05)
    u.mouse_event(16, 0, 0, 0, 0)
    time.sleep(1.5)
    shot("34d-tray-real-menu")
    check(bool(u.FindWindowW("#32768", None)), "a right click on the real icon opens its menu")
    keys("{ESC}{ESC}", 1)


def version_part():
    r = subprocess.run(f'cmd /c ""{exe}" --version"', capture_output=True, text=True, timeout=20)
    check("blood-dm" in r.stdout, f"--version still prints into a pipe: {r.stdout!r} {r.returncode}")


def moon_part(root):
    data = root / "moon"
    (data / "files").mkdir(parents=True)
    fill(data, [("bloodmoon.unlocked", "on"), ("bloodmoon.active", "on")])
    app = App(data)
    x0, y0 = app.origin()
    move(5, 850)
    time.sleep(2)
    shot("40-moon-list")
    click(x0 + 420, y0 + 136 + 72 * 2)
    time.sleep(1.5)
    shot("41-moon-panel")
    app.press("+ Add Download", "Button")
    time.sleep(1)
    shot("42-moon-dialog")
    keys("{ESC}")
    app.press("Settings", "Button")
    time.sleep(1)
    shot("43-moon-settings")
    app.p.kill()


def second_start_part():
    """On this throwaway machine the app may use its own data folder, as an installed one does."""
    first = subprocess.Popen([exe, "--tray"])
    time.sleep(5)
    check(first.poll() is None and not main_window(first.pid), "--tray starts without a window")
    again = subprocess.Popen([exe])
    code = again.wait(20)
    time.sleep(2)
    check(code == 0 and bool(main_window(first.pid)), f"a second start ends ({code}) and shows the window of the first")
    shot("44-second-start")
    first.kill()


u.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
u.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
u.GetWindow.argtypes = [wintypes.HWND, wintypes.UINT]
u.GetWindow.restype = wintypes.HWND
u.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
PROMPTS = ("Download file", "Add download")


def title(h):
    text = ctypes.create_unicode_buffer(300)
    u.GetWindowTextW(h, text, 300)
    return text.value


def prompt_of(pid):
    for h, _, owner in windows():
        if owner == pid and title(h) in PROMPTS:
            return h
    return None


def app_window(pid, shown=True):
    """The main window, also a hidden one."""
    found = []

    def look(h, _):
        owner = wintypes.DWORD()
        u.GetWindowThreadProcessId(h, ctypes.byref(owner))
        if owner.value == pid and title(h) == "blood-dm" and (u.IsWindowVisible(h) or not shown):
            name = ctypes.create_unicode_buffer(200)
            u.GetClassNameW(h, name, 200)
            if "tray" not in name.value:
                found.append(h)
        return True

    u.EnumWindows(measure.WNDENUMPROC(look), 0)
    return found[0] if found else None


def frame(h):
    r = wintypes.RECT()
    u.GetWindowRect(h, ctypes.byref(r))
    return r.left, r.top, r.right, r.bottom


class Quiet(App):
    """The app in the tray, and a text editor in the place of the browser: the user has just typed there."""

    def __init__(self, data, *more):
        self.data = data
        (data / "port").unlink(missing_ok=True)
        self.err = open(out / "stderr.txt", "ab")
        self.p = subprocess.Popen([exe, "--data", str(data), "--tray", *more], stdout=self.err, stderr=self.err)
        self.h = None
        for _ in range(200):
            if (data / "port").exists():
                break
            time.sleep(0.05)
        time.sleep(2)

    def offer(self, name):
        body = {"url": f"http://127.0.0.1:{PORT}/{name}", "page_url": "https://page.example/", "file_name": name, "headers": [], "final_url": "", "final_headers": [], "mime": "", "size_bytes": None}
        status, text = measure.call(self.data, "POST", "/v1/handoffs", json.dumps(body))
        if status not in (200, 201, 202):
            raise RuntimeError(f"handoff {status} {text}")
        return int(text.partition(":")[2].strip("}"))

    def page(self, url, name):
        got = measure.call(self.data, "POST", "/v1/pages", json.dumps({"url": url, "file_name": name, "page_url": url, "headers": []}))
        say("page", got)

    def wait_prompt(self, want=None, seconds=12):
        began = time.time()
        while time.time() - began < seconds:
            h = prompt_of(self.p.pid)
            if h and (want is None or title(h) == want):
                self.h = h
                say("prompt after", round(time.time() - began, 2), "s", frame(h))
                time.sleep(0.9)
                return h
            time.sleep(0.03)
        raise RuntimeError("no prompt")

    def wait_gone(self):
        for _ in range(60):
            if not prompt_of(self.p.pid):
                time.sleep(0.6)
                return True
            time.sleep(0.05)
        return False

    def rows(self):
        # The app holds its database for itself, so this reads a copy.
        copy = pathlib.Path(tempfile.mkdtemp(prefix="bdm-copy-"))
        for file in self.data.glob("blood-dm.db*"):
            if not file.name.endswith("-shm"):
                shutil.copy(file, copy / file.name)
        db = sqlite3.connect(copy / "blood-dm.db")
        try:
            return {name: status for name, status in db.execute("select name, status from downloads where source_url like 'http://127.0.0.1:%'")}
        finally:
            db.close()


EDITOR = None


def editor():
    """The other program, over the whole screen and with the last input of the user."""
    global EDITOR
    if EDITOR is None or not u.IsWindowVisible(EDITOR):
        before = {h for h, _, _ in windows()}
        subprocess.Popen(["notepad.exe"])
        for _ in range(100):
            time.sleep(0.1)
            new = [h for h, name, _ in windows() if h not in before and "Notepad" in name]
            if new:
                EDITOR = new[0]
                break
        time.sleep(1)
        u.ShowWindow(EDITOR, 3)
        time.sleep(0.5)
    r = frame(EDITOR)
    click((r[0] + r[2]) // 2, (r[1] + r[3]) // 2 + 250)
    keys("typed in the other program ", 0.4)
    return EDITOR


def looks(app, h, what):
    front = u.GetForegroundWindow()
    check(front == h, f"{what}: the window has the keyboard (front is {title(front)!r})")
    check(bool(u.GetWindowLongW(h, -20) & 8), f"{what}: it is over the others")
    l, t, r, b = frame(h)
    check(l >= 0 and t >= 0 and r <= u.GetSystemMetrics(0) and b <= u.GetSystemMetrics(1), f"{what}: it is on the screen {(l, t, r, b)}")


def prompt_tray(app):
    ed = editor()
    app.offer("tray.zip")
    h = app.wait_prompt()
    shot("50-prompt-from-tray")
    app.dump("50-prompt-from-tray")
    looks(app, h, "tray")
    check(app_window(app.p.pid) is None, "the main window stays in the tray")
    l, t, r, b = frame(h)
    work = wintypes.RECT()
    u.SystemParametersInfoW(0x30, 0, ctypes.byref(work), 0)
    check(abs((l + r) - (work.left + work.right)) < 24 and abs((t + b) - (work.top + work.bottom)) < 40, f"it is in the middle {(l, t, r, b)} of {(work.right, work.bottom)}")
    keys("^a")
    keys("my name")
    shot("51-prompt-typed")
    keys("{ENTER}", 1.5)
    check(app.wait_gone(), "Enter closes it")
    shot("52-after-enter")
    check(app.rows().get("my name.zip") in ("active", "queued", "complete"), f"and the download runs under the typed name {app.rows()}")
    check(u.GetForegroundWindow() == ed, f"the other program is in front again: {title(u.GetForegroundWindow())!r}")
    check(app_window(app.p.pid) is None, "the main window did not come")
    keys("and goes on", 0.3)


def prompt_ends(app):
    ed = editor()
    app.offer("esc.zip")
    app.wait_prompt()
    keys("{ESC}", 1)
    check(app.wait_gone() and "esc.zip" not in app.rows(), "Esc cancels")
    app.offer("cross.zip")
    h = app.wait_prompt()
    l, t, r, b = frame(h)
    click(r - 24, t + 14)
    check(app.wait_gone() and "cross.zip" not in app.rows(), "the cross cancels")
    app.offer("later.zip")
    app.wait_prompt()
    app.press("Download Later", "Button")
    check(app.wait_gone() and app.rows().get("later.zip") == "paused", f"Download Later puts it into the list {app.rows()}")
    no = app.offer("taken-back.zip")
    app.wait_prompt()
    say("back", measure.call(app.data, "DELETE", f"/v1/handoffs/{no}"))
    check(app.wait_gone() and "taken-back.zip" not in app.rows(), "it closes when the browser takes the download back")
    check(u.GetForegroundWindow() == ed, f"the other program is in front again: {title(u.GetForegroundWindow())!r}")
    check(app_window(app.p.pid) is None, "the main window did not come")


def prompt_several(app):
    editor()
    for i in range(3):
        app.offer(f"many-{i}.zip")
    app.wait_prompt()
    time.sleep(1)
    app.dump("53-several")
    shot("53-several")
    words = [c.window_text() for c in app.tree().wrapper_object().descendants()]
    check(any("2 more waiting" in w for w in words), "it says that two more wait")
    first = app.h
    place = frame(first)
    keys("{ESC}", 1)
    check(prompt_of(app.p.pid) == first and u.GetForegroundWindow() == first, "the next one comes in the same window with the keyboard")
    say("place", place, frame(first))
    shot("54-second-of-three")
    keys("^a")
    keys("second{ENTER}", 1)
    keys("^a")
    keys("third{ENTER}", 1.5)
    check(app.wait_gone() and {"second.zip", "third.zip"} <= set(app.rows()), f"both get their typed names {app.rows()}")


def prompt_text(app):
    editor()
    app.offer("text.zip")
    h = app.wait_prompt()
    put_clip("pasted ü name")
    app.press("text.zip", "Edit")
    keys("^a^v")
    keys("^a^c")
    check(clip() == "pasted ü name", f"copy and paste work in the name: {clip()!r}")
    app.press("Copy", "Button")
    check(clip().endswith("/text.zip"), f"the button copies the address: {clip()!r}")
    keys("^v")
    check(app_window(app.p.pid) is None and prompt_of(app.p.pid) == h, "Ctrl+V on a button opens nothing else")
    app.press("Browse", "Button")
    time.sleep(3)
    shot("55-folder-from-prompt")
    dialogs = [d for d, name, p in windows() if name == "#32770" and p == app.p.pid]
    check(bool(dialogs) and u.GetWindow(dialogs[0], 4) == h, "the folder dialog belongs to the small window")
    check(bool(dialogs) and u.GetForegroundWindow() == dialogs[0], "and is in front of it")
    keys("{ESC}", 1.5)
    check(not [d for d, name, p in windows() if name == "#32770" and p == app.p.pid], "Esc closes the folder dialog")
    check(prompt_of(app.p.pid) == h and u.GetForegroundWindow() == h, "and the small window has the keyboard again")
    l, t, r, b = frame(h)
    u.mouse_event(1, 0, 0, 0, 0)
    move(l + 200, t + 14)
    u.mouse_event(2, 0, 0, 0, 0)
    move(l + 400, t + 114, 12)
    u.mouse_event(4, 0, 0, 0, 0)
    time.sleep(0.5)
    check(frame(h)[0] > l + 100, f"it can be moved {frame(h)}")
    keys("{ESC}", 1)
    app.wait_gone()


def prompt_page(app):
    editor()
    app.page(f"http://127.0.0.1:{PORT}/page-file.bin", "A page")
    h = app.wait_prompt("Add download")
    time.sleep(1.5)
    shot("56-link-prompt")
    app.dump("56-link-prompt")
    looks(app, h, "link")
    l, t, r, b = frame(h)
    # At the lower right edge of the screen, then the form gets longer.
    u.SetWindowPos(h, None, u.GetSystemMetrics(0) - (r - l), u.GetSystemMetrics(1) - (b - t) - 48, 0, 0, 0x1 | 0x4)
    time.sleep(0.5)
    app.press("More options", "Button", wait=1.5)
    shot("57-link-prompt-grown")
    looks(app, h, "grown at the edge")
    check(frame(h)[3] - frame(h)[1] > b - t + 60, f"it grew {frame(h)}")
    app.press("More options", "Button", wait=1.2)
    check(abs((frame(h)[3] - frame(h)[1]) - (b - t)) < 3, f"and shrinks again {frame(h)}")
    app.press("Add Download", "Button")
    check(app.wait_gone(), "Add Download closes it")
    say("rows", app.rows())


def prompt_main_window(app):
    """The main window minimized, behind the other program, and in front."""
    tray = u.FindWindowW("blood-dm-tray", None)
    u.PostMessageW(tray, 0x8001, 0, 0x203)
    time.sleep(2)
    main = app_window(app.p.pid)
    check(bool(main), "the icon opens the main window")
    if not main:
        return
    u.SetWindowPos(main, None, 60, 40, 0, 0, 0x1 | 0x4)
    u.ShowWindow(main, 6)
    time.sleep(1)
    ed = editor()
    app.offer("minimized.zip")
    h = app.wait_prompt()
    shot("58-main-minimized")
    looks(app, h, "minimized")
    check(bool(u.IsIconic(main)), "the main window stays minimized")
    keys("{ENTER}", 1)
    app.wait_gone()
    check(bool(u.IsIconic(main)) and u.GetForegroundWindow() == ed, f"also afterwards, front is {title(u.GetForegroundWindow())!r}")
    u.ShowWindow(main, 4)
    time.sleep(1)
    ed = editor()
    for ending in ("{ENTER}", "{ESC}"):
        app.offer("behind.zip")
        h = app.wait_prompt()
        shot("59-main-behind")
        looks(app, h, "behind")
        keys(ending, 1)
        app.wait_gone()
        shot("60-main-behind-after")
        check(u.GetForegroundWindow() == ed, f"the other program is in front afterwards, not {title(u.GetForegroundWindow())!r}")
        editor()
    app.h = main
    app.front()
    app.press("+ Add Download", "Button")
    keys("https://downloads.example.com/mine.zip")
    app.offer("front.zip")
    h = app.wait_prompt()
    shot("61-main-in-front")
    looks(app, h, "in front")
    keys("{ESC}", 1)
    app.wait_gone()
    app.page(f"http://127.0.0.1:{PORT}/other.bin", "Other page")
    app.wait_prompt("Add download")
    shot("62-two-forms")
    keys("{ESC}", 1)
    app.wait_gone()
    app.h = main
    shot("63-own-form-back")
    app.dump("63-own-form-back")
    keys("^a^c")
    check(clip().endswith("/mine.zip"), f"the form of the main window is back with its link and the keyboard: {clip()!r}")
    app.press("Cancel", "Button")
    app.offer("quit.zip")
    app.wait_prompt()
    u.PostMessageW(tray, 0x8001, (600 << 16) | 700, (1 << 16) | 0x7B)
    time.sleep(1)
    keys("{UP}{ENTER}", 1)
    try:
        code = app.p.wait(15)
    except subprocess.TimeoutExpired:
        code = "still running"
    check(code == 0, f"Quit works while it is open: {code}")


def prompt_moon(root):
    data = root / "moon-prompt"
    (data / "files").mkdir(parents=True)
    fill(data, [("bloodmoon.unlocked", "on"), ("bloodmoon.active", "on")])
    app = Quiet(data)
    editor()
    app.offer("moon.zip")
    h = app.wait_prompt()
    time.sleep(1)
    shot("64-moon-prompt")
    looks(app, h, "Blood Moon")
    keys("{ESC}", 1)
    app.page(f"http://127.0.0.1:{PORT}/moon-page.bin", "A page")
    app.wait_prompt("Add download")
    time.sleep(1)
    app.press("More options", "Button", wait=1.5)
    shot("65-moon-link")
    app.p.kill()


def scale(step):
    """`step`: how many of the scales of Windows over the usual one of this screen."""
    class Luid(ctypes.Structure):
        _fields_ = [("low", wintypes.DWORD), ("high", wintypes.LONG)]

    class Head(ctypes.Structure):
        _fields_ = [("type", ctypes.c_int), ("size", wintypes.UINT), ("adapter", Luid), ("id", wintypes.UINT)]

    class Set(ctypes.Structure):
        _fields_ = [("head", Head), ("rel", ctypes.c_int)]

    n, m = wintypes.UINT(), wintypes.UINT()
    u.GetDisplayConfigBufferSizes(2, ctypes.byref(n), ctypes.byref(m))
    paths = (ctypes.c_byte * (72 * n.value))()
    modes = (ctypes.c_byte * (64 * m.value))()
    say("query", u.QueryDisplayConfig(2, ctypes.byref(n), paths, ctypes.byref(m), modes, None), n.value)
    source = ctypes.cast(paths, ctypes.POINTER(Luid))[0]
    ident = ctypes.cast(paths, ctypes.POINTER(wintypes.UINT))[2]
    s = Set(Head(-4, ctypes.sizeof(Set), source, ident), step)
    say("scale", step, u.DisplayConfigSetDeviceInfo(ctypes.byref(s)))
    time.sleep(3)


def prompt_scaled(root):
    data = root / "scaled"
    (data / "files").mkdir(parents=True)
    fill(data)
    scale(2)
    try:
        app = Quiet(data)
        editor()
        app.offer("scaled.zip")
        h = app.wait_prompt()
        dpi = u.GetDpiForWindow(h)
        check(dpi > 96, f"the screen has a bigger scale: {dpi}")
        shot("66-scaled")
        looks(app, h, "scaled")
        keys("{ESC}", 1)
        app.page(f"http://127.0.0.1:{PORT}/scaled-page.bin", "A page")
        h = app.wait_prompt("Add download")
        app.press("More options", "Button", wait=1.5)
        shot("67-scaled-link")
        looks(app, h, "scaled link")
        app.p.kill()
    finally:
        scale(0)


def prompt_starts():
    """Other program starts with a link, in the app's own data folder."""
    editor()
    link = f"http://127.0.0.1:{PORT}/start.bin"
    first = subprocess.Popen([exe, link])
    for _ in range(200):
        if prompt_of(first.pid):
            break
        time.sleep(0.05)
    time.sleep(1.5)
    h = prompt_of(first.pid)
    shot("68-start-with-link")
    check(bool(h) and app_window(first.pid) is None, "a start with a link shows only the small window")
    check(u.GetForegroundWindow() == h, f"with the keyboard, front is {title(u.GetForegroundWindow())!r}")
    keys("{ESC}", 1.5)
    check(first.poll() is None and not prompt_of(first.pid) and app_window(first.pid) is None, "afterwards the app is in the tray")
    editor()
    again = subprocess.Popen([exe, link])
    say("second start", again.wait(20))
    time.sleep(2)
    h = prompt_of(first.pid)
    shot("69-second-start-with-link")
    check(bool(h) and app_window(first.pid) is None and u.GetForegroundWindow() == h, "a second start with a link shows only the small window too")
    first.kill()


def prompts(root):
    data = root / "prompts"
    (data / "files").mkdir(parents=True)
    fill(data)
    app = Quiet(data)
    for name, body in (("tray", prompt_tray), ("ends", prompt_ends), ("several", prompt_several), ("text", prompt_text), ("page", prompt_page), ("main window", prompt_main_window)):
        part("prompt " + name, lambda: body(app))
        if app.p.poll() is None:
            for _ in range(4):
                if prompt_of(app.p.pid):
                    app.h = prompt_of(app.p.pid)
                    app.front()
                    keys("{ESC}", 0.6)
    if app.p.poll() is None:
        app.p.kill()
    part("prompt moon", lambda: prompt_moon(root))
    part("prompt starts", prompt_starts)
    part("prompt scaled", lambda: prompt_scaled(root))
    if EDITOR:
        subprocess.run(["taskkill", "/f", "/im", "notepad.exe"], capture_output=True)


PORT = 0


def main():
    global PORT
    big_screen()
    u.SystemParametersInfoW(0x2001, 0, None, 0)
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), measure.Stream)
    server.daemon_threads = True
    server.handle_error = lambda *_: None
    threading.Thread(target=server.serve_forever, daemon=True).start()
    PORT = server.server_address[1]
    root = pathlib.Path(tempfile.mkdtemp(prefix="bdm-ui-"))
    say("app", exe)
    shot("00-desktop")
    if sys.argv[3:] == ["prompts"]:
        prompts(root)
        (out / "tmp.png").unlink(missing_ok=True)
        say("done")
        return
    part("console", lambda: console_part(root))
    data = root / "data"
    (data / "files").mkdir(parents=True)
    fill(data)
    app = App(data)
    check(bool(app.h), "the window opens with a list")
    part("empty", lambda: None)
    for name, body in (("list", list_part), ("text", text_part), ("dialogs", dialog_part), ("panel", panel_part), ("settings", settings_part),
                       ("active", lambda a: active_part(a, server.server_address[1])), ("window", window_part), ("tray", tray_part)):
        if app.p.poll() is not None:
            say("FAIL the app ended before", name, app.p.poll())
            app = App(data)
        app.front()
        part(name, lambda: body(app))
        if name != "tray":
            # A dialog that a stopped part left open would block the next part.
            keys("{ESC}", 0.3)
    if app.p.poll() is None:
        app.p.kill()
    part("moon", lambda: moon_part(root))
    part("second", second_start_part)
    part("version", version_part)
    (out / "tmp.png").unlink(missing_ok=True)
    say("done")


main()
