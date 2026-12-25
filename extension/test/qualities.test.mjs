import assert from "node:assert/strict";
import { test } from "node:test";
import { connected, fakeApp, fakeBrowser, load, wake } from "./fake.mjs";

const WATCH = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const quality = (format_id, label, more = {}) => ({
  id: "0", label, height: 1080, ext: "mp4", size_bytes: 48 * 1024 * 1024, format_id, url: "https://secret.test/x", is_audio: false, title: "Film", ...more,
});
const READY = {
  status: "ready",
  title: "The film",
  qualities: [quality("v-1080", "1080p"), quality("a-1", "Audio", { height: 0, ext: "m4a", size_bytes: null, is_audio: true })],
  needs_tool: "",
  error: "",
};
const WORKING = { status: "working", title: "", qualities: [], needs_tool: "", error: "" };
const SHOWN = [{ format: "v-1080", label: "1080p MP4", words: "~48 MB" }, { format: "a-1", label: "Audio M4A", words: "" }];
const PICK = {
  videos: [
    { id: "v-2160", height: 2160, frame_rate: 60.0, ext: "mp4", codecs: "av01.0.09M.10", bandwidth: 8_500_000, size_bytes: 1_288_490_189, sound: false, language: "" },
    { id: "v-360", height: 360, frame_rate: 30.0, ext: "mp4", codecs: "avc1.42001E,mp4a.40.2", bandwidth: 700_000, size_bytes: 15 * 1024 * 1024, sound: true, language: "" },
    { id: "v-720", height: 720, frame_rate: 30.0, ext: "webm", codecs: "vp9", bandwidth: 2_500_000, size_bytes: 48 * 1024 * 1024, sound: false, language: "" },
  ],
  sounds: [
    { id: "a-251", height: 0, frame_rate: 0.0, ext: "webm", codecs: "opus", bandwidth: 129_502, size_bytes: 5 * 1024 * 1024, sound: false, language: "English" },
    { id: "a-140", height: 0, frame_rate: 0.0, ext: "m4a", codecs: "mp4a.40.2", bandwidth: 128_930, size_bytes: 5 * 1024 * 1024, sound: false, language: "English" },
    { id: "a-140-de", height: 0, frame_rate: 0.0, ext: "m4a", codecs: "mp4a.40.2", bandwidth: 128_000, size_bytes: 6 * 1024 * 1024, sound: false, language: "German" },
  ],
  can_merge: true,
};
const PICKER_READY = { ...READY, videos: PICK.videos, sounds: PICK.sounds, can_merge: true };
const PICKER = {
  videos: [
    {
      id: "v-2160", label: "2160p60 · MP4 (AV1) · ~1.2 GB · video only",
      text: "2160p60 · MP4 (AV1) · ~1.2 GB", tag: "video only", sound: false, group: "2160p",
    },
    {
      id: "v-360", label: "360p · MP4 (H.264) · ~15 MB · with sound",
      text: "360p · MP4 (H.264) · ~15 MB", tag: "with sound", sound: true, group: "360p",
    },
    {
      id: "v-720", label: "720p · WEBM (VP9) · ~48 MB · video only",
      text: "720p · WEBM (VP9) · ~48 MB", tag: "video only", sound: false, group: "720p",
    },
  ],
  sounds: [
    { id: "a-251", label: "English · WEBM · 130 kbps · ~5 MB", group: "English" },
    { id: "a-140", label: "English · M4A · 129 kbps · ~5 MB", group: "English" },
    { id: "a-140-de", label: "German · M4A · 128 kbps · ~6 MB", group: "German" },
  ],
  canMerge: true,
};
const page = { id: "own", frameId: 0, url: WATCH, tab: { id: 1, url: WATCH } };

async function watching(t) {
  const browser = fakeBrowser();
  const app = await fakeApp(t);
  await connected(browser, app);
  browser.openTabs.set(1, { url: WATCH, title: "(3) Film - YouTube" });
  const { requests, sniffer } = wake(browser);
  await requests.answer({ type: "overlay-seen", sources: [], post: "" }, page);
  return { browser, app, requests, sniffer };
}

test("the menu waits for the app, keeps the answer for some minutes and tells the page no address", async (t) => {
  const { browser, app, requests } = await watching(t);
  browser.jar = [{ name: "s", value: "very-secret", path: "/", domain: "www.youtube.com" }];
  app.probes = [WORKING, WORKING, READY];
  const ask = () => requests.answer({ type: "overlay-qualities", url: WATCH }, page);
  const [first, second] = await Promise.all([ask(), ask()]);
  assert.deepEqual(first, { name: "The film", qualities: SHOWN, needsTool: "", picker: null });
  assert.deepEqual(second, first);
  assert.ok(!JSON.stringify(first).includes("secret"));
  assert.equal(app.probed.length, 3);
  const { url, title, stream, headers } = app.probed[0];
  assert.deepEqual([url, title, stream, headers.some(({ value }) => value === "s=very-secret")], [WATCH, "Film", false, true]);
  assert.equal(app.pages.length, 0);

  browser.time += 4 * 60_000;
  await ask();
  assert.equal(app.probed.length, 3);
  browser.time += 2 * 60_000;
  await ask();
  assert.equal(app.probed.length, 4);
  // Nothing about it stays on the disk or in the storage of the session.
  const kept = JSON.stringify([[...browser.storage.local.values], [...browser.storage.session.values]]);
  assert.ok(!kept.includes("v-1080") && !kept.includes("very-secret"));
});

test("a quality starts at once in the app, and an answer that the app forgot is asked for again", async (t) => {
  const { app, requests } = await watching(t);
  app.probes = [READY];
  const start = (format) => requests.answer({ type: "overlay-download", url: WATCH, format }, page);
  assert.deepEqual(await start("v-1080"), {});
  const { url, format_id, start_now, show_dialog, headers } = app.added.get(1);
  assert.deepEqual([url, format_id, start_now, show_dialog, Array.isArray(headers)], [WATCH, "v-1080", true, false, true]);
  assert.deepEqual([app.probed.length, app.pages.length], [0, 0]);

  app.forgets = 1;
  assert.deepEqual(await start("v-1080"), {});
  assert.deepEqual([app.added.size, app.probed.length], [2, 1]);
  app.forgets = 2;
  assert.deepEqual(await start("v-1080"), { error: "The page changed. Load it again, then try once more." });
  assert.equal(app.added.size, 2);

  // Without a quality, or with something strange, the user decides in the app.
  for (const format of [undefined, 5, "", "v".repeat(1001)]) assert.deepEqual(await start(format), {});
  assert.deepEqual([app.added.size, app.pages.length], [2, 4]);
  assert.deepEqual(await requests.answer({ type: "overlay-choose", url: WATCH }, page), {});
  assert.deepEqual([app.pages.length, app.pages[4].url], [5, WATCH]);
});

test("a missing program, an old app, a busy app and a problem each have their words", async (t) => {
  const { app, requests } = await watching(t);
  const ask = async (answer) => {
    app.probes = [answer];
    const { error, needsTool, qualities } = await requests.answer({ type: "overlay-qualities", url: WATCH }, page);
    return [error, needsTool, qualities.length];
  };
  assert.deepEqual(await ask({ ...WORKING, status: "needs_tool", needs_tool: "yt-dlp & ffmpeg" }), [undefined, "yt-dlp & ffmpeg", 0]);
  assert.deepEqual(await ask(404), ["Update blood-dm, then try again.", "", 0]);
  assert.deepEqual(await ask(503), ["blood-dm is busy. Try again soon.", "", 0]);
  assert.deepEqual(await ask({ ...WORKING, status: "error", error: "This is a live stream." }), ["This is a live stream.", "", 0]);
  assert.deepEqual(await ask({ ...WORKING, status: "error" }), ["No downloadable files or media found here.", "", 0]);
  // None of these is kept, so the next question gets the qualities.
  assert.deepEqual(await ask({ ...READY, needs_tool: "ffmpeg" }), [undefined, "ffmpeg", 2]);
  assert.deepEqual(await ask(READY), [undefined, "", 2]);
});

test("an app that never knows the answer is given up", async (t) => {
  const { browser, app, requests } = await watching(t);
  app.probes = [WORKING];
  browser.wait = async () => void (browser.time += 10_000);
  const { error } = await requests.answer({ type: "overlay-qualities", url: WATCH }, page);
  assert.equal(error, "This takes too long. Try again soon.");
  assert.equal(app.probed.length, 10);
});

test("a file needs no question, and a playlist is asked about with its live headers", async (t) => {
  const { app, requests, sniffer } = await watching(t);
  const [file, list] = ["https://a.test/clip.mp4", "https://a.test/master.m3u8"];
  await load(sniffer, file, { headers: { "Content-Type": "video/mp4", "Content-Length": 9 * 1024 * 1024 } });
  await load(sniffer, list, { headers: { "Content-Type": "application/x-mpegurl" }, sent: { Cookie: "a=1" } });
  const ask = (url) => requests.answer({ type: "qualities", tabId: 1, url });
  assert.deepEqual(await ask(file), { name: "clip.mp4", qualities: [{ format: "", label: "Video MP4", words: "9 MB" }], needsTool: "" });
  assert.equal(app.probed.length, 0);
  assert.deepEqual(await requests.answer({ type: "download", tabId: 1, url: file, format: "" }), {});
  assert.deepEqual([app.added.get(1).url, app.added.get(1).format_id], [file, undefined]);
  app.probes = [READY];
  assert.equal((await ask(list)).name, "(3) Film - YouTube");
  assert.deepEqual([app.probed[0].stream, app.probed[0].headers], [true, [{ name: "Cookie", value: "a=1" }]]);
  assert.equal((await ask("https://a.test/unknown")).error, "The page changed. Load it again, then try once more.");
});

test("a film answer carries a picker with every picture and sound, and an old answer does not", async (t) => {
  const { app, requests, browser } = await watching(t);
  const ask = async (answer) => {
    app.probes = [answer];
    // Past the keep time of the last answer, so each answer is read anew.
    browser.time += 6 * 60_000;
    return requests.answer({ type: "qualities", tabId: 1, url: WATCH });
  };
  const fresh = await ask(PICKER_READY);
  assert.deepEqual(fresh.picker, PICKER);
  assert.deepEqual(fresh.qualities, SHOWN);

  // Without can_merge the merge is still offered; an old app sends no can_merge.
  const { can_merge: _, ...older } = PICKER_READY;
  assert.equal((await ask(older)).picker.canMerge, true);
  assert.equal((await ask({ ...PICKER_READY, can_merge: false })).picker.canMerge, false);
  // Answers from an old app and pages have no picker, and their flat list stays.
  const plain = await ask(READY);
  assert.equal(plain.picker, null);
  assert.deepEqual(plain.qualities, SHOWN);
  assert.equal((await ask({ ...WORKING, status: "needs_tool", qualities: [], needs_tool: "yt-dlp & ffmpeg", error: "" })).picker, null);

  // Only one kind: the other list is empty, and the labels carry no tag or language when it has nothing to compare.
  const soundsOnly = await ask({ ...PICKER_READY, videos: [] });
  assert.equal(soundsOnly.picker.videos.length, 0);
  assert.deepEqual(soundsOnly.picker.sounds.map(({ label }) => label), ["English · WEBM · 130 kbps · ~5 MB", "English · M4A · 129 kbps · ~5 MB", "German · M4A · 128 kbps · ~6 MB"]);
  assert.deepEqual(soundsOnly.picker.sounds.map(({ group }) => group), ["English", "English", "German"]);
  const oneLanguage = await ask({ ...PICKER_READY, videos: [], sounds: [PICK.sounds[1]] });
  assert.deepEqual(oneLanguage.picker.sounds, [{ id: "a-140", label: "M4A · 129 kbps · ~5 MB", group: "English" }]);
  const videosOnly = await ask({ ...PICKER_READY, sounds: [] });
  assert.deepEqual(videosOnly.picker.videos.map(({ label }) => label), ["2160p60 · MP4 (AV1) · ~1.2 GB", "360p · MP4 (H.264) · ~15 MB", "720p · WEBM (VP9) · ~48 MB"]);
  assert.deepEqual(videosOnly.picker.videos.map(({ sound }) => sound), [false, true, false]);
  assert.deepEqual(videosOnly.picker.videos.map(({ text, tag, group }) => [text, tag, group]), [
    ["2160p60 · MP4 (AV1) · ~1.2 GB", "", "2160p"],
    ["360p · MP4 (H.264) · ~15 MB", "", "360p"],
    ["720p · WEBM (VP9) · ~48 MB", "", "720p"],
  ]);
});

test("the dropdown groups keep the first group first, even when formats arrive mixed", async (t) => {
  const { app, requests, browser } = await watching(t);
  const video = (id, height) => ({ ...PICK.videos[0], id, height });
  const sound = (id, language) => ({ ...PICK.sounds[0], id, language });
  app.probes = [{
    ...PICKER_READY,
    videos: [video("v-2160", 2160), video("v-720", 720), video("v-1440", 1440), video("v-720b", 720), video("v-unknown", 0)],
    sounds: [sound("a-en-1", "English"), sound("a-de", " German "), sound("a-en-2", "English"), sound("a-none", "")],
  }];
  browser.time += 6 * 60_000;
  const { picker } = await requests.answer({ type: "qualities", tabId: 1, url: WATCH });
  // Groups keep the order in which they first appear, and the items of each group stay together.
  assert.deepEqual(picker.videos.map(({ id, group }) => [id, group]), [
    ["v-2160", "2160p"], ["v-720", "720p"], ["v-720b", "720p"], ["v-1440", "1440p"], ["v-unknown", "Video"],
  ]);
  assert.deepEqual(picker.sounds.map(({ id, group }) => [id, group]), [
    ["a-en-1", "English"], ["a-en-2", "English"], ["a-de", "German"], ["a-none", ""],
  ]);
  // Mixed items keep their own labels and tags, and a language without a name stays in its own last group.
  assert.deepEqual(picker.videos.map(({ tag }) => tag), ["video only", "video only", "video only", "video only", "video only"]);
  assert.deepEqual(picker.sounds.map(({ label }) => label), [
    "English · WEBM · 130 kbps · ~5 MB",
    "English · WEBM · 130 kbps · ~5 MB",
    "German · WEBM · 130 kbps · ~5 MB",
    "WEBM · 130 kbps · ~5 MB",
  ]);
});

test("a picker answer with ffmpeg missing is still a picker, and is not kept for long", async (t) => {
  const { app, requests, browser } = await watching(t);
  const ask = () => requests.answer({ type: "qualities", tabId: 1, url: WATCH });
  app.probes = [{ ...PICKER_READY, needs_tool: "ffmpeg" }];
  const first = await ask();
  assert.equal(first.needsTool, "ffmpeg");
  assert.deepEqual(first.picker, PICKER);
  const before = app.probed.length;
  browser.time += 16_000;
  await ask();
  assert.equal(app.probed.length, before + 1);

  // A good picker answer with no legacy qualities is still kept.
  app.probes = [{ ...PICKER_READY, qualities: [] }];
  await ask();
  const asked = app.probed.length;
  await ask();
  assert.equal(app.probed.length, asked);
});

test("a picker download sends the two streams and merge, and an answer that the app forgot is asked for again", async (t) => {
  const { app, requests } = await watching(t);
  const start = (more) => requests.answer({ type: "overlay-download", url: WATCH, ...more }, page);
  assert.deepEqual(await start({ video: "v-2160", sound: "a-251", merge: true }), {});
  const sent = app.added.get(1);
  assert.deepEqual([sent.video_id, sent.sound_id, sent.merge, sent.format_id, sent.start_now, sent.show_dialog], ["v-2160", "a-251", true, undefined, true, false]);
  assert.equal(sent.url, WATCH);

  // Only `merge: true` merges.
  await start({ video: "v-2160", sound: "a-251", merge: "yes" });
  assert.equal(app.added.get(2).merge, false);
  // Sound alone, and video alone.
  await start({ video: "", sound: "a-140", merge: false });
  assert.deepEqual([app.added.get(3).video_id, app.added.get(3).sound_id, app.added.get(3).merge], ["", "a-140", false]);
  await start({ video: "v-360", merge: true });
  assert.deepEqual([app.added.get(4).video_id, app.added.get(4).sound_id, app.added.get(4).merge], ["v-360", "", true]);

  // A legacy row still sends only format_id.
  await start({ format: "v-1080" });
  const legacy = app.added.get(5);
  assert.deepEqual([legacy.format_id, legacy.video_id, legacy.sound_id, legacy.merge], ["v-1080", undefined, undefined, undefined]);

  app.probes = [PICKER_READY];
  app.forgets = 1;
  assert.deepEqual(await start({ video: "v-2160", sound: "a-251", merge: true }), {});
  assert.deepEqual([app.added.size, app.probed.length], [6, 1]);
  app.forgets = 2;
  assert.deepEqual(await start({ video: "v-2160", sound: "a-251", merge: true }), { error: "The page changed. Load it again, then try once more." });
  assert.equal(app.added.size, 6);
});

test("a pick is checked: empty on a page opens the page, and a strange stream is dropped", async (t) => {
  const { app, requests } = await watching(t);
  const start = (more) => requests.answer({ type: "download", tabId: 1, url: WATCH, ...more });
  for (const more of [{}, { video: "", sound: "", merge: true }, { video: 5, sound: null }, { video: "v".repeat(1001) }, { format: "v".repeat(1001) }]) {
    assert.deepEqual(await start(more), {});
  }
  assert.equal(app.pages.length, 5);
  assert.equal(app.added.size, 0);

  // A stream that is too long is left out, and the other still downloads.
  assert.deepEqual(await start({ video: "v".repeat(1001), sound: "a-140", merge: true }), {});
  const sent = app.added.get(1);
  assert.deepEqual([sent.video_id, sent.sound_id, sent.merge], ["", "a-140", true]);
  assert.equal(app.pages.length, 5);
});

test("a question wakes the app without its window, and an open popup does not start it", async (t) => {
  const { browser, app, requests } = await watching(t);
  app.probes = [READY];
  await browser.storage.session.remove("connection");
  browser.native = ({ start }) => (start ? { port: app.port, token: app.token } : { error: "not_running" });
  assert.equal((await requests.answer({ type: "qualities", tabId: 1, url: WATCH })).error, "blood-dm did not open. Try again.");
  assert.equal((await requests.answer({ type: "qualities", tabId: 1, url: WATCH, start: true })).qualities.length, 2);
  const asked = browser.nativeCalls.map(({ start, quiet }) => [start, quiet]);
  assert.deepEqual(asked.at(-1), [true, true]);
  assert.ok(asked.slice(0, -1).every(([start, quiet]) => !start && quiet === undefined));
});
