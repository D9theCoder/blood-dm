import { isWeb, withoutFragment } from "./rules.js";

/** How long a modifier-held click counts for the download that follows it. */
export const MODIFIER_TTL = 2500;
const MAX_ENTRIES = 32;

/**
 * Remembers recent trusted modifier-key clicks from page tabs so Takeover can
 * temporarily bypass interception (`Alt+Click`) or force capture (`Ctrl+Alt+Click`).
 */
export class Modifiers {
  #entries = [];

  /** Records a `"bypass"` or `"force"` click from `tabId` for `url` (optional). */
  record(tabId, mode, url, now) {
    if (mode !== "bypass" && mode !== "force") return;
    this.#prune(now);
    const cleanUrl = typeof url === "string" && isWeb(url) ? withoutFragment(url) : "";
    // Replace any earlier entry for the same tab so the latest user intent wins.
    this.#entries = this.#entries.filter((entry) => entry.tabId !== tabId || (cleanUrl && entry.url && entry.url !== cleanUrl));
    while (this.#entries.length >= MAX_ENTRIES) this.#entries.shift();
    this.#entries.push({ tabId: typeof tabId === "number" ? tabId : -1, mode, url: cleanUrl, until: now + MODIFIER_TTL });
  }

  /** Returns `"bypass"`, `"force"`, or `null` for a download from `tabId` with `addresses`. */
  modeFor(tabId, addresses, now) {
    this.#prune(now);
    const normalized = new Set(
      (addresses ?? [])
        .filter((addr) => typeof addr === "string" && isWeb(addr))
        .map((addr) => withoutFragment(addr)),
    );
    // Exact URL match takes precedence over a generic tab match.
    for (let i = this.#entries.length - 1; i >= 0; i--) {
      const entry = this.#entries[i];
      if (entry.url && normalized.has(entry.url)) return entry.mode;
    }
    if (typeof tabId === "number" && tabId >= 0) {
      for (let i = this.#entries.length - 1; i >= 0; i--) {
        if (this.#entries[i].tabId === tabId) return this.#entries[i].mode;
      }
    }
    return null;
  }

  #prune(now) {
    this.#entries = this.#entries.filter((entry) => entry.until > now);
  }
}
