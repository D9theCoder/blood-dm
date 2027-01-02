import { headersFor } from "./headers.js";
import { isWeb, nameInAddress, plainName, withoutFragment } from "./rules.js";
import { readSettings, saveSettings } from "./settings.js";

export const MENU_IDS = {
  link: "blood-dm-link",
  media: "blood-dm-media",
  selection: "blood-dm-selection",
  page: "blood-dm-page",
};

export const MAX_SELECTION_LINKS = 100;
export const OPEN_MANY_KEY = "openManyTab";

const PLAIN_URL = /https?:\/\/[^\s<>"'`)\]]+/gi;
const TRAILING_PUNCT = /[.,;:!?)]+$/;

/**
 * Extracts unique, normalized HTTP(S) URLs from both DOM `<a href>` links inside
 * a selection and plain-text URLs in `text`, capped at `MAX_SELECTION_LINKS`.
 */
export function extractLinksFromSelection(text, hrefs, baseUrl = "") {
  const seen = new Set();
  const out = [];
  const push = (raw) => {
    if (out.length >= MAX_SELECTION_LINKS || typeof raw !== "string") return;
    let resolved = raw.trim();
    if (!resolved || resolved.startsWith("#")) return;
    if (baseUrl && !/^https?:\/\//i.test(resolved)) {
      try {
        resolved = new URL(resolved, baseUrl).href;
      } catch {
        return;
      }
    }
    if (!isWeb(resolved)) return;
    const clean = withoutFragment(resolved);
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    out.push(clean);
  };

  for (const href of Array.isArray(hrefs) ? hrefs : []) push(href);
  if (typeof text === "string" && text.length > 0) {
    for (const match of text.matchAll(PLAIN_URL)) {
      push(match[0].replace(TRAILING_PUNCT, ""));
    }
  }
  return out;
}

/** Runs in the page frame to inspect the current selection's text and anchor hrefs. */
function readPageSelection() {
  const sel = globalThis.getSelection?.();
  if (!sel || sel.rangeCount === 0) return { text: "", hrefs: [], base: document.baseURI };
  const hrefs = [];
  const seen = new Set();
  for (let i = 0; i < sel.rangeCount && hrefs.length < 200; i++) {
    const range = sel.getRangeAt(i);
    const root = range.commonAncestorContainer?.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer?.parentElement;
    if (!root) continue;
    const closest = root.closest?.("a[href]");
    if (closest) {
      const href = closest.getAttribute("href");
      if (href && !seen.has(href)) {
        seen.add(href);
        hrefs.push(href);
      }
    }
    for (const anchor of root.querySelectorAll?.("a[href]") ?? []) {
      if (hrefs.length >= 200) break;
      try {
        if (!range.intersectsNode(anchor)) continue;
      } catch {
        continue;
      }
      const href = anchor.getAttribute("href");
      if (href && !seen.has(href)) {
        seen.add(href);
        hrefs.push(href);
      }
    }
  }
  return { text: sel.toString(), hrefs, base: document.baseURI };
}

/** Manages browser right-click context menus and keyboard commands. */
export class Menus {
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

  /** Registers blood-dm right-click items across Chromium and Firefox. */
  async register() {
    const api = this.#browser.contextMenus;
    if (!api) return;
    try {
      await api.removeAll();
    } catch {
      // Ignore if menus are not initialized yet.
    }
    const items = [
      { id: MENU_IDS.link, title: "Download link with blood-dm", contexts: ["link"] },
      { id: MENU_IDS.media, title: "Download media with blood-dm", contexts: ["image", "video", "audio"] },
      { id: MENU_IDS.selection, title: "Download selected links with blood-dm", contexts: ["selection"] },
      { id: MENU_IDS.page, title: "Download all files on this page with blood-dm", contexts: ["page"] },
    ];
    for (const item of items) {
      try {
        api.create(item);
      } catch {
        // Ignore duplicate creation races during worker wakeups.
      }
    }
  }

  /** Handles right-click context menu clicks. */
  async onClick(info, tab) {
    const tabId = tab?.id ?? -1;
    const pageUrl = isWeb(info?.pageUrl ?? "") ? info.pageUrl : isWeb(tab?.url ?? "") ? tab.url : "";
    if (info?.menuItemId === MENU_IDS.link) {
      return this.downloadUrl(info.linkUrl, pageUrl, tabId);
    }
    if (info?.menuItemId === MENU_IDS.media) {
      return this.downloadUrl(info.srcUrl, pageUrl, tabId);
    }
    if (info?.menuItemId === MENU_IDS.selection) {
      return this.#downloadSelection(info, tab, pageUrl);
    }
    if (info?.menuItemId === MENU_IDS.page) {
      return this.#openPageGrabber(tab, pageUrl);
    }
    return { error: "unknown" };
  }

  /** Handles `commands` keyboard shortcuts from the manifest. */
  async onCommand(command, tab) {
    if (command === "toggle-takeover") {
      const current = await readSettings(this.#browser);
      const next = !current.takeOver;
      await saveSettings(this.#browser, { takeOver: next });
      return { takeOver: next };
    }
    if (command === "download-page-links") {
      const target = tab ?? (await this.#browser.tabs.query({ active: true, currentWindow: true }).catch(() => []))[0];
      if (!target) return { error: "gone" };
      const pageUrl = isWeb(target.url ?? "") ? target.url : "";
      return this.#openPageGrabber(target, pageUrl);
    }
    return null;
  }

  /** Hands a single link or media URL to blood-dm's Add/Prompt dialog with live headers. */
  async downloadUrl(address, pageUrl, tabId) {
    if (!isWeb(address ?? "")) return { error: "bad_address" };
    const url = withoutFragment(address);
    const seen = await this.#sniffer.request(url);
    const headers = seen?.headers ?? (await headersFor(this.#browser, url, tabId, pageUrl || url));
    if (!headers) return { error: "failed" };
    const fileName = plainName(nameInAddress(url)) || null;
    try {
      await this.#app.openPage({ url, page_url: pageUrl || url, file_name: fileName, headers, stream: false });
      await this.#refresh.handedOver(pageUrl || url);
      return {};
    } catch (error) {
      return { error: error?.reason ?? "failed" };
    }
  }

  async #downloadSelection(info, tab, pageUrl) {
    const tabId = tab?.id ?? -1;
    let text = typeof info?.selectionText === "string" ? info.selectionText : "";
    let hrefs = [];
    let base = pageUrl;
    if (tabId >= 0 && this.#browser.scripting?.executeScript) {
      try {
        const frameIds = typeof info?.frameId === "number" ? [info.frameId] : [0];
        const results = await this.#browser.scripting.executeScript({ target: { tabId, frameIds }, func: readPageSelection });
        const got = results?.[0]?.result;
        if (got && typeof got === "object") {
          if (typeof got.text === "string" && got.text) text = got.text;
          if (Array.isArray(got.hrefs)) hrefs = got.hrefs;
          if (typeof got.base === "string" && isWeb(got.base)) base = got.base;
        }
      } catch {
        // Fall back to info.selectionText on restricted frames.
      }
    }
    const urls = extractLinksFromSelection(text, hrefs, base);
    if (urls.length === 0) return { sent: 0, error: "empty" };
    if (urls.length === 1) {
      const result = await this.downloadUrl(urls[0], pageUrl, tabId);
      return result.error ? { sent: 0, error: result.error } : { sent: 1 };
    }
    let sent = 0;
    for (const url of urls) {
      const seen = await this.#sniffer.request(url);
      const headers = seen?.headers ?? (await headersFor(this.#browser, url, tabId, pageUrl || url));
      if (!headers) return { sent, error: "failed" };
      const fileName = plainName(nameInAddress(url)) || null;
      try {
        await this.#app.add({ url, page_url: pageUrl || url, file_name: fileName, headers, stream: false });
        sent += 1;
      } catch (error) {
        return { sent, error: error?.reason ?? "failed" };
      }
    }
    await this.#refresh.handedOver(pageUrl);
    return { sent };
  }

  async #openPageGrabber(tab, pageUrl) {
    const tabId = tab?.id ?? -1;
    if (tabId >= 0 && typeof this.#browser.action?.openPopup === "function") {
      try {
        await this.#browser.storage.session.set({ [OPEN_MANY_KEY]: tabId });
        await this.#browser.action.openPopup();
        return { opened: true };
      } catch {
        await this.#browser.storage.session.remove(OPEN_MANY_KEY).catch(() => {});
      }
    }
    if (!pageUrl) return { error: "bad_address" };
    return this.downloadUrl(pageUrl, pageUrl, tabId);
  }
}
