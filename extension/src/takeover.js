import { headersFor } from "./headers.js";
import { pauses } from "./poll.js";
import { describeAnswer, isFileAnswer, isFirefox, isForApp, isWeb, withoutFragment } from "./rules.js";
import { letsAppHave, readSettings } from "./settings.js";

// Chromium goes on without this extension after 15 seconds.
const HOLD = 12_000;
/** The end of the hold belongs to the browser: it has to give its item up, or to go on with it. */
const FOR_BROWSER = 1500;
const SETTLE = 300;
const SETTLE_TRIES = 5;
const LEFT_FOR = 30_000;

function isFileForApp(item) {
  return item.state === "in_progress" && !item.byExtensionId && isForApp(item.mime ?? "", [item.url, item.finalUrl || item.url]);
}

/** Null when nobody knows it: browsers say 0 or -1 then. */
const sizeOf = ({ totalBytes }) => (totalBytes > 0 ? totalBytes : null);

/** Moves downloads of the browser to the app. The browser gives a download up only when the app has it. */
export class Takeover {
  #browser;
  #app;
  #sniffer;
  #refresh;
  #sync;
  #settings;
  /** By the id of the browser's download: the number of the handoff, or null before the app gave one. */
  #pending = new Map();
  /** The answers that Firefox holds, by request. */
  #held = new Map();
  /** Addresses that the browser keeps, although it will report them once more as a download. */
  #left = new Map();

  constructor(browser, app, sniffer, refresh, sync) {
    this.#browser = browser;
    this.#app = app;
    this.#sniffer = sniffer;
    this.#refresh = refresh;
    this.#sync = sync;
    // The decision must not wait, so the settings are always here.
    this.#settings = readSettings(browser);
    browser.storage.onChanged.addListener((_, area) => {
      if (area === "local") this.#settings = readSettings(browser);
    });
    this.ready = this.#recover();
  }

  /** Chromium asks for the name before it shows "Save As", and waits for `suggest`. True says that the answer comes later. */
  determining(item, suggest) {
    if (!isFileForApp(item) || this.#pending.has(item.id)) return undefined;
    this.#pending.set(item.id, null);
    void this.#take(item).finally(() => {
      try {
        suggest();
      } catch {
        // The browser waits no more.
      }
    });
    return true;
  }

  /** Firefox asks nobody for a name, so it holds the answer of the server. Anything that is no file goes on at once. */
  responded(details) {
    if (/^moz-extension:/.test(details.originUrl ?? "") || !isFileAnswer(details)) return undefined;
    return this.#takeAnswer(details);
  }

  /** The request ended by itself, for example because somebody closed the tab. */
  ended({ requestId }) {
    const job = this.#held.get(requestId);
    if (job) this.#drop(job);
  }

  /** What Firefox downloads without a page request, such as links with `download`. */
  async created(created) {
    if (this.#browser.downloads.onDeterminingFilename || !isFileForApp(created) || this.#pending.has(created.id)) return;
    if (this.#wasLeft(created.url)) return;
    this.#pending.set(created.id, null);
    try {
      let request = null;
      // Firefox can report a download before its request, and before it knows the size.
      for (let tries = 0; tries < SETTLE_TRIES && !request; tries++) {
        await this.#browser.wait(SETTLE);
        request = await this.#sniffer.request(created.url);
      }
      const [item = created] = await this.#browser.downloads.search({ id: created.id });
      if (request && isFileForApp(item)) {
        await this.#take({ ...item, finalUrl: item.finalUrl || (await this.#sniffer.chain(item.url)).last });
      }
    } finally {
      this.#pending.delete(created.id);
    }
  }

  /** Never fails. Afterwards the item is gone, or the browser goes on with it. */
  async #take(item) {
    const job = { handoff: null, isOver: false, page: "" };
    const end = this.#browser.now() + HOLD;
    const isAlive = async () => !job.isOver && (await this.#isRunning(item.id));
    const work = async () => {
      await this.ready;
      const offer = await this.#offer(item, job);
      if (!offer || job.isOver) return false;
      await this.#savePending();
      // Chromium holds a paused download. Firefox ends its connection and cannot always go on, so there it runs meanwhile.
      if (!isFirefox(this.#browser)) await this.#browser.downloads.pause(item.id);
      return (await isAlive()) && this.#isTaken(offer, job, isAlive, (id) => this.#keep(item.id, id));
    };
    try {
      const taken = await this.#browser.within(work(), HOLD - FOR_BROWSER).catch(() => false);
      if (taken && (await this.#browser.within(this.#giveUp(item.id), end - this.#browser.now()).catch(() => false))) {
        await this.#settled(item.id);
        void this.#refresh.handedOver(job.page).catch(() => {});
        return;
      }
      this.#drop(job);
      await this.#resume(item.id);
      await this.#settled(item.id);
    } catch {
      this.#pending.delete(item.id);
    } finally {
      void this.#sync.soon().catch(() => {});
    }
  }

  async #takeAnswer(details) {
    const { url, requestId, tabId, originUrl, documentUrl } = details;
    const job = { handoff: null, isOver: false, page: "" };
    this.#held.set(requestId, job);
    let taken = false;
    try {
      const work = async () => {
        const { name, type, size } = describeAnswer(details);
        const { first } = await this.#sniffer.chain(url);
        const item = { url: first, finalUrl: url, filename: name, mime: type, totalBytes: size, referrer: originUrl ?? documentUrl };
        const offer = await this.#offer(item, job);
        return Boolean(offer) && this.#isTaken(offer, job, async () => !job.isOver);
      };
      taken = (await this.#browser.within(work(), HOLD)) && !job.isOver;
    } catch {
      // The browser goes on.
    }
    this.#held.delete(requestId);
    void this.#sync.soon().catch(() => {});
    if (!taken) {
      this.#drop(job);
      for (const address of new Set([url, (await this.#sniffer.chain(url)).first])) this.#left.set(withoutFragment(address), this.#browser.now() + LEFT_FOR);
      return {};
    }
    void this.#refresh.handedOver(job.page).catch(() => {});
    if (details.type === "main_frame") void this.#closeEmpty(tabId);
    return { cancel: true };
  }

  /** A link that opens a new tab for a file leaves that tab empty. Firefox closes it only for its own downloads. */
  async #closeEmpty(tabId) {
    const tab = await this.#browser.tabs.get(tabId).catch(() => null);
    if (tab?.url === "about:blank" && tab.openerTabId !== undefined) await this.#browser.tabs.remove(tabId).catch(() => {});
  }

  /** What the app gets, or null when the browser keeps the file. Nothing here uses the network. */
  async #offer(item, job) {
    const { url, referrer } = item;
    const final = item.finalUrl && withoutFragment(item.finalUrl) !== withoutFragment(url) ? item.finalUrl : "";
    const [settings, request, last] = await Promise.all([this.#settings, this.#sniffer.request(url), final && this.#sniffer.request(final)]);
    if (!request) return null;
    const { tabId } = request;
    const headersOf = (known, address) => known?.headers ?? headersFor(this.#browser, address, tabId, referrer);
    const [tab, headers, finalHeaders] = await Promise.all([
      tabId >= 0 ? this.#browser.tabs.get(tabId).catch(() => null) : null,
      headersOf(request, url),
      final ? headersOf(last, final) : [],
    ]);
    const page = [tab?.url, referrer].find((address) => address && isWeb(address)) ?? "";
    if (!headers || !finalHeaders || !letsAppHave(settings, sizeOf(item), [page, url, final])) return null;
    job.page = page;
    return {
      url,
      page_url: page,
      file_name: item.filename?.split(/[\\/]/).pop() || null,
      headers,
      final_url: final,
      final_headers: finalHeaders,
      mime: item.mime ?? "",
      size_bytes: sizeOf(item),
    };
  }

  /** Gives the offer to the app and waits for its word. A number that comes too late is taken back. */
  async #isTaken(offer, job, isAlive, onNumber = async () => {}) {
    const id = await this.#app.handOff(offer);
    job.handoff = id;
    if (job.isOver) {
      this.#drop(job);
      return false;
    }
    await onNumber(id);
    for (const pause = pauses(this.#browser); ; ) {
      await pause();
      if (!(await isAlive())) return false;
      const state = await this.#app.handoffState(id);
      if (state !== "waiting") return state === "taken";
    }
  }

  /** The browser keeps the file, so the app must not have it too. */
  #drop(job) {
    job.isOver = true;
    if (job.handoff !== null) void this.#app.dropHandoff(job.handoff).catch(() => {});
    job.handoff = null;
  }

  async #isRunning(downloadId) {
    const [now] = await this.#browser.downloads.search({ id: downloadId });
    return now?.state === "in_progress";
  }

  /** Takes the item out of the browser. False when it is complete, or when it goes on all the same. */
  async #giveUp(downloadId) {
    const { downloads } = this.#browser;
    await this.#browser.within(downloads.cancel(downloadId), FOR_BROWSER / 2).catch(() => {});
    const [now] = await downloads.search({ id: downloadId });
    if (now?.state === "complete" || now?.state === "in_progress") return false;
    await downloads.erase({ id: downloadId }).catch(() => {});
    return true;
  }

  async #resume(downloadId) {
    const { downloads } = this.#browser;
    const [now] = await downloads.search({ id: downloadId });
    if (now?.state === "in_progress" && now.paused) await downloads.resume(downloadId).catch(() => {});
  }

  #wasLeft(address) {
    const now = this.#browser.now();
    for (const [url, until] of this.#left) if (until <= now) this.#left.delete(url);
    return this.#left.delete(withoutFragment(address));
  }

  /** The browser can stop this worker in the middle of a handover. The paused download must not wait forever. */
  async #recover() {
    const { pending = {} } = await this.#browser.storage.session.get("pending");
    for (const [downloadId, handoff] of Object.entries(pending)) {
      await this.#resume(Number(downloadId)).catch(() => {});
      // New downloads do not wait for the app.
      if (handoff !== null) void this.#app.dropHandoff(handoff).catch(() => {});
    }
    if (Object.keys(pending).length > 0) await this.#savePending();
  }

  async #keep(downloadId, handoff) {
    this.#pending.set(downloadId, handoff);
    await this.#savePending();
  }

  async #settled(downloadId) {
    this.#pending.delete(downloadId);
    await this.#savePending();
  }

  #savePending() {
    return this.#browser.storage.session.set({ pending: Object.fromEntries(this.#pending) });
  }
}
