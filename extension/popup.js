import { browser } from "./src/browser.js";
import { showEntries, showPages } from "./src/popup-view.js";
import { readSettings } from "./src/settings.js";
import { APP_WORDS } from "./src/words.js";

const find = (id) => document.getElementById(id);
const ask = (message) => browser.runtime.sendMessage(message);

async function showState() {
  const state = await ask({ type: "state" });
  find("state").textContent = APP_WORDS[state] ?? "";
  find("state").dataset.state = state;
}

async function showFound() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  const entries = tab ? await ask({ type: "list", tabId: tab.id }) : [];
  const parts = { list: find("list"), more: find("more"), empty: find("empty") };
  showEntries(document, parts, entries ?? [], ({ url }) => ask({ type: "download", tabId: tab.id, url }));
}

async function showSettings() {
  const { takeOver, smallerThan, notFrom } = await readSettings(browser);
  find("take-over").checked = takeOver;
  find("smaller-than").value = smallerThan || "";
  find("not-from").value = notFrom;
  // The window can close at any time, so each change is kept at once.
  const keep = (id, change) => find(id).addEventListener("input", ({ target }) => browser.storage.local.set(change(target)));
  keep("take-over", ({ checked }) => ({ takeOver: checked }));
  keep("smaller-than", ({ value }) => ({ smallerThan: Math.max(0, Number(value)) }));
  keep("not-from", ({ value }) => ({ notFrom: value }));
}

showState();
showPages({ permission: find("permission"), pages: find("pages"), allow: find("allow") }, browser.permissions, showFound);
showSettings();
