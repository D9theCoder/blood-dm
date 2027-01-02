import { isFirefox, isWeb } from "./rules.js";

/** Firefox names the cookies that a download used. Chromium has only two kinds. */
function storeOf(browser, { cookieStoreId, incognito }) {
  if (cookieStoreId) return cookieStoreId;
  if (typeof incognito !== "boolean") return null;
  if (isFirefox(browser)) return incognito ? "firefox-private" : "firefox-default";
  return incognito ? "1" : "0";
}

/**
 * The headers that the browser sends for a file, for a request that it reported without them.
 * Null when it is not certain which cookies belong to it: a private window has its own. `item` is the download, for a request
 * that no tab made.
 */
export async function headersFor(browser, url, tabId, referrer, item = {}) {
  let cookies;
  try {
    const stores = await browser.cookies.getAllCookieStores();
    const store = stores.find(({ tabIds }) => tabIds.includes(tabId)) ?? stores.find(({ id }) => id === storeOf(browser, item));
    if (!store) return null;
    cookies = await browser.cookies.getAll({ url, storeId: store.id });
    if (referrer && isWeb(referrer)) {
      try {
        const topLevelSite = new URL(referrer).origin;
        if (topLevelSite !== new URL(url).origin) {
          const partitioned = await browser.cookies.getAll({ url, storeId: store.id, partitionKey: { topLevelSite } });
          if (Array.isArray(partitioned) && partitioned.length > 0) {
            const seen = new Set(cookies.map((c) => `${c.name}\0${c.path}\0${c.domain}`));
            for (const c of partitioned) {
              const key = `${c.name}\0${c.path}\0${c.domain}`;
              if (!seen.has(key)) {
                seen.add(key);
                cookies.push(c);
              }
            }
          }
        }
      } catch {
        // Browsers without CHIPS partitionKey support ignore this gracefully.
      }
    }
  } catch {
    return null;
  }
  const headers = [{ name: "User-Agent", value: browser.userAgent }];
  if (referrer && isWeb(referrer)) headers.push({ name: "Referer", value: referrer });
  if (cookies.length > 0) {
    // The browser gives the oldest first, and the sort keeps that order for paths of the same length.
    const pairs = cookies
      .sort((a, b) => b.path.length - a.path.length)
      .map(({ name, value }) => (name ? `${name}=${value}` : value));
    headers.push({ name: "Cookie", value: pairs.join("; ") });
  }
  return headers;
}
