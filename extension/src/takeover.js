import { headersFor } from "./headers.js";
import { isFirefox, isWeb, parse } from "./rules.js";
import { letsAppHave, readSettings } from "./settings.js";

const ASK_EVERY = 300;
const ASK_FOR = 10_000;
const SETTLE = 300;
const SETTLE_TRIES = 5;
const EXTENSION_TYPE = "application/x-chrome-extension";

function isFileForApp(item) {
  if (item.state !== "in_progress" || item.byExtensionId || item.mime === EXTENSION_TYPE) return false;
  return [item.url, item.finalUrl || item.url].every((address) => {
    if (!isWeb(address)) return false;
    const { hostname, pathname } = parse(address);
    return hostname !== "127.0.0.1" && !pathname.toLowerCase().endsWith(".crx");
  });
}

/** Moves downloads of the browser to the app. The browser gives a download up only when the app has it. */
export class Takeover {
  #browser;
  #app;
  #sniffer;
  #refresh;
  #sync;
  #pending = new Map();

  constructor(browser, app, sniffer, refresh, sync) {
    this.#browser = browser;
    this.#app = app;
    this.#sniffer = sniffer;
    this.#refresh = refresh;
    this.#sync = sync;
    this.ready = this.#recover();
  }

  async created(created) {
    if (!isFileForApp(created)) return;
    await this.ready;
    const { item, request } = await this.#details(created);
    if (!request) return;
    const page = await this.#pageOf(request, item);
    await this.#sync.soon();
    const settings = await readSettings(this.#browser);
    if (!letsAppHave(settings, item.totalBytes ?? null, [page, item.url, item.finalUrl])) return;
    if (!(await this.#app.isInstalled())) return;
    const headers = request.headers ?? (await headersFor(this.#browser, request.url, request.tabId, item.referrer));
    if (!headers) return;

    this.#pending.set(item.id, null);
    await this.#savePending();
    // Chromium holds a paused download. Firefox ends its connection and cannot always go on, so there it runs meanwhile.
    if (!isFirefox(this.#browser)) {
      try {
        await this.#browser.downloads.pause(item.id);
      } catch {
        await this.#settled(item.id);
        return;
      }
    }
    const [now] = await this.#browser.downloads.search({ id: item.id });
    if (now?.state === "in_progress") await this.#handOver(now, request.url, headers, page);
    await this.#settled(item.id);
  }

  /** Firefox can report a download before its request, and before it knows the size. */
  async #details(created) {
    if (!isFirefox(this.#browser)) return { item: created, request: await this.#sniffer.request(created.url) };
    let request = null;
    for (let tries = 0; tries < SETTLE_TRIES && !request; tries++) {
      await this.#browser.wait(SETTLE);
      request = await this.#sniffer.request(created.url);
    }
    const [now] = await this.#browser.downloads.search({ id: created.id });
    return { item: now ?? created, request };
  }

  async #handOver(item, url, headers, page) {
    let id = null;
    try {
      id = await this.#app.add({
        url,
        page_url: page,
        file_name: item.filename?.split(/[\\/]/).pop() || null,
        headers,
        stream: false,
      });
      this.#pending.set(item.id, id);
      await this.#savePending();
      if (!(await this.#isTaken(id))) throw new Error("refused");
    } catch {
      await this.#giveBack(item.id, id);
      return;
    }
    await this.#settled(item.id);
    await this.#browser.downloads.cancel(item.id).catch(() => {});
    const [now] = await this.#browser.downloads.search({ id: item.id });
    if (now?.state === "complete") {
      await this.#app.remove(id).catch(() => {});
      return;
    }
    await this.#browser.downloads.erase({ id: item.id });
    await this.#refresh.handedOver(page);
  }

  async #isTaken(id) {
    const end = this.#browser.now() + ASK_FOR;
    for (;;) {
      const state = await this.#app.downloadState(id);
      if (["running", "complete", "paused"].includes(state)) return true;
      if (state !== "waiting") return false;
      if (this.#browser.now() >= end) return true;
      await this.#browser.wait(ASK_EVERY);
    }
  }

  async #giveBack(downloadId, id) {
    if (id !== null) await this.#app.remove(id).catch(() => {});
    await this.#browser.downloads.resume(downloadId).catch(() => {});
  }

  async #pageOf(request, item) {
    const tab = request.tabId >= 0 ? await this.#browser.tabs.get(request.tabId).catch(() => null) : null;
    return [tab?.url, item.referrer].find((address) => address && isWeb(address)) ?? "";
  }

  /** The browser can stop this worker in the middle of a handover. The paused download must not wait forever. */
  async #recover() {
    const { pending = {} } = await this.#browser.storage.session.get("pending");
    for (const [downloadId, id] of Object.entries(pending)) await this.#giveBack(Number(downloadId), id);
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
