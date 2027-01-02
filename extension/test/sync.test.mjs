import assert from "node:assert/strict";
import { test } from "node:test";
import { CHANGED, readSettings, saveSettings } from "../src/settings.js";
import { connected, determine, fakeApp, fakeBrowser, load, settle, wake } from "./fake.mjs";

const FRESH = { changed: 0, take_over: true, floating_button: true, smaller_than: 0, not_from: "", hidden_on: "", skip_extensions: "", site_rules: "" };

async function setup(t, settings = FRESH) {
  const browser = fakeBrowser();
  const app = await fakeApp(t);
  app.settings = { ...settings };
  await connected(browser, app);
  browser.openTabs.set(1, { url: "https://a.test/page", title: "Page" });
  return { ...wake(browser), browser, app };
}

test("the newer change wins, from whatever side it comes", async (t) => {
  const { browser, app, sync } = await setup(t);
  await sync.run();
  assert.deepEqual(await browser.storage.local.get(null), {});
  assert.deepEqual(app.synced, [FRESH]);

  await saveSettings(browser, { floatingButton: false, notFrom: "a.test\nb.test\n", smallerThan: 0.5, skipExtensions: "pdf, ics", siteRules: { "docs.test": { takeOver: false, smallerThan: 5 } } });
  await sync.run();
  const mine = {
    changed: browser.time,
    take_over: true,
    floating_button: false,
    smaller_than: 0.5,
    not_from: "a.test\nb.test\n",
    hidden_on: "",
    skip_extensions: "pdf, ics",
    site_rules: '{"docs.test":{"takeOver":false,"smallerThan":5}}',
  };
  assert.deepEqual(app.settings, mine);

  app.settings = { ...mine, changed: mine.changed + 5, take_over: false, hidden_on: "c.test", skip_extensions: "pdf, csv", site_rules: '{"vid.test":{"floatingButton":false}}' };
  await sync.run();
  const { takeOver, hiddenOn, notFrom, skipExtensions, siteRules } = await readSettings(browser);
  assert.deepEqual([takeOver, hiddenOn, notFrom, skipExtensions, siteRules], [false, "c.test", "a.test\nb.test\n", "pdf, csv", { "vid.test": { floatingButton: false } }]);

  // What came from the app goes back unchanged, and nothing swings between the two.
  const before = await browser.storage.local.get(null);
  for (let i = 0; i < 3; i++) await sync.run();
  assert.deepEqual(await browser.storage.local.get(null), before);
  assert.equal(app.settings.changed, mine.changed + 5);
  // The clock of the browser stands before the last change of the app, and a new change here counts all the same.
  await saveSettings(browser, { takeOver: true });
  await sync.run();
  assert.ok(app.settings.take_over && app.settings.changed === mine.changed + 6);
});

test("settings from before the app knew them go to the app, untouched ones do not", async (t) => {
  const { browser, app, sync } = await setup(t);
  await browser.storage.local.set({ hiddenOn: "a.test", takeOver: true });
  await sync.run();
  assert.deepEqual([app.settings.changed, app.settings.hidden_on], [1, "a.test"]);

  const other = await setup(t, { ...FRESH, changed: 7, floating_button: false });
  await other.browser.storage.local.set({ takeOver: true });
  await other.sync.run();
  assert.equal((await readSettings(other.browser)).floatingButton, false);
});

test("a closed or older app and a strange answer change nothing, and the app is not asked all the time", async (t) => {
  const browser = fakeBrowser();
  browser.native = () => ({ error: "not_running" });
  const { sync } = wake(browser);
  await saveSettings(browser, { takeOver: false });
  for (let i = 0; i < 5; i++) await sync.soon();
  assert.deepEqual(browser.nativeCalls.map(({ start }) => start), [false]);
  assert.equal((await readSettings(browser)).takeOver, false);
  // The worker of the extension sleeps and wakes, and remembers when it asked.
  await wake(browser).sync.soon();
  assert.equal(browser.nativeCalls.length, 1);

  const app = await fakeApp(t);
  browser.native = () => ({ port: app.port, token: app.token });
  browser.time += 60_000;
  await sync.soon();
  assert.equal(app.synced.length, 0);
  app.settings = { ...FRESH, changed: browser.time * 2, take_over: "yes" };
  browser.time += 60_000;
  await sync.soon();
  assert.equal(app.synced.length, 1);
  assert.equal((await readSettings(browser)).takeOver, false);
  app.settings = { ...FRESH };
  browser.time += 60_000;
  await sync.soon();
  await sync.soon();
  assert.equal(app.synced.length, 2);
  assert.equal(app.settings.take_over, false);
});

test("a change during the question is not lost", async (t) => {
  const { browser, app, sync } = await setup(t, { ...FRESH, changed: 5, hidden_on: "old.test" });
  const { fetch } = browser;
  let first = true;
  browser.fetch = async (...request) => {
    const answer = await fetch(...request);
    if (first) await saveSettings(browser, { hiddenOn: "new.test" });
    first = false;
    return answer;
  };
  await Promise.all([sync.run(), sync.run()]);
  assert.equal((await readSettings(browser)).hiddenOn, "new.test");
  assert.equal(app.settings.hidden_on, "new.test");
  assert.equal((await browser.storage.local.get(CHANGED))[CHANGED], app.settings.changed);
});

test("many letters are one question", async (t) => {
  const { browser, app, sync } = await setup(t);
  const typed = [];
  for (const text of ["a", "a.", "a.t", "a.test"]) {
    await saveSettings(browser, { notFrom: text });
    typed.push(sync.changed());
  }
  await Promise.all(typed);
  assert.deepEqual(app.synced.map(({ not_from }) => not_from), ["a.test"]);
});

test("a switch in the app counts for the next download and for the button on videos", async (t) => {
  const { browser, app, sniffer, takeover, requests } = await setup(t, { ...FRESH, changed: 5, take_over: false, floating_button: false });
  const url = "https://a.test/film.zip";
  await load(sniffer, url, { type: "main_frame", headers: { "Content-Type": "application/zip" } });
  const item = (id) => ({ id, url, finalUrl: url, state: "in_progress", filename: "" });
  // The first one does not wait for the settings of the app, and the next one has them.
  await determine({ browser, worker: { takeover } }, item(1));
  for (let i = 0; i < 20 && (await readSettings(browser)).takeOver; i++) await settle();
  browser.log.length = 0;
  await determine({ browser, worker: { takeover } }, item(2));
  assert.deepEqual(browser.log, ["suggest 2"]);
  assert.equal(app.offered.size, 1);
  const sender = { id: "own", frameId: 0, url: "https://a.test/page", tab: { id: 1, url: "https://a.test/page" } };
  assert.deepEqual(await requests.answer({ type: "overlay-state" }, sender), { show: false });

  app.settings = { ...app.settings, changed: 6, floating_button: true };
  assert.equal(await requests.answer({ type: "state" }), "ready");
  for (let i = 0; i < 20 && !(await readSettings(browser)).floatingButton; i++) await settle();
  assert.deepEqual(await requests.answer({ type: "overlay-state" }, sender), { show: true });
  await requests.answer({ type: "overlay-hide" }, sender);
  assert.ok((await browser.storage.local.get(CHANGED))[CHANGED] > 6);
});
