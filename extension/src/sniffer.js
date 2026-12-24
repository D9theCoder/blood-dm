import { classify, headersToPass, isWeb, opensPage, parse, samePage, samePath, withoutFragment, wholeAddress } from "./rules.js";

const MOST_ENTRIES = 50;
const MOST_FINISHED = 200;
const MOST_REQUESTS = 400;
const SAVE_AFTER = 500;
const TAB_KEY = "tab-";

/** Who asked for something: Chromium says `initiator`, Firefox `originUrl`. */
function source({ initiator, originUrl }) {
  return initiator ?? originUrl ?? "";
}

function isExtension(details) {
  return /^(chrome|moz)-extension:/.test(source(details));
}

/** The live requests of the browser, and per tab the videos that it found in them. */
export class Sniffer {
  #browser;
  #app;
  #requests = new Map();
  #own = new Map();
  #tabs = new Map();
  #unsaved = new Set();
  #saving = false;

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
      if (key.startsWith(TAB_KEY)) this.#tabs.set(Number(key.slice(TAB_KEY.length)), tab);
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
    const plain =
      details.method === "GET" &&
      ![...this.#requests.values()].some((request) => request.id === details.requestId && !request.plain);
    this.#requests.delete(url);
    this.#requests.set(url, {
      url,
      id: details.requestId,
      tabId: details.tabId,
      plain,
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
    const { tabId, frameId, type } = details;
    if (tabId < 0 || details.documentLifecycle === "prerender") return;
    if (isExtension(details) || this.#isToApp(details.url)) return;
    if (type === "main_frame" && opensPage(details)) this.#newPage(tabId, details.url);
    const tab = this.#tab(tabId);
    if (type === "sub_frame" && opensPage(details)) delete tab.frames[frameId];

    const found = classify(details);
    if (!found) return;
    const inPlaylistFrame = tab.frames[frameId] === true;
    if (found.kind !== "playlist" && inPlaylistFrame) return;
    const now = this.#browser.now();
    const headers = this.#requests.get(withoutFragment(details.url))?.headers ?? null;
    const known = tab.entries.find((entry) => entry.url === found.url);
    if (known) {
      Object.assign(known, { headers: headers ?? known.headers, time: now });
    } else {
      tab.entries.unshift({ ...found, headers, first: now, time: now, extra: inPlaylistFrame });
      if (tab.entries.length > MOST_ENTRIES) {
        const oldestExtra = tab.entries.findLastIndex((entry) => entry.extra);
        tab.entries.splice(oldestExtra > 0 ? oldestExtra : -1, 1);
      }
    }
    if (found.kind === "playlist") tab.frames[frameId] = true;
    this.#save(TAB_KEY + tabId);
    this.#badge(tabId);
  }

  async tabUpdated(tabId, change) {
    await this.ready;
    const tab = this.#tabs.get(tabId);
    if (change.url && tab && !samePage(change.url, tab.page)) this.#newPage(tabId, change.url);
    // The browser empties the badge of a tab when it opens a page.
    if (change.status) this.#badge(tabId);
  }

  async tabRemoved(tabId) {
    await this.ready;
    this.#tabs.delete(tabId);
    this.#save(TAB_KEY + tabId);
  }

  async entries(tabId) {
    await this.ready;
    return this.#tabs.get(tabId)?.entries ?? [];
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
      ...(this.#tabs.get(tabId)?.entries ?? []),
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
    this.#own.set(withoutFragment(address), null);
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
    if (!this.#tabs.has(tabId)) this.#tabs.set(tabId, { page: "", frames: {}, entries: [] });
    return this.#tabs.get(tabId);
  }

  #newPage(tabId, address) {
    this.#tabs.set(tabId, { page: withoutFragment(address), frames: {}, entries: [] });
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
    const shown = (this.#tabs.get(tabId)?.entries ?? []).filter((entry) => !entry.extra).length;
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
