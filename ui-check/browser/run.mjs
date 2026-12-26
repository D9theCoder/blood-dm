// node run.mjs <chromium|firefox> <program> <extension folder> <out folder> [stand-in|real] [case,case]
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { CASES, bodyOf, site, standIn } from "./server.mjs";

const [kind, program, extension, out, mode = "stand-in", only = ""] = process.argv.slice(2);
const isWindows = process.platform === "win32";
const here = import.meta.dirname;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cases = CASES.filter(({ id }) => !only || only.split(",").includes(id));
fs.mkdirSync(out, { recursive: true });
const root = fs.mkdtempSync(path.join(os.tmpdir(), "lab-"));
const [theirs, profile, copy] = ["app", "profile", "extension"].map((name) => path.join(root, name));
const mine = process.env.LAB_BROWSER_FOLDER ?? path.join(root, "browser");
const isSame = mine === process.env.LAB_APP_FOLDER;
for (const folder of [mine, theirs, profile]) fs.mkdirSync(folder, { recursive: true });
const lines = [];
const log = (from, value) => {
  const line = `${(performance.now() / 1000).toFixed(2)} ${from} ${JSON.stringify(value)}`;
  lines.push(line);
  fs.appendFileSync(path.join(out, "log.txt"), `${line}\n`);
};
process.on("unhandledRejection", (error) => { log("error", String(error?.stack)); console.log(error); process.exit(1); });
setTimeout(() => { log("late", results.length); process.exit(1); }, 500_000).unref();

const pages = site(log);
pages.listen(0);
await new Promise((resolve) => pages.once("listening", resolve));
const app = standIn(theirs, log);
app.listen(0, "127.0.0.1");
await new Promise((resolve) => app.once("listening", resolve));
const port = pages.address().port;
const appPort = app.address().port;

fs.cpSync(extension, copy, { recursive: true });
if (kind === "firefox" && fs.existsSync(path.join(copy, "manifest.firefox.json"))) fs.copyFileSync(path.join(copy, "manifest.firefox.json"), path.join(copy, "manifest.json"));
fs.rmSync(path.join(copy, "test"), { recursive: true, force: true });
fs.writeFileSync(path.join(copy, "lablog.js"), fs.readFileSync(path.join(here, "lablog.js"), "utf8").replace("LABPORT", appPort));
fs.appendFileSync(path.join(copy, "background.js"), '\nimport "./lablog.js";\n');

if (mode === "stand-in") {
  fs.writeFileSync(path.join(here, "place.json"), JSON.stringify({ port: appPort, token: "secret" }));
  const start = path.join(root, isWindows ? "host.bat" : "host.sh");
  fs.writeFileSync(start, isWindows ? `@"${process.execPath}" "${path.join(here, "host.mjs")}"\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${path.join(here, "host.mjs")}"\n`, { mode: 0o755 });
  const manifest = { name: "com.blood_dm.host", description: "lab", path: start, type: "stdio" };
  const chromium = { ...manifest, allowed_origins: ["chrome-extension://jfkpkoffdaclggofoacehilaefkdgjib/"] };
  const firefox = { ...manifest, allowed_extensions: ["blood-dm@blood-dm.local"] };
  if (isWindows) {
    const file = path.join(root, "host.json");
    fs.writeFileSync(file, JSON.stringify(kind === "firefox" ? firefox : chromium));
    const roots = kind === "firefox" ? ["Mozilla"] : ["Google\\Chrome", "Chromium", "Microsoft\\Edge"];
    for (const one of roots) execFileSync("reg", ["add", `HKCU\\Software\\${one}\\NativeMessagingHosts\\com.blood_dm.host`, "/ve", "/d", file, "/f"]);
  } else {
    const home = os.homedir();
    const folders = kind === "firefox" ? [`${home}/.mozilla/native-messaging-hosts`] : [`${profile}/NativeMessagingHosts`, `${home}/.config/chromium/NativeMessagingHosts`, `${home}/.config/google-chrome/NativeMessagingHosts`];
    for (const folder of folders) {
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, "com.blood_dm.host.json"), JSON.stringify(kind === "firefox" ? firefox : chromium));
    }
  }
}

async function chromium() {
  fs.mkdirSync(path.join(profile, "Default"), { recursive: true });
  // Chrome looks for hosts in the folder of the profiles, and this one is not the usual one.
  if (mode === "real" && !isWindows) fs.cpSync(path.join(os.homedir(), ".config/google-chrome/NativeMessagingHosts"), path.join(profile, "NativeMessagingHosts"), { recursive: true });
  const preferences = { download: { default_directory: mine, prompt_for_download: false, directory_upgrade: true }, profile: { default_content_setting_values: { automatic_downloads: 1, popups: 1 } }, safebrowsing: { enabled: false } };
  fs.writeFileSync(path.join(profile, "Default", "Preferences"), JSON.stringify(preferences));
  const child = spawn(program, [`--user-data-dir=${profile}`, "--remote-debugging-pipe", "--enable-unsafe-extension-debugging", "--no-first-run", "--no-default-browser-check", "--no-sandbox", "--lang=en", "--window-size=1200,900", "about:blank"], { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
  child.stderr.on("data", (text) => fs.appendFileSync(path.join(out, "browser.txt"), text));
  let rest = Buffer.alloc(0);
  let number = 0;
  const waiting = new Map();
  child.stdio[4].on("data", (part) => {
    rest = Buffer.concat([rest, part]);
    for (let end; (end = rest.indexOf(0)) >= 0; rest = rest.subarray(end + 1)) {
      const message = JSON.parse(rest.subarray(0, end));
      const one = waiting.get(message.id);
      waiting.delete(message.id);
      if (one) message.error ? one[1](new Error(JSON.stringify(message.error))) : one[0](message.result);
    }
  });
  const call = (method, params = {}, sessionId) => new Promise((...both) => {
    waiting.set(++number, both);
    setTimeout(() => both[1](new Error(`no answer to ${method}`)), 15_000).unref();
    child.stdio[3].write(JSON.stringify({ id: number, method, params, sessionId }) + "\0");
  });
  log("version", await call("Browser.getVersion"));
  log("loaded", await call("Extensions.loadUnpacked", { path: copy }));
  await wait(1500);
  const { targetId } = await call("Target.createTarget", { url: `http://localhost:${port}/` });
  const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
  const run = async (expression) => (await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId)).result.value;
  return {
    run,
    async click(id, isInside) {
      await call("Target.activateTarget", { targetId });
      const [x, y] = await run(`(()=>{const e=document.getElementById(${JSON.stringify(id)});e.scrollIntoView({block:"center"});const r=e.getBoundingClientRect();return [r.x+${isInside ? 60 : "r.width/2"},r.y+${isInside ? 18 : "r.height/2"}]})()`);
      const mouse = { x, y, button: "left", clickCount: 1 };
      await call("Input.dispatchMouseEvent", { ...mouse, type: "mousePressed" }, sessionId);
      await call("Input.dispatchMouseEvent", { ...mouse, type: "mouseReleased" }, sessionId);
    },
    async tabs() {
      const { targetInfos } = await call("Target.getTargets");
      return targetInfos.filter(({ type, targetId: id }) => type === "page" && id !== targetId);
    },
    closeTab: ({ targetId: id }) => call("Target.closeTarget", { targetId: id }),
    async go() { await call("Page.navigate", { url: `http://localhost:${port}/` }, sessionId); },
    stop: async () => { await call("Browser.close").catch(() => {}); await wait(500); child.kill(); },
  };
}

async function firefox() {
  const driver = spawn(process.env.GECKO ?? "geckodriver", ["--port", process.env.GECKO_PORT ?? "4567"], { stdio: ["ignore", "pipe", "pipe"], shell: isWindows });
  for (const stream of [driver.stdout, driver.stderr]) stream.on("data", (text) => fs.appendFileSync(path.join(out, "browser.txt"), text));
  await wait(2000);
  const call = async (method, where, body) => {
    const answer = await fetch(`http://127.0.0.1:${process.env.GECKO_PORT ?? "4567"}${where}`, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
    const { value } = await answer.json();
    if (!answer.ok) throw new Error(`${where} ${JSON.stringify(value).slice(0, 400)}`);
    return value;
  };
  const prefs = { "browser.download.folderList": 2, "browser.download.dir": mine, "browser.download.useDownloadDir": true, "browser.download.always_ask_before_handling_new_types": false, "browser.download.alwaysOpenPanel": false, "dom.disable_open_during_load": false, "browser.safebrowsing.downloads.enabled": false, "extensions.webextensions.restrictedDomains": "" };
  const { sessionId, capabilities } = await call("POST", "/session", { capabilities: { alwaysMatch: { browserName: "firefox", "moz:firefoxOptions": { ...(program !== "default" && { binary: program }), prefs } } } });
  log("version", capabilities.browserVersion);
  const at = `/session/${sessionId}`;
  await call("POST", `${at}/moz/addon/install`, { path: copy, temporary: true });
  await wait(1500);
  await call("POST", `${at}/url`, { url: `http://localhost:${port}/` });
  const main = await call("GET", `${at}/window`);
  const run = (code) => call("POST", `${at}/execute/sync`, { script: `return ${code}`, args: [] });
  return {
    run,
    async click(id, isInside) {
      const element = await call("POST", `${at}/element`, { using: "css selector", value: `[id="${id}"]` });
      if (!isInside) return void (await call("POST", `${at}/element/${Object.values(element)[0]}/click`, {}));
      await call("POST", `${at}/frame`, { id: element });
      await run("document.querySelector('button').click()");
      await call("POST", `${at}/frame`, { id: null });
    },
    async tabs() { return (await call("GET", `${at}/window/handles`)).filter((one) => one !== main); },
    async closeTab(one) {
      await call("POST", `${at}/window`, { handle: one });
      await call("DELETE", `${at}/window`);
      await call("POST", `${at}/window`, { handle: main });
    },
    async go() { await call("POST", `${at}/url`, { url: `http://localhost:${port}/` }); },
    stop: async () => { await call("DELETE", at).catch(() => {}); driver.kill(); },
  };
}

const hash = (data) => crypto.createHash("sha1").update(data).digest("hex");
const filesIn = (folder) => fs.readdirSync(folder).filter((name) => !/\.(part|crdownload|tmp|bloodpart)$|^\.com/.test(name));
const appFolder = process.env.LAB_APP_FOLDER ?? theirs;
const browser = await (kind === "firefox" ? firefox() : chromium());
const results = [];
try {
  await wait(2500);
  await browser.go();
  await wait(1500);
  for (const one of cases) {
    log("case", one.id);
    const isInside = one.frame !== undefined || one.id === "sandbox-blob";
    const target = one.id === "frame-blob" ? "frame-host" : one.id === "sandbox-blob" ? "sandbox-host" : one.id;
    const before = new Set(filesIn(mine));
    const had = new Set(filesIn(appFolder));
    let got = "nothing";
    try {
      await browser.click(target, isInside);
      const end = performance.now() + (one.big ? 20_000 : one.want === "page" ? 3000 : 12_000);
      let fresh = [];
      while (performance.now() < end) {
        await wait(150);
        const inBrowser = filesIn(mine).filter((name) => !before.has(name)).map((name) => ["browser", path.join(mine, name)]);
        const inApp = filesIn(appFolder).filter((name) => !had.has(name)).map((name) => ["app", path.join(appFolder, name)]);
        fresh = [...inBrowser, ...inApp];
        if (!isSame && one.want === "app" && !(kind === "chromium" && one.chromium) && !(inApp.length > 0 && inBrowser.length === 0)) { fresh = fresh.length > 0 && performance.now() >= end - 200 ? fresh : []; if (fresh.length === 0) continue; }
        if (fresh.length > 0) await wait(isSame ? 2500 : 700);
        if (fresh.length > 0) {
          fresh = (isSame ? [mine] : [mine, appFolder]).flatMap((folder, i) => filesIn(folder).filter((name) => !(i ? had : before).has(name)).map((name) => [i || isSame ? "app" : "browser", path.join(folder, name)]));
          break;
        }
      }
      got = fresh.map(([who, file]) => {
        const data = fs.readFileSync(file);
        const right = one.grows || hash(data) === hash(bodyOf(one)) ? "" : `, WRONG BYTES (${data.length} for ${bodyOf(one).length})`;
        const named = path.basename(file) === one.name || one.name === "any" ? "" : `, NAMED ${path.basename(file)}`;
        return who + named + right;
      }).join(" and ") || (one.want === "page" || (kind === "chromium" && one.chromium === "page") ? "page" : "nothing");
      for (const [, file] of fresh) fs.rmSync(file, { force: true });
      for (const tab of await browser.tabs()) await browser.closeTab(tab);
      if ((await browser.run("document.title")) !== "Lab") { got += ", SHOWN IN THE TAB"; await browser.go(); await wait(800); }
    } catch (error) {
      got = `ERROR ${error.message.slice(0, 200)}`;
      await browser.go().catch(() => {});
      await wait(800);
    }
    const want = kind === "chromium" && one.chromium ? one.chromium : one.want;
    const good = got.startsWith(want) || (want === "any" && /^(app|browser)$/.test(got)) ? !/[A-Z]{3}/.test(got) || (want === "page" && got.startsWith("page")) : false;
    results.push(`${good ? "ok  " : "FAIL"} ${one.id.padEnd(18)} ${got}`);
    log("result", results.at(-1));
    console.log(results.at(-1));
  }
} finally {
  fs.writeFileSync(path.join(out, "results.txt"), results.join("\n") + "\n");
  await wait(1500); await browser.stop();
}
console.log(`${results.filter((line) => line.startsWith("ok")).length} of ${results.length}`);
process.exit(0);
