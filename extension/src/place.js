const DONE = "placed";
const SCRIPT = "src/overlay.js";

/**
 * Browsers give a content script only to pages that open later. Without this, a tab that was open before the extension
 * was installed, updated or turned on shows no button until somebody reloads it. The session storage is empty after
 * each of these, so this runs once and not each time that the worker wakes up.
 */
export async function placeInOpenTabs(browser) {
  const { session } = browser.storage;
  if ((await session.get(DONE))[DONE]) return;
  await session.set({ [DONE]: true });
  const tabs = await browser.tabs.query({ url: ["http://*/*", "https://*/*"] });
  const place = ({ id }) => browser.scripting.executeScript({ target: { tabId: id, allFrames: true }, files: [SCRIPT] });
  // Some pages belong to the browser, such as its store, and refuse every script.
  await Promise.allSettled(tabs.filter(({ discarded }) => !discarded).map(place));
}
