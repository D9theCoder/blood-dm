import assert from "node:assert/strict";
import { test } from "node:test";
import { PAGE, showCheck, showEntries } from "../src/popup-view.js";
import { kindWords, nameForApp, nameWords, reasonWords, sizeWords } from "../src/words.js";
import { connected, fakeApp, fakeBrowser, load, settle, wake } from "./fake.mjs";

class Element {
  constructor(name) {
    this.name = name;
    this.children = [];
    this.attributes = {};
    this.hidden = false;
  }
  set innerHTML(_) {
    throw new Error("innerHTML is forbidden");
  }
  setAttribute(name, value) {
    this.attributes[name] = value;
  }
  getAttribute(name) {
    return this.attributes[name] ?? null;
  }
  append(...children) {
    this.children.push(...children);
  }
  replaceChildren(...children) {
    this.children = children;
  }
  addEventListener(_, listener) {
    this.click = listener;
  }
  find(className) {
    return this.all().filter((element) => element.className?.split(" ").includes(className));
  }
  querySelector(name) {
    return this.all().find((element) => element.name === name);
  }
  focus() {
    this.focused = true;
  }
  all() {
    return this.children.flatMap((child) => [child, ...child.all()]);
  }
}

const page = { createElement: (name) => new Element(name) };
const parts = () => ({ list: new Element("ul"), more: new Element("button"), empty: new Element("p") });
const actions = (more = {}) => ({ download: async () => ({}), choose: async () => ({}), qualities: async () => null, ...more });
const NASTY = "<img src=x onerror=alert(1)>";

test("strange names stay text", () => {
  const shown = parts();
  showEntries(page, shown, [{ url: "https://a.test/a", kind: "video", size: 9e6, name: NASTY }], actions());
  const all = shown.list.all();
  const name = all.find((element) => element.className === "name");
  assert.equal(name.textContent, NASTY);
  assert.equal(name.title, NASTY);
  assert.ok(!all.some((element) => element.name === "img"));
});

test("the parts wait behind one button, which gives the focus on", () => {
  const shown = parts();
  const entry = (name, extra) => ({ url: name, kind: "playlist", size: null, extra, name });
  showEntries(page, shown, [entry("a", true), entry("b", true), entry("c", false)], actions());
  assert.equal(shown.list.children.length, 1);
  assert.equal(shown.more.textContent, "Show 2 more");
  shown.more.onclick();
  assert.equal(shown.list.children.length, 3);
  assert.ok(shown.more.hidden && shown.list.children[1].querySelector("button").focused);
});

test("nothing found", () => {
  const shown = parts();
  showEntries(page, shown, [], actions());
  assert.ok(shown.list.hidden && shown.more.hidden && !shown.empty.hidden);
});

test("the button says what happened and sends once", async () => {
  const answers = [{ error: "busy" }, {}];
  let asked = 0;
  const shown = parts();
  showEntries(page, shown, [{ url: "a", kind: "audio", size: 9e6, name: "a" }], actions({ download: async () => (asked++, answers.shift()) }));
  const button = shown.list.querySelector("button");
  const reason = shown.list.all().find((element) => element.className.startsWith("reason"));
  await button.click();
  assert.equal(button.textContent, "Download");
  assert.equal(reason.textContent, reasonWords("busy"));
  await button.click();
  await button.click();
  assert.equal(button.textContent, "Started");
  assert.equal(reason.textContent, "");
  assert.equal(asked, 2);
});

test("the first page or playlist gets its qualities at once, and the others after a click", async () => {
  const shown = parts();
  const calls = [];
  const found = { name: "The film", qualities: [{ format: "v", label: "1080p MP4", words: "~48 MB" }, { format: "a", label: "Audio M4A", words: "" }], needsTool: "" };
  const entry = (url, kind) => ({ url, kind, size: null, extra: false, name: url });
  const log = (name, answer) => async ({ url }, more) => (calls.push([name, url, more]), answer);
  showEntries(page, shown, [entry("one", "page"), entry("two", "playlist")], actions({ qualities: log("find", found), download: log("download", {}), choose: log("choose", {}) }));
  await settle();
  const [one, two] = shown.list.children;
  assert.deepEqual(calls, [["find", "one", false]]);
  assert.equal(one.find("name")[0].textContent, "The film");
  const words = one.find("quality").map((button) => button.children.map(({ textContent }) => textContent).join(" ").trim());
  assert.deepEqual(words, ["1080p MP4 · ~48 MB", "Audio M4A"]);
  assert.ok(one.find("download")[0].hidden && two.find("quality").length === 0);

  await one.find("quality")[1].click();
  await one.find("quality")[1].click();
  assert.equal(one.find("quality")[1].find("state")[0].textContent, "Started");
  await one.find("choose")[0].click();
  await two.find("download")[0].click();
  assert.deepEqual(calls.slice(1), [["download", "one", "a"], ["choose", "one", undefined], ["find", "two", true]]);
  assert.equal(two.find("quality").length, 2);
});

test("a closed app waits for a click, a missing program and an error say what to do", async () => {
  const show = async (answer) => {
    const shown = parts();
    showEntries(page, shown, [{ url: "u", kind: "page", size: null, name: "n" }], actions({ qualities: async () => answer }));
    await settle();
    return shown.list;
  };
  const closed = await show(null);
  assert.ok(!closed.find("download")[0].hidden && closed.find("reason")[0].textContent === "");
  const missing = await show({ qualities: [], needsTool: "yt-dlp" });
  assert.equal(missing.find("reason")[0].textContent, "This video needs yt-dlp, free software.");
  assert.equal(missing.find("install")[0].textContent, "Install yt-dlp in blood-dm");
  const broken = await show({ error: "This is a live stream.", qualities: [], needsTool: "" });
  assert.equal(broken.find("error")[0].textContent, "This is a live stream.");
  assert.deepEqual([broken.find("download")[0].textContent, broken.find("choose")[0].textContent], ["Try again", "Open in blood-dm"]);
});

test("a page without a known video can be checked by the app", async (t) => {
  const check = new Element("button");
  let asked = 0;
  showCheck(check, false, () => asked++);
  assert.ok(check.hidden);
  showCheck(check, true, () => asked++);
  assert.ok(!check.hidden);
  check.onclick();
  assert.ok(check.hidden && asked === 1);
  const shown = parts();
  const starts = [];
  showEntries(page, shown, [{ kind: PAGE, name: "Film" }], actions({ qualities: async (_, start) => (starts.push(start), null) }), true);
  assert.deepEqual(starts, [true]);

  const browser = fakeBrowser();
  const app = await fakeApp(t);
  await connected(browser, app);
  browser.jar = [{ name: "s", value: "1", path: "/" }];
  browser.openTabs.set(1, { url: "https://a.test/videos/5/#top", title: "Film" });
  const { requests } = wake(browser);
  assert.deepEqual(await requests.answer({ type: "choose", tabId: 1 }), {});
  const url = "https://a.test/videos/5/";
  const headers = [{ name: "User-Agent", value: "Fake/1.0" }, { name: "Referer", value: url }, { name: "Cookie", value: "s=1" }];
  const handoff = { url, page_url: url, file_name: "Film", headers, stream: false };
  assert.deepEqual(app.pages, [handoff]);
  app.probes = [{ status: "error", title: "", qualities: [], needs_tool: "", error: "There is no video on this page." }];
  assert.deepEqual(await requests.answer({ type: "qualities", tabId: 1 }), {
    error: "There is no video on this page.", reason: "none", name: "Film", qualities: [], needsTool: "",
  });
  assert.deepEqual(app.probed, [{ ...handoff, title: "Film" }]);
  browser.openTabs.set(2, { url: "chrome://settings/" });
  for (const tabId of [2, 3]) assert.deepEqual(await requests.answer({ type: "choose", tabId }), { error: "bad_address" });
  assert.equal(await requests.answer({ type: "choose", tabId: 1 }, { tab: { id: 1, url }, url, frameId: 0 }), null);
  assert.equal(app.pages.length, 1);
});

test("words", () => {
  assert.equal(sizeWords(24 * 1024 * 1024 + 9), "24 MB");
  assert.equal(sizeWords(1.96 * 1024 ** 3), "1.9 GB");
  assert.equal(kindWords({ kind: "video", size: 24 * 1024 * 1024 }), "Video, 24 MB");
  assert.equal(kindWords({ kind: "playlist", size: null }), "Video");
  assert.equal(kindWords({ kind: "audio", size: null }), "Sound");
  const file = { kind: "video", type: "video/mp4", url: "https://a.test/my%20film.mp4?x=1" };
  assert.equal(nameWords(file, "Page"), "my film.mp4");
  assert.equal(nameForApp(file, "Page"), "my film.mp4");
  const list = { kind: "playlist", url: "https://a.test/master.m3u8" };
  assert.equal(nameWords(list, "Page"), "Page");
  assert.equal(nameForApp(list, "Page"), "Page");
  assert.equal(nameWords(list, ""), "a.test");
  assert.equal(nameForApp(list, ""), null);
  const playback = { kind: "audio", type: "audio/mp4", url: "https://r.googlevideo.com/videoplayback?a=1" };
  assert.equal(nameWords(playback, "Song"), "Song");
  assert.equal(nameForApp(playback, "Song"), "Song.m4a");
});

test("the popup sends a playlist with its live headers and shows no headers itself", async (t) => {
  const browser = fakeBrowser();
  const app = await fakeApp(t);
  await connected(browser, app);
  browser.openTabs.set(1, { url: "https://a.test/page", title: NASTY });
  await browser.storage.local.set({ takeOver: false, smallerThan: 100, notFrom: "a.test" });
  const { sniffer, requests } = wake(browser);
  const url = "https://a.test/master.m3u8";
  await load(sniffer, url, { headers: { "Content-Type": "application/x-mpegurl" }, sent: { Cookie: "a=1" } });
  assert.deepEqual(await requests.answer({ type: "list", tabId: 1 }), [{ url, kind: "playlist", size: null, extra: false, name: NASTY }]);
  assert.equal(await requests.answer({ type: "state" }), "ready");
  assert.deepEqual(await requests.answer({ type: "download", tabId: 1, url }), {});
  assert.deepEqual(app.added.get(1), {
    url,
    page_url: "https://a.test/page",
    file_name: NASTY,
    headers: [{ name: "Cookie", value: "a=1" }],
    stream: true,
  });
  assert.equal(browser.alarmsSet.size, 1);
  app.status = 503;
  assert.deepEqual(await requests.answer({ type: "download", tabId: 1, url }), { error: "busy" });
  assert.deepEqual(await requests.answer({ type: "download", tabId: 1, url: "https://a.test/no" }), { error: "gone" });
  await settle();
});

test("the state of the app", async () => {
  const browser = fakeBrowser();
  const { requests } = wake(browser);
  assert.equal(await requests.answer({ type: "state" }), "not_installed");
  browser.native = () => ({ error: "not_running" });
  assert.equal(await requests.answer({ type: "state" }), "closed");
  assert.deepEqual(browser.nativeCalls.map(({ start }) => start), [false, false]);
});
