import assert from "node:assert/strict";
import test from "node:test";
import { App, isNewerVersion } from "../src/app.js";
import { connected, fakeApp, fakeBrowser } from "./fake.mjs";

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
