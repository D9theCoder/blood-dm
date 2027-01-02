import {
  belongsToPage,
  classify,
  classifySource,
  describeAnswer,
  headersToPass,
  isWeb,
  opensPage,
  parse,
  partFormat,
  samePage,
  samePath,
  showsMedia,
  socialPost,
  videoPage,
  kindOfName,
  nameInAddress,
  withoutFragment,
  wholeAddress,
} from "./rules.js";

const MOST_ENTRIES = 50;
const MOST_FILES = 100;
const MOST_FINISHED = 200;
const MOST_REQUESTS = 400;
const MOST_OWN = 20;
const SAVE_AFTER = 500;
// Players ask for the next video before the page changes its address.
const BEFORE_MOVE = 3000;
const TAB_KEY = "tab-";

/** Who asked for something: Chromium says `initiator`, Firefox `originUrl`. */
function source({ initiator, originUrl }) {
  return initiator ?? originUrl ?? "";
}

const emptyTab = () => ({ page: "", frames: {}, framePages: {}, entries: [], files: [] });

function isExtension(details) {
  return /^(chrome|moz)-extension:/.test(source(details));
}

/** The live requests of the browser, and per tab the videos and the files that it found. */
export class Sniffer {
  #browser;
  #app;
  #requests = new Map();
  #own = new Map();
  #tabs = new Map();
  #unsaved = new Set();
  #saving = false;
  /** Called with the id of a tab that shows something else now, or that is closed. */
  onLeft = () => {};

  constructor(browser, app) {
    this.#browser = browser;
    this.#app = app;
    this.ready = this.#load();
  }

  async #load() {
    await this.#app.ready;
    const stored = await this.#browser.storage.session.get(null);
    for (const request of stored.requests ?? []) this.#requests.set(request.url, request);
    for (const [key, tab] of Object.entries(stored)) {
      // An older version of this extension can have saved less.
      if (key.startsWith(TAB_KEY)) this.#tabs.set(Number(key.slice(TAB_KEY.length)), { ...emptyTab(), ...tab });
    }
  }

  async sent(details) {
    await this.ready;
    const url = withoutFragment(details.url);
    if (this.#isToApp(url)) return;
    if (isExtension(details)) {
      const isOwn = `${source(details)}/`.startsWith(this.#browser.runtime.getURL(""));
      if (isOwn && this.#own.has(url)) this.#own.set(url, headersToPass(details.requestHeaders));
      return;
    }
    const earlier = this.#requests.get(url);
    // A form that is sent and then redirected keeps its request id: the last address alone does not give the file.
    const before = [...this.#requests.values()].filter((request) => request.id === details.requestId);
    const isPosted = details.method !== "GET" || before.some((request) => request.isPosted);
    this.#requests.delete(url);
    this.#requests.set(url, {
      url,
      id: details.requestId,
      // What the browser asked for before all redirects.
      start: before[0]?.start ?? url,
      tabId: details.tabId,
      method: details.method,
      plain: !isPosted,
      isPosted,
      // Chromium reports links with a `download` attribute without any headers: null says that nobody knows them.
      headers: details.requestHeaders?.length > 0 ? headersToPass(details.requestHeaders) : null,
      first: earlier?.first ?? this.#browser.now(),
      time: this.#browser.now(),
      done: false,
    });
    this.#forgetOldRequests();
    this.#save("requests");
  }

  async finished(details) {
    await this.ready;
    const request = this.#requests.get(withoutFragment(details.url));
    if (request?.id !== details.requestId) return;
    request.done = true;
    this.#save("requests");
  }

  async received(details) {
    await this.ready;
    const answered = this.#requests.get(withoutFragment(details.url));
    if (answered?.id === details.requestId) answered.answer = describeAnswer(details);
    const { tabId, frameId, type } = details;
    if (tabId < 0 || details.documentLifecycle === "prerender") return;
    if (isExtension(details) || this.#isToApp(details.url)) return;
    if (type === "main_frame" && opensPage(details)) this.#newPage(tabId, details.url);
    if (type === "sub_frame" && opensPage(details)) {
      const tab = this.#tab(tabId);
      delete tab.frames[frameId];
      tab.files = tab.files.filter((file) => !file.linked || file.frame !== frameId);
      tab.framePages[frameId] = withoutFragment(details.url);
      if (this.#addPage(tab, frameId, false)) this.#changed(tabId);
    }

    const found = classify(details);
    if (!found && !showsMedia(details)) return;
    const headers = this.#requests.get(withoutFragment(details.url))?.headers ?? null;
    await this.#learnPage(tabId);
    const tab = this.#tab(tabId);
    if (found?.kind === "file") {
      this.#addFile(tab, frameId, found, headers);
      this.#changed(tabId);
      return;
    }
    const isNewPage = this.#addPage(tab, frameId, true);
    if (found) this.#add(tab, frameId, found, headers);
    if (found || isNewPage) this.#changed(tabId);
  }

  /** What the player in a page says of itself. The page can say anything, only `sender` is from the browser. */
  async reported({ tab: { id: tabId, url: tabUrl }, frameId, url: frameUrl }, sources, post, hasDrm = false) {
    await this.ready;
    if (isWeb(tabUrl)) this.#follow(tabId, tabUrl);
    const tab = this.#tab(tabId);
    if (frameId !== 0) tab.framePages[frameId] = withoutFragment(frameUrl);
    if (hasDrm === true) tab.hasDrm = true;
    this.#addPage(tab, frameId, true);
    for (const { url, isAudio, isPlaylist } of sources) {
      const found = this.#isToApp(url) ? null : classifySource(url, isAudio, isPlaylist);
      const request = this.#requests.get(withoutFragment(url));
      if (found) this.#add(tab, frameId, found, request?.plain ? request.headers : null);
    }
    const found = socialPost(post, tabUrl);
    if (found) this.#addPost(tab, found);
    this.#changed(tabId);
  }

  /** Whether a DRM-protected `<video>` was observed on this tab. */
  async hasDrm(tabId) {
    await this.ready;
    return this.#tabs.get(tabId)?.hasDrm === true;
  }

  /** The links to files in one frame of a page. They replace those that the frame had before. */
  async linked({ tab: { id: tabId, url: tabUrl }, frameId, url: frameUrl }, links) {
    await this.ready;
    if (isWeb(tabUrl)) this.#follow(tabId, tabUrl);
    const tab = this.#tab(tabId);
    if (frameId !== 0) tab.framePages[frameId] = withoutFragment(frameUrl);
    const now = this.#browser.now();
    const kept = tab.files.filter((file) => !file.linked || file.frame !== frameId);
    const known = new Set(kept.flatMap(({ url, start }) => [url, start]));
    const added = [];
    for (const { url: address, name, label } of links) {
      const url = withoutFragment(address);
      if (known.has(url) || this.#isToApp(url)) continue;
      known.add(url);
      const { ext, kind: fileKind } = kindOfName(name || nameInAddress(url));
      added.push({ url, kind: "file", fileKind, ext, type: "", size: null, name, label, headers: null, first: now, time: now, extra: false, frame: frameId, linked: true });
    }
    tab.files = [...kept, ...added].slice(0, MOST_FILES);
    this.#changed(tabId);
  }

  async tabUpdated(tabId, change) {
    await this.ready;
    if (change.url) this.#follow(tabId, change.url);
    // The browser empties the badge of a tab when it opens a page.
    if (change.status) this.#badge(tabId);
  }

  async tabRemoved(tabId) {
    await this.ready;
    this.#tabs.delete(tabId);
    this.#save(TAB_KEY + tabId);
    this.onLeft(tabId);
  }

  /** Pages and videos first, then the other files. */
  async entries(tabId) {
    await this.ready;
    await this.#checkPage(tabId);
    return this.#listed(tabId);
  }

  #listed(tabId) {
    const { entries, files } = this.#tabs.get(tabId) ?? emptyTab();
    const media = new Set(entries.map(({ url }) => url));
    return [...entries, ...files.filter(({ url }) => !media.has(url))];
  }

  /** The files that the app found in the page. The popup can stay open longer than this worker lives, so they are kept too. */
  async offer(tabId, files) {
    await this.ready;
    this.#tab(tabId).offered = files;
    this.#save(TAB_KEY + tabId);
  }

  async offered(tabId) {
    await this.ready;
    return this.#tabs.get(tabId)?.offered ?? [];
  }

  /** The first and the last address of the redirects around the last request for this one. */
  async chain(address) {
    await this.ready;
    const url = withoutFragment(address);
    const { id, start } = this.#requests.get(url) ?? {};
    if (start === undefined) return { first: url, last: url };
    return { first: start, last: [...this.#requests.values()].findLast((request) => request.id === id).url };
  }

  /**
   * The last request for this address with any method, or null: `answer` is what the server said, and with `isPosted` a form
   * was sent before it.
   */
  async anyRequest(address) {
    await this.ready;
    return this.#requests.get(withoutFragment(address)) ?? null;
  }

  /** The last request for this address, when it was a plain GET. Its `headers` are null when unknown. */
  async request(address) {
    await this.ready;
    const request = this.#requests.get(withoutFragment(address));
    return request?.plain ? request : null;
  }

  /** Newer addresses with the path of an expired one, the newest first. */
  async newerThan(tabId, expired) {
    await this.ready;
    const old = wholeAddress(expired);
    const seen = [
      ...(this.#tabs.get(tabId)?.entries ?? []).filter(({ kind }) => kind !== "page"),
      ...[...this.#requests.values()].filter((request) => request.plain && request.tabId === tabId),
    ].map(({ url, headers, first, time }) => ({ url: wholeAddress(url), headers, first, time }));
    const since = Math.min(...seen.filter(({ url }) => url === old).map(({ first }) => first));
    const newest = seen
      .filter(({ url, time }) => url !== old && samePath(url, old) && (since === Infinity || time > since))
      .sort((a, b) => b.time - a.time);
    return [...new Map(newest.map((one) => [one.url, one])).values()];
  }

  /** Call this before a request of the extension itself, when its headers are wanted afterwards. */
  expectOwn(address) {
    const url = withoutFragment(address);
    this.#own.delete(url);
    while (this.#own.size >= MOST_OWN) this.#own.delete(this.#own.keys().next().value);
    this.#own.set(url, null);
  }

  /** Nobody asks for the headers of this request any more. They can hold a login. */
  forgetOwn(address) {
    this.#own.delete(withoutFragment(address));
  }

  /** The headers of a request that this extension made itself. The browser reports them a moment later. */
  async ownHeaders(address) {
    const url = withoutFragment(address);
    for (let tries = 0; tries < 20 && !this.#own.get(url); tries++) await this.#browser.wait(50);
    const headers = this.#own.get(url);
    this.#own.delete(url);
    return headers;
  }

  #isToApp(address) {
    const url = parse(address);
    return !isWeb(address) || (url.hostname === "127.0.0.1" && url.port === String(this.#app.port));
  }

  #tab(tabId) {
    if (!this.#tabs.has(tabId)) this.#tabs.set(tabId, emptyTab());
    return this.#tabs.get(tabId);
  }

  #newPage(tabId, address, entries = []) {
    // The first playlist of a frame is the main one, also when it came before the address changed.
    const frames = Object.fromEntries(entries.filter(({ kind }) => kind === "playlist").map(({ frame }) => [frame, true]));
    const tab = { page: withoutFragment(address), frames, framePages: {}, entries, files: [] };
    this.#tabs.set(tabId, tab);
    this.#addPage(tab, 0, entries.length > 0);
    this.#group(tab);
    this.#changed(tabId);
    this.onLeft(tabId);
  }

  /** The address of the tab changed, mostly without a new document. */
  #follow(tabId, address) {
    const tab = this.#tab(tabId);
    if (!tab.page) {
      tab.page = withoutFragment(address);
      if (this.#addPage(tab, 0, tab.entries.some(({ frame }) => frame === 0))) this.#changed(tabId);
      return;
    }
    const before = videoPage(tab.page);
    const now = videoPage(address);
    if (before && before.id === now?.id) {
      if (before.url === now.url) return;
      tab.page = withoutFragment(address);
      const main = tab.entries.find(({ kind, frame }) => kind === "page" && frame === 0);
      if (main) main.url = now.url;
      this.#changed(tabId);
      return;
    }
    if (samePage(address, tab.page) && !before && !now) return;
    const since = this.#browser.now() - BEFORE_MOVE;
    const isNext = ({ kind, first }) => kind !== "page" && first >= since;
    this.#newPage(tabId, address, isWeb(address) ? tab.entries.filter(isNext) : []);
  }

  /** A tab that was open before this extension, or whose page came from a worker of the site, had no request. */
  async #learnPage(tabId) {
    if (this.#tabs.get(tabId)?.page) return;
    const { url = "" } = await this.#browser.tabs.get(tabId).catch(() => ({}));
    if (isWeb(url) && !this.#tabs.get(tabId)?.page) this.#follow(tabId, url);
  }

  /** Somebody wants to see the list, so it must fit what the tab shows now, whatever this worker heard or missed. */
  async #checkPage(tabId) {
    const { url = "", pendingUrl, status } = await this.#browser.tabs.get(tabId).catch(() => ({}));
    if (!isWeb(url)) return;
    // While the next page loads, the tab still has the address of the last one.
    if (this.#tabs.get(tabId)?.page && (pendingUrl || status === "loading")) return;
    this.#follow(tabId, url);
    if (this.#addPage(this.#tab(tabId), 0, false)) this.#changed(tabId);
  }

  /** Lists the page of a frame when it is about one video. Says whether that is new. */
  #addPage(tab, frameId, hasMedia) {
    const page = videoPage(frameId === 0 ? tab.page : tab.framePages[frameId]);
    if (!page || !(page.sure || hasMedia) || tab.entries.some(({ url }) => url === page.url)) return false;
    this.#putPage(tab, frameId === 0 ? 0 : this.#pages(tab), { url: page.url, frame: frameId });
    return true;
  }

  /** The post with the video that the person looks at comes first. A timeline has many. */
  #addPost(tab, { url, author }) {
    const at = tab.entries.findIndex((entry) => entry.url === url);
    if (at < 0) this.#putPage(tab, 0, { url, frame: 0, post: author });
    else tab.entries.unshift(...tab.entries.splice(at, 1));
  }

  #putPage(tab, at, more) {
    const now = this.#browser.now();
    tab.entries.splice(at, 0, { kind: "page", type: "", size: null, headers: null, first: now, time: now, extra: false, ...more });
    this.#group(tab);
    this.#limit(tab);
  }

  #add(tab, frameId, found, headers) {
    const inPlaylistFrame = tab.frames[frameId] === true;
    if (found.kind !== "playlist" && inPlaylistFrame) return;
    const now = this.#browser.now();
    const known = tab.entries.find((entry) => entry.url === found.url);
    if (known) {
      const { size, type } = found;
      Object.assign(known, { headers: headers ?? known.headers, size: size ?? known.size, type: type || known.type, time: now });
    } else {
      const entry = { ...found, headers, first: now, time: now, extra: inPlaylistFrame, frame: frameId };
      tab.entries.splice(this.#pages(tab), 0, entry);
      this.#group(tab);
      this.#limit(tab);
    }
    if (found.kind === "playlist") tab.frames[frameId] = true;
  }

  /** A file that the browser asked for. It takes the place of the link that led to it. */
  #addFile(tab, frameId, found, headers) {
    const now = this.#browser.now();
    const start = this.#requests.get(found.url)?.start ?? found.url;
    const isSame = ({ url, start: other }) => [found.url, start].includes(url) || other === found.url;
    const known = tab.files.find(isSame);
    const { label = "", first = now } = known ?? {};
    const isKnown = known?.url === found.url;
    const file = {
      ...found,
      start,
      label,
      headers: headers ?? (isKnown ? known.headers : null),
      size: found.size ?? (isKnown ? known.size : null),
      first,
      time: now,
      extra: false,
      frame: frameId,
      linked: false,
    };
    tab.files = [file, ...tab.files.filter((one) => !isSame(one))].slice(0, MOST_FILES);
  }

  /** Pages stay in front of the files. */
  #pages({ entries }) {
    return entries.filter(({ kind }) => kind === "page").length;
  }

  #limit({ entries }) {
    if (entries.length <= MOST_ENTRIES) return;
    const oldestExtra = entries.findLastIndex((entry) => entry.extra);
    entries.splice(oldestExtra > 0 ? oldestExtra : -1, 1);
  }

  /** Next to the page of a video, the parts that a site loads for it only stand in the way. */
  #group(tab) {
    const pages = tab.entries.filter(({ kind }) => kind === "page").map(({ url }) => url);
    const formats = new Set();
    tab.entries = tab.entries.filter((entry) => {
      const isPart = belongsToPage(entry.url, pages);
      const format = partFormat(entry.url);
      if (isPart || format !== null) entry.extra = isPart;
      if (!isPart || !format) return true;
      const isFirst = !formats.has(format);
      formats.add(format);
      return isFirst;
    });
  }

  #changed(tabId) {
    this.#save(TAB_KEY + tabId);
    this.#badge(tabId);
  }

  #forgetOldRequests() {
    const finished = [...this.#requests.values()].filter((request) => request.done);
    for (const { url } of finished.slice(0, Math.max(0, finished.length - MOST_FINISHED))) this.#requests.delete(url);
    for (const url of this.#requests.keys()) {
      if (this.#requests.size <= MOST_REQUESTS) break;
      this.#requests.delete(url);
    }
  }

  #badge(tabId) {
    const shown = this.#listed(tabId).filter((entry) => !entry.extra).length;
    this.#browser.action.setBadgeText({ tabId, text: shown ? String(shown) : "" }).catch(() => {});
  }

  #save(key) {
    this.#unsaved.add(key);
    if (this.#saving) return;
    this.#saving = true;
    this.#browser.wait(SAVE_AFTER).then(() => this.#write());
  }

  async #write() {
    this.#saving = false;
    const session = this.#browser.storage.session;
    const values = {};
    const gone = [];
    for (const key of this.#unsaved) {
      const tab = this.#tabs.get(Number(key.slice(TAB_KEY.length)));
      if (key === "requests") values.requests = [...this.#requests.values()];
      else if (tab) values[key] = tab;
      else gone.push(key);
    }
    this.#unsaved.clear();
    try {
      await session.remove(gone);
      await session.set(values);
    } catch {
      // The browser gives 10 MB. The lists that people see matter more than old requests.
      delete values.requests;
      await session.remove("requests").then(() => session.set(values)).catch(() => {});
    }
  }
}
