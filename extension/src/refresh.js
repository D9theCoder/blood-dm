import { isWeb, withoutFragment } from "./rules.js";
import { linksToFile } from "./links.js";

export const ALARM = "refresh";
const REMEMBER_FOR = 7 * 24 * 60 * 60 * 1000;
/** Minutes between two questions to the app. */
export const OFTEN = 0.5;
// To ask a closed app starts a program each time.
const SELDOM = 5;
const TRY_EVERY = 2 * 60 * 1000;
const MOST_TRIES = 5;
const MOST_CANDIDATES = 5;
const LARGEST_PAGE = 5 * 1024 * 1024;
const ANSWER_WITHIN = 20_000;

/** A signal that also ends by itself, for browsers without `AbortSignal.any`. */
function stopper() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ANSWER_WITHIN);
  return {
    signal: controller.signal,
    stop() {
      clearTimeout(timer);
      controller.abort();
    },
  };
}

/** Finds the new address of a download whose link has expired, while its page is still open. */
export class Refresh {
  #browser;
  #app;
  #sniffer;
  #running = false;

  constructor(browser, app, sniffer) {
    this.#browser = browser;
    this.#app = app;
    this.#sniffer = sniffer;
  }

  async handedOver(page) {
    if (isWeb(page)) await this.#browser.storage.local.set({ lastHandover: this.#browser.now() });
    await this.schedule(OFTEN);
  }

  /** Sets the alarm while it can be useful. Without a `period` an alarm that runs already keeps its own. */
  async schedule(period) {
    const { lastHandover = -Infinity } = await this.#browser.storage.local.get("lastHandover");
    const alarm = await this.#browser.alarms.get(ALARM);
    const needed = this.#browser.now() - lastHandover < REMEMBER_FOR;
    const wanted = period ?? alarm?.periodInMinutes ?? OFTEN;
    // An alarm that is set again starts to count again, so an unchanged one stays as it is.
    if (needed && alarm?.periodInMinutes !== wanted) {
      await this.#browser.alarms.create(ALARM, { periodInMinutes: wanted });
    }
    if (!needed && alarm) await this.#browser.alarms.clear(ALARM);
    return needed;
  }

  async run() {
    if (this.#running) return;
    this.#running = true;
    try {
      if (!(await this.schedule())) return;
      const list = await this.#app.refreshes().catch(() => null);
      await this.schedule(list ? OFTEN : SELDOM);
      for (const expired of list ?? []) await this.#renew(expired).catch(() => {});
    } finally {
      this.#running = false;
    }
  }

  async #renew(expired) {
    const tab = await this.#tabWith(expired.page_url);
    if (!tab || !(await this.#mayTry(expired.id))) return;
    const checked = new Set();
    for (const find of [() => this.#sniffer.newerThan(tab.id, expired.url), () => this.#inPage(expired)]) {
      for (const { url, headers: seen } of await find()) {
        if (checked.size >= MOST_CANDIDATES) return;
        if (checked.has(url)) continue;
        checked.add(url);
        if (!(await this.#works(url))) {
          this.#sniffer.forgetOwn(url);
          continue;
        }
        const headers = (await this.#sniffer.ownHeaders(url)) ?? seen;
        if (!headers) continue;
        const { id, page_url, stream } = expired;
        await this.#app.refresh(id, { url, page_url, file_name: null, headers, stream });
        return;
      }
    }
  }

  /** Not one of a private window: the requests of this worker carry the cookies of the other windows. */
  async #tabWith(page) {
    if (!isWeb(page)) return null;
    const wanted = withoutFragment(page);
    const tabs = await this.#browser.tabs.query({});
    return tabs.find((tab) => !tab.incognito && tab.url && withoutFragment(tab.url) === wanted) ?? null;
  }

  async #mayTry(id) {
    const { tries = {} } = await this.#browser.storage.session.get("tries");
    const { count, last } = tries[id] ?? { count: 0, last: -Infinity };
    const now = this.#browser.now();
    if (count >= MOST_TRIES || now - last < TRY_EVERY) return false;
    tries[id] = { count: count + 1, last: now };
    await this.#browser.storage.session.set({ tries });
    return true;
  }

  async #works(url) {
    this.#sniffer.expectOwn(url);
    const { signal, stop } = stopper();
    try {
      const response = await this.#browser.fetch(url, {
        credentials: "include",
        cache: "no-store",
        headers: { Range: "bytes=0-0" },
        signal,
      });
      return response.status === 200 || response.status === 206;
    } catch {
      return false;
    } finally {
      stop();
    }
  }

  async #inPage({ page_url, url }) {
    const { signal, stop } = stopper();
    try {
      const response = await this.#browser.fetch(page_url, {
        credentials: "include",
        signal,
      });
      if (!response.ok || !response.body) return [];
      const decoder = new TextDecoder();
      let text = "";
      const reader = response.body.getReader();
      for (let left = LARGEST_PAGE; left > 0; ) {
        const { done, value } = await reader.read();
        if (done) break;
        const part = value.subarray(0, left);
        text += decoder.decode(part, { stream: true });
        left -= part.length;
      }
      return linksToFile(text, response.url || page_url, url).map((link) => ({ url: link }));
    } catch {
      return [];
    } finally {
      stop();
    }
  }
}
