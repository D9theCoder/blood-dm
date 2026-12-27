import assert from "node:assert/strict";
import test from "node:test";
import { App, isNewerVersion } from "../src/app.js";
import { connected, determine, fakeApp, fakeBrowser, load, until, wake } from "./fake.mjs";

test("isNewerVersion compares semantic versions numerically", () => {
  assert.equal(isNewerVersion("0.10.0", "0.9.0"), true);
  assert.equal(isNewerVersion("0.9.1", "0.9.0"), true);
  assert.equal(isNewerVersion("v1.0.0", "0.99.99"), true);
  assert.equal(isNewerVersion("0.9.0", "0.9.0"), false);
  assert.equal(isNewerVersion("0.8.9", "0.9.0"), false);
  assert.equal(isNewerVersion("invalid", "0.9.0"), false);
  assert.equal(isNewerVersion(undefined, "0.9.0"), false);
});

test("extension reloads once when desktop app reports a newer version", async (t) => {
  const server = await fakeApp(t);
  server.version = "0.10.0";
  const browser = fakeBrowser();
  browser.manifestVersion = "0.9.0";
  await connected(browser, server);
  const app = new App(browser);

  assert.equal(await app.state(), "ready");
  assert.equal(browser.reloads, 1);

  // Calling state() again for the same app version must not reload in a loop.
  assert.equal(await app.state(), "ready");
  assert.equal(browser.reloads, 1);
});

test("extension does not reload when desktop app version matches or is older", async (t) => {
  const server = await fakeApp(t);
  server.version = "0.9.0";
  const browser = fakeBrowser();
  browser.manifestVersion = "0.9.0";
  await connected(browser, server);
  const app = new App(browser);

  assert.equal(await app.state(), "ready");
  assert.equal(browser.reloads, 0);

  server.version = "0.8.0";
  assert.equal(await app.state(), "ready");
  assert.equal(browser.reloads, 0);
});

const SETTINGS = { changed: 0, take_over: true, floating_button: true, smaller_than: 0, not_from: "", hidden_on: "" };

/** An app of `version`, and a browser that empties the storage of the session with a reload, as real ones do. */
async function updated(t, version) {
  const server = await fakeApp(t);
  Object.assign(server, { version, settings: SETTINGS });
  const browser = fakeBrowser();
  browser.runtime.reload = () => {
    browser.reloads++;
    browser.storage.session.values.clear();
  };
  await connected(browser, server);
  return { server, browser };
}

test("a reload that empties the session does not lead to a second one for the same version", async (t) => {
  const { server, browser } = await updated(t, "0.10.0");
  for (let start = 0; start < 4; start++) {
    assert.equal(await new App(browser).state(), "ready");
    assert.equal(browser.reloads, 1, `start ${start}`);
  }
  assert.equal(browser.storage.session.values.has("reloadedForVersion"), false);
  assert.equal(browser.storage.local.values.get("reloadedForVersion"), "0.10.0");

  server.version = "0.11.0";
  for (let start = 0; start < 3; start++) await new App(browser).state();
  assert.equal(browser.reloads, 2);

  // The files in the folder are new now.
  browser.manifestVersion = "0.11.0";
  await new App(browser).state();
  assert.equal(browser.reloads, 2);
});

test("the settings in the background bring the reload too, once", async (t) => {
  const { server, browser } = await updated(t, "0.10.0");
  for (let start = 0; start < 3; start++) {
    await wake(browser).sync.run();
    assert.equal(browser.reloads, 1);
  }
  assert.equal(server.calls.includes("GET /v1/ping"), false);
  assert.equal(server.synced.length, 3);
});

test("answers at the same time bring one reload", async (t) => {
  const { browser } = await updated(t, "0.10.0");
  const { app, sync } = wake(browser);
  await Promise.all([app.state(), sync.run(), app.state(), app.state()]);
  assert.equal(browser.reloads, 1);
});

test("the reload waits while the app has a download of the browser, and comes after that", async (t) => {
  const { server, browser } = await updated(t, "0.10.0");
  const worker = wake(browser);
  let state = "waiting";
  server.states = () => state;
  browser.openTabs.set(1, { url: "https://a.test/page", title: "Page" });
  const url = "https://a.test/film.zip";
  await load(worker.sniffer, url, { type: "main_frame", headers: { "Content-Type": "application/zip" } });
  const going = determine({ browser, worker }, { id: 1, url, finalUrl: url, state: "in_progress", filename: "" });
  await until(() => server.offered.size === 1);
  await worker.app.state();
  assert.equal(browser.reloads, 0);
  assert.equal(browser.storage.local.values.has("reloadedForVersion"), false);
  state = "taken";
  await going;
  await until(async () => (await worker.app.state(), browser.reloads === 1));
  assert.ok(browser.log.includes("cancel 1"));
});

test("without a memory that stays there is no reload, and the answer still counts", async (t) => {
  const { browser } = await updated(t, "0.10.0");
  browser.storage.local.set = async () => {
    throw new Error("QuotaExceededError");
  };
  const app = new App(browser);
  assert.equal(await app.state(), "ready");
  assert.equal(await app.state(), "ready");
  assert.equal(browser.reloads, 0);
});
