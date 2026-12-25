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
  assert.deepEqual(first, { name: "The film", qualities: SHOWN, needsTool: "" });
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
