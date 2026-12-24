import assert from "node:assert/strict";
import { test } from "node:test";
import { connected, fakeApp, fakeBrowser, load, settle, wake } from "./fake.mjs";

const FILE = "https://a.test/get/film.zip?key=1";
const SENT = { Cookie: "a=1", Referer: "https://a.test/page", "User-Agent": "UA", Range: "bytes=0-" };

async function setup(t, options) {
  const browser = fakeBrowser();
  const app = await fakeApp(t, options);
  await connected(browser, app);
  browser.openTabs.set(1, { url: "https://a.test/page", title: "Page" });
  return { browser, app, worker: wake(browser) };
}

async function download({ browser, worker }, id = 1, { url = FILE, method, ...more } = {}) {
  if (method !== null) await load(worker.sniffer, url, { sent: SENT, type: "main_frame", method, headers: { "Content-Type": "application/zip" } });
  const item = { id, url, finalUrl: url, state: "in_progress", filename: "", referrer: "https://a.test/from", ...more };
  browser.items.set(id, item);
  await worker.takeover.created({ ...item });
}

test("a download that runs in the app leaves the browser", async (t) => {
  const all = await setup(t);
  await download(all, 1, { filename: "C:\\Users\\me\\Downloads\\film (1).zip" });
  assert.deepEqual(all.browser.log, ["pause 1", "cancel 1", "erase 1"]);
  assert.deepEqual(all.app.added.get(1), {
    url: FILE,
    page_url: "https://a.test/page",
    file_name: "film (1).zip",
    headers: [
      { name: "Cookie", value: "a=1" },
      { name: "Referer", value: "https://a.test/page" },
      { name: "User-Agent", value: "UA" },
    ],
    stream: false,
  });
  assert.deepEqual(all.browser.alarmsSet.get("refresh"), { periodInMinutes: 0.5 });
  const { pending } = await all.browser.storage.session.get(null);
  assert.deepEqual(await all.browser.storage.local.get(null), { lastHandover: all.browser.time });
  assert.deepEqual(pending, {});
});

test("without a page in the tab the referrer is the page, and the name can be unknown", async (t) => {
  const all = await setup(t);
  all.browser.openTabs.set(1, { url: "about:blank" });
  await download(all);
  assert.equal(all.app.added.get(1).page_url, "https://a.test/from");
  assert.equal(all.app.added.get(1).file_name, null);
});

for (const state of ["complete", "paused"]) {
  test(`${state} counts as taken`, async (t) => {
    const all = await setup(t, { states: () => state });
    await download(all);
    assert.deepEqual(all.browser.log, ["pause 1", "cancel 1", "erase 1"]);
  });
}

test("still waiting after 10 seconds counts as taken", async (t) => {
  const all = await setup(t, { states: () => "waiting" });
  const start = all.browser.time;
  await download(all);
  assert.deepEqual(all.browser.log, ["pause 1", "cancel 1", "erase 1"]);
  assert.equal(all.app.calls.filter((call) => call === "GET /v1/downloads/1").length, 35);
  assert.ok(all.browser.time - start < 11_500);
});

test("a refused download stays in the browser", async (t) => {
  let asked = 0;
  const all = await setup(t, { states: () => (++asked < 3 ? "waiting" : "refused") });
  await download(all);
  assert.deepEqual(all.browser.log, ["pause 1", "resume 1"]);
  assert.deepEqual(all.app.removed, [1]);
  assert.equal(all.browser.items.get(1).paused, false);
  assert.equal(all.browser.alarmsSet.size, 0);
});

test("503 and 400 give the download back", async (t) => {
  for (const status of [503, 400]) {
    const all = await setup(t, { status });
    await download(all);
    assert.deepEqual(all.browser.log, ["pause 1", "resume 1"]);
    assert.deepEqual(all.app.removed, []);
  }
});

test("an app that stops in the middle gives the download back", async (t) => {
  const all = await setup(t, { states: () => "waiting" });
  all.app.states = () => {
    all.browser.native = () => ({ error: "not_running" });
    all.app.close();
    return "waiting";
  };
  await download(all);
  assert.deepEqual(all.browser.log, ["pause 1", "resume 1"]);
});

test("a download that the app no longer knows goes back", async (t) => {
  const all = await setup(t);
  all.app.added.set = () => {};
  await download(all);
  assert.deepEqual(all.browser.log, ["pause 1", "resume 1"]);
});

test("a closed app is started", async (t) => {
  const all = await setup(t);
  await all.browser.storage.session.remove("connection");
  const { port, token } = all.app;
  all.browser.native = ({ start }) => (start ? { port, token } : { error: "not_running" });
  await download(all);
  assert.deepEqual(all.browser.nativeCalls.map(({ host, start }) => [host, start]), [
    // For the settings, and to see that the app is installed.
    ["com.blood_dm.host", false],
    ["com.blood_dm.host", false],
    ["com.blood_dm.host", true],
  ]);
  assert.deepEqual(all.browser.log, ["pause 1", "cancel 1", "erase 1"]);
});

test("an app that does not start gives the download back", async (t) => {
  const all = await setup(t);
  await all.browser.storage.session.remove("connection");
  all.browser.native = ({ start }) => ({ error: start ? "not_started" : "not_running" });
  await download(all);
  assert.deepEqual(all.browser.log, ["pause 1", "resume 1"]);
});

test("without blood-dm nothing is touched", async () => {
  for (const native of [undefined, () => ({ error: "not_installed" })]) {
    const browser = fakeBrowser();
    if (native) browser.native = native;
    const all = { browser, worker: wake(browser) };
    await download(all);
    assert.deepEqual(browser.log, []);
    assert.equal(browser.items.get(1).state, "in_progress");
  }
});

test("a new port and token are asked for once after 401", async (t) => {
  const all = await setup(t);
  await all.browser.storage.session.set({ connection: { port: all.app.port, token: "old" } });
  await download(all);
  assert.equal(all.app.refused401, 1);
  assert.equal(all.browser.nativeCalls.length, 1);
  assert.deepEqual((await all.browser.storage.session.get("connection")).connection, { port: all.app.port, token: "secret" });
  assert.deepEqual(all.browser.log, ["pause 1", "cancel 1", "erase 1"]);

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
  assert.deepEqual(all.browser.log, ["pause 1", "cancel 1", "erase 1"]);
  assert.deepEqual([...all.browser.storage.local.values.keys()], ["lastHandover"]);
});

test("the browser keeps what is not a plain file link", async (t) => {
  const kept = {
    post: { method: "POST" },
    "unknown request": { method: null },
    blob: { url: "blob:https://a.test/1", method: null },
    data: { url: "data:text/plain,1", method: null },
    filesystem: { url: "filesystem:https://a.test/1", method: null },
    "blob at the end": { finalUrl: "blob:https://a.test/1" },
    finished: { state: "complete" },
    "of an extension": { byExtensionId: "abc" },
    "a crx": { url: "https://a.test/x.crx" },
    "a crx type": { mime: "application/x-chrome-extension" },
    "this computer": { url: "http://127.0.0.1:9/x.zip" },
  };
  for (const [name, options] of Object.entries(kept)) {
    const all = await setup(t);
    await download(all, 1, options);
    assert.deepEqual(all.browser.log, [], name);
    assert.deepEqual(all.app.calls, [], name);
  }
});

test("a form that leads to a file stays in the browser, also at the same address", async (t) => {
  for (const url of [FILE, "https://a.test/form"]) {
    const all = await setup(t);
    const common = { requestId: "form", tabId: 1, frameId: 0, type: "main_frame", requestHeaders: [] };
    await all.worker.sniffer.sent({ ...common, url, method: "POST" });
    await all.worker.sniffer.sent({ ...common, url: FILE, method: "GET" });
    await download(all, 1, { url, finalUrl: FILE, method: null });
    assert.deepEqual(all.browser.log, []);
  }
});

test("the switch turns it off", async (t) => {
  const all = await setup(t);
  await all.browser.storage.local.set({ takeOver: false });
  await download(all);
  assert.deepEqual(all.browser.log, []);
});

test("small files stay in the browser when people want that", async (t) => {
  const MB = 1024 * 1024;
  const cases = [[2, 2 * MB - 1, false], [2, 2 * MB, true], [2, -1, true], [2, undefined, true], [0, 1, true], [0.5, MB / 4, false]];
  for (const [smallerThan, totalBytes, taken] of cases) {
    const all = await setup(t);
    await all.browser.storage.local.set({ smallerThan });
    await download(all, 1, { totalBytes });
    assert.equal(all.browser.log.length > 0, taken, `${totalBytes} with ${smallerThan}`);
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
    assert.equal(all.browser.log.length > 0, taken, notFrom);
  }
});

test("a download that is complete before the pause stays in the browser", async (t) => {
  const all = await setup(t);
  all.browser.downloads.pause = async (id) => void (all.browser.items.get(id).state = "complete");
  await download(all);
  assert.deepEqual(all.browser.log, []);
  assert.equal(all.app.added.size, 0);
});

test("a download that finishes meanwhile stays, and the app gives its own up", async (t) => {
  const all = await setup(t, {
    states: () => {
      all.browser.items.get(1).state = "complete";
      return "running";
    },
  });
  await download(all);
  assert.deepEqual(all.browser.log, ["pause 1", "cancel 1"]);
  assert.deepEqual(all.app.removed, [1]);
  assert.equal(all.browser.items.get(1).state, "complete");
});

test("five downloads at once go their own ways", async (t) => {
  const all = await setup(t, { states: (_, { url }) => (/[24]\.zip/.test(url) ? "refused" : "running") });
  await all.browser.storage.session.remove("connection");
  await Promise.all([1, 2, 3, 4, 5].map((id) => download(all, id, { url: `https://a.test/${id}.zip` })));
  for (const id of [1, 2, 3, 4, 5]) {
    const end = id === 2 || id === 4 ? [`pause ${id}`, `resume ${id}`] : [`pause ${id}`, `cancel ${id}`, `erase ${id}`];
    assert.deepEqual(all.browser.log.filter((line) => line.endsWith(` ${id}`)), end);
  }
  assert.equal(all.browser.nativeCalls.length, 1);
  assert.equal(all.app.removed.length, 2);
});

test("a worker that stopped in the middle gives the paused download back", async (t) => {
  const all = await setup(t);
  all.browser.items.set(4, { id: 4, state: "in_progress", paused: true });
  await all.browser.storage.session.set({ pending: { 4: 9 } });
  wake(all.browser);
  await settle();
  assert.deepEqual(all.browser.log, ["resume 4"]);
  assert.deepEqual(all.app.removed, [9]);
});
