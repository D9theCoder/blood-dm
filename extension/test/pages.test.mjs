import assert from "node:assert/strict";
import { test } from "node:test";
import { placeInOpenTabs } from "../src/place.js";
import { classify, classifySource, videoPage } from "../src/rules.js";
import { nameForApp, nameWords, reasonWords, kindWords } from "../src/words.js";
import { connected, fakeApp, fakeBrowser, load, wake } from "./fake.mjs";

const ID = "dQw4w9WgXcQ";
const NEXT = "aaaaaaaaaaa";
const WATCH = `https://www.youtube.com/watch?v=${ID}`;
const HTML = { "Content-Type": "text/html" };
const MP4 = { "Content-Type": "video/mp4", "Content-Length": 9e6 };
const UMP = { "Content-Type": "application/vnd.yt-ump" };
const SABR = "https://rr1---sn.googlevideo.com/videoplayback?expire=1&sabr=1";
const file = (itag, more = "") => `https://rr1---sn.googlevideo.com/videoplayback?itag=${itag}&clen=9000000&mime=video%2Fmp4${more}`;
const open = (sniffer, url, more) => load(sniffer, url, { type: "main_frame", headers: HTML, ...more });
const list = async (sniffer, tab = 1) => (await sniffer.entries(tab)).map(({ url, kind, extra }) => [url, kind, extra]);
const response = (url, headers) => ({
  url,
  method: "GET",
  statusCode: 200,
  responseHeaders: Object.entries(headers).map(([name, value]) => ({ name, value: String(value) })),
});

test("the pages of videos have one clean address", () => {
  const same = [
    [`${WATCH}&list=PL1&index=3&t=5s&pp=x`, WATCH],
    [`https://m.youtube.com/watch?app=desktop&v=${ID}`, WATCH],
    [`https://music.youtube.com/watch?v=${ID}&list=x`, WATCH],
    [`https://youtu.be/${ID}?si=x`, WATCH],
    [`https://www.youtube.com/embed/${ID}?autoplay=1`, WATCH],
    [`https://www.youtube-nocookie.com/embed/${ID}`, WATCH],
    [`https://www.youtube.com/live/${ID}?feature=share`, WATCH],
    [`https://www.youtube.com/shorts/${ID}?x=1`, `https://www.youtube.com/shorts/${ID}`],
    ["https://vimeo.com/123456?share=copy", "https://vimeo.com/123456"],
    ["https://vimeo.com/123456/abcdef1234", "https://vimeo.com/123456/abcdef1234"],
    ["https://player.vimeo.com/video/123456?h=abc&autoplay=1", "https://player.vimeo.com/video/123456?h=abc"],
    ["https://www.twitch.tv/videos/123?t=1h", "https://www.twitch.tv/videos/123"],
    ["https://www.twitch.tv/some_one/clip/Funny-Clip_1?x=1", "https://www.twitch.tv/some_one/clip/Funny-Clip_1"],
    ["https://clips.twitch.tv/FunnyClip", "https://clips.twitch.tv/FunnyClip"],
    ["https://www.tiktok.com/@some.one/video/123?lang=en", "https://www.tiktok.com/@some.one/video/123"],
    ["https://x.com/one/status/123/photo/1", "https://x.com/one/status/123"],
    ["https://mobile.twitter.com/one/status/123?s=20", "https://mobile.twitter.com/one/status/123"],
    ["https://www.bilibili.com/video/BV1xx/?p=2&spm=x", "https://www.bilibili.com/video/BV1xx?p=2"],
    ["https://www.dailymotion.com/video/x8abc", "https://www.dailymotion.com/video/x8abc"],
    ["https://www.facebook.com/watch/?v=123&ref=x", "https://www.facebook.com/watch?v=123"],
    ["https://www.facebook.com/reel/123", "https://www.facebook.com/reel/123"],
    ["https://www.facebook.com/one/videos/123/", "https://www.facebook.com/one/videos/123"],
    ["https://www.instagram.com/reel/Cabc_1/?x=1", "https://www.instagram.com/reel/Cabc_1"],
    ["https://www.instagram.com/p/Cabc/", "https://www.instagram.com/p/Cabc"],
    ["https://www.reddit.com/r/videos/comments/1abc/some_title/", "https://www.reddit.com/r/videos/comments/1abc"],
  ];
  for (const [address, url] of same) assert.equal(videoPage(address)?.url, url, address);
  for (const site of ["youtube", "vimeo", "twitch", "tiktok", "bilibili", "dailymotion"]) {
    assert.ok(same.filter(([a]) => a.includes(site)).every(([a]) => videoPage(a).sure), site);
  }
  for (const site of ["x.com", "twitter", "facebook", "instagram", "reddit"]) {
    assert.ok(same.filter(([a]) => a.includes(site)).every(([a]) => !videoPage(a).sure), site);
  }
});

test("other pages and hosts that only look alike are no video pages", () => {
  for (const address of [
    `https://youtube.com.evil.test/watch?v=${ID}`,
    `https://notyoutube.com/watch?v=${ID}`,
    `https://evil.test/youtube.com/watch?v=${ID}`,
    `https://youtube.com@evil.test/watch?v=${ID}`,
    `ftp://youtube.com/watch?v=${ID}`,
    "https://www.youtube.com/",
    "https://www.youtube.com/watch?v=bad%22id",
    "https://www.youtube.com/embed/videoseries?list=x",
    "https://netflix.com/one/status/123",
    "https://vimeo.com/features",
    "https://vimeo.com.evil.test/123",
    "https://www.twitch.tv/some_one",
    "https://www.facebook.com/watch",
    "https://www.instagram.com/one/",
    "https://www.reddit.com/r/videos/",
    "javascript:alert(1)",
    "",
  ]) assert.equal(videoPage(address), null, address);
});

test("files with a plain type are known by their ending", () => {
  const kinds = { mp4: "video", webm: "video", mkv: "video", mov: "video", m4a: "audio", mp3: "audio", ogg: "audio", flac: "audio" };
  for (const [ending, kind] of Object.entries(kinds)) {
    for (const type of ["application/octet-stream", "binary/octet-stream", ""]) {
      const found = classify(response(`https://a.test/a.${ending.toUpperCase()}?x=1`, { "Content-Type": type }));
      assert.equal(found?.kind, kind, `${ending} ${type}`);
      assert.ok(found.type.startsWith(`${kind}/`) && found.size === null);
    }
  }
  const plain = { "Content-Type": "application/octet-stream" };
  assert.equal(classify(response("https://a.test/a.mp4", { ...plain, "Content-Length": 1000 })), null);
  assert.equal(classify(response("https://a.test/a.exe", plain)), null);
  assert.equal(classify(response("https://a.test/a.m4s", plain)), null);
  assert.equal(classify(response("https://a.test/a.mp4", { "Content-Type": "text/html" })), null);
});

test("a name from the server tells what a plain file is", () => {
  const named = (disposition, url = "https://a.test/get?id=5", more = {}) =>
    classify(response(url, { "Content-Type": "application/octet-stream", "Content-Length": 9e6, "Content-Disposition": disposition, ...more }));
  assert.deepEqual(named('attachment; filename="My clip.MP4"'), { url: "https://a.test/get?id=5", kind: "video", type: "video/mp4", size: 9e6, name: "My clip.MP4" });
  assert.equal(named("inline; filename=song.mp3").kind, "audio");
  assert.equal(named("attachment; filename=\"x.bin\"; filename*=UTF-8''f%C3%AFlm.webm").name, "fïlm.webm");
  assert.equal(named("attachment; filename=a.mp4; filename*=UTF-8''%ff").name, "a.mp4");
  assert.equal(named('attachment; filename="list.m3u8"').kind, "playlist");
  assert.equal(named(""), null);
  for (const [other, ext, fileKind] of [["attachment", "", "file"], ['attachment; filename="setup.exe"', "exe", "program"], ['attachment; filename="part.ts"', "ts", "video"], ['attachment; x="a.mp4"', "", "file"]]) {
    const { kind, ...file } = named(other);
    assert.deepEqual([kind, file.ext, file.fileKind], ["file", ext, fileKind], other);
  }
  assert.equal(named("attachment", undefined, { "Content-Type": "text/html" }), null);
  const entry = named('attachment; filename="My clip.mp4"');
  assert.deepEqual([nameWords(entry, "Page"), nameForApp(entry, "Page")], ["My clip.mp4", "My clip.mp4"]);
});

test("an address can say that it is a playlist, and a slash after the file changes nothing", () => {
  const kind = (url, type, length = 900) => classify(response(url, { "Content-Type": type, "Content-Length": length }))?.kind;
  for (const query of ["format=m3u8", "type=hls", "a=1&Format=MPD", "output=dash"]) {
    for (const type of ["text/plain", "application/octet-stream", ""]) assert.equal(kind(`https://a.test/play?${query}`, type), "playlist", query);
    assert.equal(kind(`https://a.test/play?${query}`, "text/html"), undefined);
  }
  assert.equal(kind("https://a.test/play?type=hls&part=5", "application/octet-stream", 5e6), undefined);
  assert.equal(kind("https://a.test/seg.ts?type=hls", "application/octet-stream"), undefined);
  assert.equal(kind("https://a.test/play?format=mp4", "text/plain"), undefined);
  assert.equal(kind("https://a.test/live/index.m3u8/", "text/plain"), "playlist");
  assert.equal(kind("https://a.test/get_file/1/ab/123.MP4/?br=5", "application/octet-stream", 9e6), "video");
  assert.equal(kind("https://a.test/1.m4s/", "video/mp4", 9e6), undefined);
  assert.equal(classifySource("https://a.test/get_file/1/123.m3u8/", false).kind, "playlist");
  assert.equal(classifySource("https://a.test/play?format=m3u8", false).kind, "playlist");
  assert.equal(nameForApp({ kind: "video", type: "video/mp4", url: "https://a.test/get_file/123.mp4/" }, "Film"), "123.mp4");
});

test("the address of a player gives its kind", () => {
  assert.deepEqual(classifySource("https://a.test/a.mp4#t=1", false), { url: "https://a.test/a.mp4", kind: "video", type: "video/mp4", size: null });
  assert.equal(classifySource("https://a.test/stream", true).kind, "audio");
  assert.equal(classifySource("https://a.test/a.m3u8", false).kind, "playlist");
  for (const address of ["blob:https://a.test/1", "data:video/mp4,x", "https://a.test/1.ts"]) assert.equal(classifySource(address, false), null);
});

test("a YouTube page is one entry, however its player asks", async () => {
  const browser = fakeBrowser();
  const { sniffer } = wake(browser);
  await open(sniffer, `${WATCH}&list=PL1`);
  await load(sniffer, "https://www.youtube.com/youtubei/v1/player?prettyPrint=false", { method: "POST", headers: { "Content-Type": "application/json" } });
  await load(sniffer, SABR, { method: "POST", headers: UMP });
  assert.deepEqual(await list(sniffer), [[WATCH, "page", false]]);
  assert.equal(browser.badges.get(1), "1");
});

test("a tab that was open before gets its page from the first request of the player, or from the list", async () => {
  const posts = [SABR, "https://www.youtube.com/youtubei/v1/player"];
  for (const url of [...posts, null]) {
    const browser = fakeBrowser();
    browser.openTabs.set(1, { url: WATCH });
    const { sniffer } = wake(browser);
    if (url) {
      await load(sniffer, url, { method: "POST", headers: UMP });
      assert.equal(browser.badges.get(1), "1");
    }
    assert.deepEqual(await list(sniffer), [[WATCH, "page", false]]);
  }
});

test("a video that is embedded in another site counts, and only once", async () => {
  const { sniffer } = wake(fakeBrowser());
  await open(sniffer, "https://a.test/post");
  await load(sniffer, `https://www.youtube-nocookie.com/embed/${ID}`, { type: "sub_frame", frame: 4, headers: HTML });
  await load(sniffer, `https://www.youtube.com/embed/${ID}?x=1`, { type: "sub_frame", frame: 5, headers: HTML });
  await load(sniffer, "https://a.test/a.mp4", { headers: MP4 });
  assert.deepEqual(await list(sniffer), [[WATCH, "page", false], ["https://a.test/a.mp4", "video", false]]);
});

test("separate picture and sound wait behind the page, one for each format", async () => {
  const browser = fakeBrowser();
  const { sniffer } = wake(browser);
  await load(sniffer, file(137));
  await load(sniffer, file(140, "&sig=1"));
  assert.deepEqual((await list(sniffer)).map(([, , extra]) => extra), [false, false]);
  browser.openTabs.set(1, { url: WATCH });
  await sniffer.tabUpdated(1, { url: WATCH });
  await load(sniffer, file(140, "&sig=2"));
  await load(sniffer, file(18));
  assert.deepEqual(await list(sniffer), [
    [WATCH, "page", false],
    [file(18), "video", false],
    [file(140, "&sig=2"), "video", true],
    [file(137), "video", true],
  ]);
  assert.equal(browser.badges.get(1), "2");
});

test("the next video keeps its files when they came just before the address, the old one loses its own", async () => {
  const browser = fakeBrowser();
  const { sniffer } = wake(browser);
  await open(sniffer, WATCH);
  await load(sniffer, file(137, "&id=old"));
  browser.time += 60_000;
  await load(sniffer, file(140, "&id=next"));
  browser.time += 1000;
  await sniffer.tabUpdated(1, { url: `https://www.youtube.com/watch?v=${NEXT}` });
  const now = [`https://www.youtube.com/watch?v=${NEXT}`, "page", false];
  assert.deepEqual(await list(sniffer), [now, [file(140, "&id=next"), "video", true]]);

  browser.time += 60_000;
  await sniffer.tabUpdated(1, { url: `https://www.youtube.com/watch?v=${NEXT}&t=9` });
  assert.equal((await list(sniffer)).length, 2);
  await sniffer.tabUpdated(1, { url: `https://www.youtube.com/shorts/${NEXT}` });
  assert.deepEqual((await list(sniffer)).map(([url]) => url), [`https://www.youtube.com/shorts/${NEXT}`, file(140, "&id=next")]);
  await sniffer.tabUpdated(1, { url: "https://www.youtube.com/" });
  assert.deepEqual(await list(sniffer), []);
  await sniffer.tabUpdated(1, { url: WATCH });
  await load(sniffer, file(140));
  await open(sniffer, "https://www.youtube.com/watch?v=" + NEXT);
  assert.deepEqual(await list(sniffer), [now]);
});

test("a page that gets a video by a new parameter follows it", async () => {
  const { sniffer } = wake(fakeBrowser());
  await open(sniffer, "https://www.youtube.com/watch");
  await sniffer.tabUpdated(1, { url: WATCH });
  assert.deepEqual(await list(sniffer), [[WATCH, "page", false]]);
});

test("the main playlist that came before the address still has its parts behind it", async () => {
  const browser = fakeBrowser();
  const { sniffer } = wake(browser);
  const headers = { "Content-Type": "application/x-mpegurl" };
  await open(sniffer, "https://a.test/1");
  browser.time += 9000;
  await load(sniffer, "https://a.test/main.m3u8", { headers });
  await sniffer.tabUpdated(1, { url: "https://a.test/2" });
  await load(sniffer, "https://a.test/720.m3u8", { headers });
  assert.deepEqual((await list(sniffer)).map(([, , extra]) => extra), [true, false]);
});

test("a page that can be without a video needs a sign of one", async () => {
  for (const url of [
    "https://x.com/one/status/1",
    "https://www.instagram.com/p/Cabc",
    "https://www.reddit.com/r/a/comments/1abc",
    "https://www.facebook.com/reel/1",
  ]) {
    const { sniffer } = wake(fakeBrowser());
    await open(sniffer, url);
    await load(sniffer, "https://a.test/a.jpg", { headers: { "Content-Type": "image/jpeg" } });
    assert.deepEqual(await list(sniffer), [], url);
    await load(sniffer, "https://a.test/1.m4s", { headers: { "Content-Type": "video/mp4" } });
    assert.deepEqual(await list(sniffer), [[url, "page", false]]);

    const quiet = wake(fakeBrowser()).sniffer;
    await open(quiet, url);
    await quiet.reported({ tab: { id: 1, url }, frameId: 0, url }, []);
    assert.deepEqual(await list(quiet), [[url, "page", false]]);
  }
});

test("a page goes to its own place in the app, with the live headers of its tab", async (t) => {
  const browser = fakeBrowser();
  const app = await fakeApp(t);
  await connected(browser, app);
  browser.openTabs.set(1, { url: `${WATCH}&list=PL1`, title: "(3) A film - YouTube" });
  browser.stores = [{ id: "0", tabIds: [2] }, { id: "1", tabIds: [1] }];
  const cookie = (value, store) => ({ name: "SID", value, path: "/", httpOnly: true, secure: true, domain: "www.youtube.com", store });
  browser.jar = [cookie("normal", "0"), cookie("private", "1")];
  const { requests } = wake(browser);
  assert.deepEqual(await requests.answer({ type: "list", tabId: 1 }), [{ url: WATCH, kind: "page", size: null, extra: false, name: "A film" }]);
  const send = () => requests.answer({ type: "download", tabId: 1, url: WATCH });
  assert.deepEqual(await send(), {});
  assert.deepEqual(app.pages, [
    {
      url: WATCH,
      page_url: WATCH,
      file_name: "A film",
      headers: [
        { name: "User-Agent", value: "Fake/1.0" },
        { name: "Referer", value: WATCH },
        { name: "Cookie", value: "SID=private" },
      ],
      stream: false,
    },
  ]);
  assert.equal(app.added.size, 0);
  assert.ok(app.calls.includes("POST /v1/pages"));
  for (const [status, error] of [[404, "too_old"], [400, "bad_address"], [503, "busy"]]) {
    app.pageStatus = status;
    assert.deepEqual(await send(), { error });
  }
  browser.stores = [];
  assert.deepEqual(await send(), { error: "failed" });
  assert.equal(app.pages.length, 1);
});

test("an embedded page has its own cookies and the site around it as Referer", async (t) => {
  const browser = fakeBrowser();
  const app = await fakeApp(t);
  await connected(browser, app);
  browser.openTabs.set(1, { url: "https://a.test/post", title: "Post" });
  browser.jar = [{ name: "a", value: "1", path: "/" }, { name: "y", value: "2", path: "/", domain: "www.youtube.com" }];
  const { sniffer, requests } = wake(browser);
  await open(sniffer, "https://a.test/post");
  await load(sniffer, `https://www.youtube.com/embed/${ID}`, { type: "sub_frame", frame: 4, headers: HTML });
  await requests.answer({ type: "download", tabId: 1, url: WATCH });
  const [{ url, page_url, headers }] = app.pages;
  assert.deepEqual([url, page_url], [WATCH, WATCH]);
  assert.deepEqual(headers.slice(1), [{ name: "Referer", value: "https://a.test/post" }, { name: "Cookie", value: "y=2" }]);
});

test("a closed app is started for a page", async (t) => {
  const browser = fakeBrowser();
  const app = await fakeApp(t);
  browser.native = () => ({ port: app.port, token: app.token });
  await wake(browser).app.openPage({ url: WATCH });
  // The app asks in its own small window, so the main one stays away.
  assert.deepEqual(browser.nativeCalls.map(({ start, quiet }) => [start, quiet]), [[true, true]]);
});

test("words for a page", () => {
  const page = { kind: "page", url: WATCH, size: null };
  assert.equal(kindWords(page), "Video page");
  assert.equal(nameWords(page, ""), "www.youtube.com");
  assert.equal(nameForApp(page, undefined), null);
  assert.equal(nameForApp(page, "Film.2024"), "Film.2024");
  assert.equal(reasonWords("too_old"), "Update blood-dm, then try again.");
});

test("the list of an open video page is never empty, whatever the worker missed before", async () => {
  const old = { page: WATCH, frames: {}, entries: [] };
  for (const saved of [old, { ...old, page: "https://www.youtube.com/" }, { page: WATCH }]) {
    const browser = fakeBrowser();
    browser.openTabs.set(1, { url: WATCH, status: "complete" });
    await browser.storage.session.set({ "tab-1": saved });
    assert.deepEqual(await list(wake(browser).sniffer), [[WATCH, "page", false]]);
    assert.equal(browser.badges.get(1), "1");
  }
});

test("frames work with what an older version saved", async () => {
  const browser = fakeBrowser();
  browser.openTabs.set(1, { url: "https://a.test/post" });
  await browser.storage.session.set({ "tab-1": { page: "https://a.test/post", frames: {}, entries: [] } });
  const { sniffer } = wake(browser);
  await load(sniffer, `https://www.youtube.com/embed/${ID}`, { type: "sub_frame", frame: 3, headers: HTML });
  assert.deepEqual(await list(sniffer), [[WATCH, "page", false]]);
});

test("a look at the list while the next page loads keeps that page", async () => {
  const browser = fakeBrowser();
  const { sniffer } = wake(browser);
  const next = `https://www.youtube.com/watch?v=${NEXT}`;
  await open(sniffer, next);
  for (const more of [{ status: "loading" }, { status: "complete", pendingUrl: next }]) {
    browser.openTabs.set(1, { url: WATCH, ...more });
    assert.deepEqual(await list(sniffer), [[next, "page", false]]);
  }
});

test("the button comes to tabs that were open before the extension, once", async () => {
  const browser = fakeBrowser();
  browser.openTabs.set(1, { url: WATCH });
  browser.openTabs.set(2, { url: "https://store.test/" });
  browser.openTabs.set(3, { url: "https://a.test/", discarded: true });
  browser.openTabs.set(4, { url: "https://a.test/" });
  await placeInOpenTabs(browser);
  await placeInOpenTabs(browser);
  const placed = (tabId) => [["src/watcher.js", "MAIN"], ["src/keeper.js", "MAIN"], ["src/overlay.js", "ISOLATED"]].map(([file, world]) => [{ tabId, allFrames: true }, [file], world]);
  assert.deepEqual(browser.placed, [...placed(1), ...placed(4)]);
});

test("on a timeline of X the post with the video in view comes first, and its playlists wait behind", async (t) => {
  const browser = fakeBrowser();
  const app = await fakeApp(t);
  await connected(browser, app);
  const home = "https://x.com/home";
  browser.openTabs.set(1, { url: home, title: "(3) Home / X" });
  const { sniffer, requests } = wake(browser);
  const from = { id: "own", frameId: 0, url: home, tab: { id: 1, url: home } };
  const see = (post) => requests.answer({ type: "overlay-seen", sources: [], post }, from);
  const master = (id) => `https://video.twimg.com/amplify_video/${id}/pl/a.m3u8?tag=14`;
  for (const id of [1, 2]) await load(sniffer, master(id), { headers: { "Content-Type": "application/x-mpegURL" } });

  const [first, second] = ["https://x.com/SpaceX/status/11", "https://x.com/NASA/status/22"];
  await see(first);
  await see(`${second}/video/1`);
  const playlists = [2, 1].map((id) => [master(id), "playlist", true]);
  assert.deepEqual(await list(sniffer), [[second, "page", false], [first, "page", false], ...playlists]);
  await see(first);
  const { entries: shown } = await requests.answer({ type: "overlay-open" }, from);
  assert.deepEqual(shown.filter(({ extra }) => !extra).map(({ name }) => name), ["Post by @SpaceX", "Post by @NASA"]);

  for (const bad of ["https://evil.test/a/status/1", "javascript:1", "https://x.com/settings", "", undefined, 5]) await see(bad);
  assert.equal((await list(sniffer)).length, 4);
  await requests.answer({ type: "overlay-download", url: first }, from);
  assert.deepEqual([app.pages[0].url, app.pages[0].file_name], [first, null]);
});

test("a post on X is known by its player alone, although the playlist came from the cache", async () => {
  const browser = fakeBrowser();
  const url = "https://x.com/SpaceX/status/1732824684683784516";
  browser.openTabs.set(1, { url });
  const { sniffer, requests } = wake(browser);
  await requests.answer({ type: "overlay-seen", sources: [], post: "" }, { id: "own", frameId: 0, url, tab: { id: 1, url } });
  assert.deepEqual(await list(sniffer), [[url, "page", false]]);
});
