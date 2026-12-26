import assert from "node:assert/strict";
import { test } from "node:test";
import { connected, determine, fakeApp, fakeBrowser, load, settle, until, wake } from "./fake.mjs";

const FILE = "https://a.test/get/film.zip?key=1";
const CDN = "https://cdn.test/x?sig=1";
const SENT = { Cookie: "a=1", Referer: "https://a.test/page", "User-Agent": "UA", Range: "bytes=0-" };
const TAKEN = (id = 1) => [`pause ${id}`, `cancel ${id}`, `erase ${id}`, `suggest ${id}`];
const BACK = (id = 1) => [`pause ${id}`, `resume ${id}`, `suggest ${id}`];

async function setup(t, options) {
  const browser = fakeBrowser();
  const app = await fakeApp(t, options);
  await connected(browser, app);
  browser.openTabs.set(1, { url: "https://a.test/page", title: "Page" });
  return { browser, app, worker: wake(browser) };
}

async function download(all, id = 1, { url = FILE, method, ...more } = {}) {
  if (method !== null) await load(all.worker.sniffer, url, { sent: SENT, type: "main_frame", method, headers: { "Content-Type": "application/zip" } });
  const item = { id, url, finalUrl: url, state: "in_progress", filename: "", referrer: "https://a.test/from", ...more };
  const held = await determine(all, item);
  await settle();
  return held;
}

test("a download that the app takes leaves the browser before it can show Save As", async (t) => {
  const all = await setup(t);
  await download(all, 1, { filename: "C:\\Users\\me\\Downloads\\film (1).zip", mime: "application/zip", totalBytes: 1234 });
  assert.deepEqual(all.browser.log, TAKEN());
  assert.deepEqual(all.app.offered.get(1), {
    url: FILE,
    page_url: "https://a.test/page",
    file_name: "film (1).zip",
    headers: [
      { name: "Cookie", value: "a=1" },
      { name: "Referer", value: "https://a.test/page" },
      { name: "User-Agent", value: "UA" },
    ],
    final_url: "",
    final_headers: [],
    mime: "application/zip",
    size_bytes: 1234,
  });
  assert.deepEqual(all.app.dropped, []);
  assert.deepEqual(all.browser.alarmsSet.get("refresh"), { periodInMinutes: 0.5 });
  const { pending } = await all.browser.storage.session.get(null);
  assert.deepEqual(Object.keys(await all.browser.storage.local.get(null)), ["lastHandover"]);
  assert.deepEqual(pending, {});
});

test("the address after the redirects goes along with its own cookies", async (t) => {
  for (const isKnown of [true, false]) {
    const all = await setup(t);
    all.browser.jar = [{ name: "a", value: "wrong", path: "/" }, { name: "c", value: "jar", path: "/", domain: "cdn.test" }];
    if (isKnown) await load(all.worker.sniffer, CDN, { sent: { Cookie: "c=live" }, type: "main_frame" });
    await download(all, 1, { finalUrl: CDN, totalBytes: -1 });
    const { url, headers, final_url, final_headers, size_bytes } = all.app.offered.get(1);
    assert.deepEqual([url, final_url, size_bytes], [FILE, CDN, null]);
    assert.equal(headers.find(({ name }) => name === "Cookie").value, "a=1");
    assert.equal(final_headers.find(({ name }) => name === "Cookie").value, isKnown ? "c=live" : "c=jar");
  }
});

test("nothing uses the network before the offer, and the settings follow after the decision", async (t) => {
  const all = await setup(t);
  all.app.settings = { changed: 0, take_over: true, floating_button: true, smaller_than: 0, not_from: "", hidden_on: "" };
  const asked = [];
  const { fetch } = all.browser;
  all.browser.fetch = (url, more) => (asked.push(`${more.method} ${new URL(url).pathname}`), fetch(url, more));
  await download(all);
  assert.deepEqual(asked, ["POST /v1/handoffs", "GET /v1/handoffs/1", "PUT /v1/settings"]);
  assert.deepEqual(all.browser.nativeCalls, []);
});

test("no name is given while the app still looks, and the questions come fast", async (t) => {
  const all = await setup(t);
  const times = [];
  await load(all.worker.sniffer, FILE, { sent: SENT, type: "main_frame" });
  await settle();
  const start = all.browser.time;
  all.app.states = () => {
    assert.deepEqual(all.browser.log, ["pause 1"]);
    times.push(all.browser.time - start);
    return times.length < 5 ? "waiting" : "taken";
  };
  await download(all, 1, { method: null });
  assert.deepEqual(times, [50, 150, 350, 550, 750]);
  assert.deepEqual(all.browser.log, TAKEN());
});

test("without a page in the tab the referrer is the page, and the name can be unknown", async (t) => {
  const all = await setup(t);
  all.browser.openTabs.set(1, { url: "about:blank" });
  await download(all);
  assert.equal(all.app.offered.get(1).page_url, "https://a.test/from");
  assert.equal(all.app.offered.get(1).file_name, null);
});

test("a refused download goes on in the browser with its own answer", async (t) => {
  let asked = 0;
  const all = await setup(t, { states: () => (++asked < 3 ? "waiting" : "refused") });
  await download(all);
  assert.deepEqual(all.browser.log, BACK());
  await until(() => all.app.dropped.length > 0);
  assert.deepEqual(all.app.dropped, [1]);
  assert.equal(all.browser.items.get(1).paused, false);
  assert.equal(all.browser.alarmsSet.size, 0);
});

test("503, 400 and an app that does not know the way yet give the download back", async (t) => {
  for (const status of [503, 400, 404]) {
    const all = await setup(t, { status });
    await download(all);
    assert.deepEqual(all.browser.log, BACK());
    assert.deepEqual(all.app.dropped, []);
  }
});

test("an app that never decides gives the download back after 12 seconds at most", async (t) => {
  const all = await setup(t, { states: () => "waiting" });
  const start = all.browser.time;
  await download(all);
  assert.deepEqual(all.browser.log, BACK());
  await until(() => all.app.dropped.length > 0);
  assert.deepEqual(all.app.dropped, [1]);
  assert.ok(all.browser.time - start <= 12_000);
  assert.equal(all.browser.limits.size, 0);
});

test("a number that comes too late is taken back", async (t) => {
  const all = await setup(t);
  let open;
  all.app.beforeOffer = () => new Promise((resolve) => (open = resolve));
  const going = download(all);
  while (!open) await settle();
  all.browser.pass(11_000);
  await going;
  assert.deepEqual(all.browser.log, BACK());
  open();
  await settle();
  await until(() => all.app.dropped.length > 0);
  assert.deepEqual(all.app.dropped, [1]);
});

test("a native host that never answers does not hold the download forever", async (t) => {
  const all = await setup(t);
  await all.browser.storage.session.remove("connection");
  all.browser.native = () => new Promise(() => {});
  const going = download(all);
  await settle();
  all.browser.pass(11_000);
  await going;
  assert.deepEqual(all.browser.log, BACK());
});

test("an app that stops in the middle gives the download back", async (t) => {
  const all = await setup(t);
  all.app.states = () => {
    all.browser.native = () => ({ error: "not_running" });
    all.app.close();
    return "waiting";
  };
  await download(all);
  assert.deepEqual(all.browser.log, BACK());
});

test("a handoff that the app no longer knows goes back", async (t) => {
  const all = await setup(t);
  all.app.offered.set = () => {};
  await download(all);
  assert.deepEqual(all.browser.log, BACK());
});

test("an error anywhere gives exactly one answer", async (t) => {
  const broken = [
    ({ browser }) => (browser.downloads.search = async () => { throw new Error("no"); }),
    ({ browser }) => (browser.storage.session.set = async () => { throw new Error("full"); }),
    ({ browser }) => (browser.downloads.pause = async () => { throw new Error("no"); }),
    ({ worker }) => (worker.sniffer.anyRequest = async () => { throw new Error("no"); }),
  ];
  for (const breakIt of broken) {
    const all = await setup(t);
    await load(all.worker.sniffer, FILE, { type: "main_frame" });
    breakIt(all);
    await download(all, 1, { method: null });
    assert.equal(all.browser.log.filter((line) => line === "suggest 1").length, 1);
    assert.ok(!all.browser.log.includes("cancel 1"));
  }
  const all = await setup(t);
  all.browser.items.set(1, { id: 1, state: "in_progress" });
  await load(all.worker.sniffer, FILE, { type: "main_frame" });
  all.worker.takeover.determining({ id: 1, url: FILE, state: "in_progress" }, () => { throw new Error("too late"); });
  await settle();
});

test("a cancel that fails or never answers leaves the file only to the browser", async (t) => {
  for (const cancel of [async () => { throw new Error("no"); }, () => new Promise(() => {})]) {
    const all = await setup(t);
    all.browser.downloads.cancel = (id) => (all.browser.log.push(`cancel ${id}`), cancel());
    const going = download(all);
    while (!all.browser.log.includes("cancel 1")) await settle();
    const start = all.browser.time;
    all.browser.pass(1000);
    await going;
    assert.deepEqual(all.browser.log, ["pause 1", "cancel 1", "resume 1", "suggest 1"]);
    await until(() => all.app.dropped.length > 0);
    assert.deepEqual(all.app.dropped, [1]);
    assert.ok(all.browser.time - start < 12_000);
  }
});

test("the same item is held once, and onCreated does not try too", async (t) => {
  const all = await setup(t);
  await load(all.worker.sniffer, FILE, { type: "main_frame" });
  const item = { id: 1, url: FILE, finalUrl: FILE, state: "in_progress", filename: "" };
  const going = determine(all, item);
  assert.equal(all.worker.takeover.determining({ ...item }, () => assert.fail("nobody asked")), undefined);
  await all.worker.takeover.created({ ...item });
  await going;
  assert.equal(all.app.offered.size, 1);
  assert.deepEqual(all.browser.log, TAKEN());
});

test("a closed app is started with one question", async (t) => {
  const all = await setup(t);
  await all.browser.storage.session.remove("connection");
  const { port, token } = all.app;
  all.browser.native = ({ start }) => (start ? { port, token } : { error: "not_running" });
  await download(all);
  assert.deepEqual(all.browser.nativeCalls.map(({ host, start, quiet }) => [host, start, quiet]), [["com.blood_dm.host", true, true]]);
  assert.deepEqual(all.browser.log, TAKEN());
});

test("without blood-dm, or when it does not start, the browser goes on", async (t) => {
  for (const native of [undefined, () => ({ error: "not_installed" }), () => ({ error: "not_started" })]) {
    const all = await setup(t);
    await all.browser.storage.session.remove("connection");
    all.browser.native = native ?? (() => { throw new Error("Specified native messaging host not found."); });
    await download(all);
    assert.deepEqual(all.browser.log, BACK());
  }
});

test("a new port and token are asked for once after 401", async (t) => {
  const all = await setup(t);
  await all.browser.storage.session.set({ connection: { port: all.app.port, token: "old" } });
  await download(all);
  assert.equal(all.app.refused401, 1);
  assert.equal(all.browser.nativeCalls.length, 1);
  assert.deepEqual((await all.browser.storage.session.get("connection")).connection, { port: all.app.port, token: "secret" });
  assert.deepEqual(all.browser.log, TAKEN());

  all.app.token = "changed";
  await assert.rejects(all.worker.app.add({}), { reason: "failed" });
  assert.equal(all.app.refused401, 3);
  assert.equal(all.browser.nativeCalls.length, 2);
});

test("a new port is asked for when the old one is dead", async (t) => {
  const all = await setup(t);
  const dead = await fakeApp(t);
  await dead.close();
  await all.browser.storage.session.set({ connection: { port: dead.port, token: "secret" } });
  await download(all);
  assert.deepEqual(all.browser.log, TAKEN());
});

test("the browser keeps what is not a plain file link, and waits for nothing", async (t) => {
  const kept = {
    ftp: { url: "ftp://a.test/1", method: null },
    "blob at the end": { finalUrl: "blob:https://a.test/1" },
    finished: { state: "complete" },
    "of an extension": { byExtensionId: "abc" },
    "a crx that the browser installs": { mime: "application/x-chrome-extension" },
  };
  for (const [name, options] of Object.entries(kept)) {
    const all = await setup(t);
    assert.equal(await download(all, 1, options), undefined, name);
    assert.deepEqual(all.browser.log, [], name);
    assert.deepEqual(all.app.calls, [], name);
  }
  const later = {
    post: { method: "POST" },
    "a request that nobody reported, without a size": { method: null },
    "a saved page": { url: "https://a.test/page", mime: "text/html" },
    "a saved XHTML page": { url: "https://a.test/page#part", mime: "application/xhtml+xml" },
    "a saved page that nobody reported": { url: "https://a.test/page", mime: "text/html", method: null, totalBytes: 9 },
  };
  for (const [name, options] of Object.entries(later)) {
    const all = await setup(t);
    await download(all, 1, options);
    assert.deepEqual(all.browser.log, ["suggest 1"], name);
    assert.equal(all.app.offered.size, 0, name);
  }
});

test("the address that a form leads to gives the file, also when it is the same one", async (t) => {
  for (const url of [FILE, "https://a.test/form"]) {
    const all = await setup(t);
    const common = { requestId: "form", tabId: 1, frameId: 0, type: "main_frame", requestHeaders: [{ name: "Cookie", value: "a=1" }] };
    await all.worker.sniffer.sent({ ...common, url, method: "POST" });
    await all.worker.sniffer.sent({ ...common, url: FILE, method: "GET" });
    await download(all, 1, { url, finalUrl: FILE, method: null });
    assert.deepEqual(all.browser.log, TAKEN());
    const { url: offered, final_url, headers } = all.app.offered.get(1);
    assert.deepEqual([offered, final_url, headers], [FILE, "", [{ name: "Cookie", value: "a=1" }]]);
  }
  // The server can also ask the browser to send the form once more to another address.
  const all = await setup(t);
  const common = { requestId: "form", tabId: 1, frameId: 0, type: "main_frame", requestHeaders: [], method: "POST" };
  for (const url of ["https://a.test/form", FILE]) await all.worker.sniffer.sent({ ...common, url });
  await download(all, 1, { url: "https://a.test/form", finalUrl: FILE, method: null });
  assert.deepEqual(all.browser.log, ["suggest 1"]);
});

test("every kind of file goes to the app, whatever its name and type", async (t) => {
  const all = await setup(t);
  const names = "a.ini a.cfg a.toml a.yaml a.json a.xml a.py a.rs a.c a.h a.sh a.bat a.ts a.reg a.crx a.html a.unknown7 app.config Makefile .gitignore".split(" ");
  const types = ["text/plain", "application/octet-stream", "", "text/html", "application/json", "application/x-sh", "text/x-python"];
  let id = 0;
  for (const name of names) for (const mime of types) {
    const url = `http://127.0.0.1:8888/files/${name}`;
    await load(all.worker.sniffer, url, { type: "other", headers: { "Content-Type": mime } });
    await determine(all, { id: ++id, url, finalUrl: url, state: "in_progress", filename: name, mime });
    assert.equal(all.app.offered.get(id)?.file_name, name, `${name} as ${mime}`);
  }
  assert.equal(all.app.offered.size, names.length * types.length);
});

test("the app hears the real name when the browser made another ending of it", async (t) => {
  const PLAIN = "text/plain";
  const cases = [
    ["a.txt", "a.ini", PLAIN, "a.ini"],
    ["a (1).txt", "a.ini", PLAIN, "a.ini"],
    ["a(2).txt", "a.ini", PLAIN, "a.ini"],
    ["app.txt", "app.config", PLAIN, "app.config"],
    ["my file.txt", "my%20file.toml", PLAIN, "my file.toml"],
    ["Makefile.txt", "Makefile", PLAIN, "Makefile"],
    ["gitignore.txt", ".gitignore", PLAIN, ".gitignore"],
    ["_gitignore", ".gitignore", PLAIN, ".gitignore"],
    ["Untitled.gitignore", ".gitignore", PLAIN, ".gitignore"],
    ["_eslintrc.txt", ".eslintrc.yml", PLAIN, ".eslintrc.yml"],
    ["h.html", "h.py", "text/html", "h.py"],
    ["b.json", "b.ipynb", "application/json", "b.ipynb"],
    ["b.xml", "b.csproj", "text/xml", "b.csproj"],
    ["j.js", "j.mts", "text/javascript", "j.mts"],
    ["j.es", "j.mts", "text/javascript", "j.mts"],
    // The browser or the page knows more than the address here.
    ["report.txt", "a.ini", PLAIN, "report.txt"],
    ["a.csv", "a.ini", PLAIN, "a.csv"],
    ["get.csv", "get.php", "text/csv", "get.csv"],
    ["get.txt", "get.php", PLAIN, "get.txt"],
    ["export.txt", "export", PLAIN, "export.txt"],
    ["v1.txt", "v1.2", PLAIN, "v1.txt"],
    ["a (1).ini", "a.ini", PLAIN, "a (1).ini"],
    ["a.zip", "", "application/zip", "a.zip"],
  ];
  const all = await setup(t);
  let id = 0;
  for (const [filename, path, mime, wanted] of cases) {
    await download(all, ++id, { url: `https://a.test/get/${path}?key=1`, filename, mime });
    assert.equal(all.app.offered.get(id).file_name, wanted, `${filename} from ${path}`);
  }
  // A name from the server is the right one.
  await load(all.worker.sniffer, FILE, { type: "main_frame", headers: { "Content-Disposition": "attachment; filename=film.txt" } });
  await download(all, ++id, { filename: "film.txt", mime: PLAIN, method: null });
  assert.equal(all.app.offered.get(id).file_name, "film.txt");
});

test("a web page that the server or a link gives as a file goes to the app", async (t) => {
  const url = "https://a.test/report.html";
  for (const [type, headers, tab, taken] of [
    ["other", {}, "https://a.test/page", true],
    ["main_frame", { "Content-Disposition": "attachment" }, url, true],
    ["other", {}, url, false],
  ]) {
    const all = await setup(t);
    all.browser.openTabs.set(1, { url: tab });
    await load(all.worker.sniffer, url, { type, headers });
    await download(all, 1, { url, mime: "text/html", filename: "report.html", method: null });
    assert.deepEqual(all.browser.log, taken ? TAKEN() : ["suggest 1"]);
  }
});

test("a file that a worker of the site gave goes to the app when its size is known", async (t) => {
  const all = await setup(t);
  all.browser.jar = [{ name: "a", value: "open", path: "/" }, { name: "a", value: "private", path: "/", store: "1" }];
  all.browser.stores = [{ id: "0", tabIds: [1] }, { id: "1", tabIds: [] }];
  for (const [id, incognito, cookie] of [[1, false, "a=open"], [2, true, "a=private"]]) {
    await download(all, id, { method: null, totalBytes: 9, incognito });
    const { headers, size_bytes, page_url } = all.app.offered.get(id);
    assert.deepEqual([headers.find(({ name }) => name === "Cookie").value, size_bytes, page_url], [cookie, 9, "https://a.test/from"]);
  }
  assert.deepEqual(all.browser.log, [...TAKEN(1), ...TAKEN(2)]);
});

test("the size of a packed answer is not the size of the file", async (t) => {
  const all = await setup(t);
  await load(all.worker.sniffer, FILE, { type: "main_frame", headers: { "Content-Encoding": "gzip", "Content-Length": 9 } });
  await download(all, 1, { method: null, totalBytes: 9 });
  assert.equal(all.app.offered.get(1).size_bytes, null);
});

test("a private window whose cookies nobody knows keeps its download", async (t) => {
  const all = await setup(t);
  all.browser.stores = [{ id: "0", tabIds: [9] }];
  await download(all, 1, { finalUrl: CDN });
  assert.deepEqual(all.browser.log, ["suggest 1"]);
  assert.equal(all.app.offered.size, 0);
});

test("the switch turns it off, at once", async (t) => {
  const all = await setup(t);
  await all.browser.storage.local.set({ takeOver: false });
  await download(all);
  assert.deepEqual(all.browser.log, ["suggest 1"]);
  await all.browser.storage.local.set({ takeOver: true });
  await download(all, 2);
  assert.deepEqual(all.browser.log.slice(1), TAKEN(2));
});

test("small files stay in the browser when people want that", async (t) => {
  const MB = 1024 * 1024;
  // Chromium says 0 when the server gives no length.
  const cases = [[2, 2 * MB - 1, false], [2, 2 * MB, true], [2, -1, true], [2, 0, true], [2, undefined, true], [0, 1, true], [0.5, MB / 4, false]];
  for (const [smallerThan, totalBytes, taken] of cases) {
    const all = await setup(t);
    await all.browser.storage.local.set({ smallerThan });
    await download(all, 1, { totalBytes });
    assert.deepEqual(all.browser.log, taken ? TAKEN() : ["suggest 1"], `${totalBytes} with ${smallerThan}`);
    if (taken) assert.equal(all.app.offered.get(1).size_bytes, totalBytes > 0 ? totalBytes : null);
  }
});

test("sites that people name keep their downloads, by the page or by the file", async (t) => {
  const cases = [
    ["a.test", {}, false],
    ["\n  https://A.test/some/page \nother.test", {}, false],
    ["page.test", {}, false],
    ["cdn.test", { finalUrl: "https://www.cdn.test/film.zip" }, false],
    ["test", {}, false],
    ["ba.test\nwww.a.test\n%%%", {}, true],
    ["", {}, true],
  ];
  for (const [notFrom, options, taken] of cases) {
    const all = await setup(t);
    all.browser.openTabs.set(1, { url: "https://www.page.test/" });
    await all.browser.storage.local.set({ notFrom });
    await download(all, 1, options);
    assert.equal(all.browser.log.includes("pause 1"), taken, notFrom);
  }
});

test("a download that is complete before the pause stays in the browser", async (t) => {
  const all = await setup(t);
  all.browser.downloads.pause = async (id) => void (all.browser.items.get(id).state = "complete");
  await download(all);
  assert.deepEqual(all.browser.log, ["suggest 1"]);
  assert.equal(all.app.offered.size, 0);
});

test("an item that finishes, fails or is cancelled meanwhile leaves no window in the app", async (t) => {
  for (const [state, answer] of [["complete", "taken"], ["complete", "waiting"], ["interrupted", "waiting"]]) {
    const all = await setup(t);
    all.app.states = () => ((all.browser.items.get(1).state = state), answer);
    await download(all);
    assert.deepEqual(all.browser.log, answer === "taken" ? ["pause 1", "cancel 1", "suggest 1"] : ["pause 1", "suggest 1"]);
    await until(() => all.app.dropped.length > 0);
    assert.deepEqual(all.app.dropped, [1]);
    assert.equal(all.browser.items.get(1).state, state);
  }
});

test("five downloads at once go their own ways", async (t) => {
  const all = await setup(t, { states: (_, { url }) => (/[24]\.zip/.test(url) ? "refused" : "taken") });
  await all.browser.storage.session.remove("connection");
  await Promise.all([1, 2, 3, 4, 5].map((id) => download(all, id, { url: `https://a.test/${id}.zip` })));
  for (const id of [1, 2, 3, 4, 5]) {
    assert.deepEqual(all.browser.log.filter((line) => line.endsWith(` ${id}`)), id === 2 || id === 4 ? BACK(id) : TAKEN(id));
  }
  assert.equal(all.browser.nativeCalls.length, 1);
  await until(() => all.app.dropped.length === 2);
});

test("a worker that stopped in the middle gives the paused download back", async (t) => {
  const all = await setup(t);
  all.browser.items.set(4, { id: 4, state: "in_progress", paused: true });
  all.browser.items.set(5, { id: 5, state: "interrupted" });
  await all.browser.storage.session.set({ pending: { 4: 9, 5: 10, 6: null } });
  wake(all.browser);
  await settle();
  await until(() => all.app.dropped.length === 2);
  assert.deepEqual(all.browser.log, ["resume 4"]);
  assert.deepEqual(all.app.dropped.sort(), [10, 9]);
  assert.deepEqual((await all.browser.storage.session.get("pending")).pending, {});
});
