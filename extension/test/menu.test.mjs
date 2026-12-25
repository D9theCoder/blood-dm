import assert from "node:assert/strict";
import { test } from "node:test";
import { App } from "../src/app.js";
import { pauses } from "../src/poll.js";
import { connected, fakeApp, fakeBrowser, load, settle, until, wake } from "./fake.mjs";

const PAGE = "https://a.test/film";
const list = (name) => `https://a.test/${name}.m3u8`;
const HLS = { "Content-Type": "application/x-mpegurl" };
const READY = { status: "ready", title: "", kind: "video", qualities: [{ format_id: "v", label: "720p", ext: "mp4", size_bytes: null }], files: [], needs_tool: "", error: "" };
const WORKING = { ...READY, status: "working", qualities: [] };
const EMPTY = { ...READY, status: "empty", qualities: [] };
const from = (more = {}) => ({ id: "own", frameId: 0, url: PAGE, tab: { id: 1, url: PAGE, active: true, ...more } });

async function setup(t, { lists = ["a"], probes = [READY], tab = {} } = {}) {
  const browser = fakeBrowser();
  const app = await fakeApp(t);
  await connected(browser, app);
  app.probes = probes;
  browser.openTabs.set(1, { url: PAGE, title: "Film", active: true, ...tab });
  const { requests, sniffer } = wake(browser);
  await sniffer.tabUpdated(1, { url: PAGE });
  for (const [i, name] of lists.entries()) await load(sniffer, list(name), { headers: HLS, frame: i });
  const say = (type, more = {}, tabMore = tab) => requests.answer({ type, ...more }, from(tabMore));
  return { browser, app, requests, sniffer, say };
}

const probed = (app) => app.probed.map(({ url, background }) => [url.split("/").at(-1), background === true]);

test("the app looks before the click, and the click needs one message and no question", async (t) => {
  const { app, say, browser } = await setup(t, { probes: [WORKING, READY] });
  const start = browser.time;
  await say("overlay-seen", { sources: [], post: "" });
  await until(async () => (await say("overlay-open")).found);
  assert.ok(browser.time - start >= 400);
  assert.deepEqual(probed(app), [["a.m3u8", true], ["a.m3u8", true]]);
  const calls = app.calls.length;
  const { entries, found } = await say("overlay-open");
  assert.deepEqual([entries.length, found.qualities.map(({ label }) => label)], [1, ["720p MP4"]]);
  assert.equal(app.calls.length, calls);
  await say("overlay-hover");
  await settle();
  assert.equal(app.calls.length, calls);
});

const PICK = {
  ...READY,
  qualities: [],
  videos: [{ id: "v-1", height: 1080, frame_rate: 30.0, ext: "mp4", codecs: "avc1.64002A", bandwidth: 1_000_000, size_bytes: 2 * 1024 * 1024, sound: false, language: "" }],
  sounds: [{ id: "a-1", height: 0, frame_rate: 0.0, ext: "m4a", codecs: "mp4a.40.2", bandwidth: 128_000, size_bytes: 100 * 1024, sound: false, language: "English" }],
  can_merge: true,
};

test("a cached picker answer is served without a new question", async (t) => {
  const { app, say } = await setup(t, { probes: [PICK] });
  const first = await say("overlay-qualities", { url: list("a") });
  assert.deepEqual(first.picker, {
    videos: [{
      id: "v-1", label: "1080p · MP4 (H.264) · ~2 MB · video only",
      text: "1080p · MP4 (H.264) · ~2 MB", tag: "video only", sound: false, group: "1080p",
    }],
    sounds: [{ id: "a-1", label: "M4A · 128 kbps · ~100 KB", group: "English" }],
    canMerge: true,
  });
  const asked = app.probed.length;
  const second = await say("overlay-qualities", { url: list("a") });
  assert.deepEqual(second, first);
  assert.equal(app.probed.length, asked);
  const { found } = await say("overlay-open");
  assert.deepEqual(found.picker, first.picker);
  assert.equal(app.probed.length, asked);
});

test("a picker answer without ffmpeg is kept only for the short time", async (t) => {
  const { app, say, browser } = await setup(t, { probes: [{ ...PICK, needs_tool: "ffmpeg" }] });
  const first = await say("overlay-qualities", { url: list("a") });
  assert.equal(first.needsTool, "ffmpeg");
  assert.equal(first.picker.sounds.length, 1);
  assert.equal(app.probed.length, 1);
  // A hover question within the short time uses the answer; after it the app is asked again.
  browser.time += 10_000;
  await say("overlay-hover");
  await settle();
  assert.equal(app.probed.length, 1);
  browser.time += 6_000;
  await say("overlay-hover");
  await until(() => app.probed.length > 1);
  assert.equal(app.probed[1].background, true);
});

test("a file needs no app, and an unknown answer says so", async (t) => {
  const { app, say, sniffer } = await setup(t);
  assert.equal((await say("overlay-open")).found, null);
  await load(sniffer, "https://a.test/a.mp4", { frame: 9, headers: { "Content-Type": "video/mp4", "Content-Length": 9e6 } });
  const { found } = await say("overlay-open", { focus: [{ url: "https://a.test/a.mp4" }] });
  assert.equal(found.qualities[0].label, "Video MP4");
  assert.equal(app.calls.length, 0);
});

test("nobody asks for hidden tabs, private windows and sites without the button", async (t) => {
  for (const [tab, settings] of [[{ active: false }, {}], [{ incognito: true }, {}], [{}, { floatingButton: false }], [{}, { hiddenOn: "a.test" }]]) {
    const { app, say, browser } = await setup(t, { tab });
    await browser.storage.local.set(settings);
    await say("overlay-seen", { sources: [] });
    await say("overlay-hover");
    await settle();
    assert.deepEqual(app.probed, [], JSON.stringify([tab, settings]));
    assert.equal((await say("overlay-qualities", { url: list("a") })).qualities.length, 1);
  }
  // The tab went to the back while the page was still new.
  const { app, say, browser } = await setup(t);
  browser.openTabs.get(1).active = false;
  await say("overlay-seen", { sources: [] });
  await settle();
  assert.deepEqual(app.probed, []);
});

test("a closed app is never started for this, and asked about once a minute", async (t) => {
  const { app, say, browser } = await setup(t);
  await browser.storage.session.remove("connection");
  browser.native = () => ({ error: "not_running" });
  for (let i = 0; i < 3; i++) {
    await say("overlay-hover");
    await settle();
  }
  assert.deepEqual(browser.nativeCalls.map(({ start }) => start), [false]);
  // A worker that woke up remembers it.
  assert.equal(await new App(browser).isOpen(), false);
  assert.equal(browser.nativeCalls.length, 1);
  browser.time += 61_000;
  browser.native = () => ({ port: app.port, token: app.token });
  await say("overlay-hover");
  await until(() => app.probed.length > 0);
  assert.equal(browser.nativeCalls.length, 2);
  assert.deepEqual(probed(app), [["a.m3u8", true]]);
});

test("one question runs, and only the newest wish waits for it", async (t) => {
  const { app, say } = await setup(t, { lists: ["a", "b", "c"], probes: [WORKING] });
  for (const name of ["a", "b", "c"]) {
    await say("overlay-hover", { focus: [{ url: list(name), isPlaylist: true }] });
    await until(() => app.probed.length > 0);
  }
  assert.ok(app.probed.every(({ url }) => url === list("a")));
  app.probes = [READY];
  await until(() => app.probed.at(-1).url === list("c"));
  assert.deepEqual([...new Set(probed(app).map(([name]) => name))], ["a.m3u8", "c.m3u8"]);
});

test("a click joins the question that runs already", async (t) => {
  const { app, say } = await setup(t, { probes: [WORKING] });
  await say("overlay-hover");
  await until(() => app.probed.length > 0);
  const answer = say("overlay-qualities", { url: list("a") });
  await settle();
  app.probes = [READY];
  assert.equal((await answer).qualities.length, 1);
  assert.ok(app.probed.every(({ background }) => background));
});

test("a click that joined a question without an answer asks again itself, and may start the app", async (t) => {
  const { app, say, browser, requests } = await setup(t);
  await browser.storage.session.remove("connection");
  let refuse;
  browser.native = ({ start }) => (start ? { port: app.port, token: app.token } : new Promise((resolve) => (refuse = () => resolve({ error: "not_running" }))));
  const quiet = requests.answer({ type: "qualities", tabId: 1, url: list("a") });
  while (!refuse) await settle();
  const click = say("overlay-qualities", { url: list("a") });
  await settle();
  refuse();
  assert.equal((await quiet).error, "blood-dm did not open. Try again.");
  assert.equal((await click).qualities.length, 1);
});

test("an empty answer is not asked for again at once, but a click always tries", async (t) => {
  const { app, say, browser } = await setup(t, { probes: [EMPTY] });
  await say("overlay-hover");
  await until(() => app.probed.length === 1);
  await settle();
  await say("overlay-hover");
  await settle();
  assert.equal(app.probed.length, 1);
  assert.equal((await say("overlay-open")).found, null);
  assert.deepEqual(await say("overlay-qualities", { url: list("a") }), { name: "Film", qualities: [], needsTool: "", picker: null });
  assert.equal(app.probed.length, 2);
  browser.time += 16_000;
  await say("overlay-hover");
  await until(() => app.probed.length === 3);
});

test("another page drops the answers and the open question of the tab", async (t) => {
  const { app, say, sniffer } = await setup(t);
  await say("overlay-qualities", { url: list("a") });
  assert.ok((await say("overlay-open")).found);
  await sniffer.tabUpdated(1, { url: "https://a.test/next" });
  await sniffer.tabUpdated(1, { url: PAGE });
  await load(sniffer, list("a"), { headers: HLS });
  assert.equal((await say("overlay-open")).found, null);

  app.probes = [WORKING];
  const before = app.probed.length;
  await say("overlay-hover");
  await until(() => app.probed.length > before);
  await sniffer.tabRemoved(1);
  await settle();
  const asked = app.probed.length;
  await settle();
  assert.equal(app.probed.length, asked);
});

test("a private window and a normal one do not share an answer", async (t) => {
  const { app, browser, say } = await setup(t);
  await say("overlay-qualities", { url: list("a") });
  browser.openTabs.get(1).incognito = true;
  assert.equal((await say("overlay-open")).found, null);
  assert.equal(app.probed.length, 1);
});

test("twenty answers are kept, the used ones longest", async (t) => {
  const names = Array.from({ length: 21 }, (_, i) => `n${i}`);
  const { app, say } = await setup(t, { lists: names });
  const ask = (name) => say("overlay-qualities", { url: list(name) });
  for (const name of names.slice(0, 20)) await ask(name);
  await ask("n0");
  await ask("n20");
  assert.equal(app.probed.length, 21);
  await ask("n0");
  assert.equal(app.probed.length, 21);
  await ask("n1");
  assert.equal(app.probed.length, 22);
});

test("qualities that the app no longer has are not shown again", async (t) => {
  const { app, say } = await setup(t);
  await say("overlay-qualities", { url: list("a") });
  app.forgets = 2;
  assert.ok((await say("overlay-download", { url: list("a"), format: "old" })).error);
  assert.equal((await say("overlay-open")).found, null);
});

test("the questions come fast at first and slowly after ten seconds", async () => {
  const browser = fakeBrowser();
  const start = browser.time;
  const pause = pauses(browser);
  const times = [];
  while (browser.time - start < 11_000) {
    const before = browser.time;
    await pause();
    times.push(browser.time - before);
  }
  assert.deepEqual(times.slice(0, 5), [50, 100, 200, 200, 200]);
  assert.equal(times.at(-1), 400);
  assert.equal(times.indexOf(400), 52);
});

test("somebody who wants to see the app does not get the start that hides it", async (t) => {
  const browser = fakeBrowser();
  const server = await fakeApp(t);
  server.probes = [READY];
  browser.native = async () => (await settle(), { port: server.port, token: server.token });
  const app = new App(browser);
  await Promise.all([app.probe({}, true), app.add({ url: "x" }), app.probe({}, true), app.state()]);
  assert.deepEqual(browser.nativeCalls.map(({ start, quiet }) => [start, quiet]), [[true, true], [true, undefined]]);
});
