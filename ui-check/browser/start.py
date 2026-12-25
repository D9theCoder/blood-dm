"""Starts the installed app with its question for browser downloads turned off. For the temporary check only."""
import os, pathlib, sqlite3, subprocess, sys, time

data = pathlib.Path(os.environ["LOCALAPPDATA"]) / "blood-dm"
exe = pathlib.Path(os.environ["LOCALAPPDATA"]) / "Programs" / "blood-dm" / "blood-dm.exe"
base = data / "blood-dm.db"


def start():
    return subprocess.Popen([str(exe)], close_fds=True, creationflags=0x00000008 | 0x00000200 | 0x01000000, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


if sys.argv[1:] == ["list"]:
    subprocess.run(["taskkill", "/IM", "blood-dm.exe", "/F"])
    time.sleep(2)
    with sqlite3.connect(base) as db:
        for row in db.execute("SELECT id, name, dir, size, status, error, substr(source_url, 1, 90) FROM downloads"):
            print(row)
    sys.exit()

app = start()
for _ in range(60):
    time.sleep(0.5)
    if base.exists():
        break
time.sleep(5)
app.kill()
app.wait()
time.sleep(1)
db = sqlite3.connect(base)
db.execute("INSERT OR REPLACE INTO settings(key, value) VALUES('confirm_browser', 'off')")
db.commit()
print(db.execute("SELECT * FROM settings").fetchall())
db.close()
app = start()
time.sleep(6)
print("running", app.poll() is None, [p.name for p in data.iterdir()])
