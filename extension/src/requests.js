import { AppError } from "./app.js";
import { headersFor } from "./headers.js";
import { matchQualityPref, Qualities } from "./qualities.js";
import { OFTEN } from "./refresh.js";
import { isWeb, plainName, playlistUrl, socialPost, wholeAddress, withoutFragment } from "./rules.js";
import { hideAt, readSettings, saveSettings, showsButtonIn } from "./settings.js";
import { badgeWords, endingOf, kindWords, nameForApp, nameWords, reasonWords, sizeWords } from "./words.js";

const MOST_SOURCES = 20;
const LONGEST_ADDRESS = 8192;
const LONGEST_FORMAT = 1000;
const MOST_FILES = 100;
const LONGEST_LABEL = 200;
/** People scroll past videos and leave pages at once. */
const SEEN_FOR = 400;
const DIRECT_WORDS = { audio: "Audio", video: "Video" };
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

/** The links to files in a message from a page. */
function filesIn(files) {
  if (!Array.isArray(files)) return [];
  return files
    .slice(0, MOST_FILES)
    .filter((one) => typeof one?.url === "string" && one.url.length <= LONGEST_ADDRESS && isWeb(one.url))
    .map(({ url, name, label }) => ({
      url,
      name: typeof name === "string" ? plainName(name) : "",
      label: typeof label === "string" ? label.trim().slice(0, LONGEST_LABEL) : "",
    }));
}

/** A pick from a message of the popup or of the button, or null. Only strings of a sane length count. */
function pickOf(message) {
  const text = (value) => (typeof value === "string" && value !== "" && value.length <= LONGEST_FORMAT ? value : "");
  const format = text(message?.format);
  if (format) return { format };
  const video = text(message?.video);
  const sound = text(message?.sound);
  const subtitle = text(message?.subtitle);
  if (!video && !sound) return null;
  return { video, sound, ...(subtitle && { subtitle }), merge: message?.merge === true };
}

/** Extracts a reusable quality preference from the cached picker entries matching a pick. */
function prefFromPicker(picker, pick) {
  if (!picker || !pick || pick.format) return null;
  const video = (picker.videos ?? []).find((one) => one.id === pick.video);
  const sound = (picker.sounds ?? []).find((one) => one.id === pick.sound);
  if (!video && sound) {
    const ext = /\b(MP4|WEBM|M4A|OPUS|MP3|FLAC)\b/i.exec(sound.label)?.[1]?.toUpperCase() ?? "";
    return { audioOnly: true, height: 0, videoExt: "", soundExt: ext };
  }
  if (!video) return null;
  const height = Number(/^(\d+)p/.exec(video.group)?.[1] ?? 0);
  const videoExt = /\b(MP4|WEBM|MKV|MOV)\b/i.exec(video.text ?? video.label)?.[1]?.toUpperCase() ?? "";
  const soundExt = sound ? /\b(MP4|WEBM|M4A|OPUS|MP3)\b/i.exec(sound.label)?.[1]?.toUpperCase() ?? "" : "";
  return height > 0 ? { audioOnly: false, height, videoExt, soundExt } : null;
}

/** The entries with those of the video under the button first, and only behind the page that is about that video. */
function focusOn(entries, { focus, post }, { frameId, tab }) {
  const urls = new Set(sourcesIn(focus).map(({ url }) => wholeAddress(url)));
  const wanted = typeof post === "string" ? socialPost(post, tab.url)?.url : undefined;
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
  #modifiers;
  #menus;
  /** What nobody clicked for yet. Only the newest wish waits, and one question runs. */
  #wish = null;
  #isWishing = false;

  constructor(browser, app, sniffer, refresh, sync, modifiers = null, menus = null) {
    this.#browser = browser;
    this.#app = app;
    this.#sniffer = sniffer;
    this.#refresh = refresh;
    this.#sync = sync;
    this.#modifiers = modifiers;
    this.#menus = menus;
    this.#qualities = new Qualities(browser, app);
    sniffer.onLeft = (tabId) => {
      this.#qualities.forget(tabId);
      if (this.#wish?.sender.tab.id === tabId) this.#wish = null;
    };
  }

  answer(message, sender) {
    const { type, tabId, url, start } = message ?? {};
    if (this.#isFromPage(sender)) return this.#answerPage(message ?? {}, sender);
    if (type === "state") return this.#state();
    if (type === "app-status") return this.#app.status();
    if (type === "app-focus") return this.#app.focus().then(() => ({}), (error) => ({ error: error.reason ?? "failed" }));
    if (type === "app-limiter") return this.#app.setLimiter(message.on === true).catch(() => null);
    if (type === "list") return this.#list(tabId);
    if (type === "tab-drm") return this.#sniffer.hasDrm(tabId);
    if (type === "qualities") return this.#find(tabId, url, start === true);
    if (type === "download") return this.#download(tabId, url, message);
    if (type === "download-many") return this.#downloadMany(tabId, message.urls, message);
    if (type === "choose") return this.#choose(tabId, url);
    if (type === "open-playlist") return this.#openPlaylist(tabId, url);
    return Promise.resolve(null);
  }

  #isFromPage(sender) {
    return Boolean(sender?.tab) && !sender.url?.startsWith(this.#browser.runtime.getURL(""));
  }

  /** A page gets neither headers nor cookies, and only its own tab. */
  async #answerPage(message, sender) {
    const { type, url } = message;
    const tabId = sender.tab.id;
    if (type === "modifier-click") {
      const mode = message.mode === "bypass" || message.mode === "force" ? message.mode : "";
      const targetUrl = typeof url === "string" && url.length <= LONGEST_ADDRESS && isWeb(url) ? url : "";
      if (!mode) return null;
      this.#modifiers?.record(tabId, mode, targetUrl, this.#browser.now());
      if (mode === "force" && targetUrl && this.#menus) {
        return this.#menus.downloadUrl(targetUrl, this.#siteOf(sender), tabId);
      }
      return {};
    }
    if (type === "overlay-state") {
      // A change in the app reaches the page a moment later, through the storage.
      void this.#sync.soon();
      const settings = await readSettings(this.#browser);
      const corner = settings.buttonCorner ?? "top-right";
      const hideInFullscreen = settings.hideInFullscreen === true;
      return {
        show: showsButtonIn(settings, this.#siteOf(sender), sender.url),
        ...(corner !== "top-right" && { corner }),
        ...(hideInFullscreen && { hideInFullscreen }),
      };
    }
    if (type === "overlay-seen") {
      await this.#sniffer.reported(sender, sourcesIn(message.sources), typeof message.post === "string" ? message.post : "", message.hasDrm === true);
      void this.#wishFor({ focus: message.sources, post: message.post }, sender, SEEN_FOR);
      return {};
    }
    if (type === "overlay-files") {
      await this.#sniffer.linked(sender, filesIn(message.files));
      return {};
    }
    if (type === "overlay-hover") {
      void this.#wishFor(message, sender, 0);
      return {};
    }
    if (type === "overlay-open") return this.#open(message, sender);
    if (type === "overlay-qualities") return this.#find(tabId, url, true);
    if (type === "overlay-playlist") {
      const { error } = await this.#openPlaylist(tabId, url);
      return error ? { error: reasonWords(error) } : {};
    }
    if (type === "overlay-download" || type === "overlay-choose") {
      const { error } = await (type === "overlay-choose" ? this.#choose(tabId, url) : this.#download(tabId, url, message));
      return error ? { error: reasonWords(error) } : {};
    }
    if (type === "overlay-hide") {
      await saveSettings(this.#browser, hideAt(await readSettings(this.#browser), this.#siteOf(sender)));
      return {};
    }
    return null;
  }

  /** The list for the menu, and at once what the first one offers when nobody has to be asked for that. */
  async #open(message, sender) {
    const tabId = sender.tab.id;
    const [tab, entries] = await Promise.all([this.#tab(tabId), this.#videos(message, sender)]);
    const first = entries.find(({ extra }) => !extra) ?? (await this.#entry(tabId, tab));
    const found = first && (await this.#known(first, tabId, tab));
    return {
      entries: entries.map((entry) => ({
        url: entry.url,
        direct: !LISTED.includes(entry.kind),
        extra: entry.extra,
        name: nameWords(entry, tab.title),
        words: kindWords(entry),
      })),
      found: found ?? null,
    };
  }

  /** The button is about videos. The other files are in the popup. */
  async #videos(message, sender) {
    const entries = await this.#sniffer.entries(sender.tab.id);
    return focusOn(entries.filter(({ kind }) => kind !== "file"), message, sender);
  }

  /** Asks the app before somebody clicks, for what a click would show first. Never fails. */
  async #wishFor(message, sender, after) {
    const { tab } = sender;
    // In a private window only a click asks.
    if (tab.incognito || !tab.active) return;
    const wish = { message, sender };
    this.#wish = wish;
    if (after > 0) await this.#browser.wait(after);
    if (this.#wish !== wish || this.#isWishing) return;
    this.#isWishing = true;
    try {
      while (this.#wish) {
        const next = this.#wish;
        this.#wish = null;
        await this.#askFor(next).catch(() => {});
      }
    } finally {
      this.#isWishing = false;
    }
  }

  async #askFor({ message, sender }) {
    const tabId = sender.tab.id;
    const tab = await this.#tab(tabId);
    if (!tab.active || tab.incognito || !(await this.#showsButton(sender))) return;
    const entry = (await this.#videos(message, sender)).find(({ extra }) => !extra);
    if (!entry || !LISTED.includes(entry.kind) || !(await this.#app.isOpen())) return;
    await this.#qualities.find(this.#key(entry, tab), () => this.#question(entry, tabId, tab), { background: true, tabId });
  }

  /** A private window can see something else at the same address. */
  #key({ url }, { incognito }) {
    return incognito ? `private ${url}` : url;
  }

  /** People know the site in the address bar, not the one that a frame comes from. */
  #siteOf({ tab, url }) {
    return isWeb(tab.url) ? tab.url : url;
  }

  async #showsButton(sender) {
    return showsButtonIn(await readSettings(this.#browser), this.#siteOf(sender), sender.url);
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
    return this.#rows(entries, title);
  }

  #rows(entries, title) {
    return entries.map((entry) => ({
      url: entry.url,
      kind: entry.kind,
      size: entry.size,
      extra: entry.extra,
      name: nameWords(entry, title),
      ...(entry.kind === "file" && { fileKind: entry.fileKind, badge: badgeWords(entry) }),
    }));
  }

  /** The found video with this address. Without an address it is the page itself, where the app looks with its own means and with yt-dlp. */
  async #entry(tabId, tab, url) {
    if (url !== undefined) {
      const isIt = (one) => one.url === url;
      return (await this.#sniffer.entries(tabId)).find(isIt) ?? (await this.#sniffer.offered(tabId)).find(isIt);
    }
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
    const known = await this.#known(entry, tabId, tab);
    if (known) return known;
    try {
      const answer = await this.#qualities.find(this.#key(entry, tab), () => this.#question(entry, tabId, tab), { start, tabId });
      return await this.#answer(entry, tabId, tab, answer);
    } catch (error) {
      return { ...this.#refused(error.reason), name: nameWords(entry, tab.title) };
    }
  }

  /** What a menu shows without a question to the app, or null. */
  async #known(entry, tabId, tab) {
    if (!LISTED.includes(entry.kind)) {
      const label = [DIRECT_WORDS[entry.kind] ?? kindWords({ ...entry, size: null }), endingOf(entry)].filter(Boolean).join(" ");
      const quality = { format: "", label, words: entry.size ? sizeWords(entry.size) : "" };
      return { name: nameWords(entry, tab.title), qualities: [quality], needsTool: "" };
    }
    const answer = await this.#qualities.cached(this.#key(entry, tab));
    return answer && this.#answer(entry, tabId, tab, answer);
  }

  async #answer(entry, tabId, tab, { title, error, words, files, picker = null, ...found }) {
    const name = nameWords(entry, tab.title);
    const playlist = playlistUrl(tab.url ?? "");
    if (error) return { ...this.#refused(error), ...(words && { error: words }), ...found, picker, ...(playlist && { playlistUrl: playlist }), name };
    if (files.length > 0) await this.#sniffer.offer(tabId, files);
    let enrichedPicker = picker;
    if (picker) {
      const { qualityPref } = await readSettings(this.#browser);
      const preferred = matchQualityPref(picker, qualityPref);
      if (preferred) enrichedPicker = { ...picker, preferred };
    }
    return {
      name: entry.kind === "page" && title ? title : name,
      ...found,
      picker: enrichedPicker,
      ...(playlist && { playlistUrl: playlist }),
      ...(files.length > 0 && { files: this.#rows(files, "").map((row, i) => ({ ...row, words: kindWords(files[i]) })) }),
    };
  }

  #refused(reason) {
    return { error: reasonWords(reason), reason: reason ?? "failed", qualities: [], needsTool: "" };
  }

  async #question(entry, tabId, tab) {
    return { ...(await this.#handoff(entry, tabId, tab)), title: nameWords(entry, tab.title) };
  }

  /**
   * A pick is either `format`, one row of the older list, or `video`, `sound`, optional `subtitle` and `merge` from the dropdowns.
   * Without a pick, the app takes a file or a playlist as it is and shows a page to the user.
   */
  async #download(tabId, url, message) {
    const tab = await this.#tab(tabId);
    const entry = await this.#entry(tabId, tab, url);
    if (!entry) return { error: "gone" };
    const pick = pickOf(message);
    if (entry.kind === "page" && !pick) return this.#openPage(entry, tabId, tab);
    if (pick && !pick.format) {
      const cached = await this.#qualities.cached(this.#key(entry, tab)).catch(() => null);
      const pref = prefFromPicker(cached?.picker, pick);
      if (pref) await saveSettings(this.#browser, { qualityPref: pref }).catch(() => {});
    }
    const subfolder = typeof message?.subfolder === "string" ? message.subfolder.trim().slice(0, 120) : "";
    const paused = message?.paused === true;
    const extra = { ...(subfolder && { subfolder }), ...(paused && { paused: true }) };
    return this.#hand(async () => {
      const video = await this.#handoff(entry, tabId, tab);
      if (!pick) return this.#app.add({ ...video, ...extra });
      const fields = pick.format
        ? { format_id: pick.format }
        : { video_id: pick.video, sound_id: pick.sound, ...(pick.subtitle && { subtitle_id: pick.subtitle }), merge: pick.merge };
      const chosen = { ...video, ...fields, ...extra, start_now: true, show_dialog: false };
      try {
        return await this.#app.add(chosen);
      } catch (error) {
        if (error.reason !== "gone") throw error;
        // The app forgets its answers after some minutes, and when it closes.
        const key = this.#key(entry, tab);
        await this.#qualities.find(key, () => this.#question(entry, tabId, tab), { start: true, again: true, tabId });
        return this.#app.add(chosen).catch((again) => {
          // The app has other qualities now, so the next menu must not show the old ones.
          this.#qualities.drop(key);
          throw again;
        });
      }
    }, tab.url ?? "");
  }

  /** Opens a detected playlist URL in blood-dm's playlist chooser dialog. */
  async #openPlaylist(tabId, address) {
    const tab = await this.#tab(tabId);
    const target = playlistUrl(typeof address === "string" && isWeb(address) ? address : (tab.url ?? ""));
    if (!target) return { error: "bad_address" };
    return this.#hand(async () => {
      const headers = await headersFor(this.#browser, target, tabId, tab.url ?? target);
      if (!headers) throw new AppError("failed");
      return this.#app.openPage({ url: target, page_url: tab.url ?? target, file_name: null, headers, stream: false });
    }, tab.url ?? target);
  }

  /** One after the other, so the app keeps their order. After an error the rest waits for another click. */
  async #downloadMany(tabId, urls, options = {}) {
    const subfolder = typeof options?.subfolder === "string" ? options.subfolder.trim().slice(0, 120) : "";
    const paused = options?.paused === true;
    let sent = 0;
    for (const url of Array.isArray(urls) ? urls.slice(0, MOST_FILES) : []) {
      if (typeof url !== "string") return { sent, error: "gone" };
      const { error } = await this.#download(tabId, url, { ...(subfolder && { subfolder }), ...(paused && { paused: true }) });
      if (error) return { sent, error };
      sent += 1;
    }
    return { sent };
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
