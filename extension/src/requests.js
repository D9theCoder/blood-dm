import { headersFor } from "./headers.js";
import { OFTEN } from "./refresh.js";
import { isWeb, postOnX, wholeAddress, withoutFragment } from "./rules.js";
import { isHidden, readSettings, saveSettings, withSite } from "./settings.js";
import { kindWords, nameForApp, nameWords, reasonWords } from "./words.js";

const MOST_SOURCES = 20;
const LONGEST_ADDRESS = 8192;

/** The addresses in a message from a page. Nothing in it can be trusted. */
function sourcesIn(sources) {
  if (!Array.isArray(sources)) return [];
  return sources
    .slice(0, MOST_SOURCES)
    .filter((one) => typeof one?.url === "string" && one.url.length <= LONGEST_ADDRESS && isWeb(one.url))
    .map(({ url, isAudio, isPlaylist }) => ({ url, isAudio: isAudio === true, isPlaylist: isPlaylist === true }));
}

/** The entries with those of the video under the button first, and only behind the page that is about that video. */
function focusOn(entries, { focus, post }, { frameId, tab }) {
  const urls = new Set(sourcesIn(focus).map(({ url }) => wholeAddress(url)));
  const wanted = typeof post === "string" ? postOnX(post, tab.url)?.url : undefined;
  const isShown = ({ url, extra }) => !extra && (urls.has(url) || url === wanted);
  // The address of a player that a script feeds says nothing, but its frame does.
  const isNear = entries.some(isShown) ? isShown : ({ frame, extra }) => frameId !== 0 && frame === frameId && !extra;
  const isOwnPage = ({ kind, frame, post: author }) => kind === "page" && frame === frameId && !author;
  const rank = (entry) => (isOwnPage(entry) ? 0 : isNear(entry) ? 1 : 2);
  return entries.toSorted((a, b) => rank(a) - rank(b));
}

/** Answers the messages of the popup and of the button on videos. */
export class Requests {
  #browser;
  #app;
  #sniffer;
  #refresh;
  #sync;

  constructor(browser, app, sniffer, refresh, sync) {
    this.#browser = browser;
    this.#app = app;
    this.#sniffer = sniffer;
    this.#refresh = refresh;
    this.#sync = sync;
  }

  answer(message, sender) {
    const { type, tabId, url } = message ?? {};
    if (this.#isFromPage(sender)) return this.#answerPage(message ?? {}, sender);
    if (type === "state") return this.#state();
    if (type === "list") return this.#list(tabId);
    if (type === "download") return this.#download(tabId, url);
    if (type === "check") return this.#check(tabId);
    return Promise.resolve(null);
  }

  #isFromPage(sender) {
    return Boolean(sender?.tab) && !sender.url?.startsWith(this.#browser.runtime.getURL(""));
  }

  /** A page gets neither headers nor cookies, and only its own tab. */
  async #answerPage(message, sender) {
    const { type, url } = message;
    const tabId = sender.tab.id;
    if (type === "overlay-state") {
      // A change in the app reaches the page a moment later, through the storage.
      void this.#sync.soon();
      return { show: await this.#showsButton(sender) };
    }
    if (type === "overlay-seen") {
      await this.#sniffer.reported(sender, sourcesIn(message.sources), typeof message.post === "string" ? message.post : "");
      return {};
    }
    if (type === "overlay-list") {
      const { title } = await this.#tab(tabId);
      return focusOn(await this.#sniffer.entries(tabId), message, sender).map((entry) => ({
        url: entry.url,
        isPage: entry.kind === "page",
        extra: entry.extra,
        name: nameWords(entry, title),
        words: kindWords(entry),
      }));
    }
    if (type === "overlay-download") {
      const { error } = await this.#download(tabId, url);
      return error ? { error: reasonWords(error) } : {};
    }
    if (type === "overlay-hide") {
      const { hiddenOn } = await readSettings(this.#browser);
      await saveSettings(this.#browser, { hiddenOn: withSite(hiddenOn, this.#siteOf(sender)) });
      return {};
    }
    return null;
  }

  /** People know the site in the address bar, not the one that a frame comes from. */
  #siteOf({ tab, url }) {
    return isWeb(tab.url) ? tab.url : url;
  }

  async #showsButton(sender) {
    const settings = await readSettings(this.#browser);
    return settings.floatingButton && ![this.#siteOf(sender), sender.url].some((address) => isHidden(settings, address));
  }

  async #state() {
    const state = await this.#app.state();
    if (state === "ready") {
      await this.#refresh.schedule(OFTEN);
      void this.#sync.run();
    }
    return state;
  }

  async #list(tabId) {
    const { title } = await this.#tab(tabId);
    const entries = await this.#sniffer.entries(tabId);
    return entries.map((entry) => ({
      url: entry.url,
      kind: entry.kind,
      size: entry.size,
      extra: entry.extra,
      name: nameWords(entry, title),
    }));
  }

  async #download(tabId, url) {
    const entry = (await this.#sniffer.entries(tabId)).find((one) => one.url === url);
    if (!entry) return { error: "gone" };
    const tab = await this.#tab(tabId);
    if (entry.kind === "page") return this.#openPage(entry, tabId, tab);
    const headers = entry.headers ?? (await headersFor(this.#browser, url, tabId, tab.url));
    if (!headers) return { error: "failed" };
    try {
      await this.#app.add({
        url,
        page_url: tab.url ?? "",
        file_name: nameForApp(entry, tab.title),
        headers,
        stream: entry.kind === "playlist",
      });
    } catch (error) {
      return { error: error.reason ?? "failed" };
    }
    await this.#refresh.handedOver(tab.url ?? "");
    return {};
  }

  /** Nothing was found in this page, so the app looks at it with its own means and with yt-dlp. */
  async #check(tabId) {
    const tab = await this.#tab(tabId);
    if (!isWeb(tab.url ?? "")) return { error: "bad_address" };
    return this.#openPage({ kind: "page", url: withoutFragment(tab.url), frame: 0 }, tabId, tab);
  }

  async #openPage(entry, tabId, tab) {
    const { url, frame } = entry;
    const headers = await headersFor(this.#browser, url, tabId, frame === 0 ? url : tab.url);
    if (!headers) return { error: "failed" };
    try {
      await this.#app.openPage({ url, page_url: url, file_name: nameForApp(entry, tab.title), headers, stream: false });
    } catch (error) {
      return { error: error.reason ?? "failed" };
    }
    await this.#refresh.handedOver(url);
    return {};
  }

  #tab(tabId) {
    return this.#browser.tabs.get(tabId).catch(() => ({}));
  }
}
