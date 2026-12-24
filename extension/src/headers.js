import { isWeb } from "./rules.js";

/**
 * The headers that the browser sends for a file, for a request that it reported without them.
 * Null when it is not certain which cookies belong to the tab: a private window has its own.
 */
export async function headersFor(browser, url, tabId, referrer) {
  let cookies;
  try {
    const stores = await browser.cookies.getAllCookieStores();
    const store = stores.find(({ tabIds }) => tabIds.includes(tabId));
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
