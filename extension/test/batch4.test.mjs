import assert from "node:assert/strict";
import { test } from "node:test";
import { headersFor } from "../src/headers.js";
import { matchQualityPref } from "../src/qualities.js";
import { playlistUrl, socialPost } from "../src/rules.js";
import { approxBytes } from "../src/words.js";
import { connected, fakeApp, fakeBrowser, wake } from "./fake.mjs";

const WATCH = "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1234567890ab";
const page = { id: "own", frameId: 0, url: WATCH, tab: { id: 1, url: WATCH } };

const SUB_PICKER_READY = {
  status: "ready",
  title: "Subtitled video",
  qualities: [],
  videos: [
    { id: "v-2160", height: 2160, frame_rate: 60.0, ext: "mp4", codecs: "av01", bandwidth: 8_500_000, size_bytes: 500 * 1024 * 1024, sound: false, language: "" },
    { id: "v-1080", height: 1080, frame_rate: 30.0, ext: "mp4", codecs: "avc1", bandwidth: 3_500_000, size_bytes: 120 * 1024 * 1024, sound: false, language: "" },
    { id: "v-720", height: 720, frame_rate: 30.0, ext: "webm", codecs: "vp9", bandwidth: 1_500_000, size_bytes: 40 * 1024 * 1024, sound: false, language: "" },
  ],
  sounds: [
    { id: "a-251", height: 0, frame_rate: 0.0, ext: "webm", codecs: "opus", bandwidth: 129_000, size_bytes: 5 * 1024 * 1024, sound: false, language: "English" },
    { id: "a-140", height: 0, frame_rate: 0.0, ext: "m4a", codecs: "mp4a", bandwidth: 128_000, size_bytes: 4 * 1024 * 1024, sound: false, language: "English" },
  ],
  subtitles: [
    { id: "en", label: "English" },
    { id: "ja", label: "Japanese" },
  ],
  can_merge: true,
  needs_tool: "",
  error: "",
};

test("subtitles appear in picker, pass subtitle_id on download, and quality preference is remembered", async (t) => {
  const browser = fakeBrowser();
  const app = await fakeApp(t);
  await connected(browser, app);
  browser.openTabs.set(1, { url: WATCH, title: "Subtitled video - YouTube" });
  const { requests } = wake(browser);
  await requests.answer({ type: "overlay-seen", sources: [], post: "" }, page);
  app.probes = [SUB_PICKER_READY];

  const entries = await requests.answer({ type: "list", tabId: 1 }, {});
  const entryUrl = entries[0].url;
  const found = await requests.answer({ type: "qualities", tabId: 1, url: entryUrl, start: true }, {});
  assert.equal(found.playlistUrl, "https://www.youtube.com/playlist?list=PL1234567890ab");
  assert.deepEqual(found.picker.subtitles, [
    { id: "en", label: "English", group: "" },
    { id: "ja", label: "Japanese", group: "" },
  ]);

  // Download 1080p + M4A + English subtitle.
  const dl = await requests.answer({ type: "download", tabId: 1, url: entryUrl, video: "v-1080", sound: "a-140", subtitle: "en", merge: true }, {});
  assert.deepEqual(dl, {});
  const sent = app.added.get(1);
  assert.equal(sent.video_id, "v-1080");
  assert.equal(sent.sound_id, "a-140");
  assert.equal(sent.subtitle_id, "en");
  assert.equal(sent.merge, true);

  // Next probe remembers the 1080p + M4A preference!
  const foundAgain = await requests.answer({ type: "qualities", tabId: 1, url: entryUrl, start: true }, {});
  assert.deepEqual(foundAgain.picker.preferred, { video: "v-1080", sound: "a-140" });
});

test("matchQualityPref supports audio-only and closest-lower height fallback", () => {
  const picker = {
    videos: [
      { id: "v-2160", group: "2160p", text: "2160p · MP4 · ~500 MB", label: "2160p · MP4" },
      { id: "v-720", group: "720p", text: "720p · WEBM · ~40 MB", label: "720p · WEBM" },
    ],
    sounds: [
      { id: "a-opus", label: "English · WEBM · 128 kbps" },
      { id: "a-m4a", label: "English · M4A · 128 kbps" },
    ],
  };
  assert.deepEqual(matchQualityPref(picker, { audioOnly: true, height: 0, videoExt: "", soundExt: "M4A" }), { video: "", sound: "a-m4a" });
  // Asking for 1080p falls back to closest lower (720p).
  assert.deepEqual(matchQualityPref(picker, { audioOnly: false, height: 1080, videoExt: "MP4", soundExt: "M4A" }), { video: "v-720", sound: "a-m4a" });
});

test("playlistUrl extracts YouTube playlists and ignores Radio/Mix RD lists on watch pages", () => {
  assert.equal(playlistUrl("https://www.youtube.com/watch?v=abc&list=PLxyz12345678"), "https://www.youtube.com/playlist?list=PLxyz12345678");
  assert.equal(playlistUrl("https://www.youtube.com/watch?v=abc&list=RDabc12345678"), "");
  assert.equal(playlistUrl("https://www.youtube.com/playlist?list=PLxyz12345678"), "https://www.youtube.com/playlist?list=PLxyz12345678");
  assert.equal(playlistUrl("https://example.com/watch?list=PLxyz12345678"), "");
});

test("open-playlist opens the extracted playlist URL in blood-dm", async (t) => {
  const browser = fakeBrowser();
  const app = await fakeApp(t);
  await connected(browser, app);
  browser.openTabs.set(1, { url: WATCH, title: "Video" });
  const { requests } = wake(browser);
  const res = await requests.answer({ type: "open-playlist", tabId: 1, url: WATCH }, {});
  assert.deepEqual(res, {});
  assert.equal(app.pages.length, 1);
  assert.equal(app.pages[0].url, "https://www.youtube.com/playlist?list=PL1234567890ab");
});

test("socialPost resolves permalinks across X, Reddit, Instagram, Facebook, TikTok, Bluesky, and Threads", () => {
  assert.equal(socialPost("https://x.com/alice/status/123?s=20", "https://x.com/home")?.url, "https://x.com/alice/status/123");
  assert.equal(socialPost("https://www.reddit.com/r/rust/comments/abc123/my_post/?utm=1", "https://www.reddit.com/")?.url, "https://www.reddit.com/r/rust/comments/abc123");
  assert.equal(socialPost("https://www.instagram.com/reel/Cx12345/?igsh=1", "https://www.instagram.com/")?.url, "https://www.instagram.com/reel/Cx12345");
  assert.equal(socialPost("https://www.facebook.com/reel/987654321", "https://www.facebook.com/")?.url, "https://www.facebook.com/reel/987654321");
  assert.equal(socialPost("https://www.tiktok.com/@creator/video/7123456789?is_from_webapp=1", "https://www.tiktok.com/foryou")?.url, "https://www.tiktok.com/@creator/video/7123456789");
  assert.equal(socialPost("https://bsky.app/profile/alice.bsky.social/post/3kabc", "https://bsky.app/")?.url, "https://bsky.app/profile/alice.bsky.social/post/3kabc");
  assert.equal(socialPost("https://www.threads.net/@alice/post/C9abc", "https://www.threads.net/")?.url, "https://www.threads.net/@alice/post/C9abc");
  // Cross-site mismatch is rejected.
  assert.equal(socialPost("https://x.com/alice/status/123", "https://www.reddit.com/"), null);
});

test("overlay-state sends corner and hideInFullscreen only when non-default, and tab-drm reports DRM state", async (t) => {
  const browser = fakeBrowser();
  const app = await fakeApp(t);
  await connected(browser, app);
  browser.openTabs.set(1, { url: "https://video.test/watch", title: "DRM Film" });
  const { requests } = wake(browser);
  const sender = { id: "own", frameId: 0, url: "https://video.test/watch", tab: { id: 1, url: "https://video.test/watch" } };

  // Default omits corner/hideInFullscreen.
  assert.deepEqual(await requests.answer({ type: "overlay-state" }, sender), { show: true });

  await browser.storage.local.set({ buttonCorner: "bottom-left", hideInFullscreen: true });
  assert.deepEqual(await requests.answer({ type: "overlay-state" }, sender), {
    show: true,
    corner: "bottom-left",
    hideInFullscreen: true,
  });

  assert.equal(await requests.answer({ type: "tab-drm", tabId: 1 }, {}), false);
  await requests.answer({ type: "overlay-seen", sources: [], post: "", hasDrm: true }, sender);
  assert.equal(await requests.answer({ type: "tab-drm", tabId: 1 }, {}), true);
});

test("CHIPS partitioned cookies are fetched only for cross-origin subresources", async () => {
  const browser = fakeBrowser();
  browser.openTabs.set(1, { url: "https://app.example/watch" });
  browser.jar = [
    { name: "unpart", value: "1", path: "/", domain: "cdn.other.example" },
    { name: "part", value: "2", path: "/", domain: "cdn.other.example" },
  ];
  const headers = await headersFor(browser, "https://cdn.other.example/video.mp4", 1, "https://app.example/watch");
  assert.ok(headers);
  // First call: unpartitioned; second call: CHIPS partitionKey for topLevelSite https://app.example.
  assert.equal(browser.cookiesAsked.length, 2);
  assert.deepEqual(browser.cookiesAsked[1].partitionKey, { topLevelSite: "https://app.example" });
});

test("approxBytes parses human-readable size strings", () => {
  assert.equal(approxBytes("1080p · MP4 · ~48 MB"), 48 * 1024 * 1024);
  assert.equal(approxBytes("2160p · ~1.5 GB"), Math.round(1.5 * 1024 * 1024 * 1024));
  assert.equal(approxBytes("no size here"), 0);
});
