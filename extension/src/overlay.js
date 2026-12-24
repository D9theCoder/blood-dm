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
  const LOOK_EVERY = 1000;
  const MOST_ELEMENTS = 5000;
  const MOST_SOURCES = 20;
  const LONGEST_ADDRESS = 8192;
  const SHORTEST_SOUND = 30;
  const GAP = 12;
  const MENU = { width: 300, height: 200 };

  const STYLE = `
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    .box { position: relative; display: flex; width: max-content; color: #F6F0F0; font: 13px/18px "Segoe UI Variable", "Segoe UI", sans-serif; text-align: left; }
    button { margin: 0; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; transition: background-color 120ms ease-out; }
    .pill, .close { height: 32px; background: #C81E3A; }
    .pill { padding: 0 6px 0 14px; border-radius: 16px 0 0 16px; font-weight: 600; white-space: nowrap; }
    .close { width: 30px; padding: 0; border-radius: 0 16px 16px 0; font-size: 16px; text-align: center; }
    .pill:hover, .close:hover { background: #D8324C; }
    .pill:active, .close:active { background: #A5162F; }
    .menu { position: absolute; top: 38px; right: 0; width: min(${MENU.width}px, calc(100vw - 16px)); max-height: 320px; overflow-y: auto; border: 1px solid #3A2E32; border-radius: 8px; background: #171314; box-shadow: 0 8px 24px rgb(0 0 0 / 50%); }
    .menu.up { top: auto; bottom: 38px; }
    .menu.left { right: auto; left: 0; }
    .row, .more, .hide { display: block; width: 100%; padding: 8px 12px; }
    .row { border-bottom: 1px solid #221C1E; }
    .row:hover, .more:hover, .hide:hover { background: #221C1E; }
    .row[aria-disabled="true"] { cursor: default; }
    .name { overflow: hidden; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
    .words, .status, .more, .hide { color: #B3A6A9; font-size: 12px; line-height: 16px; }
    .status { padding: 0 12px; }
    .status.sent { color: #4DBD83; }
    .status.error { color: #E8A93E; }
    .status:not(:empty) { padding: 8px 12px; }
    :focus-visible { outline: 2px solid #FF6176; outline-offset: -2px; }
    .pill:focus-visible, .close:focus-visible { outline-color: #F6F0F0; }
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
    if (found.some(isPlayer)) return found;
    let left = MOST_ELEMENTS;
    const visit = (root) => {
      for (const element of root.querySelectorAll("*")) {
        if (left-- <= 0) return;
        if (!element.shadowRoot) continue;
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
      const addresses = [element.currentSrc || element.src, ...[...element.querySelectorAll("source")].map(({ src }) => src)];
      for (const url of addresses) if (url && isWeb(url)) sources.set(url, { url, isAudio });
    }
    return [...sources.values()].slice(0, MOST_SOURCES);
  }

  /** On a timeline of X the address of the page says nothing about the video, but the post around it has a link. */
  function postOf(video) {
    if (!/(^|\.)(x|twitter)\.com$/.test(location.hostname)) return "";
    for (let around = video?.parentElement; around; around = around.parentElement) {
      const link = around.querySelector('a[href*="/status/"]');
      if (link) return link.href;
      if (around.localName === "article") break;
    }
    return "";
  }

  function biggest(videos) {
    let best = null;
    let most = 0;
    for (const video of videos) {
      if (video.readyState < 1) continue;
      const { width, height } = seenPart(video.getBoundingClientRect());
      const weight = width * height * (video.paused ? 1 : 2);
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

  /** A page can make events too. Only those of a person count. */
  function on(target, type, listener) {
    target.addEventListener(type, (event) => {
      if (event.isTrusted) listener(event);
    });
  }

  /** The button on the video, with its list. */
  class Pill {
    #host = document.createElement("div");
    #box = element("div", "box");
    #button = element("button", "pill", "Download this video");
    #menu = element("div", "menu");
    #opening = 0;

    constructor(onDismiss) {
      const close = element("button", "close", "×");
      close.setAttribute("aria-label", "Hide this button");
      close.title = "Hide this button";
      this.#button.setAttribute("aria-expanded", "false");
      this.#menu.setAttribute("role", "group");
      this.#menu.setAttribute("aria-label", "Videos on this page");
      this.#menu.hidden = true;
      this.#box.append(this.#button, close, this.#menu);

      this.#style({ all: "initial", position: "fixed", inset: "0 auto auto 0", "z-index": "2147483647", display: "none" });
      const root = this.#host.attachShadow({ mode: "closed" });
      this.#addStyle(root);
      root.append(this.#box);

      on(this.#button, "click", () => (this.#menu.hidden ? this.#open() : this.close()));
      on(close, "click", onDismiss);
      on(this.#box, "keydown", (event) => {
        if (event.key !== "Escape" || this.#menu.hidden) return;
        this.close();
        this.#button.focus();
      });
      // A click or a key on the button must not also pause the video.
      for (const type of ["click", "dblclick", "mousedown", "mouseup", "pointerdown", "pointerup", "keydown", "keyup", "keypress"]) {
        this.#box.addEventListener(type, (event) => event.stopPropagation());
      }
      document.addEventListener("pointerdown", ({ target }) => target !== this.#host && this.close(), true);
    }

    show({ left, top, right }) {
      this.#attach();
      this.#style({ display: "block" });
      const { width } = this.#host.getBoundingClientRect();
      const x = Math.max(0, Math.min(right, window.innerWidth) - width - GAP);
      const y = Math.max(top, 0) + GAP;
      this.#move(x, y);
      // A parent with a transform has its own zero point.
      const placed = this.#host.getBoundingClientRect();
      if (Math.abs(placed.left - x) > 1 || Math.abs(placed.top - y) > 1) this.#move(2 * x - placed.left, 2 * y - placed.top);
      const below = window.innerHeight - y;
      this.#menu.className = ["menu", below < MENU.height && y > below && "up", x + width < MENU.width && "left"].filter(Boolean).join(" ");
    }

    hide() {
      this.close();
      this.#style({ display: "none" });
    }

    remove() {
      this.#host.remove();
    }

    close() {
      this.#opening++;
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

    async #open() {
      const opening = ++this.#opening;
      const status = element("div", "status", "Looking for videos");
      status.setAttribute("role", "status");
      this.#menu.replaceChildren(status);
      this.#menu.hidden = false;
      this.#button.setAttribute("aria-expanded", "true");

      const entries = (await ask({ type: "overlay-list" })) ?? [];
      if (opening !== this.#opening) return;
      status.textContent = entries.length > 0 ? "" : "No videos found yet. Play the video, then try again.";
      const row = (entry) => this.#row(entry, status);
      const rows = entries.filter(({ extra }) => !extra).map(row);
      const waiting = entries.filter(({ extra }) => extra);
      const hide = element("button", "hide", "Hide on this site");
      on(hide, "click", () => {
        this.hide();
        void ask({ type: "overlay-hide" });
      });
      const more = element("button", "more", `Show ${waiting.length} more`);
      on(more, "click", () => {
        const added = waiting.map(row);
        more.replaceWith(...added);
        added[0].focus();
      });
      this.#menu.replaceChildren(...rows, ...(waiting.length > 0 ? [more] : []), status, hide);
    }

    #row({ url, isPage, name, words }, status) {
      const button = element("button", "row");
      const nameLine = element("div", "name", name);
      nameLine.title = name;
      const wordLine = element("div", "words", isPage ? "Choose quality in blood-dm" : words);
      button.append(nameLine, wordLine);
      on(button, "click", async () => {
        if (button.getAttribute("aria-disabled") === "true") return;
        button.setAttribute("aria-disabled", "true");
        status.className = "status";
        status.textContent = "Sending to blood-dm";
        const answer = await ask({ type: "overlay-download", url });
        const failed = !answer || answer.error;
        status.className = failed ? "status error" : "status sent";
        status.textContent = failed ? (answer?.error ?? "This did not work. Try again.") : "Sent to blood-dm";
        if (failed) button.setAttribute("aria-disabled", "false");
        else wordLine.textContent = "Sent";
      });
      return button;
    }
  }

  let pill = null;
  let target = null;
  let allowed = false;
  let dismissedOn = null;
  let lastReport = "";
  let lastScan = -Infinity;
  let timer = 0;
  let frame = 0;

  const page = () => location.href.split("#")[0];

  function place() {
    frame = 0;
    if (document.hidden) return;
    const box = target?.isConnected ? target.getBoundingClientRect() : null;
    const seen = box && seenPart(box);
    if (!allowed || !box || dismissedOn === page() || !isLargeEnough(box) || seen.width < SMALLEST.width / 2 || seen.height < SMALLEST.height / 2) {
      pill?.hide();
      return;
    }
    pill ??= new Pill(() => {
      dismissedOn = page();
      pill.hide();
    });
    pill.show(box);
  }

  function placeSoon() {
    if (target && !frame) frame = requestAnimationFrame(place);
  }

  async function report(media, post) {
    if (media.length === 0) return;
    const sources = sourcesOf(media);
    const key = JSON.stringify([page(), sources, post]);
    if (key === lastReport) return;
    lastReport = key;
    // Null means that nobody heard it, so the next look says it again.
    if ((await ask({ type: "overlay-seen", sources, post })) === null && lastReport === key) lastReport = "";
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
    const videos = media.filter(isPlayer);
    const next = biggest(videos);
    void report([...videos, ...media.filter(isSoundPlayer)], postOf(next));
    if (next !== target) {
      resized.disconnect();
      if (next) resized.observe(next);
      target = next;
    }
    place();
  }

  function scanSoon() {
    if (timer || document.hidden) return;
    timer = setTimeout(scan, Math.max(0, lastScan + SCAN_EVERY - performance.now()));
  }

  async function readState() {
    allowed = (await ask({ type: "overlay-state" }))?.show === true;
    place();
  }

  function settingsChanged(changes, area) {
    if (area === "local" && ("floatingButton" in changes || "hiddenOn" in changes)) void readState();
  }

  /** After an update of the extension this script is cut off, and the worker places a new one. */
  function stop() {
    clearInterval(looking);
    clearTimeout(timer);
    changed.disconnect();
    resized.disconnect();
    target = null;
    pill?.remove();
  }

  const resized = new ResizeObserver(placeSoon);
  const changed = new MutationObserver(scanSoon);
  changed.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
  // Shadow roots and moves of the layout tell nobody. Frames without a player do not need this.
  const looking = setInterval(() => (target || window === window.top) && scanSoon(), LOOK_EVERY);

  for (const type of ["play", "pause", "loadedmetadata", "emptied"]) document.addEventListener(type, scanSoon, true);
  document.addEventListener("visibilitychange", scanSoon);
  document.addEventListener("fullscreenchange", placeSoon);
  window.addEventListener("scroll", placeSoon, { capture: true, passive: true });
  window.addEventListener("resize", placeSoon, { passive: true });
  api.storage.onChanged.addListener(settingsChanged);

  globalThis[NAME] = { isAlive: () => Boolean(api.runtime?.id), stop };
  void readState();
  scanSoon();
})();
