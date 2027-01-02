import assert from "node:assert/strict";
import { test } from "node:test";
import { MODIFIER_TTL, Modifiers } from "../src/modifiers.js";
import { saveSettings } from "../src/settings.js";
import { connected, determine, fakeApp, fakeBrowser, load, wake } from "./fake.mjs";

test("Modifiers records bypass/force with bounded TTL and exact URL precedence", () => {
  const mod = new Modifiers();
  mod.record(1, "bypass", "https://a.test/file.zip#part", 1000);
  assert.equal(mod.modeFor(1, ["https://a.test/file.zip"], 1500), "bypass");
  assert.equal(mod.modeFor(1, ["https://a.test/other.zip"], 1500), "bypass");
  assert.equal(mod.modeFor(2, ["https://a.test/other.zip"], 1500), null);
  assert.equal(mod.modeFor(1, ["https://a.test/file.zip"], 1000 + MODIFIER_TTL + 1), null);
});

test("Alt+Click bypass leaves the download to the browser even when takeover is enabled", async (t) => {
  const browser = fakeBrowser();
  const app = await fakeApp(t);
  await connected(browser, app);
  browser.openTabs.set(1, { url: "https://a.test/page" });
  const worker = wake(browser);
  await load(worker.sniffer, "https://a.test/file.zip", { tab: 1, headers: { "content-type": "application/zip" } });

  await worker.requests.answer(
    { type: "modifier-click", mode: "bypass", url: "https://a.test/file.zip" },
    { tab: { id: 1, url: "https://a.test/page" }, frameId: 0, url: "https://a.test/page" },
  );

  await determine({ browser, worker }, {
    id: 10,
    url: "https://a.test/file.zip",
    finalUrl: "https://a.test/file.zip",
    filename: "file.zip",
    mime: "application/zip",
    state: "in_progress",
    totalBytes: 500_000,
  });

  assert.equal(app.offered.size, 0);
  assert.equal(browser.items.get(10)?.state, "in_progress");
});

test("Ctrl+Alt+Click force captures a link even when takeover is disabled or site is excluded", async (t) => {
  const browser = fakeBrowser();
  const app = await fakeApp(t);
  await connected(browser, app);
  browser.openTabs.set(1, { url: "https://blocked.test/page" });
  await saveSettings(browser, { takeOver: false, notFrom: "blocked.test" });
  const worker = wake(browser);

  const res = await worker.requests.answer(
    { type: "modifier-click", mode: "force", url: "https://blocked.test/manual.pdf" },
    { tab: { id: 1, url: "https://blocked.test/page" }, frameId: 0, url: "https://blocked.test/page" },
  );
  assert.deepEqual(res, {});
  assert.equal(app.pages.length, 1);
  assert.equal(app.pages[0].url, "https://blocked.test/manual.pdf");

  // Also verify Takeover itself honors force mode when browser starts a download after Ctrl+Alt+Click.
  await load(worker.sniffer, "https://blocked.test/archive.zip", { tab: 1, headers: { "content-type": "application/zip" } });
  worker.modifiers.record(1, "force", "https://blocked.test/archive.zip", browser.now());
  await determine({ browser, worker }, {
    id: 11,
    url: "https://blocked.test/archive.zip",
    finalUrl: "https://blocked.test/archive.zip",
    filename: "archive.zip",
    mime: "application/zip",
    state: "in_progress",
    totalBytes: 500_000,
  });
  assert.equal(app.offered.size, 1);
});
