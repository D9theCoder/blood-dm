import assert from "node:assert/strict";
import { test } from "node:test";
import { connected, determine, fakeApp, fakeBrowser, load, settle, wake } from "./fake.mjs";

const FILE = "https://a.test/files/new/film.zip";
const PAGE = "https://a.test/page";

async function setup(t) {
  const browser = fakeBrowser();
  const app = await fakeApp(t);
  await connected(browser, app);
  browser.openTabs.set(1, { url: PAGE });
  return { browser, app, worker: wake(browser) };
}

/** A link with a `download` attribute, as Chromium reports it: a GET of type "other" without headers. */
async function download({ browser, worker }, { url = FILE, tab = 1, reported = true, referrer = PAGE } = {}) {
  if (reported) await load(worker.sniffer, url, { sent: {}, type: "other", tab, headers: { "Content-Type": "application/zip" } });
  const item = { id: 1, url, finalUrl: url, state: "in_progress", filename: "", referrer };
  await determine({ browser, worker }, item);
  await settle();
}

const sentTo = (app) => Object.fromEntries((app.offered.get(1) ?? app.added.get(1)).headers.map(({ name, value }) => [name, value]));

test("unknown headers are built like the browser builds them", async (t) => {
  const all = await setup(t);
  all.browser.jar = [
    { name: "old", value: "1", path: "/" },
    { name: "session", value: "s", path: "/files", httpOnly: true },
    { name: "deep", value: "d=d", path: "/files/new", secure: true },
    { name: "young", value: "2", path: "/" },
    { name: "", value: "bare", path: "/" },
    { name: "elsewhere", value: "x", path: "/other" },
    { name: "foreign", value: "x", path: "/", domain: "b.test" },
  ];
  await download(all);
  assert.deepEqual(sentTo(all.app), {
    "User-Agent": "Fake/1.0",
    Referer: PAGE,
    Cookie: "deep=d=d; session=s; old=1; young=2; bare",
  });
  assert.deepEqual(all.browser.log, ["pause 1", "cancel 1", "erase 1", "suggest 1"]);
});

test("a secure cookie does not go to an http address", async (t) => {
  const all = await setup(t);
  all.browser.jar = [{ name: "a", value: "1", path: "/", secure: true }];
  await download(all, { url: "http://a.test/film.zip" });
  assert.equal(sentTo(all.app).Cookie, undefined);
});

test("without cookies there is no Cookie, and without a web page no Referer", async (t) => {
  for (const referrer of ["", "about:blank", "file:///C:/page.html"]) {
    const all = await setup(t);
    await download(all, { referrer });
    assert.deepEqual(sentTo(all.app), { "User-Agent": "Fake/1.0" });
  }
});

test("a private window gives its own cookies only", async (t) => {
  const all = await setup(t);
  all.browser.stores = [{ id: "0", tabIds: [1] }, { id: "1", tabIds: [7] }];
  all.browser.jar = [
    { name: "me", value: "normal", path: "/" },
    { name: "me", value: "private", path: "/", store: "1" },
  ];
  await download(all, { tab: 7 });
  assert.equal(sentTo(all.app).Cookie, "me=private");
  assert.deepEqual(all.browser.cookiesAsked, [{ url: FILE, storeId: "1" }]);
});

test("without a certain store the download stays in the browser, untouched", async (t) => {
  const cases = [
    [{ tab: 9 }, () => {}],
    [{ tab: -1 }, () => {}],
    [{}, (browser) => (browser.cookies.getAll = () => Promise.reject(new Error("no access")))],
  ];
  for (const [options, change] of cases) {
    const all = await setup(t);
    change(all.browser);
    await download(all, options);
    assert.deepEqual(all.browser.log, ["suggest 1"]);
    assert.equal(all.app.offered.size, 0);
  }
});

test("a request that nobody reported stays, and so does a form that leads to the file", async (t) => {
  const unreported = await setup(t);
  await download(unreported, { reported: false });
  assert.deepEqual(unreported.browser.log, ["suggest 1"]);

  const form = await setup(t);
  const common = { requestId: "form", tabId: 1, frameId: 0, type: "other", requestHeaders: [] };
  await form.worker.sniffer.sent({ ...common, url: "https://a.test/form", method: "POST" });
  await form.worker.sniffer.sent({ ...common, url: FILE, method: "GET" });
  await download(form, { reported: false });
  assert.deepEqual(form.browser.log, ["suggest 1"]);
  assert.deepEqual([...unreported.browser.cookiesAsked, ...form.browser.cookiesAsked], []);
});

test("known headers need no cookies, and built ones are never stored", async (t) => {
  const all = await setup(t);
  all.browser.jar = [{ name: "session", value: "very-secret", path: "/" }];
  await load(all.worker.sniffer, "https://a.test/known.zip", { sent: { Cookie: "live=1" } });
  assert.deepEqual((await all.worker.sniffer.request("https://a.test/known.zip")).headers, [{ name: "Cookie", value: "live=1" }]);
  assert.deepEqual(all.browser.cookiesAsked, []);
  const { set } = all.browser.storage.session;
  const written = [];
  all.browser.storage.session.set = async (values) => (written.push(JSON.stringify(values)), set(values));
  await download(all);
  await settle();
  assert.match(sentTo(all.app).Cookie, /very-secret/);
  assert.ok(written.length > 0 && !written.join().includes("very-secret"));
  assert.deepEqual([...all.browser.storage.local.values.keys()], ["lastHandover"]);
});

test("a found video without known headers gets them at the button, and keeps those it had", async (t) => {
  const all = await setup(t);
  all.browser.jar = [{ name: "a", value: "1", path: "/" }];
  const url = "https://a.test/film.mp4";
  const headers = { "Content-Type": "video/mp4", "Content-Length": 9e6 };
  await load(all.worker.sniffer, url, { headers, sent: {}, type: "other" });
  assert.deepEqual(await all.worker.requests.answer({ type: "download", tabId: 1, url }), {});
  assert.deepEqual(sentTo(all.app), { "User-Agent": "Fake/1.0", Referer: PAGE, Cookie: "a=1" });
  await load(all.worker.sniffer, url, { headers, sent: { Cookie: "live=1" } });
  await load(all.worker.sniffer, url, { headers, sent: {}, type: "other" });
  assert.deepEqual((await all.worker.sniffer.entries(1))[0].headers, [{ name: "Cookie", value: "live=1" }]);
});
