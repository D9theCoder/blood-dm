import { browser } from "./src/browser.js";
import { PAGE, showCheck, showEntries, showPages } from "./src/popup-view.js";
import { isWeb } from "./src/rules.js";
import { isHidden, readSettings, saveSettings, withoutSite } from "./src/settings.js";
import { APP_WORDS } from "./src/words.js";

const find = (id) => document.getElementById(id);
const ask = (message) => browser.runtime.sendMessage(message);

async function showState() {
  const state = await ask({ type: "state" });
  find("state").textContent = APP_WORDS[state] ?? "";
  find("state").dataset.state = state;
  return state;
}

const activeTab = async () => (await browser.tabs.query({ active: true, currentWindow: true }))[0];

async function showFound() {
  const tab = await activeTab();
  const entries = tab ? await ask({ type: "list", tabId: tab.id }) : [];
  const parts = { title: find("found"), list: find("list"), more: find("more"), empty: find("empty") };
  const about = ({ kind, url }, message) => ask({ ...message, tabId: tab.id, url: kind === PAGE ? undefined : url });
  const actions = {
    download: (entry, format) => about(entry, { type: "download", format }),
    choose: (entry) => about(entry, { type: "choose" }),
    // Only a click may start a closed app.
    qualities: async (entry, isClick) => (isClick || (await ready) === "ready" ? about(entry, { type: "qualities", start: isClick }) : null),
  };
  showEntries(document, parts, entries ?? [], actions);
  showCheck(find("check"), !entries?.length && isWeb(tab?.url ?? ""), () => {
    showEntries(document, parts, [{ kind: PAGE, name: tab.title || tab.url }], actions, true);
  });
}

/** A field that somebody types in keeps its text. */
async function fillSettings() {
  const { takeOver, smallerThan, notFrom, floatingButton, hiddenOn } = await readSettings(browser);
  find("take-over").checked = takeOver;
  find("floating-button").checked = floatingButton;
  for (const [id, value] of [["smaller-than", smallerThan || ""], ["not-from", notFrom], ["hidden-on", hiddenOn]]) {
    if (document.activeElement !== find(id)) find(id).value = value;
  }
}

async function showSettings() {
  await fillSettings();
  // The window can close at any time, so each change is kept at once.
  const keep = (id, change) => find(id).addEventListener("input", ({ target }) => saveSettings(browser, change(target)));
  keep("take-over", ({ checked }) => ({ takeOver: checked }));
  keep("smaller-than", ({ value }) => ({ smallerThan: Math.max(0, Number(value)) }));
  keep("not-from", ({ value }) => ({ notFrom: value }));
  keep("floating-button", ({ checked }) => ({ floatingButton: checked }));
  keep("hidden-on", ({ value }) => ({ hiddenOn: value }));

  const address = (await activeTab())?.url ?? "";
  const list = find("hidden-on");
  const again = find("show-again");
  const showAgain = () => (again.hidden = !isHidden({ hiddenOn: list.value }, address));
  list.addEventListener("input", showAgain);
  again.addEventListener("click", async () => {
    list.value = withoutSite(list.value, address);
    await saveSettings(browser, { hiddenOn: list.value });
    showAgain();
  });
  showAgain();
  // The app can change them too.
  browser.storage.onChanged.addListener((_, area) => {
    if (area === "local") void fillSettings().then(showAgain);
  });
}

find("version").textContent = `blood-dm v${browser.runtime.getManifest().version}`;
const ready = showState();
showPages({ permission: find("permission"), pages: find("pages"), allow: find("allow") }, browser.permissions, showFound);
showSettings();
