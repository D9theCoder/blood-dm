import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (name) => JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), "utf8"));

test("the manifests differ only where the browsers do", () => {
  const { key, minimum_chrome_version, background, ...chromium } = read("manifest.json");
  const { browser_specific_settings, background: scripts, ...firefox } = read("manifest.firefox.json");
  // Only Firefox lets an extension hold an answer, and only there it is needed.
  assert.ok(firefox.permissions.includes("webRequestBlocking") && !chromium.permissions.includes("webRequestBlocking"));
  firefox.permissions = firefox.permissions.filter((name) => name !== "webRequestBlocking");
  assert.deepEqual(firefox, chromium);
  assert.equal(chromium.description, "Send files, videos and downloads from your browser to blood-dm.");
  assert.deepEqual(background, { service_worker: "background.js", type: "module" });
  assert.deepEqual(scripts, { scripts: ["background.js"], type: "module" });
  assert.deepEqual(browser_specific_settings, { gecko: { id: "blood-dm@blood-dm.local", strict_min_version: "121.0" } });
  assert.ok(key && minimum_chrome_version === "120");
});

test("the app and both manifests have one version", () => {
  const app = readFileSync(new URL("../../engine/src/version.blood", import.meta.url), "utf8").match(/^pub const VERSION: str = "([^"]+)"$/m)[1];
  assert.equal(read("manifest.json").version, app);
  assert.equal(read("manifest.firefox.json").version, app);
});

test("the manifest asks for nothing more than it needs", () => {
  const { permissions, host_permissions, content_scripts, commands } = read("manifest.json");
  assert.deepEqual(permissions, ["webRequest", "downloads", "nativeMessaging", "storage", "alarms", "cookies", "scripting", "contextMenus"]);
  assert.deepEqual(host_permissions, ["<all_urls>"]);
  assert.deepEqual(content_scripts, [
    { matches: ["<all_urls>"], js: ["src/overlay.js"], all_frames: true, run_at: "document_idle" },
    { matches: ["<all_urls>"], js: ["src/watcher.js", "src/keeper.js"], all_frames: true, run_at: "document_start", world: "MAIN" },
  ]);
  assert.deepEqual(Object.keys(commands).sort(), ["download-page-links", "toggle-takeover"]);
  for (const name of ["overlay", "watcher", "keeper"]) {
    assert.doesNotMatch(readFileSync(new URL(`../src/${name}.js`, import.meta.url), "utf8"), /^\s*(import|export)\b|innerHTML/m);
  }
  for (const name of ["watcher", "keeper"]) {
    assert.doesNotMatch(readFileSync(new URL(`../src/${name}.js`, import.meta.url), "utf8"), /chrome\.|browser\.|mediaKeys|EME/);
  }
});

test("the app and the native host accept the ids that the manifests give", () => {
  const ipc = readFileSync(new URL("../../ipc/src/ipc.blood", import.meta.url), "utf8");
  const id = (name) => ipc.match(new RegExp(`^pub const ${name}: str = "([^"]+)"$`, "m"))[1];
  const digest = createHash("sha256").update(Buffer.from(read("manifest.json").key, "base64")).digest("hex");
  const letters = [...digest.slice(0, 32)].map((digit) => String.fromCharCode(97 + parseInt(digit, 16)));
  assert.equal(id("EXTENSION_ID"), letters.join(""));
  assert.equal(id("FIREFOX_ID"), read("manifest.firefox.json").browser_specific_settings.gecko.id);
  const linux = readFileSync(new URL("../../tools/linux/register-browsers.sh", import.meta.url), "utf8");
  assert.equal(linux.match(/^CHROMIUM_ID=(.+)$/m)[1], id("EXTENSION_ID"));
  assert.equal(linux.match(/^FIREFOX_ID=(.+)$/m)[1], id("FIREFOX_ID"));
});
