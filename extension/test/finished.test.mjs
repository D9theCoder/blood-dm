import assert from "node:assert/strict";
import { test } from "node:test";
import { connected, determine, fakeApp, fakeBrowser, fakeFrame, load, settle, until, wake } from "./fake.mjs";

const FORM = "https://a.test/export";
const PATH = "C:\\Users\\me\\Downloads\\report.zip";
const ZIP = { "Content-Type": "application/zip" };
const DONE = { state: "complete", filename: PATH, fileSize: 1234, totalBytes: 1234, exists: true };

async function setup(t, options) {
  const browser = fakeBrowser();
  const app = await fakeApp(t, options);
  await connected(browser, app);
  browser.openTabs.set(1, { url: "https://a.test/page", title: "Page" });
  return { browser, app, worker: wake(browser) };
}

/** A file that only the browser can load: the answer to a form. */
async function begin(all, { id = 1, url = FORM, method = "POST", headers = ZIP, ...more } = {}) {
  if (method) await load(all.worker.sniffer, url, { type: "main_frame", method, headers });
  await determine(all, { id, url, finalUrl: url, state: "in_progress", filename: "report.zip", mime: "application/zip", referrer: "", ...more });
  await settle();
}

async function complete(all, id = 1, more = {}) {
  Object.assign(all.browser.items.get(id), DONE, more);
  await all.worker.finished.changed({ id, state: { previous: "in_progress", current: "complete" } });
  await settle();
}

const kept = async ({ browser }) => (await browser.storage.session.get("finishing")).finishing ?? {};

test("the app gets the finished answer to a form, and only then the entry of the browser goes", async (t) => {
  let asked = 0;
  const all = await setup(t, { states: () => (assert.ok(!all.browser.log.includes("erase 1")), ++asked < 4 ? "waiting" : "taken") });
  await begin(all);
  assert.deepEqual([all.browser.log, all.app.calls], [["suggest 1"], []]);
  assert.deepEqual(Object.keys(await kept(all)), ["1"]);
  await complete(all);
  assert.deepEqual([...all.app.files.values()], [
    { path: PATH, url: FORM, page_url: "https://a.test/page", file_name: "report.zip", mime: "application/zip", size_bytes: 1234 },
  ]);
  // Never `removeFile`: the app has moved it, and perhaps to the same place.
  assert.deepEqual(all.browser.log, ["suggest 1", "erase 1"]);
  assert.deepEqual([asked, await kept(all)], [4, {}]);
});

test("a refused, forgotten or unreachable file stays in the browser", async (t) => {
  const cases = {
    refused: (all) => (all.app.states = () => "refused"),
    "an older app": (all) => (all.app.fileStatus = 404),
    "a path that the app does not accept": (all) => (all.app.fileStatus = 400),
    "a busy app": (all) => (all.app.fileStatus = 503),
    "an app that starts anew": (all) => (all.app.offered.set = () => {}),
    "no app": (all) => (all.app.close(), (all.browser.native = () => ({ error: "not_started" }))),
  };
  for (const [name, change] of Object.entries(cases)) {
    const all = await setup(t);
    change(all);
    await begin(all);
    await complete(all);
    assert.deepEqual(all.browser.log, ["suggest 1"], name);
    assert.deepEqual([all.browser.items.get(1).state, await kept(all)], ["complete", {}], name);
    assert.equal(all.browser.alarmsSet.has("finished"), false, name);
  }
});

test("a closed app is started for a finished file, without its window", async (t) => {
  const all = await setup(t);
  await all.browser.storage.session.remove("connection");
  const { port, token } = all.app;
  all.browser.native = ({ start }) => (start ? { port, token } : { error: "not_running" });
  await begin(all);
  all.browser.nativeCalls.length = 0;
  await complete(all);
  assert.deepEqual(all.browser.nativeCalls.map(({ start, quiet }) => [start, quiet]), [[true, true]]);
  assert.deepEqual(all.browser.log, ["suggest 1", "erase 1"]);
});

test("a link that refuses the app goes to it after the browser has the file", async (t) => {
  const all = await setup(t, { states: (_, { path }) => (path ? "taken" : "refused") });
  await begin(all, { method: "GET", url: "https://a.test/once.zip" });
  assert.deepEqual(all.browser.log, ["pause 1", "resume 1", "suggest 1"]);
  await complete(all);
  assert.deepEqual([all.app.dropped, all.app.files.size], [[1], 1]);
  assert.equal(all.browser.log.at(-1), "erase 1");
});

test("a file that the app could also have by its link is not offered twice", async (t) => {
  // The first offer has no answer, or cannot be taken back while the app may still hold it.
  for (const [options, breakIt] of [
    [{ states: () => "refused" }, ({ worker }) => (worker.app.handOff = async () => { throw Object.assign(new Error(), { reason: "failed" }); })],
    [{ states: () => "waiting" }, ({ worker }) => (worker.app.dropHandoff = async () => { throw new Error("late"); })],
  ]) {
    const all = await setup(t, options);
    breakIt(all);
    await begin(all, { method: "GET", url: "https://a.test/a.zip" });
    await complete(all);
    assert.deepEqual([all.app.files.size, await kept(all)], [0, {}]);
  }
  // When the app already refused the handoff, a failed redundant drop does not block moving the finished file.
  const refused = await setup(t, { states: (_, { path }) => (path ? "taken" : "refused") });
  refused.worker.app.dropHandoff = async () => { throw Object.assign(new Error("gone"), { reason: "unknown" }); };
  await begin(refused, { method: "GET", url: "https://a.test/a.zip" });
  await complete(refused);
  assert.equal(refused.app.files.size, 1);
  // The app took it, but the browser did not give it up.
  const all = await setup(t);
  all.browser.downloads.cancel = async () => {};
  await begin(all, { method: "GET", url: "https://a.test/a.zip" });
  await complete(all);
  assert.equal(all.app.files.size, 0);
});

test("what the settings, other extensions and the browser itself keep is never offered", async (t) => {
  const cases = {
    "a download of an extension": { byExtensionId: "abc" },
    "a browser extension": { mime: "application/x-chrome-extension" },
    "a saved page": { url: "https://a.test/page", mime: "text/html", headers: { "Content-Type": "text/html" } },
    "perhaps a saved page": { url: "https://a.test/page", mime: "", method: null },
    ftp: { url: "ftp://a.test/a.zip", method: null },
  };
  for (const [name, options] of Object.entries(cases)) {
    const all = await setup(t);
    await begin(all, options);
    await complete(all);
    assert.deepEqual([all.app.calls, await kept(all)], [[], {}], name);
  }
  for (const [name, settings] of Object.entries({ off: { takeOver: false }, small: { smallerThan: 1 }, site: { notFrom: "a.test" } })) {
    for (const isLate of [false, true]) {
      const all = await setup(t);
      if (!isLate) await all.browser.storage.local.set(settings);
      await begin(all, { totalBytes: -1 });
      if (isLate) await all.browser.storage.local.set(settings);
      await complete(all);
      assert.equal(all.app.files.size, 0, `${name} ${isLate}`);
    }
  }
});

test("a file that is gone, unfinished or without a size is not offered", async (t) => {
  for (const more of [{ exists: false }, { filename: "" }, { fileSize: -1, totalBytes: -1 }, { fileSize: -1, totalBytes: 0 }, { state: "interrupted" }]) {
    const all = await setup(t);
    await begin(all);
    await complete(all, 1, more);
    assert.equal(all.app.files.size, 0);
    assert.equal(all.browser.items.has(1), true);
  }
});

test("a download that failed and goes on later still counts", async (t) => {
  const all = await setup(t);
  await begin(all);
  await complete(all, 1, { state: "interrupted" });
  assert.equal(Object.keys(await kept(all)).length, 1);
  await complete(all);
  assert.equal(all.browser.log.at(-1), "erase 1");
});

test("a file about which the browser itself asks waits for Keep, and Discard ends it", async (t) => {
  for (const isKept of [true, false]) {
    const all = await setup(t);
    await begin(all);
    // Chrome on Windows asks about some types. All bytes are here, but the download is not complete.
    Object.assign(all.browser.items.get(1), { ...DONE, state: "in_progress", danger: "file" });
    await all.worker.finished.changed({ id: 1, danger: { previous: "safe", current: "file" } });
    all.worker = wake(all.browser);
    await all.worker.finished.check();
    await settle();
    assert.deepEqual([all.app.files.size, Object.keys(await kept(all))], [0, ["1"]]);
    if (isKept) await complete(all, 1, { danger: "accepted" });
    else {
      Object.assign(all.browser.items.get(1), { state: "interrupted", exists: false });
      await all.worker.finished.changed({ id: 1, state: { previous: "in_progress", current: "interrupted" } });
      await settle();
      assert.deepEqual(await kept(all), {});
    }
    assert.deepEqual([all.app.files.size, all.browser.log.includes("erase 1")], isKept ? [1, true] : [0, false]);
  }
});

test("a new finished download on worker wakeup does not wipe earlier tracked jobs", async (t) => {
  const all = await setup(t);
  await begin(all, { id: 1 });
  assert.deepEqual(Object.keys(await kept(all)), ["1"]);
  // Simulate MV3 worker restart with delayed storage.session.get on restore.
  let release;
  let blocked = false;
  const origGet = all.browser.storage.session.get.bind(all.browser.storage.session);
  all.browser.storage.session.get = async (key) => {
    if (key === "finishing" && !blocked) {
      blocked = true;
      await new Promise((resolve) => (release = resolve));
    }
    return origGet(key);
  };
  all.worker = wake(all.browser);
  const second = begin(all, { id: 2, url: "https://a.test/export2" });
  await until(() => Boolean(release));
  release();
  await second;
  assert.deepEqual(Object.keys(await kept(all)).sort(), ["1", "2"]);
});

test("a worker that stopped finds the file and the answer of the user again", async (t) => {
  let state = "waiting";
  const all = await setup(t, { states: () => state });
  await begin(all);
  // Complete while no worker runs.
  Object.assign(all.browser.items.get(1), DONE);
  all.worker = wake(all.browser);
  await until(() => all.browser.alarmsSet.has("finished"));
  assert.equal(all.app.files.size, 1);
  const calls = all.app.calls.length;
  all.worker = wake(all.browser);
  await settle();
  // One look, and no second offer.
  assert.deepEqual([all.app.files.size, all.app.calls.length], [1, calls + 1]);
  state = "taken";
  await all.worker.finished.check();
  assert.deepEqual([all.browser.log.at(-1), await kept(all), all.browser.alarmsSet.has("finished")], ["erase 1", {}, false]);
});

test("a worker that stopped before it knew the number does not ask twice", async (t) => {
  const all = await setup(t);
  all.browser.items.set(1, { id: 1, ...DONE });
  await all.browser.storage.session.set({ finishing: { 1: { url: FORM, address: FORM, page: "", isNamed: true, isFree: true, isOffered: true, handoff: null } } });
  wake(all.browser);
  await settle();
  assert.deepEqual([all.app.files.size, await kept(all), all.browser.log], [0, {}, []]);
});

test("an answer that does not come once is asked for again", async (t) => {
  const all = await setup(t);
  const { app } = all.worker;
  const real = app.handoffState.bind(app);
  let tries = 0;
  app.handoffState = (id) => (tries++ < 2 ? Promise.reject(Object.assign(new Error(), { reason: "failed" })) : real(id));
  await begin(all);
  await complete(all);
  assert.deepEqual([tries, all.browser.log.at(-1)], [3, "erase 1"]);
});

test("an entry that somebody takes out of the browser closes the question", async (t) => {
  const all = await setup(t, { states: () => "waiting" });
  await begin(all);
  await complete(all);
  await until(() => all.browser.alarmsSet.has("finished"));
  await all.worker.finished.erased(1);
  assert.deepEqual([all.app.dropped, await kept(all)], [[1], {}]);
  await all.worker.finished.erased(7);
  await all.worker.finished.check();
  assert.equal(all.browser.alarmsSet.has("finished"), false);
});

test("files that a page made come over when the page cannot give them", async (t) => {
  const frame = fakeFrame("https://a.test");
  const big = frame.make("x".repeat(10));
  for (const [url, page] of [[big, "https://a.test/page"], ["blob:https://a.test/gone", "https://a.test"], ["data:text/plain,abc", ""]]) {
    const all = await setup(t, { states: (_, { path }) => (path ? "taken" : "refused") });
    all.browser.openTabs.set(1, { url: "https://a.test/page", frames: [frame] });
    await begin(all, { url, method: null, mime: "text/plain", filename: "a.ini" });
    await complete(all, 1, { filename: "/home/me/a.ini" });
    const [file] = all.app.files.values();
    assert.deepEqual([file.url, file.page_url, file.file_name], [url.replace("abc", ""), page, "a.ini"]);
    assert.equal(all.browser.log.at(-1), "erase 1");
  }
  // The site counts also when no tab has the file any more.
  const all = await setup(t);
  await all.browser.storage.local.set({ notFrom: "a.test" });
  await begin(all, { url: "blob:https://a.test/gone", method: null });
  await complete(all);
  assert.equal(all.app.files.size, 0);
});

test("the name is the real one, also when the browser made another ending of it", async (t) => {
  const all = await setup(t);
  const url = "https://a.test/files/a.ini";
  await begin(all, { url, mime: "text/plain", headers: { "Content-Type": "text/plain" } });
  await complete(all, 1, { filename: "/home/me/Downloads/a.txt" });
  await begin(all, { id: 2, url, mime: "text/plain", headers: { "Content-Disposition": "attachment; filename=a.txt" } });
  await complete(all, 2, { filename: "/home/me/Downloads/a.txt" });
  assert.deepEqual([...all.app.files.values()].map(({ file_name }) => file_name), ["a.ini", "a.txt"]);
});

test("Firefox: the answer to a form, a held file that the app refused, and a small one", async (t) => {
  for (const [method, isHeld, isEarly] of [["POST", false, false], ["POST", false, true], ["GET", true, false]]) {
    const all = await setup(t, { states: (_, { path }) => (path ? "taken" : "refused") });
    all.browser.own = "moz-extension://5b0d3c1e-7a42-4c55-9f0e-3f2f6a1d9c77/";
    delete all.browser.downloads.onDeterminingFilename;
    all.worker = wake(all.browser);
    const details = { requestId: "r1", url: FORM, method, tabId: 1, frameId: 0, type: "main_frame", statusCode: 200, originUrl: "https://a.test/page", responseHeaders: [{ name: "Content-Type", value: "application/zip" }] };
    await load(all.worker.sniffer, FORM, { type: "main_frame", method, headers: ZIP });
    const answer = all.worker.takeover.responded(details);
    assert.equal(answer !== undefined, isHeld);
    assert.deepEqual((await answer) ?? {}, {});
    const item = { id: 1, url: FORM, state: "in_progress", filename: PATH, totalBytes: -1 };
    all.browser.items.set(1, { ...item, ...(isEarly && DONE) });
    await all.worker.takeover.created(item);
    if (!isEarly) await complete(all);
    await until(() => all.app.files.size === 1 && !all.browser.items.has(1));
    assert.deepEqual(all.browser.log, ["erase 1"]);
  }
});

test("no message of a page can offer a file", async (t) => {
  const all = await setup(t);
  const sender = { id: "x", tab: { id: 1, url: "https://a.test/page" }, url: "https://a.test/page", frameId: 0 };
  for (const type of ["file", "files", "finished", "follow", "offerFile", "overlay-file", "overlay-finished"]) {
    await all.worker.requests.answer({ type, id: 1, path: PATH, filename: PATH, url: `file:///${PATH}` }, sender).catch(() => {});
  }
  assert.deepEqual([all.app.files.size, await kept(all)], [0, {}]);
});

test("a finished filesystem: file of a site that the user keeps out stays in the browser", async (t) => {
  const url = "filesystem:https://a.test/temporary/report.zip";
  for (const [settings, files] of [
    [{}, 1],
    [{ notFrom: "b.test" }, 1],
    [{ notFrom: "a.test" }, 0],
    [{ siteRules: { "a.test": { takeOver: false } } }, 0],
  ]) {
    const all = await setup(t);
    all.browser.openTabs.clear();
    // No page has the file any more, so it goes to the app only when it is complete.
    await begin(all, { url, method: "" });
    await all.browser.storage.local.set(settings);
    await complete(all);
    assert.equal(all.app.files.size, files, JSON.stringify(settings));
  }
});
