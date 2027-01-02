import { App } from "./src/app.js";
import { browser } from "./src/browser.js";
import { FINISHED_ALARM, Finished } from "./src/finished.js";
import { Menus } from "./src/menus.js";
import { Modifiers } from "./src/modifiers.js";
import { placeInOpenTabs } from "./src/place.js";
import { ALARM, Refresh } from "./src/refresh.js";
import { Requests } from "./src/requests.js";
import { CHANGED } from "./src/settings.js";
import { Sniffer } from "./src/sniffer.js";
import { Sync } from "./src/sync.js";
import { Takeover } from "./src/takeover.js";

const app = new App(browser);
const sniffer = new Sniffer(browser, app);
const refresh = new Refresh(browser, app, sniffer);
const sync = new Sync(browser, app);
const finished = new Finished(browser, app);
const modifiers = new Modifiers();
const menus = new Menus(browser, app, sniffer, refresh);
const takeover = new Takeover(browser, app, sniffer, refresh, sync, finished, modifiers);
const requests = new Requests(browser, app, sniffer, refresh, sync, modifiers, menus);

const watched = {
  urls: ["http://*/*", "https://*/*"],
  types: ["main_frame", "sub_frame", "object", "xmlhttprequest", "media", "other"],
};
const { webRequest } = browser;
// Only Chromium has this option, and without it Chromium hides Cookie and Referer. Firefox refuses it.
const withHeaders = ["requestHeaders", webRequest.OnSendHeadersOptions?.EXTRA_HEADERS].filter(Boolean);
webRequest.onSendHeaders.addListener((details) => void sniffer.sent(details), watched, withHeaders);
webRequest.onHeadersReceived.addListener((details) => void sniffer.received(details), watched, ["responseHeaders"]);
webRequest.onCompleted.addListener((details) => void sniffer.finished(details), watched);
webRequest.onErrorOccurred.addListener((details) => {
  takeover.ended(details);
  void sniffer.finished(details);
}, watched);

browser.tabs.onUpdated.addListener((tabId, change) => void sniffer.tabUpdated(tabId, change));
browser.tabs.onRemoved.addListener((tabId) => void sniffer.tabRemoved(tabId));
const { onDeterminingFilename } = browser.downloads;
if (onDeterminingFilename) {
  onDeterminingFilename.addListener((item, suggest) => takeover.determining(item, suggest));
} else {
  // Firefox shows its own question before it reports a download, so there the answer of the server is held.
  const pages = { urls: watched.urls, types: ["main_frame", "sub_frame"] };
  webRequest.onHeadersReceived.addListener((details) => takeover.responded(details), pages, ["blocking", "responseHeaders"]);
  browser.downloads.onCreated.addListener((item) => void takeover.created(item));
}
browser.downloads.onChanged.addListener((change) => void finished.changed(change));
browser.downloads.onErased.addListener((id) => void finished.erased(id));
browser.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === FINISHED_ALARM) void finished.check();
  if (alarm.name === ALARM) void refresh.run().then(() => sync.soon());
});

browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && CHANGED in changes) void sync.changed();
});

browser.runtime.onMessage.addListener((message, sender, answer) => {
  if (sender.id !== browser.runtime.id) return false;
  requests.answer(message, sender).then(answer, () => answer(null));
  return true;
});

browser.contextMenus?.onClicked.addListener((info, tab) => void menus.onClick(info, tab));
browser.commands?.onCommand.addListener((command, tab) => void menus.onCommand(command, tab));
browser.runtime.onInstalled?.addListener(() => void menus.register());
// The listener only wakes this worker when the browser starts. Not every browser keeps alarms.
browser.runtime.onStartup.addListener(() => void menus.register());
void menus.register();
void refresh.schedule();
void placeInOpenTabs(browser);

browser.action.setBadgeBackgroundColor({ color: "#C81E3A" });
browser.action.setBadgeTextColor({ color: "#FFFFFF" });
