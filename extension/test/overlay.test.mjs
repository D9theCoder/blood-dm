import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { DEFAULTS, isHidden, readSettings, withoutSite, withSite } from "../src/settings.js";
import { nameInAddress } from "../src/rules.js";
import { connected, fakeApp, fakeBrowser, load, wake } from "./fake.mjs";

const CODE = readFileSync(new URL("../src/overlay.js", import.meta.url), "utf8");
const PAGE = "https://a.test/film";
const sender = (more = {}) => ({ id: "own", frameId: 0, url: PAGE, tab: { id: 1, url: PAGE }, ...more });

class Node {
  constructor(name) {
    Object.assign(this, { localName: name, children: [], attributes: {}, listeners: {}, hidden: false, styles: {}, parentNode: null });
    this.style = { setProperty: (key, value) => (this.styles[key] = value) };
    this.box = { left: 0, top: 0, width: 0, height: 0 };
  }
  set innerHTML(_) {
    throw new Error("innerHTML is forbidden");
  }
  get isConnected() {
    return this.parentNode !== null;
  }
  get parentElement() {
    return this.parentNode;
  }
  setAttribute(name, value) {
    this.attributes[name] = value;
  }
  getAttribute(name) {
    return this.attributes[name] ?? null;
  }
  hasAttribute(name) {
    return name in this.attributes;
  }
  removeAttribute(name) {
    delete this.attributes[name];
  }
  append(...children) {
    for (const child of children) {
      child.remove();
      child.parentNode = this;
      this.children.push(child);
    }
  }
  replaceChildren(...children) {
    for (const child of [...this.children]) child.remove();
    this.append(...children);
  }
  replaceWith(...children) {
    const { parentNode: parent } = this;
    const at = parent.children.indexOf(this);
    this.remove();
    for (const child of children) child.parentNode = parent;
    parent.children.splice(at, 0, ...children);
  }
  remove() {
    if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((child) => child !== this);
    this.parentNode = null;
  }
  attachShadow({ mode }) {
    this.mode = mode;
    this.closedRoot = new Node("root");
    return this.closedRoot;
  }
  addEventListener(type, listener) {
    (this.listeners[type] ??= []).push(listener);
  }
  fire(type, more = {}) {
    for (const listener of [...(this.listeners[type] ?? [])]) listener({ type, isTrusted: true, target: this, stopPropagation() {}, ...more });
  }
  removeEventListener(type, listener) {
    this.listeners[type] = (this.listeners[type] ?? []).filter((one) => one !== listener);
  }
  dispatchEvent({ type, detail }) {
    this.fire(type, { isTrusted: false, detail });
  }
  focus() {
    this.focused = true;
  }
  getBoundingClientRect() {
    const { width, height } = this.box;
    const { left, top } = this.styles.left ? { left: parseFloat(this.styles.left), top: parseFloat(this.styles.top) } : this.box;
    return { left, top, width, height, right: left + width, bottom: top + height };
  }
  querySelectorAll(selector) {
    const names = selector.split(", ").map((name) => name.split("[")[0]);
    return this.all().filter(({ localName }) => selector === "*" || names.includes(localName));
  }
  querySelector(selector) {
    return this.querySelectorAll(selector).find((node) => !selector.includes("/status/") || node.href?.includes("/status/")) ?? null;
  }
  all() {
    return this.children.flatMap((child) => [child, ...child.all()]);
  }
  find(className) {
    return this.all().filter((node) => node.className?.split(" ").includes(className));
  }
}

function player(more = {}) {
  const video = new Node("video");
  return Object.assign(video, { currentSrc: "", readyState: 4, paused: false, box: { left: 100, top: 50, width: 640, height: 360 } }, more);
}

function tag(name, attributes, text = "") {
  return Object.assign(new Node(name), { attributes, textContent: text });
}

const tick = async () => {
  for (let i = 0; i < 20; i++) await null;
};

/** A page with the content script. Its time runs only with `pass`. */
async function run(media, { answers = {}, hidden = false, isTop = true, href = PAGE } = {}) {
  const html = new Node("html");
  html.append(...media);
  const document = new Node("document");
  document.append(html);
  Object.assign(document, { documentElement: html, hidden, baseURI: href, fullscreenElement: null, createElement: (name) => new Node(name), createElementNS: (_, name) => new Node(name) });
  const timers = [];
  const page = { document, html, messages: [], now: 1000, storageListeners: [], timers };
  page.answers = { "overlay-state": { show: true }, "overlay-open": { entries: [], found: null }, "overlay-hover": {}, "overlay-files": {}, "overlay-seen": {}, "overlay-download": {}, "overlay-choose": {}, "overlay-hide": {}, ...answers };
  page.answers["overlay-qualities"] ??= { name: "Film", qualities: [{ format: "v-1", label: "1080p MP4", words: "~48 MB" }], needsTool: "" };
  const window = Object.assign(new Node("window"), { innerWidth: 1280, innerHeight: 720 });
  window.top = isTop ? window : {};
  const timer = (listener, time, every) => (timers.push({ listener, at: page.now + time, every }), timers.at(-1));
  const sandbox = {
    window,
    document,
    location: { href, hostname: new URL(href).hostname },
    performance: { now: () => page.now },
    setTimeout: (listener, time) => timer(listener, time),
    setInterval: (listener, time) => timer(listener, time, time),
    clearTimeout: (one) => void (timers.includes(one) && timers.splice(timers.indexOf(one), 1)),
    clearInterval: (one) => void timers.splice(timers.indexOf(one), 1),
    requestAnimationFrame: (listener) => timer(listener, 16),
    MutationObserver: class {
      constructor(listener) {
        page.mutate = listener;
      }
      observe() {}
      disconnect() {}
    },
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    URL,
    CustomEvent: class {
      constructor(type, { detail } = {}) {
        Object.assign(this, { type, detail });
      }
    },
    CSSStyleSheet: class {
      replaceSync() {}
    },
    chrome: {
      runtime: {
        id: "own",
        async sendMessage(message) {
          page.messages.push(JSON.parse(JSON.stringify(message)));
          const answer = page.answers[message.type];
          if (answer instanceof Error) throw answer;
          if (typeof answer === "function") return answer(message);
          return answer;
        },
      },
      storage: { onChanged: { addListener: (listener) => page.storageListeners.push(listener) } },
    },
  };
  Object.assign(page, { window, sandbox });
  page.pass = async (time) => {
    const end = page.now + time;
    for (;;) {
      const next = timers.filter(({ at }) => at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      page.now = Math.max(page.now, next.at);
      if (next.every) next.at += next.every;
      else timers.splice(timers.indexOf(next), 1);
      next.listener();
      await tick();
    }
    page.now = end;
    await tick();
  };
  page.of = (type) => page.messages.filter((message) => message.type === type);
  const given = Object.keys(sandbox);
  vm.runInNewContext(CODE, sandbox);
  page.leaked = Object.keys(sandbox).filter((name) => !given.includes(name));
  await tick();
  await page.pass(10);
  page.host = () => html.children.find((node) => node.mode) ?? document.fullscreenElement?.children.find((node) => node.mode);
  page.shown = () => page.host()?.styles.display === "block";
  page.part = (className) => page.host().closedRoot.find(className)[0];
  page.click = async (node, isTrusted = true) => (node.fire("click", { isTrusted }), tick());
  return page;
}

test("a playing video gets one button at its top right, in a closed root", async () => {
  const page = await run([player()]);
  assert.ok(page.shown());
  const host = page.host();
  assert.equal(host.mode, "closed");
  assert.deepEqual([host.styles.position, host.styles["z-index"], host.styles.left, host.styles.top], ["fixed", "2147483647", "728px", "62px"]);
  const icon = page.part("pill");
  assert.deepEqual([icon.getAttribute("aria-label"), icon.title, icon.textContent], ["Download this video", "Download this video", ""]);
  assert.deepEqual(icon.all().map(({ localName }) => localName), ["svg", "path", "path"]);
  assert.deepEqual(page.leaked, ["__bloodDmOverlay"]);
  page.mutate();
  await page.pass(3000);
  assert.equal(page.html.children.filter((node) => node.mode).length, 1);
});

test("a second copy of the script changes nothing, and one after an update takes over", async () => {
  const page = await run([player()]);
  const buttons = () => page.html.children.filter((node) => node.mode);
  const first = page.host();
  vm.runInNewContext(CODE, page.sandbox);
  await page.pass(3000);
  assert.deepEqual(buttons(), [first]);

  // The update cuts the old copy off, and the new one has its own connection to the extension.
  const { runtime } = page.sandbox.chrome;
  page.sandbox.chrome = { ...page.sandbox.chrome, runtime: { ...runtime } };
  runtime.id = undefined;
  vm.runInNewContext(CODE, page.sandbox);
  await page.pass(3000);
  assert.equal(buttons().length, 1);
  assert.notEqual(buttons()[0], first);
});

test("small, empty, hidden, protected and live camera players get no button", async () => {
  for (const more of [
    { box: { left: 0, top: 0, width: 199, height: 300 } },
    { box: { left: 0, top: 900, width: 640, height: 360 } },
    { readyState: 0 },
    { checkVisibility: () => false },
    { mediaKeys: {} },
    { srcObject: { getTracks() {} } },
  ]) assert.ok(!(await run([player(more)])).shown(), JSON.stringify(more));
  assert.ok(!(await run([])).shown());
});

test("the playing video wins, and the button follows it", async () => {
  const playing = player({ box: { left: 0, top: 0, width: 600, height: 340 } });
  const page = await run([player({ paused: true }), playing]);
  assert.equal(page.host().styles.top, "12px");
  playing.box.top = 100;
  page.window.fire("scroll");
  await page.pass(20);
  assert.equal(page.host().styles.top, "112px");
  playing.box.top = -2000;
  page.window.fire("scroll");
  await page.pass(20);
  assert.ok(!page.shown());
});

test("the button follows the pointer from video to video, and its list is about that one", async () => {
  const at = (top, more) => player({ box: { left: 0, top, width: 600, height: 300 }, ...more });
  const [first, second] = [at(0), at(320, { paused: true, currentSrc: "https://a.test/b.mp4" })];
  const page = await run([first, second]);
  const move = async (x, y, isTrusted = true) => (page.document.fire("pointermove", { clientX: x, clientY: y, isTrusted }), page.pass(100));
  assert.equal(page.host().styles.top, "12px");
  await move(50, 400, false);
  assert.equal(page.host().styles.top, "12px");
  await move(50, 400);
  assert.equal(page.host().styles.top, "332px");
  await move(900, 400);
  await page.pass(3000);
  assert.equal(page.host().styles.top, "332px");
  await page.click(page.part("pill"));
  assert.deepEqual(page.of("overlay-open"), [{ type: "overlay-open", focus: [{ url: "https://a.test/b.mp4", isAudio: false }], post: "" }]);
  await move(50, 50);
  assert.ok(page.host().styles.top === "332px" && !page.part("menu").hidden);
  page.document.fire("pointerdown", { target: first });
  await move(50, 50);
  assert.equal(page.host().styles.top, "12px");
  first.box.top = -290;
  await page.pass(1500);
  assert.equal(page.host().styles.top, "332px");
});

test("a player that loads nothing before Play gets its button when its address is known", async () => {
  const idle = (attributes = {}, more = {}) => Object.assign(player({ readyState: 0, paused: true, ...more }), { attributes });
  const inside = idle();
  inside.append(Object.assign(tag("source", { "data-src": "/v/b.mpd" }), { src: "" }));
  for (const [video, url] of [
    [idle({}, { src: "https://a.test/a.mp4" }), "https://a.test/a.mp4"],
    [idle({ "data-hls": "/v/a.m3u8" }), "https://a.test/v/a.m3u8"],
    [idle({ "data-video-src": "//b.test/a.mp4" }), "https://b.test/a.mp4"],
    [idle({ "data-file": "a.mp4" }), "https://a.test/a.mp4"],
    [inside, "https://a.test/v/b.mpd"],
  ]) {
    const page = await run([video]);
    assert.ok(page.shown(), url);
    assert.deepEqual(page.of("overlay-seen")[0].sources, [{ url, isAudio: false }]);
  }
  assert.ok(!(await run([idle({}, { src: "blob:https://a.test/1" })])).shown());
  assert.ok(!(await run([idle({ "data-src": "javascript:alert(1)" })])).shown());
  // On an X timeline, an unplayed blob video inside a status post already knows its post URL.
  const article = new Node("article");
  const statusLink = Object.assign(new Node("a"), { href: "https://x.com/SpaceX/status/1234567890" });
  statusLink.attributes = { href: "/SpaceX/status/1234567890" };
  const xVideo = idle({}, { currentSrc: "blob:https://x.com/1" });
  article.append(statusLink, xVideo);
  const xPage = await run([article], { href: "https://x.com/SpaceX" });
  assert.ok(xPage.shown(), "X timeline video with known status post shows button before Play");
});

test("the words in the head name a video, and only for the page that they came with", async () => {
  const data = JSON.stringify({ "@graph": [{ "@type": ["Thing", "VideoObject"], contentUrl: "https://cdn.test/c.MP4/" }, { "@type": "Article", contentUrl: "https://cdn.test/no.mp4" }] });
  const head = () => [
    tag("meta", { property: "og:video", content: "https://cdn.test/a.mp4" }),
    tag("meta", { property: "og:video:secure_url", content: "https://cdn.test/a.mp4" }),
    tag("meta", { name: "twitter:player:stream", content: "/b.m3u8?x=1" }),
    tag("meta", { property: "og:video:url", content: "https://player.test/embed/5" }),
    tag("meta", { property: "og:image", content: "https://cdn.test/no.mp4" }),
    tag("script", { type: "application/ld+json" }, data),
    tag("script", { type: "application/ld+json" }, "{ broken contentUrl"),
    tag("script", { type: "application/ld+json" }, `"contentUrl${"x".repeat(300_000)}"`),
  ];
  const urls = (page) => page.of("overlay-seen").at(-1).sources.map(({ url }) => url);
  const page = await run(head());
  assert.deepEqual(urls(page), ["https://cdn.test/a.mp4", "https://a.test/b.m3u8?x=1", "https://cdn.test/c.MP4/"]);
  assert.equal(page.host(), undefined);
  page.sandbox.location.href = "https://a.test/other";
  await page.pass(3000);
  assert.equal(page.of("overlay-seen").length, 1);
  assert.ok((await run([...head(), player({ readyState: 0 })])).shown());
});

test("playlists that the page loads are reported, checked and leave with their page", async () => {
  const page = await run([player({ currentSrc: "blob:https://a.test/1" })]);
  const find = async (detail) => (page.document.fire("blood-dm-playlist", { isTrusted: false, detail }), page.pass(1000));
  for (const bad of [undefined, 5, {}, "blob:https://a.test/1", "javascript:alert(1)", `https://a.test/${"a".repeat(9000)}`]) await find(bad);
  assert.equal(page.of("overlay-seen").length, 1);
  const url = "https://a.test/api/play?id=1";
  await find(url);
  await find(url);
  assert.deepEqual(page.of("overlay-seen").slice(1).map(({ sources }) => sources), [[{ url, isAudio: false, isPlaylist: true }]]);
  for (let i = 0; i < 30; i++) await find(`https://a.test/api/part?id=${i}`);
  assert.equal(page.of("overlay-seen").at(-1).sources.length, 20);
  page.sandbox.location.href = "https://a.test/other";
  await page.pass(5000);
  assert.ok(page.of("overlay-seen").at(-1).sources.length <= 4);
});

test("in fullscreen the button goes along", async () => {
  const video = player();
  const page = await run([video]);
  const full = new Node("div");
  page.html.append(full);
  page.document.fullscreenElement = full;
  page.document.fire("fullscreenchange");
  await page.pass(20);
  assert.ok(full.children.some((node) => node.mode));
  page.document.fullscreenElement = video;
  page.document.fire("fullscreenchange");
  await page.pass(20);
  assert.equal(page.host().getAttribute("popover"), "manual");
});

test("direct addresses are reported at once and only when they change", async () => {
  const source = Object.assign(new Node("source"), { src: "https://a.test/b.webm" });
  const video = player({ currentSrc: "https://a.test/a.mp4" });
  video.append(source);
  const page = await run([video]);
  await page.pass(5000);
  assert.deepEqual(page.of("overlay-seen"), [
    { type: "overlay-seen", sources: [{ url: "https://a.test/a.mp4", isAudio: false }, { url: "https://a.test/b.webm", isAudio: false }], post: "" },
  ]);
  page.sandbox.location.href = "https://a.test/other";
  await page.pass(2000);
  assert.equal(page.of("overlay-seen").length, 2);

  for (const address of ["blob:https://a.test/1", "data:video/mp4,x", "mediasource:x", ""]) {
    const other = await run([player({ currentSrc: address })]);
    assert.deepEqual(other.of("overlay-seen"), [{ type: "overlay-seen", sources: [], post: "" }], address);
  }
});

test("a player in an open shadow root is found", async () => {
  const wrapper = new Node("shreddit-player");
  wrapper.shadowRoot = new Node("root");
  wrapper.shadowRoot.append(player({ currentSrc: "https://a.test/a.mp4" }));
  const page = await run([wrapper]);
  assert.ok(page.shown());
  assert.equal(page.of("overlay-seen")[0].sources.length, 1);
});

test("a hidden document does nothing, a busy page is looked at twice a second at most", async () => {
  const page = await run([player()], { hidden: true });
  page.mutate();
  await page.pass(5000);
  assert.equal(page.of("overlay-seen").length, 0);

  const busy = await run([player()]);
  let looks = 0;
  const { querySelectorAll } = busy.document;
  busy.document.querySelectorAll = (selector) => ((looks += selector === "video, audio"), querySelectorAll.call(busy.document, selector));
  for (let i = 0; i < 100; i++) {
    busy.mutate();
    await busy.pass(20);
  }
  assert.ok(looks > 0 && looks <= 5, String(looks));

  const empty = await run([], { isTop: false });
  empty.document.querySelectorAll = () => assert.fail("a frame without a player looks only after a change");
  await empty.pass(5000);
});

const lines = (page, className) => page.host().closedRoot.find(className).map((node) => node.children.map(({ textContent }) => textContent).join(" ").trim());

test("only a person can press the button", async () => {
  const page = await run([player()], { answers: { "overlay-open": { entries: [{ url: "u", extra: false, name: "n", words: "Video" }], found: null } } });
  await page.click(page.part("pill"), false);
  assert.ok(page.part("menu").hidden);
  await page.click(page.part("pill"));
  assert.ok(!page.part("menu").hidden);
  for (const part of ["row", "choose", "hide", "dismiss", "close"]) await page.click(page.part(part), false);
  assert.deepEqual([page.of("overlay-download").length, page.of("overlay-choose").length, page.of("overlay-hide").length, page.shown()], [0, 0, 0, true]);
});

test("the menu lists the qualities, and a click downloads one without the window of the app", async () => {
  const name = "<img src=x onerror=alert(1)>";
  const qualities = [
    { format: "v-1080", label: "1080p MP4", words: "~48 MB" },
    { format: "a-1", label: "Audio M4A", words: "" },
  ];
  let answer;
  const page = await run([player()], {
    answers: {
      "overlay-open": { entries: [{ url: "page", extra: false, name: "Page", words: "Video page" }], found: null },
      "overlay-qualities": () => new Promise((resolve) => (answer = resolve)),
      "overlay-download": { error: "Update blood-dm, then try again." },
    },
  });
  await page.click(page.part("pill"));
  assert.equal(page.part("pill").getAttribute("aria-expanded"), "true");
  assert.equal(page.part("status").textContent, "Finding qualities…");
  answer({ name, qualities, needsTool: "" });
  await tick();
  assert.equal(page.part("title").textContent, name);
  assert.deepEqual(lines(page, "row"), ["1080p MP4 · ~48 MB", "Audio M4A"]);
  assert.deepEqual([page.part("status").textContent, page.part("install"), page.part("more")], ["", undefined, undefined]);

  const [first] = page.host().closedRoot.find("row");
  await page.click(first);
  assert.equal(page.part("status").textContent, "Update blood-dm, then try again.");
  assert.ok(page.part("error"));
  let sent;
  page.answers["overlay-download"] = () => new Promise((resolve) => (sent = resolve));
  await page.click(first);
  await page.click(first);
  assert.equal(page.part("state").textContent, "Downloading…");
  sent({});
  await tick();
  await page.click(first);
  assert.deepEqual([page.part("state").textContent, page.part("status").textContent], ["Started", ""]);
  assert.deepEqual(page.of("overlay-download"), Array(2).fill({ type: "overlay-download", url: "page", format: "v-1080" }));
  assert.equal(page.of("overlay-choose").length, 0);

  assert.equal(page.part("choose").textContent, "Choose folder in blood-dm…");
  await page.click(page.part("choose"));
  assert.deepEqual(page.of("overlay-choose"), [{ type: "overlay-choose", url: "page" }]);
  assert.equal(page.part("status").textContent, "Sent to blood-dm");

  page.part("box").fire("keydown", { key: "Escape" });
  assert.ok(page.part("menu").hidden && page.part("pill").focused);
});

const PAGE_OPEN = { entries: [{ url: "page", extra: false, name: "Page", words: "Video page" }], found: null };
const pickerAnswer = (more = {}) => ({
  name: "The film",
  qualities: [],
  needsTool: "",
  picker: {
    videos: [
      { id: "v-2160", label: "2160p60 · MP4 (AV1) · ~1.2 GB · video only", sound: false },
      { id: "v-360", label: "360p · MP4 (H.264) · ~15 MB · with sound", sound: true },
    ],
    sounds: [
      { id: "a-251", label: "English · WEBM · ~5 MB" },
      { id: "a-140", label: "English · M4A · ~5 MB" },
    ],
    canMerge: true,
    ...more,
  },
});

test("the menu's picker has Video and Sound with None first, and downloads the pick", async () => {
  const page = await run([player()], { answers: { "overlay-open": PAGE_OPEN, "overlay-qualities": pickerAnswer() } });
  await page.click(page.part("pill"));
  const root = page.host().closedRoot;
  const [video, sound] = root.querySelectorAll("select");
  assert.deepEqual([video.getAttribute("aria-label"), sound.getAttribute("aria-label")], ["Video", "Sound"]);
  assert.deepEqual(video.children.map((one) => [one.value, one.textContent]), [
    ["", "None"],
    ["v-2160", "2160p60 · MP4 (AV1) · ~1.2 GB · video only"],
    ["v-360", "360p · MP4 (H.264) · ~15 MB · with sound"],
  ]);
  assert.deepEqual(sound.children.map((one) => [one.value, one.textContent]), [
    ["", "None"],
    ["a-251", "English · WEBM · ~5 MB"],
    ["a-140", "English · M4A · ~5 MB"],
  ]);
  assert.deepEqual([video.value, sound.value], ["v-2160", "a-251"]);
  assert.equal(root.find("row").length, 0);
  const box = root.find("merge")[0].children[0];
  assert.deepEqual([box.type, box.checked, box.disabled], ["checkbox", true, false]);
  assert.ok(!page.part("pick").hidden && !page.part("merge").hidden);
  assert.ok(page.part("notice").hidden && page.part("install").hidden);
  assert.equal(page.part("choose").textContent, "Choose folder in blood-dm…");
  const button = page.part("picker-download");
  assert.equal(button.getAttribute("aria-disabled"), "false");

  await page.click(button);
  assert.equal(page.part("state").textContent, "Started");
  assert.deepEqual(page.of("overlay-download"), [{ type: "overlay-download", url: "page", video: "v-2160", sound: "a-251", merge: true }]);
});

test("the overlay picker hides merge for a muxed video and restores the sound choice after", async () => {
  const page = await run([player()], { answers: { "overlay-open": PAGE_OPEN, "overlay-qualities": pickerAnswer() } });
  await page.click(page.part("pill"));
  const root = page.host().closedRoot;
  const [video, sound] = root.querySelectorAll("select");
  const box = root.find("merge")[0].children[0];
  box.checked = false;
  box.fire("change");
  sound.value = "a-140";
  sound.fire("change");
  video.value = "v-360";
  video.fire("change");
  assert.equal(sound.disabled, true);
  assert.deepEqual([sound.value, sound.children[0].textContent], ["", "Included in video"]);
  assert.ok(page.part("merge").hidden);
  await page.click(page.part("picker-download"));
  assert.deepEqual(page.of("overlay-download"), [{ type: "overlay-download", url: "page", video: "v-360", sound: "", merge: false }]);

  video.value = "v-2160";
  video.fire("change");
  assert.equal(sound.disabled, false);
  assert.equal(sound.value, "a-140");
  assert.deepEqual(sound.children.map((one) => one.value), ["", "a-251", "a-140"]);
  assert.ok(!page.part("merge").hidden && box.checked === true);
  await page.click(page.part("picker-download"));
  assert.deepEqual(page.of("overlay-download")[1], { type: "overlay-download", url: "page", video: "v-2160", sound: "a-140", merge: true });
});

test("without ffmpeg the overlay picker shows the banner and still downloads two files", async () => {
  const page = await run([player()], { answers: { "overlay-open": PAGE_OPEN, "overlay-qualities": pickerAnswer({ canMerge: false }) } });
  await page.click(page.part("pill"));
  const root = page.host().closedRoot;
  const box = root.find("merge")[0].children[0];
  assert.ok(!page.part("notice").hidden && page.part("notice").textContent === "ffmpeg is not installed. Video and sound download as two files.");
  assert.ok(!page.part("install").hidden && page.part("install").textContent === "Install ffmpeg in blood-dm");
  assert.deepEqual([box.checked, box.disabled], [false, true]);
  assert.ok(!page.part("merge").hidden);
  assert.equal(root.querySelectorAll("select").length, 2);
  await page.click(page.part("picker-download"));
  assert.deepEqual(page.of("overlay-download"), [{ type: "overlay-download", url: "page", video: "v-2160", sound: "a-251", merge: false }]);
  assert.equal(page.part("state").textContent, "Started");
  await page.click(page.part("install"));
  assert.deepEqual(page.of("overlay-choose"), [{ type: "overlay-choose", url: "page" }]);
  assert.equal(page.part("status").textContent, "Sent to blood-dm");

  // No video-only format: merging is not on offer, so the banner would be noise.
  const muxed = await run([player()], { answers: { "overlay-open": PAGE_OPEN, "overlay-qualities": pickerAnswer({ canMerge: false, videos: [pickerAnswer().picker.videos[1]] }) } });
  await muxed.click(muxed.part("pill"));
  assert.ok(muxed.part("notice").hidden && muxed.part("install").hidden);
  assert.ok(muxed.part("merge").hidden);
});

test("the overlay picker disables Download on None and None, and hides the other half when only one kind exists", async () => {
  const page = await run([player()], { answers: { "overlay-open": PAGE_OPEN, "overlay-qualities": pickerAnswer() } });
  await page.click(page.part("pill"));
  const root = page.host().closedRoot;
  const [video, sound] = root.querySelectorAll("select");
  video.value = "";
  video.fire("change");
  sound.value = "";
  sound.fire("change");
  assert.ok(page.part("merge").hidden);
  assert.equal(page.part("picker-download").getAttribute("aria-disabled"), "true");
  await page.click(page.part("picker-download"));
  assert.equal(page.of("overlay-download").length, 0);
  sound.value = "a-251";
  sound.fire("change");
  assert.equal(page.part("picker-download").getAttribute("aria-disabled"), "false");
  await page.click(page.part("picker-download"));
  assert.deepEqual(page.of("overlay-download"), [{ type: "overlay-download", url: "page", video: "", sound: "a-251", merge: false }]);

  const sounds = await run([player()], { answers: { "overlay-open": PAGE_OPEN, "overlay-qualities": pickerAnswer({ videos: [] }) } });
  await sounds.click(sounds.part("pill"));
  const picks = sounds.host().closedRoot.find("pick");
  assert.ok(picks[0].hidden && !picks[1].hidden);
  assert.ok(sounds.part("merge").hidden);
  await sounds.click(sounds.part("picker-download"));
  assert.deepEqual(sounds.of("overlay-download"), [{ type: "overlay-download", url: "page", video: "", sound: "a-251", merge: false }]);

  const videos = await run([player()], { answers: { "overlay-open": PAGE_OPEN, "overlay-qualities": pickerAnswer({ sounds: [] }) } });
  await videos.click(videos.part("pill"));
  const only = videos.host().closedRoot.find("pick");
  assert.ok(!only[0].hidden && only[1].hidden);
  assert.ok(videos.part("merge").hidden);
  await videos.click(videos.part("picker-download"));
  assert.deepEqual(videos.of("overlay-download"), [{ type: "overlay-download", url: "page", video: "v-2160", sound: "", merge: false }]);
});

test("the other videos of the page wait behind one line and open their own menu", async () => {
  const entry = (url, extra = false) => ({ url, extra, name: url, words: "Video" });
  const page = await run([player()], {
    answers: {
      "overlay-open": { entries: [entry("part", true), entry("a"), entry("b")], found: null },
      "overlay-qualities": ({ url }) => ({ name: url, qualities: [{ format: "f", label: url, words: "" }], needsTool: "" }),
    },
  });
  await page.click(page.part("pill"));
  assert.equal(page.part("title").textContent, "a");
  assert.equal(page.part("more").textContent, "Show 2 more videos");
  await page.click(page.part("more"));
  assert.deepEqual(lines(page, "other"), ["part Video", "b Video"]);
  assert.ok(page.part("other").focused);
  await page.click(page.host().closedRoot.find("other")[1]);
  assert.deepEqual([page.part("title").textContent, page.part("more").textContent], ["b", "Show 2 more videos"]);
});

test("a page without a known video asks the app, and problems and missing programs have a way on", async () => {
  const page = await run([player()], { answers: { "overlay-qualities": { name: "Page", qualities: [], needsTool: "yt-dlp" } } });
  await page.click(page.part("pill"));
  assert.deepEqual(page.of("overlay-qualities"), [{ type: "overlay-qualities" }]);
  assert.deepEqual([page.part("status").textContent, page.part("install").textContent, page.part("choose")], ["This video needs yt-dlp, free software.", "Install yt-dlp in blood-dm", undefined]);
  await page.click(page.part("install"));
  assert.equal(page.of("overlay-choose").length, 1);

  const again = async (answer) => {
    page.answers["overlay-qualities"] = answer;
    await page.click(page.part("pill"));
    await page.click(page.part("pill"));
  };
  await again({ name: "Page", qualities: [{ format: "v", label: "360p MP4", words: "" }], needsTool: "ffmpeg" });
  assert.equal(page.part("install").textContent, "Install ffmpeg for more qualities");
  await again({ name: "Page", error: "This is a live stream.", qualities: [], needsTool: "" });
  assert.ok(page.part("error").textContent === "This is a live stream." && page.part("choose").textContent === "Open in blood-dm");
  await again(new Error("the extension was updated"));
  assert.ok(page.part("error").textContent.includes("Try again") && !page.part("choose"));
});

test("the x hides the button for this page view, and the settings for all", async () => {
  const page = await run([player()]);
  for (const [i, part] of ["close", "dismiss"].entries()) {
    if (part === "dismiss") await page.click(page.part("pill"));
    await page.click(page.part(part));
    assert.ok(!page.shown());
    await page.pass(3000);
    assert.ok(!page.shown());
    page.sandbox.location.href = `https://a.test/other${i}`;
    await page.pass(3000);
    assert.ok(page.shown());
  }

  const change = async (show, key) => {
    page.answers["overlay-state"] = { show };
    for (const listener of page.storageListeners) listener({ [key]: {} }, "local");
    await tick();
  };
  await change(false, "takeOver");
  assert.ok(page.shown());
  await change(false, "floatingButton");
  assert.ok(!page.shown());
  await change(true, "hiddenOn");
  assert.ok(page.shown());
  await page.click(page.part("pill"));
  await page.click(page.part("hide"));
  assert.ok(!page.shown() && page.of("overlay-hide").length === 1);
});

test("an old script goes away after an update of the extension", async () => {
  const page = await run([player()]);
  page.sandbox.chrome.runtime.id = undefined;
  await page.pass(2000);
  assert.equal(page.host(), undefined);
  assert.equal(page.timers.length, 0);
});

test("the button is on by default, and sites can be hidden and shown again", async () => {
  assert.deepEqual([DEFAULTS.floatingButton, DEFAULTS.hiddenOn], [true, ""]);
  const browser = fakeBrowser();
  const { requests } = wake(browser);
  const shows = async (from) => (await requests.answer({ type: "overlay-state" }, from)).show;
  const embed = sender({ frameId: 3, url: "https://www.youtube.com/embed/x" });
  assert.ok((await shows(sender())) && (await shows(embed)));
  await requests.answer({ type: "overlay-hide" }, embed);
  await requests.answer({ type: "overlay-hide" }, sender());
  assert.equal((await readSettings(browser)).hiddenOn, "a.test");
  assert.ok(!(await shows(sender())) && !(await shows(embed)));
  assert.ok(await shows(sender({ url: "https://b.test/", tab: { id: 2, url: "https://b.test/" } })));
  await browser.storage.local.set({ hiddenOn: "", floatingButton: false });
  assert.equal(await shows(sender()), false);

  assert.equal(withSite("b.test\n", "https://a.test/x"), "b.test\na.test");
  assert.equal(withSite("a.test", "https://www.a.test/x"), "a.test");
  assert.equal(withSite("", "about:blank"), "");
  assert.ok(isHidden({ hiddenOn: "https://a.test/page" }, "https://m.a.test/"));
  assert.ok(!isHidden({ hiddenOn: "a.test" }, "https://nota.test/"));
  assert.equal(withoutSite("b.test\na.test\nm.a.test", "https://m.a.test/"), "b.test");
});

test("a page can only speak for its own tab, and gets no headers", async (t) => {
  const browser = fakeBrowser();
  const app = await fakeApp(t);
  await connected(browser, app);
  browser.openTabs.set(1, { url: PAGE, title: "Film" });
  browser.openTabs.set(2, { url: "https://bank.test/", title: "Bank" });
  browser.jar = [{ name: "a", value: "very-secret", path: "/" }];
  const { sniffer, requests } = wake(browser);
  await load(sniffer, "https://bank.test/a.mp4", { tab: 2, headers: { "Content-Type": "video/mp4", "Content-Length": 9e6 } });
  const url = "https://a.test/a.mp4";
  await load(sniffer, url, { sent: { Cookie: "very-secret" }, headers: { "Content-Type": "video/mp4", "Content-Length": 9e6 } });
  const answer = (await requests.answer({ type: "overlay-open", tabId: 2 }, sender())).entries;
  assert.deepEqual(answer, [{ url, direct: true, extra: false, name: "a.mp4", words: "Video, 8.5 MB" }]);
  assert.deepEqual(await requests.answer({ type: "overlay-download", tabId: 2, url: "https://bank.test/a.mp4" }, sender()), {
    error: "The page changed. Load it again, then try once more.",
  });
  for (const type of ["list", "download", "state", "other", undefined]) {
    assert.equal(await requests.answer({ type, tabId: 2, url }, sender()), null);
  }
  assert.equal(await requests.answer(null, sender()), null);
  assert.equal(app.added.size, 0);
  assert.deepEqual(await requests.answer({ type: "overlay-download", url }, sender()), {});
  assert.equal(app.added.get(1).url, url);
  const popup = { id: "own", url: `${browser.own}popup.html`, tab: { id: 9, url: `${browser.own}popup.html` } };
  assert.equal((await requests.answer({ type: "list", tabId: 1 }, popup)).length, 1);
});

test("addresses from a page are checked, counted and never listed twice", async () => {
  const browser = fakeBrowser();
  await browser.storage.session.set({ connection: { port: 4567, token: "t" } });
  const { sniffer, requests } = wake(browser);
  const seen = (sources) => requests.answer({ type: "overlay-seen", sources, tabId: 7 }, sender());
  const bad = ["javascript:alert(1)", "file:///C:/a.mp4", "blob:https://a.test/1", 5, null, {}, `https://a.test/${"a".repeat(9000)}.mp4`];
  await seen([null, "x", ...bad.map((url) => ({ url }))]);
  await seen([{ url: "http://127.0.0.1:4567/a.mp4" }]);
  for (const sources of [undefined, "x", { length: 5 }]) await seen(sources);
  assert.deepEqual(await sniffer.entries(1), []);

  await seen([{ url: "https://a.test/a.mp4#t=1", isAudio: "yes", headers: [{ name: "Cookie", value: "x" }] }]);
  await seen([{ url: "https://a.test/a.mp4" }]);
  await load(sniffer, "https://a.test/a.mp4", { headers: { "Content-Type": "video/mp4", "Content-Length": 9e6 }, sent: { Cookie: "live=1" } });
  const [entry, ...others] = await sniffer.entries(1);
  assert.equal(others.length, 0);
  assert.deepEqual([entry.kind, entry.size, entry.headers], ["video", 9e6, [{ name: "Cookie", value: "live=1" }]]);

  await seen(Array.from({ length: 200 }, (_, i) => ({ url: `https://a.test/many/${i}.mp4` })));
  assert.equal((await sniffer.entries(1)).length, 21);
  assert.deepEqual(await sniffer.entries(7), []);
});

test("the list starts with the video under the button, and the popup keeps its order", async () => {
  const browser = fakeBrowser();
  browser.openTabs.set(1, { url: PAGE, title: "Film" });
  const { requests } = wake(browser);
  const file = (name) => `https://a.test/${name}.mp4`;
  const seen = (urls, from) => requests.answer({ type: "overlay-seen", sources: urls.map((url) => ({ url })) }, from);
  await seen([file("a"), file("b"), file("c")], sender());
  await seen(["https://b.test/embedded.mp4"], sender({ frameId: 7, url: "https://b.test/embed" }));
  const list = async (more, from = sender()) => (await requests.answer({ type: "overlay-open", ...more }, from)).entries.map(({ url }) => url.split("/").at(-1));
  assert.deepEqual(await list(), ["embedded.mp4", "c.mp4", "b.mp4", "a.mp4"]);
  assert.deepEqual(await list({ focus: [{ url: `${file("a")}#t=5` }] }), ["a.mp4", "embedded.mp4", "c.mp4", "b.mp4"]);
  await seen([file("d")], sender());
  assert.equal((await list({ focus: [] }, sender({ frameId: 7, url: "https://b.test/embed" })))[0], "embedded.mp4");
  for (const focus of ["x", [null, 5], { length: 3 }]) assert.equal((await list({ focus, post: {} })).length, 5);
  assert.equal((await requests.answer({ type: "list", tabId: 1 })).at(0).url, file("d"));
});

test("a playlist without a sign in its address keeps the live headers of its request", async () => {
  const { sniffer, requests } = wake(fakeBrowser());
  const url = "https://a.test/api/play?id=1";
  await load(sniffer, url, { headers: { "Content-Type": "text/plain" }, sent: { Cookie: "live=1", Referer: PAGE } });
  assert.deepEqual(await sniffer.entries(1), []);
  await requests.answer({ type: "overlay-seen", sources: [{ url, isPlaylist: true }] }, sender());
  const [entry] = await sniffer.entries(1);
  assert.deepEqual([entry.url, entry.kind, entry.headers.length], [url, "playlist", 2]);
});

test("a cached embed is known by its player alone", async () => {
  const { sniffer, requests } = wake(fakeBrowser());
  const url = "https://www.youtube.com/embed/dQw4w9WgXcQ";
  await requests.answer({ type: "overlay-seen", sources: [] }, sender({ frameId: 3, url }));
  assert.deepEqual((await sniffer.entries(1)).map(({ url: found, kind }) => [found, kind]), [["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "page"]]);
});

function link(href, more = {}, text = "") {
  return tag("a", { href, ...more }, text);
}

test("the links to files are reported once, and again when they change", async () => {
  const late = link("/later");
  const shadow = new Node("x-list");
  shadow.shadowRoot = new Node("root");
  shadow.shadowRoot.append(link("https://a.test/in-shadow.iso"));
  const page = await run([
    link("/files/setup.exe#top", {}, "  Get\n it "),
    link("https://a.test/files/setup.exe"),
    link("https://sf.test/projects/x/files/x.tar.gz/download"),
    link("/get?filename=a.zip"),
    link("/export", { download: "" }, "Export"),
    link("/notes.txt", { download: "my notes.txt" }),
    link("/photo.jpg"),
    link("/notes.txt"),
    link("/README.md"),
    link("/index.html"),
    link("/part.ts"),
    link("/page"),
    link("#a.zip"),
    link("blob:https://a.test/1", { download: "a.zip" }),
    link("javascript:a.zip"),
    link("https://github.com/a/b/blob/main/a.zip"),
    link("https://wiki.test/wiki/File:A.jpg"),
    late,
    shadow,
  ]);
  const files = () => page.of("overlay-files").at(-1).files;
  assert.deepEqual(files(), [
    { url: "https://a.test/files/setup.exe", name: "setup.exe", label: "Get it" },
    { url: "https://sf.test/projects/x/files/x.tar.gz/download", name: "x.tar.gz", label: "" },
    { url: "https://a.test/get?filename=a.zip", name: "a.zip", label: "" },
    { url: "https://a.test/export", name: "", label: "Export" },
    { url: "https://a.test/notes.txt", name: "my notes.txt", label: "" },
    { url: "https://a.test/photo.jpg", name: "photo.jpg", label: "" },
    { url: "https://a.test/in-shadow.iso", name: "in-shadow.iso", label: "" },
  ]);
  await page.pass(5000);
  assert.equal(page.of("overlay-files").length, 1);
  late.attributes.href = "/later.zip";
  page.mutate();
  await page.pass(1000);
  assert.equal(page.of("overlay-files").length, 2);
  assert.ok(files().some(({ url }) => url === "https://a.test/later.zip"));
  page.html.replaceChildren();
  page.mutate();
  await page.pass(1000);
  assert.deepEqual(files(), []);
});

test("a page without files says nothing, frames report too, and big pages have limits", async () => {
  const quiet = await run([link("/page")]);
  await quiet.pass(3000);
  assert.equal(quiet.of("overlay-files").length, 0);
  const frame = await run([link("/a.zip")], { isTop: false });
  assert.equal(frame.of("overlay-files").length, 1);
  const many = await run(Array.from({ length: 300 }, (_, i) => link(`/${i}.zip`)));
  assert.equal(many.of("overlay-files")[0].files.length, 100);

  let read = 0;
  const pages = Array.from({ length: 6000 }, (_, i) => Object.assign(link(`/${i}`), { getAttribute(name) { read += name === "href"; return this.attributes[name] ?? null; } }));
  const big = await run([...pages, link("/last.zip")]);
  assert.equal(read, 5000);
  assert.equal(big.of("overlay-files").length, 0);
  // Without a change nobody looks at the links again.
  await big.pass(5000);
  assert.equal(read, 5000);
});

test("the page script and the worker agree on what a file is", async () => {
  const names = "a.zip A.ZIP a.tar.gz a.tar.zst a.exe a.msixbundle a.ps1 a.pdf a.djvu a.csv a.ass a.heic a.svg a.opus a.3gp a.mkv a.bin a.otf a.php a.aspx a .zip a.zipp a.zip.html a%20b.zip File:a.zip".split(" ");
  const addresses = [
    ...names.map((name) => `https://a.test/x/${name}`),
    ...["download?file=a.zip", "x/a.exe/download", "x/a.zip/", "viewer.html?file=a.pdf", "get?response-content-disposition=attachment%3B%20filename%3D%22b.zip%22", "get?rscd=attachment%3B+filename%3Dc.msi", "get?q=a.zip", "get?file=dir%2Fa.zip"].map((path) => `https://a.test/${path}`),
    "https://github.com/a/b/blob/main/a.zip?raw=true",
    "https://github.com/a/b/blob/main/a.zip",
  ];
  const page = await run(addresses.map((url) => link(url)));
  const found = new Map(page.of("overlay-files")[0].files.map(({ url, name }) => [url, name]));
  for (const address of addresses) assert.equal(found.get(new URL(address).href) ?? "", nameInAddress(address), address);
});

test("the pointer on the button lets the app look before the click", async () => {
  const page = await run([player({ currentSrc: "https://a.test/a.m3u8" })]);
  page.part("pill").fire("pointerenter", { isTrusted: false });
  await tick();
  assert.equal(page.of("overlay-hover").length, 0);
  page.part("pill").fire("pointerenter");
  await tick();
  assert.deepEqual(page.of("overlay-hover"), [{ type: "overlay-hover", focus: [{ url: "https://a.test/a.m3u8", isAudio: false }], post: "" }]);
  await page.click(page.part("pill"));
  page.part("pill").fire("pointerenter");
  await tick();
  assert.equal(page.of("overlay-hover").length, 1);
});

test("what is known already shows with one message", async () => {
  const found = { name: "Film", qualities: [{ format: "v", label: "720p MP4", words: "" }], needsTool: "" };
  const page = await run([player()], { answers: { "overlay-open": { entries: [{ url: "a", extra: false, name: "a", words: "Video" }], found } } });
  await page.click(page.part("pill"));
  assert.deepEqual(lines(page, "row"), ["720p MP4"]);
  assert.equal(page.of("overlay-qualities").length, 0);
});

test("while a page still loads, the known files can be downloaded at once", async () => {
  const entry = (url, more) => ({ url, extra: false, name: url, words: "Video, 9 MB", ...more });
  let answer;
  const page = await run([player()], {
    answers: {
      "overlay-open": { entries: [entry("page"), entry("a.mp4", { direct: true }), entry("list"), entry("part", { extra: true })], found: null },
      "overlay-qualities": () => new Promise((resolve) => (answer = resolve)),
    },
  });
  await page.click(page.part("pill"));
  assert.deepEqual(lines(page, "other"), ["a.mp4 Video, 9 MB", "list Video, 9 MB"]);
  assert.equal(page.part("status").textContent, "Finding qualities…");
  await page.click(page.part("direct"));
  assert.deepEqual(page.of("overlay-download"), [{ type: "overlay-download", url: "a.mp4", format: "" }]);
  assert.deepEqual(lines(page, "direct"), ["a.mp4 Started"]);
  answer({ name: "Page", qualities: [], files: [{ url: "b.zip", name: "b.zip", words: "Archive" }], needsTool: "yt-dlp" });
  await tick();
  assert.deepEqual(lines(page, "direct"), ["b.zip Archive"]);
  assert.equal(page.part("install").textContent, "Install yt-dlp for videos on this page");
  assert.ok(!page.part("error"));
});

test("a page with nothing has neutral words", async () => {
  const page = await run([player()], { answers: { "overlay-qualities": { name: "Page", qualities: [], needsTool: "" } } });
  await page.click(page.part("pill"));
  assert.equal(page.part("status").textContent, "No downloadable files or media found here.");
  assert.ok(!page.part("error") && page.part("choose").textContent === "Open in blood-dm");
});

test("a page that comes back as it was reports its videos and files again", async () => {
  const page = await run([player({ currentSrc: "https://a.test/a.mp4" }), link("/a.zip")]);
  const counts = () => [page.of("overlay-seen").length, page.of("overlay-files").length];
  page.window.fire("pageshow", { persisted: false });
  await page.pass(2000);
  assert.deepEqual(counts(), [1, 1]);
  page.window.fire("pageshow", { persisted: true });
  await page.pass(2000);
  assert.deepEqual(counts(), [2, 2]);
});
