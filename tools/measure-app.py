"""Measures the running desktop app: CPU cycles of each thread, and how long the browser waits for an answer.

    python tools/measure-app.py third_party/build/app/blood-dm.exe
    python tools/measure-app.py old.exe new.exe --items 500 --active

Every run gets a data folder of its own, so the user's downloads stay out of it. With more than one program the runs
take turns. Cycles are not time, so other work on the PC changes them little.
"""

import argparse
import ctypes
import http.server
import os
import pathlib
import shutil
import socket
import sqlite3
import statistics
import subprocess
import sys
import tempfile
import threading
import time
from ctypes import wintypes

ORIGIN = "chrome-extension://jfkpkoffdaclggofoacehilaefkdgjib"
STREAM_BYTES = 8 * 1024**3
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
user32 = ctypes.WinDLL("user32", use_last_error=True)
kernel32.OpenThread.restype = wintypes.HANDLE
kernel32.OpenThread.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
kernel32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
kernel32.QueryThreadCycleTime.argtypes = [wintypes.HANDLE, ctypes.POINTER(ctypes.c_uint64)]
kernel32.QueryProcessCycleTime.argtypes = [wintypes.HANDLE, ctypes.POINTER(ctypes.c_uint64)]
kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)


class ThreadEntry(ctypes.Structure):
    _fields_ = [
        ("size", wintypes.DWORD),
        ("usage", wintypes.DWORD),
        ("thread", wintypes.DWORD),
        ("owner", wintypes.DWORD),
        ("base", wintypes.LONG),
        ("delta", wintypes.LONG),
        ("flags", wintypes.DWORD),
    ]


def threads_of(pid):
    snapshot = wintypes.HANDLE(kernel32.CreateToolhelp32Snapshot(0x4, 0))
    entry = ThreadEntry(size=ctypes.sizeof(ThreadEntry))
    kernel32.Thread32First.argtypes = kernel32.Thread32Next.argtypes = [wintypes.HANDLE, ctypes.POINTER(ThreadEntry)]
    found = []
    more = kernel32.Thread32First(snapshot, ctypes.byref(entry))
    while more:
        if entry.owner == pid:
            found.append(entry.thread)
        more = kernel32.Thread32Next(snapshot, ctypes.byref(entry))
    kernel32.CloseHandle(snapshot)
    return found


def window_of(pid):
    found = []

    def look(hwnd, _):
        owner = wintypes.DWORD()
        thread = user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if owner.value == pid and user32.IsWindowVisible(hwnd):
            found.append((hwnd, thread))
        return True

    user32.EnumWindows(WNDENUMPROC(look), 0)
    return found[0] if found else (None, None)


def cycles(process):
    """Cycles of the whole process and of each thread so far."""
    total = ctypes.c_uint64()
    kernel32.QueryProcessCycleTime(int(process._handle), ctypes.byref(total))
    each = {}
    for thread in threads_of(process.pid):
        handle = kernel32.OpenThread(0x0040, False, thread)
        if handle:
            value = ctypes.c_uint64()
            kernel32.QueryThreadCycleTime(handle, ctypes.byref(value))
            kernel32.CloseHandle(handle)
            each[thread] = value.value
    return total.value, each


class Stream(http.server.BaseHTTPRequestHandler):
    """A huge file at a steady speed for each connection. Its bytes are never read, so they are all zero."""

    protocol_version = "HTTP/1.1"
    bps = 20_000

    def do_GET(self):
        start, end = 0, STREAM_BYTES - 1
        asked = self.headers.get("Range")
        if asked:
            first, _, last = asked.removeprefix("bytes=").partition("-")
            start, end = int(first), int(last) if last else end
        self.send_response(206 if asked else 200)
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("ETag", '"one"')
        if asked:
            self.send_header("Content-Range", f"bytes {start}-{end}/{STREAM_BYTES}")
        self.end_headers()
        block = bytes(min(64 * 1024, max(self.bps // 20, 1)))
        due = time.perf_counter()
        left = end - start + 1
        try:
            while left > 0:
                part = min(left, len(block))
                self.wfile.write(block[:part])
                left -= part
                due += part / self.bps
                time.sleep(max(due - time.perf_counter(), 0))
        except OSError:
            self.close_connection = True

    def log_message(self, *_):
        pass


def fill(exe, data, items):
    """Lets the app make its database, then adds finished downloads to it."""
    subprocess.run([exe, "--data", str(data), "--auto-close", "4"], check=False, timeout=30)
    db = sqlite3.connect(data / "blood-dm.db")
    for i in range(items):
        db.execute(
            "INSERT INTO downloads(source_url, final_url, page_url, dir, name, part_path, size, status, priority, error, created_ms, finished_ms)"
            " VALUES(?, '', ?, ?, ?, '', ?, 'complete', 0, '', ?, ?)",
            (
                f"https://downloads.example.com/releases/2026/archive-{i:04}.zip?token=0123456789abcdef",
                f"https://www.example.com/releases/page-{i:04}.html",
                str(data / "files"),
                f"archive-{i:04}-windows-x64.zip",
                700_000_000 + i,
                1_766_000_000_000 + i * 60_000,
                1_766_000_030_000 + i * 60_000,
            ),
        )
    # Else the files would go to the user's own folder.
    db.execute("INSERT OR REPLACE INTO settings(key, value) VALUES('dir', ?)", (str(data / "files"),))
    db.commit()
    db.close()


def call(data, method, path, body=""):
    """One request as the extension sends it. Returns the status and the answer."""
    port = int((data / "port").read_text())
    token = (data / "token").read_text()
    head = (
        f"{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: {ORIGIN}\r\nAuthorization: Bearer {token}\r\n"
        f"Content-Type: application/json\r\nContent-Length: {len(body)}\r\n\r\n{body}"
    )
    if method == "GET":
        head = head.replace("Content-Type: application/json\r\nContent-Length: 0\r\n", "")
    with socket.create_connection(("127.0.0.1", port)) as s:
        s.sendall(head.encode())
        got = b""
        while part := s.recv(4096):
            got += part
    return int(got.split(b" ")[1]), got.decode().partition("\r\n\r\n")[2]


def add(data, url, name):
    body = f'{{"url":"{url}","page_url":"https://page.example/","file_name":"{name}","headers":[]}}'
    started = time.perf_counter()
    status, text = call(data, "POST", "/v1/downloads", body)
    if status != 201:
        raise RuntimeError(f"the app refused the download after {time.perf_counter() - started:.2f} s: {status} {text}")
    return int(text.partition(":")[2].strip("}"))


def handoffs(data, count):
    """Milliseconds until the answer to a new download, and to the question how far one is."""
    adds, asks = [], []
    for i in range(count):
        # Not in step with the app's own clock.
        time.sleep(0.15 + 0.037 * (i % 7))
        started = time.perf_counter()
        made = add(data, f"http://127.0.0.1:9/{i}", f"handoff-{i}.bin")
        adds.append((time.perf_counter() - started) * 1000)
        call(data, "DELETE", f"/v1/downloads/{made}")
        time.sleep(0.15 + 0.041 * (i % 5))
        started = time.perf_counter()
        call(data, "GET", "/v1/downloads/1")
        asks.append((time.perf_counter() - started) * 1000)
    return adds, asks


def finish(data, url):
    """Seconds until a whole download is there, and the longest time that the worker needed for an answer. It cannot
    answer while Windows writes the file to the disk."""
    started = time.perf_counter()
    made = add(data, url, "whole.bin")
    longest = 0.0
    while time.perf_counter() - started < 120:
        asked = time.perf_counter()
        status, text = call(data, "GET", f"/v1/downloads/{made}")
        waited = time.perf_counter() - asked
        longest = max(longest, waited)
        # After 2 seconds the app gives up the question, not the download.
        if (status != 200 and waited < 1.9) or "refused" in text:
            raise RuntimeError(f"the download failed: {status} {text}")
        if "complete" in text:
            return time.perf_counter() - started, longest
        time.sleep(0.05)
    raise RuntimeError("the download did not end in 2 minutes")


def click(hwnd, x, y):
    at = (y << 16) | x
    for message, keys in ((0x0200, 0), (0x0201, 1), (0x0202, 0)):
        user32.PostMessageW(hwnd, message, keys, at)


def measure(exe, options):
    root = pathlib.Path(tempfile.mkdtemp(prefix="bdm-measure-"))
    process = None
    try:
        data = root / "data"
        (root / "data" / "files").mkdir(parents=True)
        fill(exe, data, options.items)
        (data / "port").unlink(missing_ok=True)
        process = subprocess.Popen([exe, "--data", str(data)])
        for _ in range(200):
            if (data / "port").exists() and window_of(process.pid)[0]:
                break
            time.sleep(0.05)
        hwnd, window = window_of(process.pid)
        time.sleep(1)
        if options.active:
            add(data, options.source or f"http://127.0.0.1:{options.port}/file", "stream.bin")
            time.sleep(2)
        if options.panel:
            scale = user32.GetDpiForWindow(hwnd) / 96
            click(hwnd, int(options.panel[0] * scale), int(options.panel[1] * scale))
        if options.minimized:
            user32.ShowWindow(hwnd, 6)
        time.sleep(options.settle)
        before, each_before = cycles(process)
        started = time.perf_counter()
        time.sleep(options.seconds)
        after, each_after = cycles(process)
        spent = time.perf_counter() - started
        each = {t: (each_after[t] - each_before.get(t, 0)) / spent / 1e6 for t in each_after}
        result = {
            "whole": (after - before) / spent / 1e6,
            "window": each.pop(window, 0.0),
            "others": sorted((v for v in each.values() if v >= 0.05), reverse=True),
        }
        if options.shot:
            shot(hwnd, options.shot)
        if options.handoffs:
            try:
                result["add"], result["ask"] = handoffs(data, options.handoffs)
            except RuntimeError as e:
                print(f"{exe}: {e}", file=sys.stderr)
        if options.whole:
            result["whole_s"], result["longest_s"] = finish(data, options.whole)
        user32.PostMessageW(hwnd, 0x0010, 0, 0)
        process.wait(15)
        return result
    finally:
        if process and process.poll() is None:
            process.kill()
            process.wait()
        shutil.rmtree(root, ignore_errors=True)


def shot(hwnd, path):
    script = (
        "Add-Type -AssemblyName System.Drawing;"
        "Add-Type 'using System;using System.Runtime.InteropServices;public class W{[DllImport(\"user32.dll\")]public static extern bool PrintWindow(IntPtr h,IntPtr d,uint f);"
        "[DllImport(\"user32.dll\")]public static extern bool GetWindowRect(IntPtr h,int[] r);}';"
        f"$r=New-Object int[] 4;[void][W]::GetWindowRect([IntPtr]{hwnd},$r);$b=New-Object Drawing.Bitmap ($r[2]-$r[0]),($r[3]-$r[1]);"
        f"$g=[Drawing.Graphics]::FromImage($b);$d=$g.GetHdc();[void][W]::PrintWindow([IntPtr]{hwnd},$d,2);$g.ReleaseHdc($d);$b.Save('{path}')"
    )
    subprocess.run(["powershell", "-NoProfile", "-Command", script], check=True)


def main():
    p = argparse.ArgumentParser(description=__doc__.partition("\n")[0])
    p.add_argument("exe", nargs="+", type=lambda path: str(pathlib.Path(path).resolve()))
    p.add_argument("--items", type=int, default=0, help="finished downloads in the list")
    p.add_argument("--active", action="store_true", help="one download runs, from a server in this script")
    p.add_argument("--speed", type=int, default=20_000, help="bytes per second of each connection to that server")
    p.add_argument("--source", metavar="URL", help="with --active: take the download from here instead, for example from loopback.main")
    p.add_argument("--panel", type=int, nargs=2, metavar=("X", "Y"), help="click here first, in points, to open the detail panel")
    p.add_argument("--minimized", action="store_true", help="count the cycles while the window is minimized")
    p.add_argument("--handoffs", type=int, default=0, help="downloads that the browser sends after the count of the cycles")
    p.add_argument("--seconds", type=float, default=8)
    p.add_argument("--settle", type=float, default=3, help="seconds before the count starts")
    p.add_argument("--whole", metavar="URL", help="also time this download from its start to its end, for example from loopback.main")
    p.add_argument("--runs", type=int, default=1)
    p.add_argument("--shot", help="save a picture of the window here")
    options = p.parse_args()
    # The app links to libcurl beside it or in the PATH.
    curl = pathlib.Path(__file__).resolve().parent.parent / "third_party" / "build" / "curl" / "dll"
    os.environ["PATH"] = f"{curl};{os.environ['PATH']}"
    Stream.bps = options.speed
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Stream)
    server.daemon_threads = True
    # The app cuts connections all the time.
    server.handle_error = lambda *_: None
    options.port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    found = {exe: [] for exe in options.exe}
    for _ in range(options.runs):
        for exe in options.exe:
            found[exe].append(measure(exe, options))
    for exe, results in found.items():
        whole = statistics.median(r["whole"] for r in results)
        window = statistics.median(r["window"] for r in results)
        print(f"{exe}\n  Mcycles/s: whole app {whole:.2f}, window {window:.2f}, others {' '.join(f'{v:.2f}' for v in results[-1]['others'])}")
        for name in ("add", "ask"):
            all_ms = [ms for r in results for ms in r.get(name, [])]
            if all_ms:
                print(f"  {name}: median {statistics.median(all_ms):.2f} ms, worst {max(all_ms):.2f} ms, {len(all_ms)} times")
        times = [r["whole_s"] for r in results if "whole_s" in r]
        if times:
            print(f"  whole download: median {statistics.median(times):.2f} s, all {' '.join(f'{t:.2f}' for t in times)}")
            waits = " ".join("%.2f" % r["longest_s"] for r in results)
            print(f"  longest wait for the worker: {waits} s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
