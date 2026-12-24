import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (name) => JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), "utf8"));

test("the manifests differ only where the browsers do", () => {
  const { key, minimum_chrome_version, background, ...chromium } = read("manifest.json");
  const { browser_specific_settings, background: scripts, ...firefox } = read("manifest.firefox.json");
  assert.deepEqual(firefox, chromium);
  assert.deepEqual(background, { service_worker: "background.js", type: "module" });
  assert.deepEqual(scripts, { scripts: ["background.js"], type: "module" });
  assert.deepEqual(browser_specific_settings, { gecko: { id: "blood-dm@blood-dm.local", strict_min_version: "121.0" } });
  assert.ok(key && minimum_chrome_version === "120");
});

test("the manifest asks for nothing more than it needs", () => {
  const { permissions, host_permissions, content_scripts } = read("manifest.json");
  assert.deepEqual(permissions, ["webRequest", "downloads", "nativeMessaging", "storage", "alarms", "cookies"]);
  assert.deepEqual(host_permissions, ["<all_urls>"]);
  assert.equal(content_scripts, undefined);
});
