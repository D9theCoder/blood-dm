import assert from "node:assert/strict";
import { test } from "node:test";
import { classify, headersToPass, opensPage, samePage, samePath } from "../src/rules.js";
import { fakeBrowser, load, OWN_ID, settle, until, wake } from "./fake.mjs";

const HLS = { "Content-Type": "application/vnd.apple.mpegurl" };
const MP4 = { "Content-Type": "video/mp4", "Content-Length": 24 * 1024 * 1024 };
const response = (url, headers, more = {}) => ({
  url,
  method: "GET",
  statusCode: 200,
  responseHeaders: Object.entries(headers).map(([name, value]) => ({ name, value: String(value) })),
  ...more,
});

test("playlists are known by their type", () => {
  for (const type of [
    "application/vnd.apple.mpegurl",
    "application/x-mpegURL; charset=utf-8",
    "audio/mpegurl",
    "audio/x-mpegurl",
    "application/dash+xml",
  ]) {
    assert.equal(classify(response("https://a.test/live", { "Content-Type": type }))?.kind, "playlist", type);
  }
});

test("playlists are known by their path only when the type says nothing", () => {
  for (const name of ["a.m3u8", "a.MPD"]) {
    assert.equal(classify(response(`https://a.test/${name}?t=1`, { "Content-Type": "application/octet-stream" }))?.kind, "playlist");
    assert.equal(classify(response(`https://a.test/${name}`, {}))?.kind, "playlist");
    assert.equal(classify(response(`https://a.test/${name}`, { "Content-Type": "text/html" })), null);
  }
});

test("only complete GET answers count", () => {
  assert.equal(classify(response("https://a.test/a.m3u8", HLS, { method: "POST" })), null);
  for (const statusCode of [204, 302, 304, 403, 404]) {
    assert.equal(classify(response("https://a.test/a.m3u8", HLS, { statusCode })), null);
  }
});

test("media files need 500 KB when their total size is known", () => {
  const video = (headers, more) => classify(response("https://a.test/a.mp4", { "Content-Type": "video/mp4", ...headers }, more));
  assert.equal(video({ "Content-Length": 500 * 1024 }).size, 500 * 1024);
  assert.equal(video({ "Content-Length": 500 * 1024 - 1 }), null);
  assert.equal(video({ "Content-Length": 0 }), null);
  assert.equal(video({}).size, null);
  assert.equal(video({ "Content-Length": 1e6 }, { statusCode: 206 }).size, null);
  assert.equal(video({ "Content-Range": "bytes 0-1/9000000", "Content-Length": 2 }, { statusCode: 206 }).size, 9e6);
  assert.equal(video({ "Content-Range": "bytes 0-1/*" }, { statusCode: 206 }).size, null);
  assert.equal(video({ "Content-Range": "bytes 0-1/9000" }, { statusCode: 206 }), null);
  assert.equal(classify(response("https://a.test/a", { "Content-Type": "audio/mpeg", "Content-Length": 9e6 })).kind, "audio");
  assert.equal(classify(response("https://a.test/a.zip", { "Content-Type": "application/zip", "Content-Length": 9e6 })), null);
});

test("segments never count", () => {
  for (const ending of ["ts", "m4s", "cmfv", "cmfa"]) {
    assert.equal(classify(response(`https://a.test/1.${ending}?x=1`, MP4)), null, ending);
  }
  for (const type of ["video/mp2t", "video/iso.segment"]) {
    assert.equal(classify(response("https://a.test/1", { ...MP4, "Content-Type": type })), null, type);
  }
});

test("googlevideo gives the whole file", () => {
  const base = "https://r1---sn.googlevideo.com/videoplayback?itag=22&sig=a%2Cb~c";
  const piece = { "Content-Type": "application/vnd.yt-ump", "Content-Length": 100 };
  const found = classify(response(`${base}&clen=9000000&mime=audio%2Fmp4&range=0-99&rn=1&rbuf=0&ump=1&srfvp=1`, piece));
  assert.deepEqual(found, { url: `${base}&clen=9000000&mime=audio%2Fmp4`, kind: "audio", type: "audio/mp4", size: 9000000 });
  assert.equal(classify(response(`${base}&mime=video%2Fmp4&ump=1`, piece)), null);
  assert.equal(classify(response(`${base}&mime=video%2Fmp4&clen=0`, piece)), null);
  assert.equal(classify(response(`${base}&clen=9000000&mime=video%2Fmp4`, piece, { method: "POST" })), null);
  assert.equal(classify(response("https://googlevideo.com.evil.test/videoplayback?clen=9000000&mime=video%2Fmp4", {})), null);
});

test("only the named headers go on", () => {
  const names = ["Cookie", "Referer", "User-Agent", "Origin", "Authorization", "Accept", "Accept-Language", "X-Key"];
  const all = [...names, "Range", "Host", "Sec-Fetch-Site", "Accept-Encoding"].map((name) => ({ name, value: "v" }));
  assert.deepEqual(headersToPass(all).map(({ name }) => name), names);
  assert.deepEqual(headersToPass([{ name: "Origin", value: `chrome-extension://${OWN_ID}` }]), []);
  assert.equal(headersToPass(Array.from({ length: 150 }, (_, i) => ({ name: `x-${i}`, value: "v" }))).length, 100);
});

test("a file answer opens no page", () => {
  assert.ok(opensPage(response("https://a.test/", { "Content-Type": "text/html" })));
  assert.ok(!opensPage(response("https://a.test/", { "Content-Type": "application/zip" })));
  assert.ok(!opensPage(response("https://a.test/", { "Content-Type": "text/html", "Content-Disposition": "attachment" })));
  assert.ok(!opensPage(response("https://a.test/", {}, { statusCode: 302 })));
});

test("a page may change parameters of its own address", () => {
  assert.ok(samePage("https://a.test/w?v=1&utm=x", "https://a.test/w?v=1#t"));
  assert.ok(samePage("https://a.test/w?v=1", "https://a.test/w?v=1&t=5"));
  assert.ok(!samePage("https://a.test/w?v=1", "https://a.test/w?v=2"));
  assert.ok(!samePage("https://a.test/w?v=1", "https://a.test/x?v=1"));
});

test("files of googlevideo differ by format and length", () => {
  const at = (query) => `https://r1.googlevideo.com/videoplayback?${query}`;
  assert.ok(samePath(at("itag=22&clen=5&sig=1"), at("itag=22&clen=5&sig=2")));
  assert.ok(!samePath(at("itag=22&clen=5"), at("itag=18&clen=5")));
});

test("the first playlist of a frame shows, its parts wait, and media of that frame stay out", async () => {
  const browser = fakeBrowser();
  const { sniffer } = wake(browser);
  await load(sniffer, "https://a.test/master.m3u8", { headers: HLS, sent: { Cookie: "a=1", Range: "bytes=0-" } });
  await load(sniffer, "https://a.test/720.m3u8", { headers: HLS });
  await load(sniffer, "https://a.test/480.m3u8", { headers: HLS });
  await load(sniffer, "https://a.test/part.mp4", { headers: MP4 });
  await load(sniffer, "https://b.test/other.m3u8", { headers: HLS, frame: 7 });
  await load(sniffer, "https://b.test/film.mp4", { headers: MP4, frame: 8 });
  const entries = await sniffer.entries(1);
  assert.deepEqual(entries.map(({ url, extra }) => [new URL(url).pathname, extra]), [
    ["/film.mp4", false],
    ["/other.m3u8", false],
    ["/480.m3u8", true],
    ["/720.m3u8", true],
    ["/master.m3u8", false],
  ]);
  assert.deepEqual(entries.at(-1).headers, [{ name: "Cookie", value: "a=1" }]);
  assert.equal(browser.badges.get(1), "3");
});

test("the same address comes once, also with other playback parameters", async () => {
  const { sniffer } = wake(fakeBrowser());
  for (const range of ["0-99", "100-199"]) {
    await load(sniffer, `https://r.googlevideo.com/videoplayback?clen=9000000&mime=video%2Fmp4&range=${range}`);
  }
  await load(sniffer, "https://a.test/a.mp4#one", { headers: MP4 });
  await load(sniffer, "https://a.test/a.mp4#two", { headers: MP4 });
  assert.equal((await sniffer.entries(1)).length, 2);
});

test("a tab keeps 50 entries and never drops the main playlist for its parts", async () => {
  const { sniffer } = wake(fakeBrowser());
  await load(sniffer, "https://a.test/master.m3u8", { headers: HLS });
  for (let i = 0; i < 60; i++) await load(sniffer, `https://a.test/live.m3u8?n=${i}`, { headers: HLS });
  let entries = await sniffer.entries(1);
  assert.equal(entries.length, 50);
  assert.ok(entries.at(-1).url.endsWith("master.m3u8"));
  assert.ok(entries[0].url.endsWith("n=59"));

  for (let i = 0; i < 60; i++) await load(sniffer, `https://a.test/${i}.mp4`, { headers: MP4, tab: 2 });
  entries = await sniffer.entries(2);
  assert.equal(entries.length, 50);
  assert.ok(entries[0].url.endsWith("/59.mp4") && entries.at(-1).url.endsWith("/10.mp4"));
});

test("a new page clears only its own tab, a file link clears nothing", async () => {
  const browser = fakeBrowser();
  const { sniffer } = wake(browser);
  const page = { type: "main_frame", headers: { "Content-Type": "text/html" } };
  await load(sniffer, "https://a.test/page", page);
  await load(sniffer, "https://a.test/a.mp4", { headers: MP4 });
  await load(sniffer, "https://a.test/a.mp4", { headers: MP4, tab: 2 });
  await load(sniffer, "https://a.test/file.zip", { type: "main_frame", headers: { "Content-Type": "application/zip" } });
  await sniffer.tabUpdated(1, { url: "https://a.test/page#part", status: "loading" });
  assert.deepEqual((await sniffer.entries(1)).map(({ kind }) => kind), ["video", "file"]);
  browser.time += 5000;
  await sniffer.tabUpdated(1, { url: "https://a.test/other" });
  assert.equal((await sniffer.entries(1)).length, 0);
  assert.equal(browser.badges.get(1), "");
  await load(sniffer, "https://a.test/a.mp4", { headers: MP4 });
  await load(sniffer, "https://a.test/other", page);
  assert.equal((await sniffer.entries(1)).length, 0);
  assert.equal((await sniffer.entries(2)).length, 1);
  await sniffer.tabRemoved(2);
  assert.equal((await sniffer.entries(2)).length, 0);
});

test("a new page in a frame starts that frame again", async () => {
  const { sniffer } = wake(fakeBrowser());
  await load(sniffer, "https://a.test/one.m3u8", { headers: HLS, frame: 3 });
  await load(sniffer, "https://a.test/frame", { type: "sub_frame", frame: 3, headers: { "Content-Type": "text/html" } });
  await load(sniffer, "https://a.test/two.m3u8", { headers: HLS, frame: 3 });
  assert.deepEqual((await sniffer.entries(1)).map(({ extra }) => extra), [false, false]);
});

test("extensions and the app itself stay out", async () => {
  const browser = fakeBrowser();
  await browser.storage.session.set({ connection: { port: 4567, token: "t" } });
  const { sniffer } = wake(browser);
  await load(sniffer, "https://a.test/a.m3u8", { headers: HLS, initiator: "chrome-extension://other" });
  await load(sniffer, "http://127.0.0.1:4567/a.m3u8", { headers: HLS });
  assert.equal((await sniffer.entries(1)).length, 0);
  assert.equal(await sniffer.request("https://a.test/a.m3u8"), null);
  await load(sniffer, "http://127.0.0.1:4568/a.m3u8", { headers: HLS });
  assert.equal((await sniffer.entries(1)).length, 1);
});

test("a worker that wakes up has the lists and loses no request that comes meanwhile", async () => {
  const browser = fakeBrowser();
  const first = wake(browser);
  await load(first.sniffer, "https://a.test/master.m3u8", { headers: HLS });
  await load(first.sniffer, "https://a.test/slow.zip", { sent: { Cookie: "z=1" }, headers: { "Content-Type": "application/zip" } });
  await settle();

  const { get } = browser.storage.session;
  let open;
  const gate = new Promise((resolve) => (open = resolve));
  browser.storage.session.get = async (key) => (await gate, get(key));
  const second = wake(browser);
  const coming = load(second.sniffer, "https://a.test/720.m3u8", { headers: HLS });
  open();
  await coming;
  assert.deepEqual((await second.sniffer.entries(1)).map(({ url, extra }) => [new URL(url).pathname, extra]), [
    ["/720.m3u8", true],
    ["/master.m3u8", false],
  ]);
  assert.deepEqual((await second.sniffer.request("https://a.test/slow.zip")).headers, [{ name: "Cookie", value: "z=1" }]);
  assert.equal(browser.badges.get(1), "1");
});

test("when the session storage is full the lists survive", async () => {
  const browser = fakeBrowser();
  const { set } = browser.storage.session;
  browser.storage.session.set = async (values) => {
    if (values.requests) throw new Error("Session storage quota bytes exceeded");
    return set(values);
  };
  await load(wake(browser).sniffer, "https://a.test/a.mp4", { headers: MP4 });
  await settle();
  assert.equal((await wake(browser).sniffer.entries(1)).length, 1);
});

test("files that the app found do not push out what a worker that slept knew of the tab", async () => {
  const browser = fakeBrowser();
  const before = wake(browser).sniffer;
  await load(before, "https://a.test/master.m3u8", { headers: HLS });
  await until(async () => (await browser.storage.session.get("tab-1"))["tab-1"]?.entries.length > 0);
  const entries = await before.entries(1);

  const { sniffer } = wake(browser);
  const files = [{ url: "https://a.test/a.zip", kind: "file" }];
  // The first thing that the new worker does, before it has read anything.
  await sniffer.offer(1, files);
  assert.deepEqual([await sniffer.entries(1), await sniffer.offered(1)], [entries, files]);
  await until(async () => (await browser.storage.session.get("tab-1"))["tab-1"].offered);
  assert.deepEqual((await browser.storage.session.get("tab-1"))["tab-1"].entries, entries);
});

test("the headers of own requests are forgotten on demand, and only some are kept", async () => {
  const browser = fakeBrowser();
  const { sniffer } = wake(browser);
  const own = (i) => `https://a.test/${i}.mp4`;
  const sent = (url) => sniffer.sent({ url, method: "GET", requestId: "own", tabId: -1, initiator: `chrome-extension://${OWN_ID}`, requestHeaders: [{ name: "Cookie", value: "a=1" }] });
  sniffer.expectOwn(`${own(0)}#x`);
  await sent(own(0));
  sniffer.forgetOwn(own(0));
  // The browser can also report it only after that.
  await sent(own(0));
  assert.equal(await sniffer.ownHeaders(own(0)), undefined);

  for (let i = 1; i <= 21; i++) sniffer.expectOwn(own(i));
  for (let i = 1; i <= 21; i++) await sent(own(i));
  assert.equal(await sniffer.ownHeaders(own(1)), undefined);
  for (const i of [2, 21]) assert.deepEqual(await sniffer.ownHeaders(own(i)), [{ name: "Cookie", value: "a=1" }]);
});
