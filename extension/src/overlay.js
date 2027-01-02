// Browsers load content scripts as classic scripts, so this file stands alone and imports nothing.
(() => {
  "use strict";

  const api = globalThis.browser ?? globalThis.chrome;
  // The worker also places this script in pages that can have it already. A copy from before an update is cut off.
  const NAME = "__bloodDmOverlay";
  if (globalThis[NAME]?.isAlive()) return;
  globalThis[NAME]?.stop();
  const SMALLEST = { width: 200, height: 120 };
  const SCAN_EVERY = 500;
  const FOLLOW_AFTER = 80;
  const ASK_AGAIN = 3000;
  const LOOK_EVERY = 1000;
  const MOST_ELEMENTS = 5000;
  const MOST_SOURCES = 20;
  const LONGEST_ADDRESS = 8192;
  const SHORTEST_SOUND = 30;
  const GAP = 12;
  const MOST_WAITING = 5;
  const MENU = { width: 256, height: 280, most: 420 };
  // Players that load late keep the address here until somebody presses Play.
  const LATE = ["data-src", "data-hls", "data-video-src", "data-file"];
  const FILM_TAGS = new Set(["og:video", "og:video:url", "og:video:secure_url", "twitter:player:stream"]);
  const FILE_PATH = /\.(m3u8|mpd|mp4|webm|mkv|mov|m4a|mp3|ogg|flac)\/*$/i;
  // The same endings as in `rules.js`, without those that are mostly pages or parts of a site: ts, md and txt.
  const FILE_ENDING = new RegExp(
    `[^.]\\.(${[
      "zip zipx rar 7z tar gz tgz bz2 tbz2 xz txz zst lz4 lzma cab iso img",
      "exe msi msix msixbundle appx appxbundle apk xapk dmg pkg deb rpm appimage jar bat ps1",
      "pdf epub mobi azw3 doc docx xls xlsx ppt pptx odt ods odp rtf csv tsv djvu srt vtt ass",
      "jpg jpeg png gif webp avif bmp tif tiff svg ico heic mp3 m4a aac flac wav ogg oga opus wma",
      "mp4 m4v mkv webm mov avi wmv flv mpg mpeg ogv 3gp bin torrent psd ttf otf",
    ].join(" ").replaceAll(" ", "|")})$`,
    "i",
  );
  const NAME_PARAMETERS = new Set(["filename", "file_name", "file", "fname", "download", "response-content-disposition", "rscd"]);
  const MOST_FILES = 100;
  const MOST_LINKS = 5000;
  const LONGEST_LABEL = 200;
  const LONGEST_DATA = 256 * 1024;
  const MOST_VALUES = 2000;
  // `watcher.js` says these words, and any other script of the page can say them too.
  const LIST_FOUND = "blood-dm-playlist";
  const LISTS_WANTED = "blood-dm-playlists-wanted";
  const BEFORE_MOVE = 3000;

  const STYLE = `
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    .box { position: relative; display: flex; width: max-content; color: #F6F0F0; font: 13px/18px "Segoe UI Variable", "Segoe UI", sans-serif; text-align: left; }
    button { margin: 0; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; transition: background-color 120ms ease-out; }
    .pill { display: block; width: 30px; height: 30px; padding: 0; border: 1px solid #3A2E32; border-radius: 8px; background: #141112; opacity: 0.78; transition: opacity 120ms ease-out, background-color 120ms ease-out; }
    .pill:hover, .pill:focus-visible, .pill[aria-expanded="true"] { background: #221C1E; opacity: 1; }
    .pill:active { background: #2B2326; }
    .pill svg { display: block; width: 28px; height: 28px; }
    .close { position: absolute; top: 5px; right: 30px; width: 20px; height: 20px; padding: 0; border-radius: 10px 0 0 10px; background: #141112; color: #B3A6A9; font-size: 13px; line-height: 18px; text-align: center; visibility: hidden; }
    .box:hover .close, .box:focus-within .close { visibility: visible; }
    .close:hover { background: #221C1E; color: #F6F0F0; }
    .menu { position: absolute; top: 36px; right: 0; width: min(${MENU.width}px, calc(100vw - 16px)); max-height: ${MENU.most}px; overflow-y: auto; color-scheme: dark; scrollbar-width: thin; border: 1px solid #3A2E32; border-radius: 8px; background: #171314; box-shadow: 0 8px 24px rgb(0 0 0 / 50%); }
    .menu.up { top: auto; bottom: 36px; }
    .menu.left { right: auto; left: 0; }
    .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .title { padding: 8px 12px 6px; color: #B3A6A9; font-size: 12px; line-height: 16px; }
    .row { display: flex; gap: 6px; align-items: baseline; width: 100%; padding: 6px 12px; }
    .row .label { font-weight: 600; white-space: nowrap; }
    .row .state { margin-left: auto; color: #4DBD83; font-size: 12px; }
    .other { display: block; }
    .choose, .install, .more, .hide, .dismiss { display: block; width: 100%; padding: 6px 12px; }
    .row:hover, .choose:hover, .install:hover, .more:hover, .hide:hover, .dismiss:hover { background: #221C1E; }
    .row[aria-disabled="true"] { cursor: default; }
    .words, .status, .choose, .more, .hide, .dismiss { color: #B3A6A9; font-size: 12px; line-height: 16px; }
    .install { color: #F6F0F0; font-weight: 600; }
    .pick { display: grid; grid-template-columns: minmax(0, 1fr); gap: 4px; min-width: 0; padding: 4px 12px; color: #B3A6A9; font-size: 12px; line-height: 16px; }
    .pick-trigger { position: relative; display: flex; align-items: center; width: 100%; min-width: 0; padding: 6px 28px 6px 10px; border: 1px solid #3A2E32; border-radius: 6px; background: #221C1E; color: #F6F0F0; font: inherit; font-size: 14px; line-height: 20px; text-align: left; cursor: pointer; transition: background-color 120ms ease-out, border-color 120ms ease-out; }
    .pick-trigger:hover { background: #2A2225; }
    .pick-trigger[aria-expanded="true"] { border-color: #6A555B; background: #2A2225; }
    .pick-trigger[aria-disabled="true"] { border-color: #3A2E32; background: #221C1E; color: #B3A6A9; cursor: default; }
    .pick-trigger[aria-disabled="true"]:hover { border-color: #3A2E32; background: #221C1E; }
    .pick-trigger::after { content: ""; position: absolute; top: 50%; right: 12px; width: 5px; height: 5px; margin-top: -4px; border: solid #B3A6A9; border-width: 0 1.5px 1.5px 0; transform: rotate(45deg); transition: transform 120ms ease-out; }
    .pick-trigger[aria-expanded="true"]::after { transform: translateY(3px) rotate(-135deg); }
    .pick-trigger[aria-disabled="true"]::after { display: none; }
    .pick-value { display: flex; gap: 6px; align-items: baseline; width: 100%; min-width: 0; }
    .pick-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .pick-tag { flex: none; color: #A19497; font-size: 13px; }
    .pick-tag::before { content: "·"; margin-right: 5px; color: #B3A6A9; }
    .pick-list { max-height: 240px; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; padding: 4px; border: 1px solid #6A555B; border-radius: 6px; background: #1C1719; box-shadow: 0 14px 32px rgb(0 0 0 / 70%); scrollbar-color: #6A555B transparent; scrollbar-width: thin; }
    .pick-option { display: block; padding: 6px; border-radius: 4px; color: #F6F0F0; font-size: 14px; line-height: 20px; overflow-wrap: anywhere; cursor: pointer; }
    .pick-option:hover, .pick-option[data-active="true"] { background: #2E2528; }
    .pick-option[aria-selected="true"] { background: #281F22; }
    .pick-option[aria-selected="true"]:hover, .pick-option[aria-selected="true"][data-active="true"] { background: #33292C; }
    .pick-option .pick-text { display: inline; overflow: visible; white-space: normal; }
    .pick-option .pick-tag { display: inline-block; margin-left: 6px; }
    .pick-group + .pick-group, .pick-list > .pick-option + .pick-group { margin-top: 4px; padding-top: 5px; border-top: 1px solid #3A2E32; }
    .merge { display: flex; align-items: center; gap: 8px; padding: 4px 12px; font-size: 14px; line-height: 20px; cursor: pointer; }
    input[role="switch"] { position: relative; width: 40px; height: 24px; margin: 0; appearance: none; border: 1px solid #B3A6A9; border-radius: 12px; background: #221C1E; cursor: pointer; transition: background-color 120ms ease-out, border-color 120ms ease-out; }
    input[role="switch"]::before { content: ""; position: absolute; top: 3px; left: 3px; width: 16px; height: 16px; border-radius: 50%; background: #B3A6A9; transition: transform 120ms ease-out, background-color 120ms ease-out; }
    input[role="switch"]:checked { border-color: #C81E3A; background: #C81E3A; }
    input[role="switch"]:checked::before { background: #F6F0F0; transform: translateX(16px); }
    input[role="switch"]:disabled { cursor: default; opacity: 0.7; }
    .merge input:disabled + .merge-text { color: #B3A6A9; }
    .notice { padding: 4px 12px 0; color: #E8A93E; font-size: 12px; line-height: 16px; }
    .picker-install { display: block; width: 100%; padding: 8px 14px; font-size: 14px; line-height: 20px; }
    .picker-install:hover { background: #221C1E; }
    .picker-download { display: flex; gap: 6px; align-items: baseline; width: 100%; padding: 8px 14px; font-size: 14px; line-height: 20px; font-weight: 600; }
    .picker-download:hover { background: #221C1E; }
    .picker-download .state { margin-left: auto; color: #4DBD83; font-size: 12px; font-weight: 400; }
    .picker-download[aria-disabled="true"] { cursor: default; }
    .picker-download[aria-disabled="true"]:hover { background: transparent; }
    .status { padding: 0 12px; }
    .status.error { color: #E8A93E; }
    .status:not(:empty) { padding: 6px 12px 8px; }
    .foot { position: sticky; bottom: 0; display: flex; border-top: 1px solid #221C1E; background: #171314; }
    .foot .hide { width: auto; flex: 1; white-space: nowrap; }
    .foot .dismiss { width: auto; white-space: nowrap; }
    :focus-visible { outline: 2px solid #FF6176; outline-offset: -2px; }
    @media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
  `;

  function isWeb(address) {
    return /^https?:\/\//i.test(address) && address.length <= LONGEST_ADDRESS;
  }

  function isLargeEnough({ width, height }) {
    return width >= SMALLEST.width && height >= SMALLEST.height;
  }

  /** The part of a box that the window shows. */
  function seenPart({ left, top, right, bottom }) {
    const width = Math.min(right, window.innerWidth) - Math.max(left, 0);
    const height = Math.min(bottom, window.innerHeight) - Math.max(top, 0);
    return { width: Math.max(0, width), height: Math.max(0, height) };
  }

  function isShown(element) {
    return element.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ?? true;
  }

  /** Protected videos cannot be saved, and a camera or a call has no file. */
  function isDownloadable(video) {
    return !video.mediaKeys && typeof video.srcObject?.getTracks !== "function";
  }

  function isPlayer(element) {
    return element.localName === "video" && isDownloadable(element) && isLargeEnough(element.getBoundingClientRect()) && isShown(element);
  }

  function isSoundPlayer(element) {
    return element.localName === "audio" && (element.controls || (!element.paused && element.duration > SHORTEST_SOUND));
  }

  /** The players of the page. A look into open shadow roots visits each element, so it comes only when nothing else is there. */
  function findMedia() {
    const found = [...document.querySelectorAll("video, audio")];
    roots = [];
    if (found.some(isPlayer)) return found;
    let left = MOST_ELEMENTS;
    const visit = (root) => {
      for (const element of root.querySelectorAll("*")) {
        if (left-- <= 0) return;
        if (!element.shadowRoot) continue;
        roots.push(element.shadowRoot);
        found.push(...element.shadowRoot.querySelectorAll("video, audio"));
        visit(element.shadowRoot);
      }
    };
    visit(document);
    return found;
  }

  function sourcesOf(media) {
    const sources = new Map();
    for (const element of media) {
      const isAudio = element.localName === "audio";
      const late = (one) => LATE.map((name) => whole(one.getAttribute(name)));
      const inside = [...element.querySelectorAll("source")].flatMap((one) => [one.src, ...late(one)]);
      for (const url of [element.currentSrc || element.src, ...late(element), ...inside]) if (url && isWeb(url)) sources.set(url, { url, isAudio });
    }
    return [...sources.values()].slice(0, MOST_SOURCES);
  }

  function whole(address) {
    if (!address) return "";
    try {
      return new URL(address, document.baseURI).href;
    } catch {
      return "";
    }
  }

  function decoded(text) {
    try {
      return decodeURIComponent(text);
    } catch {
      return text;
    }
  }

  /** The name of the file in an address, or "". `nameInAddress` in `rules.js` says the same. */
  function fileNameIn({ hostname, pathname, searchParams }) {
    if (/\.html?$/i.test(pathname)) return "";
    if (/(^|\.)git(hub|lab)\.com$/.test(hostname) && pathname.includes("/blob/") && !searchParams.has("raw")) return "";
    const [last = "", before = ""] = pathname.split("/").filter(Boolean).map(decoded).reverse();
    const inPath = /^download$/i.test(last) ? before : last;
    if (FILE_ENDING.test(inPath) && !/^\w+:/.test(inPath)) return inPath.split(/[\\/]/).pop();
    for (const [key, value] of searchParams) {
      if (!NAME_PARAMETERS.has(key.toLowerCase())) continue;
      const given = /^\s*(attachment|inline)\b/i.test(value) ? (/filename\*?\s*=\s*(?:[\w-]+'[\w-]*')?"?([^;"]+)/i.exec(value)?.[1] ?? "") : value;
      const name = decoded(given).split(/[\\/]/).pop().trim();
      if (FILE_ENDING.test(name)) return name;
    }
    return "";
  }

  function fileBehind(link, href, given) {
    if (!href || href.startsWith("#")) return null;
    const address = whole(href);
    if (!isWeb(address)) return null;
    const url = new URL(address);
    url.hash = "";
    const name = given || fileNameIn(url);
    if (!name && given === null) return null;
    return { url: url.href, name, label: link.textContent.slice(0, 1000).replace(/\s+/g, " ").trim().slice(0, LONGEST_LABEL) };
  }

  const readLinks = new WeakMap();

  const IMAGE_ENDING = /\.(?:png|jpe?g|webp|gif|avif|bmp|tiff?)$/i;

  function bestSrcset(srcset) {
    let best = "";
    let bestScore = -1;
    for (const raw of (srcset ?? "").split(",")) {
      const parts = raw.trim().split(/\s+/);
      const url = parts[0] ?? "";
      if (!url) continue;
      const desc = parts[1] ?? "";
      const score = desc.endsWith("w") ? Number(desc.slice(0, -1)) || 0 : desc.endsWith("x") ? (Number(desc.slice(0, -1)) || 1) * 1000 : 1;
      if (score >= bestScore) [best, bestScore] = [url, score];
    }
    return best;
  }

  function imageBehind(img) {
    const w = img.naturalWidth || img.width || 0;
    const h = img.naturalHeight || img.height || 0;
    // Skip tiny UI icons and avatars when dimensions are known.
    if (w > 0 && h > 0 && w < 150 && h < 150) return null;
    const pictureSrc = img.parentElement?.localName === "picture" ? bestSrcset(img.parentElement.querySelector("source[srcset]")?.getAttribute("srcset")) : "";
    const raw = pictureSrc || bestSrcset(img.getAttribute?.("srcset")) || img.currentSrc || img.getAttribute?.("src") || "";
    const address = whole(raw);
    if (!isWeb(address)) return null;
    const url = new URL(address);
    url.hash = "";
    const name = fileNameIn(url);
    if (!name || !IMAGE_ENDING.test(name)) return null;
    const label = (img.getAttribute?.("alt") ?? "").replace(/\s+/g, " ").trim().slice(0, LONGEST_LABEL);
    return { url: url.href, name, label };
  }

  /** The links to files and full-size page images. Each link is read once, until its address changes. */
  function findFiles() {
    const files = new Map();
    let left = MOST_LINKS;
    for (const root of [document, ...roots]) {
      for (const link of root.querySelectorAll("a[href]")) {
        if (left-- <= 0 || files.size >= MOST_FILES) return [...files.values()];
        const [href, given] = [link.getAttribute("href"), link.getAttribute("download")];
        let known = readLinks.get(link);
        if (!known || known.href !== href || known.given !== given || known.base !== document.baseURI) {
          known = { href, given, base: document.baseURI, file: fileBehind(link, href, given) };
          readLinks.set(link, known);
        }
        if (known.file && !files.has(known.file.url)) files.set(known.file.url, known.file);
      }
      for (const img of root.querySelectorAll("img[src], img[srcset]")) {
        if (left-- <= 0 || files.size >= MOST_FILES) return [...files.values()];
        const found = imageBehind(img);
        if (found && !files.has(found.url)) files.set(found.url, found);
      }
    }
    return [...files.values()];
  }

  /** The addresses of the files in the structured data of a page. */
  function filmsIn(text) {
    const found = [];
    if (text.length > LONGEST_DATA || !text.includes("contentUrl")) return found;
    let waiting;
    try {
      waiting = [JSON.parse(text)];
    } catch {
      return found;
    }
    for (let left = MOST_VALUES; left > 0 && waiting.length > 0; left--) {
      const value = waiting.pop();
      if (value === null || typeof value !== "object") continue;
      if ([value["@type"]].flat().includes("VideoObject") && typeof value.contentUrl === "string") found.push(value.contentUrl);
      waiting.push(...Object.values(value).slice(0, MOST_VALUES));
    }
    return found;
  }

  const readData = new WeakMap();

  /** What the page says about its video to search engines and to other sites. A player page there is no file. */
  function sourcesInHead() {
    const addresses = [];
    for (const one of document.querySelectorAll('meta, script[type="application/ld+json"]')) {
      if (one.localName === "meta") {
        if (FILM_TAGS.has((one.getAttribute("property") ?? one.getAttribute("name") ?? "").toLowerCase())) addresses.push(one.getAttribute("content"));
        continue;
      }
      if (!readData.has(one)) readData.set(one, filmsIn(one.textContent));
      addresses.push(...readData.get(one));
    }
    const files = addresses.map(whole).filter((url) => isWeb(url) && FILE_PATH.test(new URL(url).pathname));
    return [...new Set(files)].map((url) => ({ url, isAudio: false }));
  }

  const SOCIAL_POST_SELECTORS = [
    [/^(?:[^.]+\.)?(?:x|twitter)\.com$/i, 'a[href*="/status/"]', "article"],
    [/^(?:[^.]+\.)?reddit\.com$/i, 'a[href*="/comments/"]', "shreddit-post,article"],
    [/^(?:[^.]+\.)?instagram\.com$/i, 'a[href*="/p/"],a[href*="/reel/"],a[href*="/reels/"]', "article"],
    [/^(?:[^.]+\.)?facebook\.com$/i, 'a[href*="/reel/"],a[href*="/videos/"],a[href*="/watch/"]', "article"],
    [/^(?:[^.]+\.)?tiktok\.com$/i, 'a[href*="/video/"]', "article"],
    [/^(?:[^.]+\.)?bsky\.app$/i, 'a[href*="/post/"]', "article"],
    [/^(?:[^.]+\.)?threads\.(?:net|com)$/i, 'a[href*="/post/"]', "article"],
  ];

  /** On social feeds the page URL does not name the video, but the surrounding post card has its permalink. */
  function postOf(video) {
    const host = location.hostname;
    const rule = SOCIAL_POST_SELECTORS.find(([re]) => re.test(host));
    if (!rule) return "";
    const [, selector, stopTag] = rule;
    for (let around = video?.parentElement; around; around = around.parentElement) {
      const link = around.querySelector(selector);
      if (link?.href) return link.href;
      if (around.matches?.(stopTag)) break;
    }
    return "";
  }

  /** The video that the pointer was on last, while the window still shows it. Else a large one, sooner when it plays. */
  function choose(videos, hasSources) {
    let best = null;
    let most = 0;
    for (const video of videos) {
      // A player that loads nothing before Play is ready when its address or post is known.
      if (video.readyState < 1 && !hasSources && sourcesOf([video]).length === 0 && !postOf(video)) continue;
      const { width, height } = seenPart(video.getBoundingClientRect());
      if (video === pointed && width >= SMALLEST.width / 2 && height >= SMALLEST.height / 2) return video;
      const weight = width * height * (video.paused ? 1 : video.muted ? 2 : 4);
      if (weight > most) [best, most] = [video, weight];
    }
    return best;
  }

  async function ask(message) {
    try {
      return await api.runtime.sendMessage(message);
    } catch {
      return null;
    }
  }

  function element(name, className, text = "") {
    const made = document.createElement(name);
    made.className = className;
    made.textContent = text;
    if (name === "button") made.type = "button";
    return made;
  }

  function within(root, node) {
    for (let at = node; at; at = at.parentNode) if (at === root) return true;
    return false;
  }

  const DROP = "M14 4.2C13 6.4 7.6 12.3 7.6 16.6a6.4 6.4 0 0 0 12.8 0C20.4 12.3 15 6.4 14 4.2Z";
  const ARROW = "M14 11.6V17.2M11.6 15 14 17.4 16.4 15M11.4 19.9H16.6";

  function shape(name, attributes) {
    const made = document.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [key, value] of Object.entries(attributes)) made.setAttribute(key, value);
    return made;
  }

  /** The drop of blood-dm with an arrow. Drawn here, because a page can forbid pictures from other places. */
  function icon() {
    const svg = shape("svg", { viewBox: "0 0 28 28", "aria-hidden": "true" });
    const line = { fill: "none", stroke: "#F6F0F0", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round" };
    svg.append(shape("path", { d: DROP, fill: "#C81E3A" }), shape("path", { d: ARROW, ...line }));
    return svg;
  }

  /** A page can make events too. Only those of a person count. */
  function on(target, type, listener) {
    target.addEventListener(type, (event) => {
      if (event.isTrusted) listener(event);
    });
  }

  /** Ends all listeners outside of the button when this copy of the script stops. */
  const ended = new AbortController();
  const { signal } = ended;

  /** The button on the video, with its menu. */
  class Pill {
    /** What the list is about: the sources of the video under the button, and its post. */
    subject = () => ({});
    #host = document.createElement("div");
    #box = element("div", "box");
    #button = element("button", "pill");
    #menu = element("div", "menu");
    #opening = 0;
    #onDismiss;
    /** The dropdown of the picker that is open now. */
    #openPick = null;

    constructor(onDismiss) {
      this.#onDismiss = onDismiss;
      this.#button.append(icon());
      this.#button.title = "Download this video";
      this.#button.setAttribute("aria-label", "Download this video");
      const close = element("button", "close", "×");
      close.setAttribute("aria-label", "Hide this button");
      close.title = "Hide this button";
      this.#button.setAttribute("aria-expanded", "false");
      this.#menu.setAttribute("role", "group");
      this.#menu.setAttribute("aria-label", "Qualities of this video");
      this.#menu.hidden = true;
      this.#box.append(this.#button, close, this.#menu);

      this.#style({ all: "initial", position: "fixed", inset: "0 auto auto 0", "z-index": "2147483647", display: "none" });
      const root = this.#host.attachShadow({ mode: "closed" });
      this.#addStyle(root);
      root.append(this.#box);

      // The app can look for the qualities already while the pointer is on its way.
      on(this.#button, "pointerenter", () => void (this.#menu.hidden && ask({ type: "overlay-hover", ...this.subject() })));
      on(this.#button, "click", () => (this.#menu.hidden ? this.#open() : this.close()));
      on(close, "click", onDismiss);
      on(this.#box, "keydown", (event) => {
        if (event.key !== "Escape" || this.#menu.hidden) return;
        this.close();
        this.#button.focus();
      });
      on(this.#menu, "pointerdown", (event) => {
        const pick = this.#openPick;
        if (pick && !within(pick.field, event.target)) pick.close();
      });
      // A click or a key on the button must not also pause the video.
      for (const type of ["click", "dblclick", "mousedown", "mouseup", "pointerdown", "pointerup", "keydown", "keyup", "keypress"]) {
        this.#box.addEventListener(type, (event) => event.stopPropagation());
      }
      document.addEventListener("pointerdown", ({ target }) => target !== this.#host && this.close(), { capture: true, signal });
    }

    show({ left, top, right, bottom }, corner = "top-right") {
      this.#attach();
      this.#style({ display: "block" });
      const { width, height } = this.#host.getBoundingClientRect();
      const isLeft = corner.endsWith("-left");
      const isBottom = corner.startsWith("bottom-");
      const x = isLeft
        ? Math.max(0, Math.min(Math.max(left, 0) + GAP, window.innerWidth - width))
        : Math.max(0, Math.min(right, window.innerWidth) - width - GAP);
      const y = isBottom
        ? Math.max(0, Math.min(bottom, window.innerHeight) - (height || 30) - GAP)
        : Math.max(top, 0) + GAP;
      this.#move(x, y);
      // A parent with a transform has its own zero point.
      const placed = this.#host.getBoundingClientRect();
      if (Math.abs(placed.left - x) > 1 || Math.abs(placed.top - y) > 1) this.#move(2 * x - placed.left, 2 * y - placed.top);
      const below = window.innerHeight - y;
      const isUp = isBottom || (below < MENU.height && y > below);
      this.#menu.className = ["menu", isUp && "up", (isLeft || x + width < MENU.width) && "left"].filter(Boolean).join(" ");
      this.#menu.style.setProperty("max-height", `${Math.max(120, Math.min(MENU.most, (isUp ? y : below - 36) - GAP))}px`);
    }

    hide() {
      this.close();
      this.#style({ display: "none" });
    }

    remove() {
      this.#host.remove();
    }

    has(target) {
      return target === this.#host;
    }

    get isOpen() {
      return !this.#menu.hidden;
    }

    close() {
      this.#opening++;
      this.#openPick?.close();
      this.#openPick = null;
      this.#menu.hidden = true;
      this.#button.setAttribute("aria-expanded", "false");
    }

    #style(values) {
      for (const [name, value] of Object.entries(values)) this.#host.style.setProperty(name, value, "important");
    }

    #move(x, y) {
      this.#style({ left: `${x}px`, top: `${y}px` });
    }

    /** The rules of the page for styles do not stop a sheet that a script makes. Firefox lets only its pages use one. */
    #addStyle(root) {
      try {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(STYLE);
        root.adoptedStyleSheets = [sheet];
      } catch {
        root.append(element("style", "", STYLE));
      }
    }

    /** In fullscreen the browser shows only what is inside that element, or in a popover above it. */
    #attach() {
      const full = document.fullscreenElement;
      const isVideo = full?.localName === "video";
      const parent = full && !isVideo ? full : document.documentElement;
      if (this.#host.parentNode !== parent) parent.append(this.#host);
      if (isVideo && !this.#host.hasAttribute("popover")) {
        this.#host.setAttribute("popover", "manual");
        this.#host.showPopover?.();
      } else if (!isVideo && this.#host.hasAttribute("popover")) {
        this.#host.removeAttribute("popover");
      }
    }

    /** Asks what the video under the button offers. The list of the page starts with that one. */
    async #open() {
      const opening = this.#wait();
      const { entries = [], found } = (await ask({ type: "overlay-open", ...this.subject() })) ?? {};
      if (opening !== this.#opening) return;
      await this.#show(entries.find(({ extra }) => !extra), entries, found);
    }

    /** What is known already can be downloaded while the rest still loads. */
    #wait(entry, entries = []) {
      this.#openPick?.close();
      const status = element("div", "status", "Finding qualities…");
      status.setAttribute("role", "status");
      const others = entries.filter((one) => one !== entry && !one.extra).slice(0, MOST_WAITING);
      const say = (text, isError = false) => {
        status.className = isError ? "status error" : "status";
        status.textContent = text || "Finding qualities…";
      };
      this.#menu.replaceChildren(status, ...others.map((one) => (one.direct ? this.#direct(one, say) : this.#other(one, entries))), this.#foot());
      this.#menu.hidden = false;
      this.#button.setAttribute("aria-expanded", "true");
      return ++this.#opening;
    }

    /** Without an entry it is about the page itself: the app can find a video that nobody sees here. */
    async #show(entry, entries, known = null) {
      const opening = known ? ++this.#opening : this.#wait(entry, entries);
      const found = known ?? (await ask({ type: "overlay-qualities", url: entry?.url }));
      if (opening !== this.#opening) return;
      this.#openPick?.close();
      const { name = entry?.name ?? "", qualities = [], files = [], needsTool = "", error, picker = null, playlistUrl = "" } = found ?? { error: "This did not work. Try again." };
      const title = element("div", "name title", name);
      title.title = name;
      const status = element("div", "status");
      status.setAttribute("role", "status");
      const say = (text, isError = false) => {
        status.className = isError ? "status error" : "status";
        status.textContent = text;
      };
      const options = picker ? picker.videos.length + picker.sounds.length : qualities.length;
      if (error) say(error, true);
      else if (options + files.length === 0) say(needsTool ? `This video needs ${needsTool}, free software.` : "No downloadable files or media found here.");

      const listed = picker && options > 0 ? this.#picker(entry, picker, say) : qualities.map((quality) => this.#row(entry, quality, say));
      const parts = [title, ...listed, ...files.map((file) => this.#direct(file, say)), status];
      const choose = (className, text) => this.#send(element("button", className, text), { type: "overlay-choose", url: entry?.url }, say);
      const picked = Boolean(picker && options > 0);
      if (needsTool && !picked) parts.push(choose("install", qualities.length > 0 ? `Install ${needsTool} for more qualities` : files.length > 0 ? `Install ${needsTool} for videos on this page` : `Install ${needsTool} in blood-dm`));
      if (playlistUrl) parts.push(this.#send(element("button", "choose", "Open playlist in blood-dm…"), { type: "overlay-playlist", url: playlistUrl }, say));
      if (options > 0 || (found && !needsTool && files.length === 0)) parts.push(choose("choose", options > 0 ? "Choose folder in blood-dm…" : "Open in blood-dm"));
      const others = entries.filter((one) => one !== entry);
      if (others.length > 0) parts.push(this.#more(others, entries));
      this.#menu.replaceChildren(...parts, this.#foot());
    }

    /** The picker of one film: Video, Sound, optional Subtitles dropdowns, the merge switch, the ffmpeg banner and Download. */
    #picker(entry, picker, say) {
      const { videos, sounds, subtitles = [], canMerge, preferred = null } = picker;
      const hasVideos = videos.length > 0;
      const hasSounds = sounds.length > 0;
      const hasSubs = subtitles.length > 0;
      const included = "Included in video";
      let pickCount = 0;

      /**
       * A custom dropdown: None first, then the items in groups with a divider between groups.
       * Mirror of `makePick` in `src/pick.js`; the overlay is a classic script and cannot import it.
       */
      const makePick = (label, items, onPick) => {
        const base = `pick-${++pickCount}`;
        let value = "";
        let blocked = false;
        let blockedWords = "";
        let opened = false;
        let active = -1;

        const field = element("div", "pick");
        field.append(element("span", "pick-name", label));
        const trigger = element("button", "pick-trigger");
        trigger.type = "button";
        trigger.setAttribute("role", "combobox");
        trigger.setAttribute("aria-haspopup", "listbox");
        trigger.setAttribute("aria-expanded", "false");
        trigger.setAttribute("aria-controls", `${base}-list`);
        const valueText = element("span", "pick-text", "None");
        const valueTag = element("span", "pick-tag");
        const valueBox = element("span", "pick-value");
        valueBox.append(valueText, valueTag);
        trigger.append(valueBox);

        const listEl = element("div", "pick-list");
        listEl.id = `${base}-list`;
        listEl.setAttribute("role", "listbox");
        listEl.setAttribute("aria-label", `${label} choices`);
        listEl.hidden = true;

        const entries = [];
        const makeOption = (item) => {
          const id = typeof item.id === "string" ? item.id : "";
          const text = typeof item.text === "string" ? item.text : typeof item.label === "string" ? item.label : "";
          const tag = typeof item.tag === "string" ? item.tag : "";
          const el = element("div", "pick-option");
          el.id = `${base}-option-${entries.length}`;
          el.setAttribute("role", "option");
          el.setAttribute("aria-selected", "false");
          el.setAttribute("data-active", "false");
          el.append(element("span", "pick-text", text));
          if (tag) el.append(element("span", "pick-tag", tag));
          const entry = { id, text, tag, el };
          entries.push(entry);
          on(el, "click", () => {
            if (!blocked) pickOption(entry.id);
          });
          return el;
        };

        listEl.append(makeOption({ id: "", text: "None", tag: "" }));
        const groups = [];
        for (const item of items) {
          const name = typeof item.group === "string" ? item.group : "";
          let last = groups.at(-1);
          if (!last || last.name !== name) {
            last = { name, items: [] };
            groups.push(last);
          }
          last.items.push(item);
        }
        for (const group of groups) {
          const box = element("div", "pick-group");
          box.setAttribute("role", "group");
          box.setAttribute("aria-label", group.name || label);
          box.append(...group.items.map(makeOption));
          listEl.append(box);
        }

        const selected = () => entries.find((one) => one.id === value) ?? entries[0];
        const render = () => {
          const current = selected();
          const text = blocked ? blockedWords : current.text;
          const tag = blocked ? "" : current.tag;
          valueText.textContent = text;
          valueTag.textContent = tag;
          valueTag.hidden = !tag;
          const whole = tag ? `${text} · ${tag}` : text;
          trigger.title = whole;
          trigger.setAttribute("aria-label", `${label}: ${whole}`);
          // Only `aria-disabled` is set: the field stays in the tab order so "Included in video" can be heard.
          trigger.setAttribute("aria-disabled", blocked ? "true" : "false");
          trigger.setAttribute("aria-expanded", opened ? "true" : "false");
        };
        const setValue = (next) => {
          const text = typeof next === "string" ? next : "";
          value = entries.some((one) => one.id === text) ? text : "";
          for (const one of entries) one.el.setAttribute("aria-selected", one.id === value ? "true" : "false");
          render();
        };
        const moveTo = (index) => {
          const count = entries.length;
          active = ((index % count) + count) % count;
          for (let i = 0; i < count; i++) entries[i].el.setAttribute("data-active", i === active ? "true" : "false");
          trigger.setAttribute("aria-activedescendant", entries[active].el.id);
          entries[active].el.scrollIntoView?.({ block: "nearest" });
        };
        const close = () => {
          if (!opened) return;
          opened = false;
          active = -1;
          listEl.hidden = true;
          trigger.setAttribute("aria-expanded", "false");
          trigger.removeAttribute("aria-activedescendant");
          for (const one of entries) one.el.setAttribute("data-active", "false");
          if (this.#openPick === api) this.#openPick = null;
        };
        const pickOption = (id) => {
          close();
          trigger.focus();
          if (id === value) return;
          setValue(id);
          onPick(value);
        };
        const open = () => {
          if (blocked || opened) return;
          this.#openPick?.close();
          opened = true;
          listEl.hidden = false;
          trigger.setAttribute("aria-expanded", "true");
          this.#openPick = api;
          const at = entries.findIndex((one) => one.id === value);
          moveTo(at < 0 ? 0 : at);
        };
        const setDisabled = (off, words = "") => {
          blocked = off === true;
          blockedWords = blocked ? words : "";
          if (blocked) close();
          render();
        };

        on(trigger, "click", () => {
          if (blocked) return;
          if (opened) close();
          else open();
        });
        on(trigger, "keydown", (event) => {
          if (blocked) return;
          const key = event.key;
          if (key === "ArrowDown" || key === "ArrowUp") {
            event.preventDefault?.();
            if (!opened) open();
            else moveTo(active + (key === "ArrowDown" ? 1 : -1));
          } else if (key === "Enter" || key === " ") {
            event.preventDefault?.();
            if (opened) pickOption(entries[active < 0 ? 0 : active].id);
            else open();
          } else if (key === "Home" || key === "End") {
            if (!opened) return;
            event.preventDefault?.();
            moveTo(key === "Home" ? 0 : entries.length - 1);
          } else if (key === "Escape") {
            if (!opened) return;
            event.preventDefault?.();
            event.stopPropagation?.();
            close();
          } else if (key === "Tab") {
            close();
          }
        });
        on(listEl, "mousedown", (event) => event.preventDefault?.());

        field.append(trigger, listEl);
        const api = { field, open, close, setValue, setDisabled };
        setValue("");
        return api;
      };

      let videoId = preferred && hasVideos ? preferred.video : hasVideos ? videos[0].id : "";
      let remembered = preferred && hasSounds ? preferred.sound : hasSounds ? sounds[0].id : "";
      let subId = "";
      const mergeLabel = element("label", "merge");
      const mergeBox = element("input", "");
      mergeBox.type = "checkbox";
      mergeBox.setAttribute("role", "switch");
      mergeBox.checked = false;
      mergeLabel.append(mergeBox, element("span", "merge-text", "Merge into one file"));
      let mergeShown = false;

      const isMuxed = () => {
        const chosen = videos.find((one) => one.id === videoId);
        return hasSounds && Boolean(chosen) && chosen.sound === true;
      };
      const shownMerge = () => {
        const chosen = videos.find((one) => one.id === videoId);
        return hasVideos && hasSounds && Boolean(chosen) && chosen.sound !== true && remembered !== "";
      };
      const pickNow = () => {
        const picture = hasVideos ? videoId : "";
        const voice = !hasSounds || isMuxed() ? "" : remembered;
        if (!picture && !voice) return null;
        return { video: picture, sound: voice, ...(subId && { subtitle: subId }), merge: shownMerge() && mergeBox.checked === true };
      };

      let phase = "idle";
      const button = element("button", "picker-download", "Download");
      const state = element("span", "state");
      button.append(state);
      const tell = (text) => (state.textContent = text);
      const update = () => {
        videoPick.field.hidden = !hasVideos;
        soundPick.field.hidden = !hasSounds;
        videoPick.setValue(videoId);
        if (hasSounds) {
          const muxed = isMuxed();
          soundPick.setDisabled(muxed, included);
          if (!muxed) soundPick.setValue(remembered);
        }
        if (subPick) subPick.setValue(subId);
        const visible = shownMerge();
        if (visible !== mergeShown) {
          mergeShown = visible;
          mergeBox.checked = visible && canMerge;
        }
        mergeLabel.hidden = !visible;
        mergeBox.disabled = !canMerge;
        if (!canMerge || !visible) mergeBox.checked = false;
        button.setAttribute("aria-disabled", phase !== "idle" || !pickNow() ? "true" : "false");
      };
      const changed = () => {
        if (phase === "done") {
          phase = "idle";
          tell("");
        }
        update();
      };
      const videoPick = makePick("Video", videos, (id) => {
        videoId = id;
        changed();
      });
      const soundPick = makePick("Sound", sounds, (id) => {
        remembered = id;
        changed();
      });
      const subPick = hasSubs
        ? makePick("Subtitles", subtitles, (id) => {
            subId = id;
            changed();
          })
        : null;
      on(mergeBox, "change", changed);
      on(button, "click", async () => {
        const pick = phase === "idle" ? pickNow() : null;
        if (!pick) return;
        phase = "sending";
        say("");
        tell("Downloading…");
        update();
        const answer = await ask({ type: "overlay-download", url: entry?.url, ...pick });
        if (!answer || answer.error) {
          phase = "idle";
          tell("");
          say(answer?.error ?? "This did not work. Try again.", true);
        } else {
          phase = "done";
          tell("Started");
        }
        update();
      });

      const notice = element("p", "notice", "ffmpeg is not installed. Video and sound download as two files.");
      const install = this.#send(element("button", "install picker-install", "Install ffmpeg in blood-dm"), { type: "overlay-choose", url: entry?.url }, say);
      const showNotice = !canMerge && hasSounds && videos.some((one) => one.sound !== true);
      notice.hidden = !showNotice;
      install.hidden = !showNotice;
      update();
      return [videoPick.field, soundPick.field, ...(subPick ? [subPick.field] : []), mergeLabel, notice, install, button];
    }

    #foot() {
      const foot = element("div", "foot");
      const hide = element("button", "hide", "Hide on this site");
      on(hide, "click", () => {
        this.hide();
        void ask({ type: "overlay-hide" });
      });
      const dismiss = element("button", "dismiss", "Hide button");
      on(dismiss, "click", this.#onDismiss);
      foot.append(hide, dismiss);
      return foot;
    }

    #more(others, entries) {
      const more = element("button", "more", others.length === 1 ? "Show 1 more video" : `Show ${others.length} more videos`);
      on(more, "click", () => {
        const rows = others.map((entry) => this.#other(entry, entries));
        more.replaceWith(...rows);
        rows[0].focus();
      });
      return more;
    }

    #named(className, { name: text, words }) {
      const row = element("button", className);
      const name = element("div", "name", text);
      name.title = text;
      row.append(name, element("div", "words", words));
      return row;
    }

    #other(entry, entries) {
      const row = this.#named("row other", entry);
      on(row, "click", () => {
        this.#button.focus();
        void this.#show(entry, entries);
      });
      return row;
    }

    /** A file that needs no choice. */
    #direct(entry, say) {
      const row = this.#named("row other direct", entry);
      const words = row.children[1];
      return this.#send(row, { type: "overlay-download", url: entry.url, format: "" }, say, (text) => (words.textContent = text || entry.words));
    }

    #row(entry, { format, label, words }, say) {
      const row = element("button", "row");
      const state = element("span", "state");
      row.append(element("span", "label", label), element("span", "words", words && `· ${words}`), state);
      const tell = (text) => (state.textContent = text);
      return this.#send(row, { type: "overlay-download", url: entry?.url, format }, say, tell);
    }

    /** Lets `button` send one message. A second click does nothing, unless the first one failed. */
    #send(button, message, say, tell = say) {
      const downloading = message.type === "overlay-download";
      on(button, "click", async () => {
        if (button.getAttribute("aria-disabled") === "true") return;
        button.setAttribute("aria-disabled", "true");
        say("");
        tell(downloading ? "Downloading…" : "Opening blood-dm…");
        const answer = await ask(message);
        const failed = !answer || answer.error;
        tell(failed ? "" : downloading ? "Started" : "Sent to blood-dm");
        if (!failed) return;
        say(answer?.error ?? "This did not work. Try again.", true);
        button.setAttribute("aria-disabled", "false");
      });
      return button;
    }
  }

  let pill = null;
  let target = null;
  let players = [];
  let pointed = null;
  let pointer = null;
  let lists = [];
  let hasOthers = false;
  let allowed = false;
  let buttonCorner = "top-right";
  let hideInFullscreen = false;
  let dismissedOn = null;
  let lastReport = "";
  /** The open shadow roots of the last look at the page. */
  let roots = [];
  let hasNewLinks = true;
  let lastFiles = "";
  let lastFilesPage = "";
  let lastScan = -Infinity;
  let timer = 0;
  let frame = 0;

  const page = () => location.href.split("#")[0];
  const firstPage = page();
  let listsOf = firstPage;

  /** Playlists that came shortly before the address changed belong to the next video. */
  function listsHere() {
    if (listsOf !== page()) {
      lists = lists.filter(({ time }) => time > performance.now() - BEFORE_MOVE);
      listsOf = page();
    }
    return lists.map(({ url }) => ({ url, isAudio: false, isPlaylist: true }));
  }

  function listFound({ detail }) {
    if (typeof detail !== "string" || !isWeb(detail) || lists.some(({ url }) => url === detail)) return;
    listsHere();
    lists = [...lists, { url: detail, time: performance.now() }].slice(-MOST_SOURCES);
    scanSoon();
  }

  function place() {
    frame = 0;
    if (document.hidden) return;
    const box = target?.isConnected ? target.getBoundingClientRect() : null;
    const seen = box && seenPart(box);
    if (!allowed || (hideInFullscreen && document.fullscreenElement) || !box || dismissedOn === page() || !isLargeEnough(box) || seen.width < SMALLEST.width / 2 || seen.height < SMALLEST.height / 2) {
      pill?.hide();
      return;
    }
    pill ??= new Pill(() => {
      dismissedOn = page();
      pill.hide();
    });
    pill.subject = () => ({ focus: sourcesOf([target].filter(Boolean)), post: postOf(target) });
    pill.show(box, buttonCorner);
  }

  function placeSoon() {
    if (target && !frame) frame = requestAnimationFrame(place);
  }

  async function report(media, others, post, hasDrm = false) {
    if (media.length === 0 && others.length === 0 && !hasDrm) return;
    const known = sourcesOf(media);
    const sources = [...known, ...others.filter(({ url }) => !known.some((one) => one.url === url))].slice(0, MOST_SOURCES);
    const key = JSON.stringify([page(), sources, post, hasDrm]);
    if (key === lastReport) return;
    lastReport = key;
    // Null means that nobody heard it, so the next look says it again.
    if ((await ask({ type: "overlay-seen", sources, post, ...(hasDrm && { hasDrm: true }) })) === null && lastReport === key) lastReport = "";
  }

  async function reportFiles() {
    if (!hasNewLinks && roots.length === 0 && lastFilesPage === page()) return;
    hasNewLinks = false;
    lastFilesPage = page();
    const files = findFiles();
    const key = files.length > 0 ? JSON.stringify([lastFilesPage, files.map(({ url, name }) => [url, name])]) : "";
    if (key === lastFiles) return;
    lastFiles = key;
    if ((await ask({ type: "overlay-files", files })) === null && lastFiles === key) {
      lastFiles = "?";
      hasNewLinks = true;
    }
  }

  function scan() {
    timer = 0;
    if (document.hidden) return;
    if (!api.runtime?.id) {
      stop();
      return;
    }
    lastScan = performance.now();
    const media = findMedia();
    const hasDrm = media.some((el) => el.localName === "video" && Boolean(el.mediaKeys));
    const videos = media.filter(isPlayer);
    // A page that changes its address without a new document mostly leaves the old words in its head.
    const others = [...listsHere(), ...(page() === firstPage ? sourcesInHead() : [])];
    players = videos;
    hasOthers = others.length > 0;
    // An open list stays with its video.
    const next = pill?.isOpen && videos.includes(target) ? target : choose(videos, hasOthers);
    void reportFiles();
    void report([...videos, ...media.filter(isSoundPlayer)], others, postOf(next), hasDrm);
    aim(next);
  }

  function aim(next) {
    if (next !== target) {
      resized.disconnect();
      if (next) resized.observe(next);
      pill?.close();
      target = next;
    }
    place();
  }

  /** Pages lay their own controls over a video, so its place counts and not the element under the pointer. */
  function followPointer() {
    const { x, y } = pointer;
    pointer = null;
    const under = players.filter((video) => {
      const { left, top, right, bottom } = video.getBoundingClientRect();
      return video.isConnected && x >= left && x < right && y >= top && y < bottom;
    });
    if (under.length === 0 || under.includes(pointed) || pill?.isOpen) return;
    const stack = under.length > 1 ? (document.elementsFromPoint?.(x, y) ?? []) : [];
    pointed = under.find((video) => stack.includes(video)) ?? under.at(-1);
    aim(choose(players, hasOthers));
  }

  function pointerMoved({ isTrusted, target: under, clientX: x, clientY: y }) {
    if (!isTrusted || players.length < 2 || pill?.has(under)) return;
    if (!pointer) setTimeout(followPointer, FOLLOW_AFTER);
    pointer = { x, y };
  }

  function scanSoon() {
    if (timer || document.hidden) return;
    timer = setTimeout(scan, Math.max(0, lastScan + SCAN_EVERY - performance.now()));
  }

  let askedAt = 0;

  /** Somebody can come back from the app, where the same settings are. */
  function readStateAgain() {
    if ((target || window === window.top) && performance.now() - askedAt > ASK_AGAIN) void readState();
  }

  async function readState() {
    askedAt = performance.now();
    const state = await ask({ type: "overlay-state" });
    allowed = state?.show === true;
    buttonCorner = typeof state?.corner === "string" ? state.corner : "top-right";
    hideInFullscreen = state?.hideInFullscreen === true;
    place();
  }

  function settingsChanged(changes, area) {
    if (area === "local" && ("floatingButton" in changes || "hiddenOn" in changes || "siteRules" in changes || "buttonCorner" in changes || "hideInFullscreen" in changes)) void readState();
  }

  /** After an update of the extension this script is cut off, and the worker places a new one. */
  function stop() {
    clearInterval(looking);
    clearTimeout(timer);
    changed.disconnect();
    resized.disconnect();
    target = null;
    players = [];
    cancelAnimationFrame(frame);
    ended.abort();
    pill?.remove();
    try {
      api.storage.onChanged.removeListener(settingsChanged);
    } catch {
      // The browser has already taken the extension away from this copy.
    }
  }

  /** The browser can show a page again as it was. The worker forgot it when somebody left. */
  function shownAgain({ persisted }) {
    if (!persisted) return;
    lastReport = "";
    lastFiles = "";
    hasNewLinks = true;
    scanSoon();
  }

  const resized = new ResizeObserver(placeSoon);
  const changed = new MutationObserver(() => {
    hasNewLinks = true;
    scanSoon();
  });
  changed.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["src", "href", "download", ...LATE] });
  // Shadow roots and moves of the layout tell nobody. Frames without a player do not need this.
  const looking = setInterval(() => (target || window === window.top) && scanSoon(), LOOK_EVERY);

  function linkUnder(node) {
    for (let at = node; at; at = at.parentNode) {
      if (at.localName === "a") {
        const href = at.getAttribute?.("href");
        if (href && !href.startsWith("#")) {
          const url = whole(href);
          if (isWeb(url)) return url;
        }
      }
    }
    return "";
  }

  function modifierDown(event) {
    if (!event.isTrusted || !event.altKey || event.metaKey || event.shiftKey) return;
    if (pill?.has(event.target)) return;
    if (!event.ctrlKey) {
      void ask({ type: "modifier-click", mode: "bypass", url: linkUnder(event.target) });
    }
  }

  function modifierClick(event) {
    if (!event.isTrusted || !event.ctrlKey || !event.altKey || event.metaKey || event.shiftKey) return;
    if (pill?.has(event.target)) return;
    const url = linkUnder(event.target);
    if (!url) return;
    event.preventDefault?.();
    event.stopPropagation?.();
    void ask({ type: "modifier-click", mode: "force", url });
  }

  for (const type of ["play", "pause", "loadedmetadata", "emptied"]) document.addEventListener(type, scanSoon, { capture: true, signal });
  document.addEventListener("visibilitychange", scanSoon, { signal });
  document.addEventListener("pointermove", pointerMoved, { capture: true, passive: true, signal });
  document.addEventListener("pointerdown", modifierDown, { capture: true, passive: true, signal });
  document.addEventListener("click", modifierClick, { capture: true, signal });
  document.addEventListener(LIST_FOUND, listFound, { signal });
  document.addEventListener("fullscreenchange", placeSoon, { signal });
  window.addEventListener("scroll", placeSoon, { capture: true, passive: true, signal });
  window.addEventListener("resize", placeSoon, { passive: true, signal });
  window.addEventListener("focus", readStateAgain, { signal });
  window.addEventListener("pageshow", shownAgain, { signal });
  api.storage.onChanged.addListener(settingsChanged);

  globalThis[NAME] = { isAlive: () => Boolean(api.runtime?.id), stop };
  void readState();
  document.dispatchEvent(new CustomEvent(LISTS_WANTED));
  scanSoon();
})();
