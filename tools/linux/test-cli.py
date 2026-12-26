#!/usr/bin/env python3
"""End-to-end check of the command line program on Linux, against a small server on this computer.

    python3 tools/linux/test-cli.py target/blood-dm-cli

It builds nothing: give it the program. It needs about 2 GB in the temporary folder and, for the full disk, root or a sudo
that asks for no password. `--https ""` leaves the internet out.
"""

import argparse
import contextlib
import hashlib
import http.server
import os
import re
import shutil
import signal
import sqlite3
import ssl
import subprocess
import tempfile
import threading
import time

MIB = 1 << 20
# A text that never changes, because its tag does not move.
HTTPS_URL = "https://raw.githubusercontent.com/curl/curl/curl-8_5_0/COPYING"
HTTPS_SHA256 = "b1d7feb949ea5023552029fbe0bf5db4f23c2f85e9b8e51e18536f0ecbf9c524"


class Server(http.server.ThreadingHTTPServer):
    """Serves one file under every name. A path that starts with /open/ has no length and no ranges."""

    daemon_threads = True

    def __init__(self, data: bytes, context: ssl.SSLContext | None = None):
        self.data = data
        self.sent = 0
        # Bytes per second for all connections together, or 0 for no limit.
        self.limit = 0
        self.lock = threading.Lock()
        self.due = 0.0
        super().__init__(("127.0.0.1", 0), Handler)
        if context:
            self.socket = context.wrap_socket(self.socket, server_side=True)
        threading.Thread(target=self.serve_forever, daemon=True).start()

    def url(self, path: str, scheme: str = "http") -> str:
        return f"{scheme}://127.0.0.1:{self.server_address[1]}{path}"

    def pace(self, count: int) -> None:
        with self.lock:
            self.sent += count
            now = time.monotonic()
            self.due = max(self.due, now)
            if self.limit:
                self.due += count / self.limit
            wait = self.due - now
        if wait > 0:
            time.sleep(wait)

    def handle_error(self, request, client_address) -> None:
        """A client that goes away is a part of this check."""


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server: Server

    def log_message(self, *args) -> None:
        pass

    def do_GET(self) -> None:
        data = self.server.data
        if self.path.startswith("/open/"):
            self.send_response(200)
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True
            self.send_part(0, len(data))
            return
        start, end = 0, len(data)
        asked = re.fullmatch(r"bytes=(\d+)-(\d*)", self.headers.get("Range", ""))
        if asked:
            start = int(asked[1])
            end = min(int(asked[2]) + 1, end) if asked[2] else end
            self.send_response(206)
            self.send_header("Content-Range", f"bytes {start}-{end - 1}/{len(data)}")
        else:
            self.send_response(200)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("ETag", '"v1"')
        self.send_header("Content-Length", str(end - start))
        self.end_headers()
        self.send_part(start, end)

    def send_part(self, start: int, end: int) -> None:
        view = memoryview(self.server.data)
        for at in range(start, end, 65536):
            part = view[at:min(at + 65536, end)]
            self.server.pace(len(part))
            self.wfile.write(part)


def sha256(path: str) -> str:
    with open(path, "rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def saved_bytes(db: str) -> int:
    """What the program would go on from after a crash."""
    if not os.path.exists(db):
        return 0
    with contextlib.closing(sqlite3.connect(f"file:{db}?mode=ro", uri=True)) as store:
        try:
            return sum(row[0] for row in store.execute('SELECT "end" - start FROM ranges'))
        except sqlite3.OperationalError:
            return 0


class Check:
    def __init__(self, cli: str, work: str):
        self.cli = cli
        self.work = work
        self.env = {**os.environ, "NO_PROXY": "127.0.0.1", "no_proxy": "127.0.0.1"}

    def folder(self, name: str) -> str:
        path = os.path.join(self.work, name)
        os.mkdir(path)
        return path

    def start(self, *args: str) -> subprocess.Popen:
        return subprocess.Popen([self.cli, *args], env=self.env, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)

    def run(self, *args: str, timeout: float = 180) -> tuple[int, str, str]:
        process = self.start(*args)
        out, err = process.communicate(timeout=timeout)
        return process.returncode, out.strip(), err.replace("\r", "\n").strip().split("\n")[-1]


def expect(what: str, ok: bool, detail: object = "") -> None:
    if not ok:
        raise SystemExit(f"FAILED: {what} {detail}")
    print(f"  ok: {what}")


def parts_in(folder: str) -> list[str]:
    return [name for name in os.listdir(folder) if name.endswith(".bloodpart")]


def check_whole(c: Check, server: Server, want: str) -> None:
    print("A whole file, then the same one again")
    folder = c.folder("whole")
    started = time.monotonic()
    code, out, err = c.run(server.url("/big.tar.gz"), "--dir", folder)
    spent = time.monotonic() - started
    expect(f"{len(server.data) // MIB} MiB arrive in {spent:.1f} s", code == 0, err)
    expect("the program prints the path", out == os.path.join(folder, "big.tar.gz"), out)
    expect("SHA-256 matches", sha256(out) == want)
    expect("no part file is left", not parts_in(folder))
    before = os.stat(out)
    code, again, err = c.run(server.url("/big.tar.gz"), "--dir", folder)
    expect("the second file gets a number", code == 0 and again == os.path.join(folder, "big (1).tar.gz"), again or err)
    expect("its SHA-256 matches", sha256(again) == want)
    expect("the first file is untouched", os.stat(out).st_mtime_ns == before.st_mtime_ns and sha256(out) == want)
    long_name = "字" * 200 + ".zip"
    code, out, err = c.run(server.url("/x"), "--dir", folder, "--name", long_name)
    name = os.path.basename(out)
    expect("a long Chinese name is cut to fit", code == 0 and name.endswith("字.zip") and len(name.encode()) <= 255, err)


def check_stopped(c: Check, server: Server, want: str, how: signal.Signals) -> None:
    print(f"A download that {how.name} ends goes on later")
    folder = c.folder(how.name)
    db = os.path.join(folder, "blood-dm.db")
    size = len(server.data)
    # The first save comes after 5 seconds, so the file has to take longer than that.
    server.limit = size // 15
    process = c.start(server.url("/big.bin"), "--dir", folder)
    until = time.monotonic() + 60
    while saved_bytes(db) < size // 4 and time.monotonic() < until and process.poll() is None:
        time.sleep(0.1)
    process.send_signal(how)
    process.communicate(timeout=20)
    saved = saved_bytes(db)
    expect(f"it ended by the signal with {saved // MIB} MiB saved", process.returncode == -how and saved >= size // 4, process.returncode)
    expect("the unfinished file does not have the final name", len(parts_in(folder)) == 1 and not os.path.exists(os.path.join(folder, "big.bin")))
    # Connections of the old run may still have a part under way.
    time.sleep(1)
    server.sent = 0
    # At full speed the server would count much that a closed connection throws away.
    server.limit = size // 5
    code, out, err = c.run(server.url("/big.bin"), "--dir", folder)
    server.limit = 0
    expect("the next run completes it", code == 0, err)
    expect(f"only the rest came: {server.sent // MIB} of {size // MIB} MiB", server.sent <= (size - saved) * 1.1 + 4 * MIB)
    expect("SHA-256 matches", sha256(out) == want)
    expect("no part file is left", not parts_in(folder))


@contextlib.contextmanager
def small_disk(c: Check, size: int):
    """A file system of `size` bytes in memory, or None without the right to mount one."""
    root = [] if os.geteuid() == 0 else ["sudo", "-n"]
    folder = c.folder(f"disk{size}")
    made = subprocess.run([*root, "mount", "-t", "tmpfs", "-o", f"size={size},mode=1777", "tmpfs", folder], capture_output=True)
    if made.returncode != 0:
        yield None
        return
    try:
        yield folder
    finally:
        subprocess.run([*root, "umount", folder], check=True)


def check_full(c: Check, server: Server, want: str) -> None:
    print("A full disk")
    with small_disk(c, 16 * MIB) as folder:
        if folder is None:
            print("  SKIPPED: this user cannot mount a file system")
            return
        db = os.path.join(c.work, "full.db")
        code, _, err = c.run(server.url("/big.bin"), "--dir", folder, "--db", db)
        expect("a file that cannot fit is refused at the start", code == 1 and err == "the disk is full", err)
        # Without a length only the write itself can tell.
        code, _, err = c.run(server.url("/open/big.bin"), "--dir", folder, "--db", db)
        expect("a write that fails says so too", code == 1 and err == "the disk is full", err)
        for name in os.listdir(folder):
            os.remove(os.path.join(folder, name))
    folder = c.folder("roomy")
    code, out, err = c.run(server.url("/open/big.bin"), "--dir", folder)
    expect("a file without a length arrives where there is room", code == 0 and sha256(out) == want, err)


def check_https(c: Check, server: Server, url: str) -> None:
    print("HTTPS")
    key, cert = os.path.join(c.work, "key.pem"), os.path.join(c.work, "cert.pem")
    subprocess.run(
        ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=127.0.0.1",
         "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert],
        check=True, capture_output=True,
    )
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(cert, key)
    stranger = Server(server.data[:MIB], context)
    folder = c.folder("https")
    code, _, err = c.run(stranger.url("/x.bin", "https"), "--dir", folder)
    expect("a certificate that nobody vouches for is refused", code == 1 and "certificate" in err, err)
    expect("and nothing was sent", stranger.sent == 0)
    stranger.shutdown()
    if url:
        code, out, err = c.run(url, "--dir", folder)
        expect(f"{url} arrives", code == 0, err)
        if url == HTTPS_URL:
            expect("its SHA-256 matches", sha256(out) == HTTPS_SHA256, sha256(out))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("cli", help="the program to check")
    parser.add_argument("--mib", type=int, default=300, help="size of the file (default 300)")
    parser.add_argument("--https", default=HTTPS_URL, help="an address on the internet, or nothing")
    options = parser.parse_args()
    work = tempfile.mkdtemp(prefix="blood-dm-cli-")
    try:
        # Random bytes, so that no two parts of the file look the same.
        data = os.urandom(options.mib * MIB + 12345)
        want = hashlib.sha256(data).hexdigest()
        server = Server(data)
        check = Check(os.path.abspath(options.cli), work)
        code, out, _ = check.run("--version")
        expect(f"--version answers: {out}", code == 0 and re.fullmatch(r"blood-dm \d+\.\d+\.\d+", out) is not None)
        check_whole(check, server, want)
        check_stopped(check, server, want, signal.SIGKILL)
        check_stopped(check, server, want, signal.SIGINT)
        check_full(check, server, want)
        check_https(check, server, options.https)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    print("All checks passed.")


if __name__ == "__main__":
    main()
