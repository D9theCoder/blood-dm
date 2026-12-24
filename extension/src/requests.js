import { AppError } from "./app.js";
import { headersFor } from "./headers.js";
import { Qualities } from "./qualities.js";
import { OFTEN } from "./refresh.js";
import { isWeb, postOnX, wholeAddress, withoutFragment } from "./rules.js";
import { isHidden, readSettings, saveSettings, withSite } from "./settings.js";
import { endingOf, kindWords, nameForApp, nameWords, reasonWords, sizeWords } from "./words.js";

const MOST_SOURCES = 20;
const LONGEST_ADDRESS = 8192;
const LONGEST_FORMAT = 1000;
/** Only the app knows what is behind these. */
const LISTED = ["page", "playlist"];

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
  #qualities;

  constructor(browser, app, sniffer, refresh, sync) {
    this.#browser = browser;
    this.#app = app;
    this.#sniffer = sniffer;
    this.#refresh = refresh;
    this.#sync = sync;
    this.#qualities = new Qualities(browser, app);
  }

  answer(message, sender) {
    const { type, tabId, url, format, start } = message ?? {};
    if (this.#isFromPage(sender)) return this.#answerPage(message ?? {}, sender);
    if (type === "state") return this.#state();
    if (type === "list") return this.#list(tabId);
    if (type === "qualities") return this.#find(tabId, url, start === true);
    if (type === "download") return this.#download(tabId, url, format);
    if (type === "choose") return this.#choose(tabId, url);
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
    if (type === "overlay-qualities") return this.#find(tabId, url, true);
    if (type === "overlay-download" || type === "overlay-choose") {
      const { error } = await (type === "overlay-choose" ? this.#choose(tabId, url) : this.#download(tabId, url, message.format));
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

  /** The found video with this address. Without an address it is the page itself, where the app looks with its own means and with yt-dlp. */
  async #entry(tabId, tab, url) {
    if (url !== undefined) return (await this.#sniffer.entries(tabId)).find((one) => one.url === url);
    return isWeb(tab.url ?? "") ? { kind: "page", url: withoutFragment(tab.url), frame: 0 } : undefined;
  }

  /** What the app needs to load a video as this browser would. */
  async #handoff(entry, tabId, tab) {
    const { url, kind, frame } = entry;
    const isPage = kind === "page";
    const pageUrl = isPage ? url : (tab.url ?? "");
    const headers = entry.headers ?? (await headersFor(this.#browser, url, tabId, isPage && frame === 0 ? url : tab.url));
    if (!headers) throw new AppError("failed");
    return { url, page_url: pageUrl, file_name: nameForApp(entry, tab.title), headers, stream: kind === "playlist" };
  }

  /** The qualities of one video for a menu. The address stays here. */
  async #find(tabId, url, start) {
    const tab = await this.#tab(tabId);
    const entry = await this.#entry(tabId, tab, url);
    if (!entry) return this.#refused("gone");
    const name = nameWords(entry, tab.title);
    if (!LISTED.includes(entry.kind)) {
      const label = [entry.kind === "audio" ? "Audio" : "Video", endingOf(entry)].filter(Boolean).join(" ");
      return { name, qualities: [{ format: "", label, words: entry.size ? sizeWords(entry.size) : "" }], needsTool: "" };
    }
    try {
      const { title, error, words, ...found } = await this.#qualities.find(entry.url, () => this.#question(entry, tabId, tab), { start });
      if (error) return { ...this.#refused(error), ...(words && { error: words }), ...found, name };
      return { name: entry.kind === "page" && title ? title : name, ...found };
    } catch (error) {
      return { ...this.#refused(error.reason), name };
    }
  }

  #refused(reason) {
    return { error: reasonWords(reason), reason: reason ?? "failed", qualities: [], needsTool: "" };
  }

  async #question(entry, tabId, tab) {
    return { ...(await this.#handoff(entry, tabId, tab)), title: nameWords(entry, tab.title) };
  }

  /** `format` is one of the found qualities. Without it, the app takes a file or a playlist as it is and shows a page to the user. */
  async #download(tabId, url, format) {
    const tab = await this.#tab(tabId);
    const entry = await this.#entry(tabId, tab, url);
    if (!entry) return { error: "gone" };
    const hasFormat = typeof format === "string" && format !== "" && format.length <= LONGEST_FORMAT;
    if (entry.kind === "page" && !hasFormat) return this.#openPage(entry, tabId, tab);
    return this.#hand(async () => {
      const video = await this.#handoff(entry, tabId, tab);
      if (!hasFormat) return this.#app.add(video);
      const chosen = { ...video, format_id: format, start_now: true, show_dialog: false };
      try {
        return await this.#app.add(chosen);
      } catch (error) {
        if (error.reason !== "gone") throw error;
        // The app forgets its answers after some minutes, and when it closes.
        await this.#qualities.find(entry.url, () => this.#question(entry, tabId, tab), { start: true, again: true });
        return this.#app.add(chosen);
      }
    }, tab.url ?? "");
  }

  /** The user decides in the app, where the folders are. */
  async #choose(tabId, url) {
    const tab = await this.#tab(tabId);
    const entry = await this.#entry(tabId, tab, url);
    return entry ? this.#openPage(entry, tabId, tab) : { error: url === undefined ? "bad_address" : "gone" };
  }

  #openPage(entry, tabId, tab) {
    return this.#hand(async () => this.#app.openPage(await this.#handoff(entry, tabId, tab)), entry.kind === "page" ? entry.url : (tab.url ?? ""));
  }

  async #hand(send, page) {
    try {
      await send();
    } catch (error) {
      return { error: error.reason ?? "failed" };
    }
    await this.#refresh.handedOver(page);
    return {};
  }

  #tab(tabId) {
    return this.#browser.tabs.get(tabId).catch(() => ({}));
  }
}
