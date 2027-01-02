import assert from "node:assert/strict";
import { test } from "node:test";
import { extractLinksFromSelection, MAX_SELECTION_LINKS, MENU_IDS, OPEN_MANY_KEY } from "../src/menus.js";
import { readSettings } from "../src/settings.js";
import { connected, fakeApp, fakeBrowser, wake } from "./fake.mjs";

test("extractLinksFromSelection collects both DOM hrefs and plain-text URLs cleanly", () => {
  const urls = extractLinksFromSelection(
    "Check https://cdn.test/file1.zip, and (https://cdn.test/file2.tar.gz). Also javascript:alert(1) and ftp://nope.test/x.",
    ["/rel/item.pdf#page=2", "https://cdn.test/file1.zip#dup", "#anchor"],
    "https://docs.test/dir/index.html",
  );
  assert.deepEqual(urls, [
    "https://docs.test/rel/item.pdf",
    "https://cdn.test/file1.zip",
    "https://cdn.test/file2.tar.gz",
  ]);
});

test("extractLinksFromSelection respects MAX_SELECTION_LINKS budget", () => {
  const hrefs = Array.from({ length: MAX_SELECTION_LINKS + 25 }, (_, i) => `https://a.test/f${i}.zip`);
  const urls = extractLinksFromSelection("", hrefs, "https://a.test/");
  assert.equal(urls.length, MAX_SELECTION_LINKS);
});

test("Menus.register creates link, media, selection, and page context menus", async () => {
  const browser = fakeBrowser();
  const { menus } = wake(browser);
  await menus.register();
  assert.deepEqual(
    browser.menuItems.map(({ id, contexts }) => ({ id, contexts })),
    [
      { id: MENU_IDS.link, contexts: ["link"] },
      { id: MENU_IDS.media, contexts: ["image", "video", "audio"] },
      { id: MENU_IDS.selection, contexts: ["selection"] },
      { id: MENU_IDS.page, contexts: ["page"] },
    ],
  );
});

test("right-clicking a link or media sends it with live headers to blood-dm", async (t) => {
  const browser = fakeBrowser();
  const app = await fakeApp(t);
  await connected(browser, app);
  browser.openTabs.set(1, { url: "https://a.test/page" });
  browser.jar.push({ domain: "a.test", path: "/", name: "sid", value: "xyz", secure: true });
  const { menus } = wake(browser);

  const linkRes = await menus.onClick(
    { menuItemId: MENU_IDS.link, linkUrl: "https://a.test/files/app.zip#top", pageUrl: "https://a.test/page" },
    { id: 1, url: "https://a.test/page" },
  );
  assert.deepEqual(linkRes, {});
  assert.equal(app.pages.length, 1);
  assert.equal(app.pages[0].url, "https://a.test/files/app.zip");
  assert.equal(app.pages[0].file_name, "app.zip");
  assert.ok(app.pages[0].headers.some((h) => h.name === "Cookie" && h.value === "sid=xyz"));

  const mediaRes = await menus.onClick(
    { menuItemId: MENU_IDS.media, srcUrl: "https://a.test/img/hero.png", pageUrl: "https://a.test/page" },
    { id: 1, url: "https://a.test/page" },
  );
  assert.deepEqual(mediaRes, {});
  assert.equal(app.pages.length, 2);
  assert.equal(app.pages[1].url, "https://a.test/img/hero.png");
  assert.equal(app.pages[1].file_name, "hero.png");
});

test("right-clicking a selection with multiple links queues each in order", async (t) => {
  const browser = fakeBrowser();
  const app = await fakeApp(t);
  await connected(browser, app);
  browser.openTabs.set(1, { url: "https://a.test/list" });
  const { menus } = wake(browser);

  const res = await menus.onClick(
    {
      menuItemId: MENU_IDS.selection,
      selectionText: "Grab https://a.test/one.zip and https://a.test/two.zip!",
      pageUrl: "https://a.test/list",
    },
    { id: 1, url: "https://a.test/list" },
  );
  assert.deepEqual(res, { sent: 2 });
  assert.deepEqual(
    [...app.added.values()].map((d) => d.url),
    ["https://a.test/one.zip", "https://a.test/two.zip"],
  );
});

test("page context menu opens popup multi-file picker and falls back to openPage when openPopup is unavailable", async (t) => {
  const browser = fakeBrowser();
  const app = await fakeApp(t);
  await connected(browser, app);
  browser.openTabs.set(1, { url: "https://a.test/gallery" });
  const { menus } = wake(browser);

  const opened = await menus.onClick({ menuItemId: MENU_IDS.page, pageUrl: "https://a.test/gallery" }, { id: 1, url: "https://a.test/gallery" });
  assert.deepEqual(opened, { opened: true });
  assert.equal(browser.popupsOpened, 1);
  assert.equal((await browser.storage.session.get(OPEN_MANY_KEY))[OPEN_MANY_KEY], 1);

  browser.action.openPopup = async () => {
    throw new Error("not supported");
  };
  const fallback = await menus.onClick({ menuItemId: MENU_IDS.page, pageUrl: "https://a.test/gallery" }, { id: 1, url: "https://a.test/gallery" });
  assert.deepEqual(fallback, {});
  assert.equal(app.pages.length, 1);
  assert.equal(app.pages[0].url, "https://a.test/gallery");
});

test("commands toggle takeover and trigger page grabber", async (t) => {
  const browser = fakeBrowser();
  const app = await fakeApp(t);
  await connected(browser, app);
  browser.openTabs.set(1, { url: "https://a.test/files", active: true });
  const { menus } = wake(browser);

  const first = await menus.onCommand("toggle-takeover");
  assert.deepEqual(first, { takeOver: false });
  assert.equal((await readSettings(browser)).takeOver, false);

  const second = await menus.onCommand("toggle-takeover");
  assert.deepEqual(second, { takeOver: true });
  assert.equal((await readSettings(browser)).takeOver, true);

  const grab = await menus.onCommand("download-page-links");
  assert.deepEqual(grab, { opened: true });
  assert.equal(browser.popupsOpened, 1);
});
