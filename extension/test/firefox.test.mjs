import assert from "node:assert/strict";
import { test } from "node:test";
import { showPages } from "../src/popup-view.js";
import { connected, fakeApp, fakeBrowser, load, wake } from "./fake.mjs";

const ORIGIN = "moz-extension://5b0d3c1e-7a42-4c55-9f0e-3f2f6a1d9c77";
const FILE = "https://a.test/film.zip";

/** Firefox as it behaves: a pause ends the download, and an item has no `finalUrl` and no `byExtensionId`. */
async function setup(t, options) {
  const browser = fakeBrowser();
  browser.own = `${ORIGIN}/`;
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
}

test("a download runs on until the app has it", async (t) => {
  const all = await setup(t);
  await download(all);
  assert.deepEqual(all.browser.log, ["cancel 1", "erase 1"]);
  assert.equal(all.app.added.get(1).file_name, "film.zip");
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
    assert.equal(all.app.added.size, taken ? 1 : 0, `${method} ${totalBytes}`);
  }
});

test("a refused download was never touched", async (t) => {
  const all = await setup(t, { states: () => "refused" });
  await download(all);
  assert.deepEqual(all.browser.log, []);
  assert.equal(all.browser.items.get(1).state, "in_progress");
  assert.deepEqual(all.app.removed, [1]);
});

test("a download that finishes meanwhile stays", async (t) => {
  const all = await setup(t, { states: () => ((all.browser.items.get(1).state = "complete"), "running") });
  await download(all);
  assert.deepEqual(all.browser.log, ["cancel 1"]);
  assert.deepEqual(all.app.removed, [1]);
  assert.equal(all.browser.items.size, 1);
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
