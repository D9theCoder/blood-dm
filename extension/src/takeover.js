import { madeAddress } from "./finished.js";
import { headersFor } from "./headers.js";
import { openMade } from "./made.js";
import { pauses } from "./poll.js";
import { describeAnswer, isFileAnswer, isFirefox, isForApp, isMade, isPageType, isWeb, madeOrigin, plainName, realName, withoutFragment } from "./rules.js";
import { letsAppHave, readSettings } from "./settings.js";

// Chromium goes on without this extension after 15 seconds.
const HOLD = 12_000;
/** The end of the hold belongs to the browser: it has to give its item up, or to go on with it. */
const FOR_BROWSER = 1500;
const SETTLE = 300;
const SETTLE_TRIES = 5;
const LEFT_FOR = 30_000;
/** The app takes no larger file from a page. */
const LARGEST_MADE = 1024 * 1024 * 1024;
/** After this time it is clear whether all bytes of a file from a page come soon enough. */
const MEASURE_AFTER = 2000;
/** The app said so before it had anything of the offer. After any other error it can have the file. */
const NOT_OFFERED = new Set(["not_installed", "not_running", "not_started", "busy", "bad_address", "unknown"]);

function isFileForApp(item, states = ["in_progress"]) {
  return states.includes(item.state) && !item.byExtensionId && isForApp(item.mime ?? "", [item.url, item.finalUrl || item.url]);
}

/** Null when nobody knows it: browsers say 0 or -1 then. For a complete file Firefox still says how much came through the net. */
const sizeOf = ({ state, totalBytes, fileSize }) => [state === "complete" && fileSize, totalBytes].find((size) => size > 0) ?? null;

/** Firefox reports a small file when it is already complete. */
const FIREFOX_STATES = ["in_progress", "complete"];

/** `rest`: what `Finished` needs when the browser has to load the file itself. Null when the app may not have it at all. */
const newJob = () => ({ offered: null, handoff: null, dropped: null, isOver: false, page: "", file: null, rest: null });

/** Moves downloads of the browser to the app. The browser gives a download up only when the app has it. */
export class Takeover {
  #browser;
  #app;
  #sniffer;
  #refresh;
  #sync;
  #finished;
  #modifiers;
  #settings;
  /** By the id of the browser's download: the number of the handoff, or null before the app gave one. */
  #pending = new Map();
  /** The answers that Firefox holds, by request. */
  #held = new Map();
  /** Addresses that the browser keeps, although it will report them once more as a download: until when, and the job. */
  #left = new Map();

  constructor(browser, app, sniffer, refresh, sync, finished, modifiers = null) {
    this.#browser = browser;
    this.#app = app;
    this.#sniffer = sniffer;
    this.#refresh = refresh;
    this.#sync = sync;
    this.#finished = finished;
    this.#modifiers = modifiers;
    // The decision must not wait, so the settings are always here.
    this.#settings = readSettings(browser);
    browser.storage.onChanged.addListener((_, area) => {
      if (area === "local") this.#settings = readSettings(browser);
    });
    this.ready = this.#recover();
    app.waitsFor(() => this.#pending.size > 0 || this.#held.size > 0);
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

  /** What Firefox downloads without holding an answer, such as links with `download` and files that a page made. */
  async created(created) {
    if (this.#browser.downloads.onDeterminingFilename || !isFileForApp(created, FIREFOX_STATES) || this.#pending.has(created.id)) return;
    const left = this.#leftJob(created.url);
    if (left) {
      this.#letFinish(created.id, left);
      return;
    }
    this.#pending.set(created.id, null);
    try {
      // Firefox can report a download before its request, and before it knows the size.
      for (let tries = 0, request = isMade(created.url); tries < SETTLE_TRIES && !request; tries++) {
        await this.#browser.wait(SETTLE);
        request = await this.#sniffer.anyRequest(created.url);
      }
      const [item = created] = await this.#browser.downloads.search({ id: created.id });
      if (isFileForApp(item, FIREFOX_STATES)) {
        await this.#take({ ...item, finalUrl: item.finalUrl || (await this.#sniffer.chain(item.url)).last });
      }
    } finally {
      this.#pending.delete(created.id);
    }
  }

  /** Never fails. Afterwards the item is gone, or the browser goes on with it. */
  async #take(item) {
    const job = newJob();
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
      // One that the app took, but that the browser cannot give up, could come twice.
      if (!taken) this.#letFinish(item.id, job);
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
    const job = newJob();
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
      for (const address of new Set([url, (await this.#sniffer.chain(url)).first])) this.#left.set(withoutFragment(address), { until: this.#browser.now() + LEFT_FOR, job });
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
    const address = item.finalUrl || item.url;
    if (isMade(item.url)) return this.#offerMade(item, job);
    const [first, last] = await Promise.all([this.#sniffer.anyRequest(item.url), this.#sniffer.anyRequest(address)]);
    const known = last ?? first;
    if (await this.#isShownPage(item, address, known)) return null;
    // Behind a form, the address that it leads to can give the file by itself.
    const url = known?.isPosted ? address : item.url;
    const final = withoutFragment(address) === withoutFragment(url) ? "" : address;
    const { referrer } = item;
    const tabId = known?.tabId ?? -1;
    const mod = this.#modifiers?.modeFor(tabId, [item.url, address], this.#browser.now()) ?? null;
    if (mod === "bypass") return null;
    const [settings, tab] = await Promise.all([this.#settings, tabId >= 0 ? this.#browser.tabs.get(tabId).catch(() => null) : null]);
    const page = [tab?.url, referrer].find((one) => one && isWeb(one)) ?? "";
    if (mod !== "force" && !letsAppHave(settings, sizeOf(item), [page, item.url, address], item.filename ?? "")) return null;
    // Without a type nobody knows whether the page of a tab is only saved, and then nobody looks at the answer again.
    const isMaybePage = !item.mime && !known?.answer?.type && !known?.answer?.isAttachment && (await this.#isShown(item, address));
    if (!isMaybePage) job.rest = { url, address, page, isNamed: Boolean(known?.answer?.name) };
    // Only the browser has the answer to a form. A worker of a site can answer without any request, and then only the size
    // shows that the server gives the app the same file.
    if (known ? known.method !== "GET" : sizeOf(item) === null) return null;
    const headersOf = (request, of) => request?.headers ?? headersFor(this.#browser, of, tabId, referrer, item);
    const [headers, finalHeaders] = await Promise.all([
      headersOf(final ? first : last ?? first, url),
      final ? headersOf(last, final) : [],
    ]);
    if (!headers || !finalHeaders) return null;
    job.page = page;
    const { mime = "" } = item;
    const name = plainName(item.filename ?? "");
    const isSizeKnown = item.state === "complete" || !known?.answer?.isPacked;
    return {
      url,
      page_url: page,
      file_name: (name && !known?.answer?.name ? realName(name, address, mime) : name) || null,
      headers,
      final_url: final,
      final_headers: finalHeaders,
      mime,
      size_bytes: isSizeKnown ? sizeOf(item) : null,
    };
  }

  /** The same for a file that a page made itself. The app gets its bytes afterwards. */
  async #offerMade(item, job) {
    const file = await openMade(this.#browser, item.url, item.incognito);
    const site = madeOrigin(item.url);
    const page = [file?.page, item.referrer, site].find((one) => one && isWeb(one)) ?? "";
    const mod = this.#modifiers?.modeFor(-1, [page, site], this.#browser.now()) ?? null;
    if (mod === "bypass") return null;
    if (mod !== "force" && !letsAppHave(await this.#settings, file?.size ?? sizeOf(item), [page, site], item.filename ?? "")) return null;
    job.rest = { url: madeAddress(item.url), address: "", page, isNamed: true };
    if (!file || file.size > LARGEST_MADE || (sizeOf(item) !== null && sizeOf(item) !== file.size)) return null;
    job.page = page;
    job.file = file;
    return {
      url: madeAddress(item.url),
      page_url: page,
      file_name: plainName(item.filename ?? "") || null,
      headers: [],
      final_url: "",
      final_headers: [],
      mime: item.mime ?? "",
      size_bytes: file.size,
      content_bytes: file.size,
    };
  }

  /** Whether somebody saves the page that a tab shows. That is no download of a file, and the server can give another page. */
  async #isShownPage(item, address, request) {
    return isPageType(item.mime ?? "") && !request?.answer?.isAttachment && this.#isShown(item, address);
  }

  async #isShown(item, address) {
    const shown = new Set((await this.#browser.tabs.query({})).map(({ url = "" }) => withoutFragment(url)));
    return [item.url, address].some((one) => shown.has(withoutFragment(one)));
  }

  /** Gives the offer to the app and waits for its word. A number that comes too late is taken back. */
  async #isTaken(offer, job, isAlive, onNumber = async () => {}) {
    job.offered = this.#app.handOff(offer);
    const id = await job.offered;
    job.handoff = id;
    if (job.isOver) {
      this.#drop(job);
      return false;
    }
    await onNumber(id);
    if (job.file) await this.#give(job, id);
    for (const pause = pauses(this.#browser); ; ) {
      await pause();
      if (!(await isAlive())) return false;
      const state = await this.#app.handoffState(id);
      if (state !== "waiting") {
        if (state === "refused") job.refused = true;
        return state === "taken";
      }
    }
  }

  /** Gives the app the bytes of a file that a page made. Fails when they do not come soon enough. */
  async #give(job, id) {
    const { file } = job;
    const start = this.#browser.now();
    try {
      let coming = file.size > 0 ? file.read(0) : null;
      for (let at = 0; coming; ) {
        const bytes = await coming;
        const next = at + bytes.length;
        if (bytes.length === 0) throw new Error("the file is shorter");
        // The page reads on while the app writes.
        coming = next < file.size ? file.read(next) : null;
        coming?.catch(() => {});
        await this.#app.content(id, at, bytes);
        at = next;
        const time = this.#browser.now() - start;
        if (job.isOver || (time > MEASURE_AFTER && (time * file.size) / at > HOLD - 2 * FOR_BROWSER)) throw new Error("too slow");
      }
    } finally {
      await file.close?.().catch(() => {});
    }
  }

  /** The browser keeps the file, so the app must not have it too. */
  #drop(job) {
    job.isOver = true;
    if (job.handoff !== null) {
      job.dropped = this.#app.dropHandoff(job.handoff).then(
        () => true,
        (error) => error?.reason === "unknown",
      );
    }
    job.handoff = null;
  }

  /** The browser loads this one. The app can still get the complete file. */
  #letFinish(id, job) {
    if (job.rest) this.#finished.follow(id, job.rest, this.#isFree(job));
  }

  /** Whether the app surely has nothing of this download. */
  async #isFree(job) {
    if (!job.offered) return true;
    const error = await job.offered.then(() => null, (reason) => reason);
    if (error) return NOT_OFFERED.has(error.reason);
    // A number that came too late is given back right after it came.
    await this.#browser.wait(0);
    return Boolean(job.refused) || (await job.dropped) === true;
  }

  /** Whether the browser still has the item. Firefox does not wait, so there it can be complete meanwhile. */
  async #isRunning(downloadId) {
    const [now] = await this.#browser.downloads.search({ id: downloadId });
    return (isFirefox(this.#browser) ? FIREFOX_STATES : ["in_progress"]).includes(now?.state);
  }

  /** Takes the item out of the browser. False when it stays there: the app must not have the file twice. */
  async #giveUp(downloadId) {
    const { downloads } = this.#browser;
    await this.#browser.within(downloads.cancel(downloadId), FOR_BROWSER / 2).catch(() => {});
    const [now] = await downloads.search({ id: downloadId });
    if (now?.state === "in_progress") return false;
    if (now?.state === "complete") {
      if (!isFirefox(this.#browser)) return false;
      // The app has the file or has seen that the server gives it, so this second one can go.
      if (!(await downloads.removeFile(downloadId).then(() => true, () => false))) return false;
    }
    await downloads.erase({ id: downloadId }).catch(() => {});
    return true;
  }

  async #resume(downloadId) {
    const { downloads } = this.#browser;
    const [now] = await downloads.search({ id: downloadId });
    if (now?.state === "in_progress" && now.paused) await downloads.resume(downloadId).catch(() => {});
  }

  #leftJob(address) {
    const now = this.#browser.now();
    for (const [url, { until }] of this.#left) if (until <= now) this.#left.delete(url);
    const left = this.#left.get(withoutFragment(address));
    this.#left.delete(withoutFragment(address));
    return left?.job;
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
