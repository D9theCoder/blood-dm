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
