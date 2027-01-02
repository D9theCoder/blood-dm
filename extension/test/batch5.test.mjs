import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanSubfolder, matchesQuery } from "../src/many.js";
import { connected, fakeApp, fakeBrowser, wake } from "./fake.mjs";

test("matchesQuery filters by plain substring and glob wildcards (* and ?)", () => {
  const pdf = { name: "Annual-Report-2026.pdf", url: "https://files.example/docs/Annual-Report-2026.pdf" };
  const img = { name: "photo_01.jpg", url: "https://cdn.example/gallery/photo_01.jpg" };
  assert.equal(matchesQuery(pdf, ""), true);
  assert.equal(matchesQuery(pdf, "report"), true);
  assert.equal(matchesQuery(pdf, "*.pdf"), true);
  assert.equal(matchesQuery(img, "*.pdf"), false);
  assert.equal(matchesQuery(img, "photo_??.jpg"), true);
  assert.equal(matchesQuery(img, "photo_?.jpg"), false);
  assert.equal(matchesQuery(pdf, "*2026*"), true);
});

test("cleanSubfolder strips path separators, traversal dots, and control chars", () => {
  assert.equal(cleanSubfolder("  Papers 2026  "), "Papers 2026");
  assert.equal(cleanSubfolder("../etc/passwd"), "etcpasswd");
  assert.equal(cleanSubfolder("a\\b:c*d?"), "abcd");
});

test("download-many forwards optional subfolder and paused flags to POST /v1/downloads", async (t) => {
  const browser = fakeBrowser();
  const app = await fakeApp(t);
  await connected(browser, app);
  browser.openTabs.set(1, { url: "https://gallery.test/", title: "Gallery" });
  const { requests } = wake(browser);
  const sender = { id: "own", frameId: 0, url: "https://gallery.test/", tab: { id: 1, url: "https://gallery.test/" } };
  await requests.answer(
    {
      type: "overlay-files",
      files: [
        { url: "https://gallery.test/a.jpg", name: "a.jpg", label: "" },
        { url: "https://gallery.test/b.jpg", name: "b.jpg", label: "" },
      ],
    },
    sender,
  );
  const res = await requests.answer(
    {
      type: "download-many",
      tabId: 1,
      urls: ["https://gallery.test/a.jpg", "https://gallery.test/b.jpg"],
      subfolder: "Gallery",
      paused: true,
    },
    {},
  );
  assert.deepEqual(res, { sent: 2 });
  assert.equal(app.added.get(1).subfolder, "Gallery");
  assert.equal(app.added.get(1).paused, true);
  assert.equal(app.added.get(2).subfolder, "Gallery");
  assert.equal(app.added.get(2).paused, true);
});

test("popup can read live app-status, focus the app, and toggle speed limiter, while pages cannot", async (t) => {
  const browser = fakeBrowser();
  const app = await fakeApp(t);
  await connected(browser, app);
  app.appStatus = {
    active: 1,
    queued: 2,
    bps: 2_500_000,
    limiter: false,
    limit_bps: 1_048_576,
    items: [{ name: "ubuntu.iso", state: "active", done: 500, size: 1000, bps: 2_500_000 }],
  };
  const { requests } = wake(browser);

  // Popup gets status, focus, and limiter control.
  const st = await requests.answer({ type: "app-status" }, {});
  assert.equal(st.active, 1);
  assert.equal(st.queued, 2);
  assert.equal(st.items[0].name, "ubuntu.iso");

  const foc = await requests.answer({ type: "app-focus" }, {});
  assert.deepEqual(foc, {});
  assert.equal(app.focused, 1);

  const lim = await requests.answer({ type: "app-limiter", on: true }, {});
  assert.equal(lim.limiter, true);

  // Untrusted web page sender is refused for all three!
  const pageSender = { id: "own", frameId: 0, url: "https://evil.test/", tab: { id: 1, url: "https://evil.test/" } };
  assert.equal(await requests.answer({ type: "app-status" }, pageSender), null);
  assert.equal(await requests.answer({ type: "app-focus" }, pageSender), null);
  assert.equal(await requests.answer({ type: "app-limiter", on: false }, pageSender), null);
  assert.equal(app.focused, 1);
});
