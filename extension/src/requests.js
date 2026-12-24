import { headersFor } from "./headers.js";
import { OFTEN } from "./refresh.js";
import { nameForApp, nameWords } from "./words.js";

/** Answers the messages of the popup. */
export class Requests {
  #browser;
  #app;
  #sniffer;
  #refresh;

  constructor(browser, app, sniffer, refresh) {
    this.#browser = browser;
    this.#app = app;
    this.#sniffer = sniffer;
    this.#refresh = refresh;
  }

  answer({ type, tabId, url }) {
    if (type === "state") return this.#state();
    if (type === "list") return this.#list(tabId);
    if (type === "download") return this.#download(tabId, url);
    return Promise.resolve(null);
  }

  async #state() {
    const state = await this.#app.state();
    if (state === "ready") await this.#refresh.schedule(OFTEN);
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

  #tab(tabId) {
    return this.#browser.tabs.get(tabId).catch(() => ({}));
  }
}
