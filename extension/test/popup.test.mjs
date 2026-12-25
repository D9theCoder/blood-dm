import assert from "node:assert/strict";
import { test } from "node:test";
import { PAGE, showCheck, showEntries } from "../src/popup-view.js";
import { codecWords, formatSoundWords, formatVideoWords, kindWords, nameForApp, nameWords, reasonWords, sizeWords } from "../src/words.js";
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
  addEventListener(type, listener) {
    (this.listeners ??= {})[type] = listener;
    if (type === "click") this.click = listener;
  }
  fire(type) {
    return this.listeners?.[type]?.({ type, target: this });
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
const parts = () => ({ title: new Element("h2"), list: new Element("ul"), more: new Element("button"), empty: new Element("p") });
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
  assert.deepEqual(calls.slice(1), [["download", "one", { format: "a" }], ["choose", "one", undefined], ["find", "two", true]]);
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
  app.probes = [{ status: "error", title: "", qualities: [], needs_tool: "", error: "This is a live stream." }];
  assert.deepEqual(await requests.answer({ type: "qualities", tabId: 1 }), {
    error: "This is a live stream.", reason: "none", name: "Film", qualities: [], needsTool: "", picker: null,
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

const zip = (i, more = {}) => ({ url: `https://a.test/${i}.zip`, kind: "file", fileKind: "archive", badge: "ZIP", size: null, extra: false, name: `${i}.zip`, ...more });
const NOTHING = "No downloadable files or media found yet.";

test("the heading counts files, and an empty page has neutral words", () => {
  const shown = parts();
  const say = (entries) => (showEntries(page, shown, entries, actions()), shown.title.textContent);
  assert.equal(say([zip(1)]), "Found 1 file on this page");
  assert.equal(say([zip(1), zip(2), { ...zip(3), extra: true }]), "Found 2 files on this page");
  assert.equal(say([]), "Files on this page");
  assert.ok(!shown.empty.hidden && shown.empty.textContent === NOTHING);
});

test("a file has its badge, its size and one click", async () => {
  const shown = parts();
  const clicked = [];
  showEntries(page, shown, [zip(1, { size: 24 * 1024 * 1024 }), zip(2, { badge: "FILE", fileKind: "file" })], actions({ download: async ({ url }) => (clicked.push(url), {}) }));
  assert.deepEqual(shown.list.find("badge").map(({ textContent }) => textContent), ["ZIP", "FILE"]);
  assert.deepEqual(shown.list.find("kind").map(({ textContent }) => textContent), ["Archive, 24 MB", "File"]);
  await shown.list.querySelector("button").click();
  assert.deepEqual(clicked, ["https://a.test/1.zip"]);
});

test("a long list shows 20 files, and videos do not count for that", () => {
  const shown = parts();
  const video = { url: "v", kind: "video", size: null, extra: false, name: "v" };
  showEntries(page, shown, [video, ...Array.from({ length: 23 }, (_, i) => zip(i))], actions());
  assert.deepEqual([shown.list.children.length, shown.more.textContent, shown.title.textContent], [21, "Show 3 more", "Found 24 files on this page"]);
  shown.more.onclick();
  assert.equal(shown.list.children.length, 24);
  assert.ok(shown.more.hidden);
});

test("the files that the app finds take the place of the page, with a quiet offer for videos", async () => {
  const shown = parts();
  const calls = [];
  const log = (name) => async ({ kind, url }) => (calls.push([name, kind, url]), {});
  const check = (answer) => {
    showEntries(page, shown, [{ kind: PAGE, name: "Page" }], actions({ qualities: async () => answer, download: log("download"), choose: log("choose") }), true);
    return settle();
  };
  await check({ name: "Page", qualities: [], files: [zip(1), zip(2)], needsTool: "yt-dlp" });
  assert.equal(shown.title.textContent, "Found 2 files on this page");
  assert.deepEqual(shown.list.find("name").map(({ textContent }) => textContent).slice(0, 2), ["1.zip", "2.zip"]);
  assert.deepEqual([shown.list.find("error").length, shown.list.find("choose")[0].textContent], [0, "Install yt-dlp for videos on this page"]);
  await shown.list.querySelector("button").click();
  await shown.list.find("choose")[0].click();
  assert.deepEqual(calls, [["download", "file", "https://a.test/1.zip"], ["choose", PAGE, undefined]]);

  await check({ name: "Page", qualities: [], needsTool: "" });
  assert.deepEqual([shown.list.find("error").length, shown.list.find("reason")[0].textContent], [0, NOTHING]);
  assert.equal(shown.title.textContent, "Files on this page");
  assert.ok(!shown.list.find("download")[0].hidden);
});

const PICKER = {
  videos: [
    { id: "v-2160", label: "2160p60 · MP4 (AV1) · ~1.2 GB · video only", sound: false },
    { id: "v-360", label: "360p · MP4 (H.264) · ~15 MB · with sound", sound: true },
  ],
  sounds: [
    { id: "a-251", label: "English · WEBM · ~5 MB" },
    { id: "a-140", label: "English · M4A · ~5 MB" },
  ],
  canMerge: true,
};
const FILM = { name: "The film", qualities: [], needsTool: "", picker: PICKER };

/** Shows one page entry whose answer is `answer` and gives the parts of its picker. */
async function pickerShown(answer) {
  const shown = parts();
  const calls = { download: [], choose: [] };
  showEntries(
    page,
    shown,
    [{ url: "u", kind: "page", size: null, name: "n" }],
    actions({
      qualities: async () => answer,
      download: async (entry, pick) => (calls.download.push(pick), {}),
      choose: async (entry) => (calls.choose.push(entry), {}),
    }),
  );
  await settle();
  const list = shown.list;
  return {
    row: list.children[0],
    list,
    selects: list.all().filter((one) => one.name === "select"),
    box: list.all().find((one) => one.name === "input"),
    button: list.find("picker-download")[0],
    calls,
  };
}

test("the picker shows Video and Sound with None first, the best preselected, and sends the pick", async () => {
  const { row, list, selects, box, button, calls } = await pickerShown(FILM);
  const [video, sound] = selects;
  assert.equal(selects.length, 2);
  assert.deepEqual([video.getAttribute("aria-label"), sound.getAttribute("aria-label")], ["Video", "Sound"]);
  assert.deepEqual(video.children.map((one) => [one.value, one.textContent]), [["", "None"], ["v-2160", PICKER.videos[0].label], ["v-360", PICKER.videos[1].label]]);
  assert.deepEqual(sound.children.map((one) => [one.value, one.textContent]), [["", "None"], ["a-251", PICKER.sounds[0].label], ["a-140", PICKER.sounds[1].label]]);
  assert.deepEqual([video.value, sound.value, Boolean(video.disabled), Boolean(sound.disabled)], ["v-2160", "a-251", false, false]);
  assert.ok(!list.find("pick")[0].hidden && !list.find("pick")[1].hidden);
  assert.deepEqual([box.type, box.checked, box.disabled], ["checkbox", true, false]);
  assert.ok(!list.find("merge")[0].hidden && list.find("merge")[0].children[1].textContent === "Merge into one file");
  assert.ok(list.find("notice")[0].hidden && list.find("install")[0].hidden);
  assert.equal(list.find("choose")[0].textContent, "Choose folder in blood-dm…");
  assert.ok(row.find("download")[0].hidden);
  assert.equal(list.find("picker-download").length, 1);
  assert.equal(button.getAttribute("aria-disabled"), "false");
  assert.equal(button.textContent, "Download");

  await button.click();
  assert.deepEqual(calls.download, [{ video: "v-2160", sound: "a-251", merge: true }]);
  assert.equal(button.textContent, "Started");
  assert.equal(button.getAttribute("aria-disabled"), "true");
  assert.equal(list.find("reason")[0].textContent, "");
});

test("unchecking merge makes two files, and None hides or disables what no longer applies", async () => {
  const { list, selects, box, button, calls } = await pickerShown(FILM);
  const [video, sound] = selects;
  box.checked = false;
  box.fire("change");
  await button.click();
  assert.deepEqual(calls.download, [{ video: "v-2160", sound: "a-251", merge: false }]);

  // A change after Started resets the button.
  sound.value = "";
  sound.fire("change");
  assert.equal(button.textContent, "Download");
  assert.equal(button.getAttribute("aria-disabled"), "false");
  assert.ok(list.find("merge")[0].hidden);
  await button.click();
  assert.deepEqual(calls.download[1], { video: "v-2160", sound: "", merge: false });

  video.value = "";
  video.fire("change");
  assert.equal(button.getAttribute("aria-disabled"), "true");
  await button.click();
  assert.equal(calls.download.length, 2);

  sound.value = "a-140";
  sound.fire("change");
  assert.equal(button.getAttribute("aria-disabled"), "false");
  assert.ok(list.find("merge")[0].hidden);
  await button.click();
  assert.deepEqual(calls.download[2], { video: "", sound: "a-140", merge: false });
});

test("a muxed video disables Sound with Included in video and hides merge, and switching back restores the sound", async () => {
  const { list, selects, box, button, calls } = await pickerShown(FILM);
  const [video, sound] = selects;
  box.checked = false;
  box.fire("change");
  sound.value = "a-140";
  sound.fire("change");
  video.value = "v-360";
  video.fire("change");
  assert.equal(sound.disabled, true);
  assert.deepEqual([sound.value, sound.children[0].textContent], ["", "Included in video"]);
  assert.ok(list.find("merge")[0].hidden);
  await button.click();
  assert.deepEqual(calls.download, [{ video: "v-360", sound: "", merge: false }]);

  video.value = "v-2160";
  video.fire("change");
  assert.equal(sound.disabled, false);
  assert.deepEqual(sound.children.map((one) => one.value), ["", "a-251", "a-140"]);
  assert.equal(sound.value, "a-140");
  assert.ok(!list.find("merge")[0].hidden);
  // Shown again after it was hidden, the checkbox comes back checked.
  assert.equal(box.checked, true);
  await button.click();
  assert.deepEqual(calls.download[1], { video: "v-2160", sound: "a-140", merge: true });
});

test("a picker with only videos or only sounds hides the other half", async () => {
  const onlyVideos = { ...FILM, picker: { videos: PICKER.videos, sounds: [], canMerge: true } };
  const v = await pickerShown(onlyVideos);
  assert.ok(!v.list.find("pick")[0].hidden && v.list.find("pick")[1].hidden);
  assert.ok(v.list.find("merge")[0].hidden && v.list.find("notice")[0].hidden && v.list.find("install")[0].hidden);
  assert.equal(v.box.checked, false);
  await v.button.click();
  assert.deepEqual(v.calls.download, [{ video: "v-2160", sound: "", merge: false }]);

  const onlySounds = { ...FILM, picker: { videos: [], sounds: PICKER.sounds, canMerge: true } };
  const s = await pickerShown(onlySounds);
  assert.ok(s.list.find("pick")[0].hidden && !s.list.find("pick")[1].hidden);
  assert.ok(s.list.find("merge")[0].hidden);
  await s.button.click();
  assert.deepEqual(s.calls.download, [{ video: "", sound: "a-251", merge: false }]);
});

test("without ffmpeg the picker shows a banner, disables merge, and still downloads two files", async () => {
  const { row, list, box, button, calls } = await pickerShown({ ...FILM, picker: { ...PICKER, canMerge: false } });
  const notice = list.find("notice")[0];
  const install = list.find("install")[0];
  assert.ok(!notice.hidden && notice.textContent === "ffmpeg is not installed. Video and sound download as two files.");
  assert.ok(!install.hidden && install.textContent === "Install ffmpeg in blood-dm");
  assert.deepEqual([box.checked, box.disabled], [false, true]);
  assert.ok(!list.find("merge")[0].hidden);
  // The old install line for more qualities is not shown.
  assert.equal(list.find("install").length, 1);
  assert.ok(row.find("download")[0].hidden);
  await button.click();
  assert.deepEqual(calls.download, [{ video: "v-2160", sound: "a-251", merge: false }]);
  await install.click();
  assert.equal(calls.choose.length, 1);

  // No video-only format: merging is not on offer, so the banner would be noise.
  const muxedOnly = { ...FILM, picker: { videos: [PICKER.videos[1]], sounds: PICKER.sounds, canMerge: false } };
  const m = await pickerShown(muxedOnly);
  assert.ok(m.list.find("notice")[0].hidden && m.list.find("install")[0].hidden);
  assert.ok(m.list.find("merge")[0].hidden);
});

test("labels of formats and their codecs", () => {
  assert.deepEqual(
    ["avc1.64002A", "hvc1.1.6", "hev1", "dvh1", "dva1", "vp9", "vp09.00.41.08", "vp8", "av01.0.09M.10", "mp4v.20", "unknown", ""].map(codecWords),
    ["H.264", "HEVC", "HEVC", "HEVC", "HEVC", "VP9", "VP9", "VP8", "AV1", "MPEG-4", "", ""],
  );
  const gb = 1_288_490_189;
  assert.equal(formatVideoWords({ height: 2160, frame_rate: 60, ext: "mp4", codecs: "av01.0.09M.10,mp4a.40.2", size_bytes: gb, sound: false }, { tag: true }), "2160p60 · MP4 (AV1) · ~1.2 GB · video only");
  assert.equal(formatVideoWords({ height: 360, frame_rate: 30, ext: "mp4", codecs: "avc1.42001E,mp4a.40.2", size_bytes: 15 * 1024 * 1024, sound: true }, { tag: true }), "360p · MP4 (H.264) · ~15 MB · with sound");
  assert.equal(formatVideoWords({ height: 720, frame_rate: 24, ext: "webm", codecs: "vp9", size_bytes: 48 * 1024 * 1024, sound: false }), "720p · WEBM (VP9) · ~48 MB");
  assert.equal(formatVideoWords({ height: 0, frame_rate: 0, ext: "", codecs: "", size_bytes: null, sound: false }), "Video");
  assert.equal(formatVideoWords({ height: 1080, frame_rate: 59.94, ext: "mp4", codecs: "weird", size_bytes: 0 }, { tag: true }), "1080p60 · MP4 · video only");
  assert.equal(formatSoundWords({ ext: "m4a", size_bytes: 5 * 1024 * 1024, language: "English" }), "M4A · ~5 MB");
  assert.equal(formatSoundWords({ ext: "m4a", size_bytes: 5 * 1024 * 1024, language: "English" }, { language: true }), "English · M4A · ~5 MB");
  assert.equal(formatSoundWords({ ext: "", size_bytes: null, language: "" }), "Audio");
});
