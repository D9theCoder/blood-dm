import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

/** Loads the real worker with a browser that only counts listeners. Each one needs its own process. */
function listeners(isFirefox) {
  const code = `
    const calls = [];
    const event = (name) => ({ addListener: (_, ...more) => calls.push([name, more.at(-1)]) });
    const storage = { get: async () => ({}), set: async () => {}, remove: async () => {} };
    globalThis.${isFirefox ? "browser" : "chrome"} = {
      storage: { local: storage, session: storage, onChanged: event("storage") },
      tabs: { onUpdated: event("tabs"), onRemoved: event("tabs"), query: async () => [] },
      downloads: { onCreated: event("created"), onChanged: event("changed"), onErased: event("erased"), ${isFirefox ? "" : 'onDeterminingFilename: event("determining")'} },
      alarms: { onAlarm: event("alarm"), get: async () => null, create: async () => {}, clear: async () => {} },
      action: { setBadgeBackgroundColor() {}, setBadgeTextColor() {} },
      runtime: { onMessage: event("message"), onStartup: event("startup"), getURL: (path) => "${isFirefox ? "moz" : "chrome"}-extension://x/" + path },
      webRequest: { onSendHeaders: event("sent"), onHeadersReceived: event("received"), onCompleted: event("completed"), onErrorOccurred: event("failed") },
      scripting: {},
    };
    await import(${JSON.stringify(new URL("../background.js", import.meta.url).href)});
    console.log(JSON.stringify(calls));
  `;
  return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8" }));
}

test("each browser gets its own way to hold a download, at the start of the worker", () => {
  const names = (calls) => calls.map(([name]) => name);
  const chromium = listeners(false);
  assert.ok(names(chromium).includes("determining") && !names(chromium).includes("created"));
  assert.ok(!JSON.stringify(chromium).includes("blocking"));
  // A download can be complete long after this worker has stopped.
  for (const name of ["changed", "erased"]) assert.ok(names(chromium).includes(name) && names(listeners(true)).includes(name));
  const firefox = listeners(true);
  assert.ok(names(firefox).includes("created") && !names(firefox).includes("determining"));
  assert.deepEqual(firefox.filter(([name]) => name === "received").map(([, more]) => more), [["responseHeaders"], ["blocking", "responseHeaders"]]);
});
