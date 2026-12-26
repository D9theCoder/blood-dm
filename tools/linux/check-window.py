#!/usr/bin/env python3
"""Opens the real app on a screen that nobody sees and fails when it shows no window or a dark, empty one.

    python3 tools/linux/check-window.py PROGRAM [PICTURE.png]

It starts Xvfb and openbox, draws with lavapipe, Vulkan without a graphics card, and gives the app a home folder of its
own. Then it looks at the pixels, minimizes the window, brings it back with a second start of the program, opens the
prompt for a link and ends the app with SIGTERM. Needs the packages of tools/linux/setup.sh.
"""

import os
import signal
import subprocess
import sys
import tempfile
import time

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
RED = (200, 28, 58)  # "Add Download"


def wait_for(what, check, seconds=30):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        found = check()
        if found:
            return found
        time.sleep(0.1)
    sys.exit(f"FAILED: {what} after {seconds} seconds")


def main():
    program = os.path.abspath(sys.argv[1])
    picture = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else None
    started = []
    with tempfile.TemporaryDirectory(prefix="bdm-window-") as home:
        read, write = os.pipe()
        started.append(subprocess.Popen(["Xvfb", "-displayfd", str(write), "-screen", "0", "1400x900x24", "-nolisten", "tcp"], pass_fds=[write], stderr=subprocess.DEVNULL))
        os.close(write)
        display = ":" + os.read(read, 16).decode().strip()
        env = {k: v for k, v in os.environ.items() if k not in ("WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS") and not k.startswith("XDG_")}
        env.update(HOME=home, DISPLAY=display, XDG_RUNTIME_DIR=home, VK_ICD_FILENAMES="/usr/share/vulkan/icd.d/lvp_icd.json")

        def run(*args):
            return subprocess.run(args, env=env, capture_output=True, text=True).stdout.strip()

        try:
            started.append(subprocess.Popen(["openbox"], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
            wait_for("no window manager", lambda: "window id" in run("xprop", "-root", "_NET_SUPPORTING_WM_CHECK"))
            # An installed app has its fonts beside it, and one from the source tree finds them from there.
            folder = home if os.path.isdir(os.path.join(os.path.dirname(program), "fonts")) else REPO
            app = subprocess.Popen([program], env=env, cwd=folder)
            started.append(app)

            def window():
                if app.poll() is not None:
                    sys.exit(f"FAILED: the app ended with {app.returncode}")
                return run("xdotool", "search", "--onlyvisible", "--name", "^blood-dm$")

            ours = wait_for("no window", window)

            def red_pixels():
                """Only a window that drew has the button with this red."""
                data = subprocess.run(["import", "-window", ours, "-depth", "8", "rgb:-"], env=env, capture_output=True).stdout
                pixels = zip(data[0::3], data[1::3], data[2::3])
                return sum(all(abs(a - b) < 12 for a, b in zip(p, RED)) for p in pixels) > 2000

            wait_for("the window stays empty", red_pixels)
            if picture:
                run("import", "-window", ours, picture)
            if "(CARDINAL)" not in run("xprop", "-id", ours, "_NET_WM_ICON"):
                sys.exit("FAILED: the window has no icon")

            run("xdotool", "windowminimize", ours)
            wait_for("the window does not minimize", lambda: not window())
            second = subprocess.run([program], env=env, timeout=30)
            if second.returncode != 0:
                sys.exit(f"FAILED: the second start ended with {second.returncode}")
            wait_for("a second start does not bring the window back", window)
            wait_for("the window comes back empty", red_pixels)

            # A link asks in a small window of its own, which stays above the others.
            subprocess.run([program, "http://127.0.0.1:9/file.zip"], env=env, timeout=30, check=True)
            prompt = wait_for("a link opens no prompt", lambda: run("xdotool", "search", "--onlyvisible", "--name", "^Add download$"))
            wait_for("the prompt does not stay on top", lambda: "_NET_WM_STATE_ABOVE" in run("xprop", "-id", prompt, "_NET_WM_STATE"))
            wait_for("the prompt has no keyboard", lambda: run("xdotool", "getactivewindow") == prompt)
            run("xdotool", "key", "Escape")
            wait_for("Esc does not close the prompt", lambda: not run("xdotool", "search", "--onlyvisible", "--name", "^Add download$"))
            wait_for("the window does not get the front back", lambda: run("xdotool", "getactivewindow") == ours)

            app.send_signal(signal.SIGTERM)
            if app.wait(timeout=20) != 0:
                sys.exit(f"FAILED: SIGTERM ended the app with {app.returncode}")
        finally:
            for one in reversed(started):
                if one.poll() is None:
                    one.terminate()
                    one.wait()
    print("OK: the app opens, draws, minimizes, comes back, asks about a link on top and ends")


if __name__ == "__main__":
    main()
