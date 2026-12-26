import assert from "node:assert/strict";
import { test } from "node:test";
import { showPages } from "../src/popup-view.js";
import { connected, fakeApp, fakeBrowser, load, settle, until, wake } from "./fake.mjs";

const ORIGIN = "moz-extension://5b0d3c1e-7a42-4c55-9f0e-3f2f6a1d9c77";
const FILE = "https://a.test/film.zip";

/** Firefox as it behaves: a pause ends the download, and an item has no `finalUrl` and no `byExtensionId`. */
async function setup(t, options) {
  const browser = fakeBrowser();
  browser.own = `${ORIGIN}/`;
  delete browser.downloads.onDeterminingFilename;
  browser.downloads.pause = async (id) => {
    browser.log.push(`pause ${id}`);
    Object.assign(browser.items.get(id), { state: "interrupted", canResume: false });
  };
  browser.downloads.cancel = async (id) => {
    browser.log.push(`cancel ${id}`);
    if (browser.items.get(id).state !== "in_progress") throw new Error("Download is not in progress");
    browser.items.get(id).state = "interrupted";
  };
  browser.downloads.resume = async () => {
    throw new Error("Download cannot be resumed");
  };
  const app = await fakeApp(t, options);
  await connected(browser, app);
  return { browser, app, worker: wake(browser) };
}

async function download({ browser, worker }) {
  const item = { id: 1, url: FILE, state: "in_progress", filename: "C:\\dl\\film.zip" };
  browser.items.set(1, item);
  await load(worker.sniffer, FILE, { type: "main_frame", originUrl: "https://a.test/page" });
  await worker.takeover.created({ ...item });
  await settle();
}

const list = (object) => Object.entries(object).map(([name, value]) => ({ name, value: String(value) }));
const ZIP = { "Content-Type": "application/zip", "Content-Length": 5000 };
const answerOf = (headers, more = {}) => ({
  requestId: "r1", url: FILE, method: "GET", tabId: 1, frameId: 0, type: "main_frame", statusCode: 200, originUrl: "https://a.test/page", responseHeaders: list(headers), ...more,
});

/** The browser asks for something, and the listener that may hold the answer hears of it. */
async function respond({ worker }, headers, more = {}) {
  const details = answerOf(headers, more);
  await worker.sniffer.sent({ ...details, requestHeaders: list({ Cookie: "a=1" }) });
  return worker.takeover.responded(details);
}

test("Firefox holds the answer of a file, and cancels it when the app has the file", async (t) => {
  const all = await setup(t);
  all.browser.openTabs.set(1, { url: "https://a.test/page" });
  const first = "https://a.test/get?id=1";
  await all.worker.sniffer.sent({ ...answerOf({}), url: first, requestHeaders: list({ Cookie: "first=1" }) });
  assert.deepEqual(await respond(all, { ...ZIP, "Content-Disposition": 'attachment; filename="C:\\files\\setup.zip"' }), { cancel: true });
  assert.deepEqual(all.app.offered.get(1), {
    url: first,
    page_url: "https://a.test/page",
    file_name: "setup.zip",
    headers: [{ name: "Cookie", value: "first=1" }],
    final_url: FILE,
    final_headers: [{ name: "Cookie", value: "a=1" }],
    mime: "application/zip",
    size_bytes: 5000,
  });
  assert.deepEqual([all.browser.log, all.app.dropped], [[], []]);
});

test("Firefox goes on at once with everything that is no file", async (t) => {
  const all = await setup(t);
  const HTML = { "Content-Type": "text/html; charset=utf-8" };
  const file = { "Content-Disposition": "attachment; filename=a.zip" };
  const normal = {
    "HTML page": [HTML],
    "XHTML page": [{ "Content-Type": "application/xhtml+xml" }],
    "HTML at the address of a file": [HTML, { url: "https://a.test/a.zip" }],
    image: [{ "Content-Type": "image/png" }],
    PDF: [{ "Content-Type": "application/pdf" }],
    JSON: [{ "Content-Type": "application/json" }],
    "other JSON": [{ "Content-Type": "application/vnd.api+json" }],
    XML: [{ "Content-Type": "application/xml" }],
    script: [{ "Content-Type": "application/javascript" }],
    text: [{ "Content-Type": "text/plain" }],
    "text of a program": [{ "Content-Type": "text/x-python" }],
    playlist: [{ "Content-Type": "application/vnd.apple.mpegurl" }],
    "no type": [{}],
    POST: [{ ...ZIP, ...file }, { method: "POST" }],
    "sub-resource": [ZIP, { type: "xmlhttprequest" }],
    "part of a file": [ZIP, { statusCode: 206 }],
    error: [{ ...ZIP, ...file }, { statusCode: 404 }],
    "own request": [ZIP, { originUrl: `${ORIGIN}/background.js` }],
    "an add-on": [{ "Content-Type": "application/x-xpinstall" }, { url: "https://a.test/a.xpi" }],
  };
  for (const [name, [headers, more]] of Object.entries(normal)) assert.equal(all.worker.takeover.responded(answerOf(headers, more)), undefined, name);
  await settle();
  assert.deepEqual(all.app.calls, []);
  for (const headers of [ZIP, { "Content-Type": "application/octet-stream" }, { "Content-Type": "video/mp4", ...file }, { "Content-Type": "application/pdf", ...file }, { "Content-Type": "application/x-sh" }, { "Content-Type": "application/toml" }, { ...HTML, ...file }]) {
    assert.ok(all.worker.takeover.responded(answerOf(headers)) instanceof Promise);
  }
  await settle();
});

test("Firefox goes on with a refused file, and its own report does not start again", async (t) => {
  const cases = [{ states: () => "refused" }, { states: () => "waiting" }, { status: 503 }, { status: 404 }];
  for (const options of cases) {
    const all = await setup(t, options);
    const start = all.browser.time;
    assert.deepEqual(await respond(all, ZIP), {});
    assert.ok(all.browser.time - start <= 13_000);
    if (options.states) await until(() => all.app.dropped.length > 0);
    await settle();
    assert.deepEqual(all.app.dropped, options.states ? [1] : []);
    const calls = all.app.calls.length;
    const item = { id: 1, url: FILE, state: "in_progress", filename: "" };
    all.browser.items.set(1, item);
    await all.worker.takeover.created({ ...item });
    assert.equal(all.app.calls.length, calls);
    assert.deepEqual(all.browser.log, []);
  }
});

test("a tab that closes while Firefox holds its answer leaves no window in the app", async (t) => {
  const all = await setup(t);
  all.app.states = () => (all.worker.takeover.ended({ requestId: "r1" }), "waiting");
  assert.deepEqual(await respond(all, ZIP), {});
  await settle();
  await until(() => all.app.dropped.length > 0);
  assert.deepEqual(all.app.dropped, [1]);
});

test("the empty tab of a file link closes, a tab with a page stays", async (t) => {
  for (const [tab, closed] of [[{ url: "about:blank", openerTabId: 5 }, [1]], [{ url: "about:blank" }, []], [{ url: "https://a.test/page", openerTabId: 5 }, []]]) {
    const all = await setup(t);
    all.browser.openTabs.set(1, tab);
    assert.deepEqual(await respond(all, ZIP), { cancel: true });
    await settle();
    assert.deepEqual(all.browser.tabsClosed, closed);
  }
});

test("a post and the settings keep a file in Firefox, and the address behind a form gives it", async (t) => {
  const all = await setup(t);
  await all.worker.sniffer.sent({ ...answerOf({}), method: "POST", url: "https://a.test/form", requestHeaders: [] });
  assert.deepEqual(await respond(all, ZIP), { cancel: true });
  assert.deepEqual([all.app.offered.get(1).url, all.app.offered.get(1).final_url], [FILE, ""]);
  assert.equal(all.worker.takeover.responded(answerOf(ZIP, { method: "POST" })), undefined);
  await all.browser.storage.local.set({ smallerThan: 1 });
  assert.deepEqual(await respond(all, ZIP, { requestId: "r2" }), {});
  assert.equal(all.app.offered.size, 1);
});

test("a download runs on until the app has it", async (t) => {
  const all = await setup(t);
  await download(all);
  assert.deepEqual(all.browser.log, ["cancel 1", "erase 1"]);
  assert.equal(all.app.offered.get(1).file_name, "film.zip");
});

test("a download that Firefox reports before its request and its size", async (t) => {
  const MB = 1024 * 1024;
  for (const [method, totalBytes, taken] of [["GET", 9 * MB, true], ["GET", MB, false], ["POST", 9 * MB, false]]) {
    const all = await setup(t);
    await all.browser.storage.local.set({ smallerThan: 2 });
    // An older GET of the same address must not speak for the request that comes late.
    await load(all.worker.sniffer, FILE);
    const item = { id: 1, url: FILE, state: "in_progress", filename: "", totalBytes: -1 };
    all.browser.items.set(1, item);
    const going = all.worker.takeover.created({ ...item });
    await load(all.worker.sniffer, FILE, { method, type: "main_frame" });
    item.totalBytes = totalBytes;
    await going;
    assert.equal(all.app.offered.size, taken ? 1 : 0, `${method} ${totalBytes}`);
  }
});

test("a refused download was never touched", async (t) => {
  const all = await setup(t, { states: () => "refused" });
  await download(all);
  assert.deepEqual(all.browser.log, []);
  assert.equal(all.browser.items.get(1).state, "in_progress");
  await until(() => all.app.dropped.length > 0);
  assert.deepEqual(all.app.dropped, [1]);
});

test("a small file that Firefox has already completed goes to the app all the same", async (t) => {
  for (const early of [true, false]) {
    const complete = (all) => Object.assign(all.browser.items.get(1), { state: "complete", totalBytes: 326, fileSize: 1601 });
    const all = await setup(t, { states: () => (early || complete(all), "taken") });
    const url = "https://a.test/a.ini";
    await load(all.worker.sniffer, url, { type: "main_frame", originUrl: "https://a.test/page", headers: { "Content-Encoding": "gzip" } });
    const item = { id: 1, url, state: "in_progress", filename: "/dl/a(1).txt", mime: "text/plain", totalBytes: -1 };
    all.browser.items.set(1, { ...item });
    if (early) complete(all);
    await all.worker.takeover.created(item);
    assert.deepEqual(all.browser.log, ["cancel 1", "remove 1", "erase 1"]);
    assert.deepEqual([all.app.offered.get(1).file_name, all.app.offered.get(1).size_bytes], ["a.ini", early ? 1601 : null]);
    assert.deepEqual(all.app.dropped, []);
  }
});

test("a complete file that Firefox cannot remove stays, and the app gives its own up", async (t) => {
  const all = await setup(t, { states: () => ((all.browser.items.get(1).state = "complete"), "taken") });
  all.browser.downloads.removeFile = async () => {
    throw new Error("The file is open");
  };
  await download(all);
  assert.deepEqual(all.browser.log, ["cancel 1"]);
  await until(() => all.app.dropped.length > 0);
  assert.deepEqual(all.app.dropped, [1]);
  assert.equal(all.browser.items.size, 1);
});

test("a download that no request belongs to needs a size, and the cookies of its own window", async (t) => {
  for (const [more, cookie] of [[{ cookieStoreId: "firefox-container-2" }, "a=box"], [{ incognito: true }, "a=private"], [{ incognito: false }, "a=open"], [{ incognito: false, totalBytes: -1 }, null]]) {
    const all = await setup(t);
    all.browser.stores = ["firefox-default", "firefox-private", "firefox-container-2"].map((id) => ({ id, tabIds: [] }));
    all.browser.jar = [["firefox-default", "open"], ["firefox-private", "private"], ["firefox-container-2", "box"]].map(([store, value]) => ({ name: "a", value, path: "/", store }));
    const item = { id: 1, url: FILE, state: "in_progress", filename: "", totalBytes: 5, ...more };
    all.browser.items.set(1, item);
    await all.worker.takeover.created({ ...item });
    assert.equal(all.app.offered.get(1)?.headers.find(({ name }) => name === "Cookie").value ?? null, cookie);
  }
});

test("the native host hears the origin of this installation, in Chromium it does not", async (t) => {
  const all = await setup(t);
  await all.browser.storage.session.remove("connection");
  await all.worker.app.state();
  assert.deepEqual(all.browser.nativeCalls, [{ host: "com.blood_dm.host", type: "connect", start: false, origin: ORIGIN }]);
  const chromium = fakeBrowser();
  await wake(chromium).app.state();
  assert.deepEqual(chromium.nativeCalls, [{ host: "com.blood_dm.host", type: "connect", start: false }]);
});

test("after 403 the extension connects once more", async (t) => {
  const all = await setup(t);
  all.app.forbidden = 1;
  assert.equal(await all.worker.app.state(), "ready");
  assert.equal(all.browser.nativeCalls.length, 1);
  all.app.forbidden = 2;
  await assert.rejects(all.worker.app.refreshes(), { reason: "failed" });
  assert.equal(all.browser.nativeCalls.length, 2);
});

test("requests of extensions stay out, and the own ones give their headers", async (t) => {
  const all = await setup(t);
  const { sniffer } = all.worker;
  const headers = { "Content-Type": "application/x-mpegurl" };
  sniffer.expectOwn(FILE);
  await load(sniffer, FILE, { headers, originUrl: `${ORIGIN}/_generated_background_page.html`, sent: { Cookie: "a=1" } });
  assert.equal(await sniffer.request(FILE), null);
  assert.equal((await sniffer.entries(1)).length, 0);
  assert.deepEqual(await sniffer.ownHeaders(FILE), [{ name: "Cookie", value: "a=1" }]);
  sniffer.expectOwn(FILE);
  await load(sniffer, FILE, { originUrl: "moz-extension://other/x.html" });
  assert.equal(await sniffer.ownHeaders(FILE), null);
});

test("without the right to see pages the window asks for it from the click", async () => {
  let granted = false;
  let shown = 0;
  const asked = [];
  const permissions = {
    contains: async () => granted,
    request: async (what) => (asked.push(what), (granted = true)),
  };
  const parts = { permission: {}, pages: {}, allow: {} };
  await showPages(parts, permissions, async () => shown++);
  assert.deepEqual([parts.permission.hidden, parts.pages.hidden, shown], [false, true, 0]);
  const answer = parts.allow.onclick();
  assert.deepEqual(asked, [{ origins: ["<all_urls>"] }]);
  await answer;
  assert.deepEqual([parts.permission.hidden, parts.pages.hidden, shown], [true, false, 1]);
});
