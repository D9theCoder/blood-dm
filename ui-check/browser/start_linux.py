"""Starts the installed app, with its question for browser downloads on or off. For the temporary check only."""
import os, pathlib, sqlite3, subprocess, sys, time
home = pathlib.Path.home()
exe = home / ".local/lib/blood-dm/blood-dm"
base = home / ".local/share/blood-dm/blood-dm.db"
if sys.argv[1] == "list":
    with sqlite3.connect(base) as db:
        for row in db.execute("SELECT id, name, dir, size, status, error, substr(source_url, 1, 90) FROM downloads"):
            print(row)
    sys.exit()
subprocess.run(["pkill", "-x", "blood-dm"]); time.sleep(2)
def start():
    log = open("app.log", "a")
    return subprocess.Popen([str(exe)], cwd="/", start_new_session=True, stdin=subprocess.DEVNULL, stdout=log, stderr=log)
app = start()
for _ in range(60):
    time.sleep(0.5)
    if base.exists():
        break
time.sleep(4)
app.terminate(); print("ended", app.wait(20))
db = sqlite3.connect(base)
db.execute("INSERT OR REPLACE INTO settings(key, value) VALUES('confirm_browser', ?)", (sys.argv[1],))
db.commit(); print(db.execute("SELECT * FROM settings").fetchall()); db.close()
app = start(); time.sleep(6)
print("running", app.poll() is None)
