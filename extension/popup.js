import { browser } from "./src/browser.js";
import { OPEN_MANY_KEY } from "./src/menus.js";
import { PAGE, showCheck, showEntries, showPages } from "./src/popup-view.js";
import { isWeb } from "./src/rules.js";
import { effectiveFloatingButton, hostOf, isHidden, letsAppHave, readSettings, removeSiteRule, resetSite, ruleFor, saveSettings, setSiteRule, showAt } from "./src/settings.js";
import { APP_WORDS, sizeWords } from "./src/words.js";

const find = (id) => document.getElementById(id);
const ask = (message) => browser.runtime.sendMessage(message);

function speedWords(bps) {
  if (!Number.isFinite(bps) || bps <= 0) return "";
  return `${sizeWords(bps)}/s`;
}

let lastStatus = null;

function renderStatus(status) {
  lastStatus = status;
  const strip = find("status-strip");
  const summary = find("status-summary");
  const itemsEl = find("status-items");
  const limitBtn = find("speed-limit");
  if (limitBtn) {
    limitBtn.hidden = !status;
    if (status) {
      limitBtn.dataset.on = status.limiter ? "true" : "false";
      const rate = status.limit_bps > 0 ? speedWords(status.limit_bps) : "";
      limitBtn.textContent = status.limiter ? (rate ? `Limit: ${rate}` : "Limit on") : "Limit off";
    }
  }
  if (!strip || !summary || !itemsEl) return;
  if (!status || (status.active === 0 && status.queued === 0)) {
    strip.hidden = true;
    itemsEl.textContent = "";
    return;
  }
  strip.hidden = false;
  const parts = [];
  if (status.active > 0) parts.push(`${status.active} active`);
  if (status.queued > 0) parts.push(`${status.queued} queued`);
  if (status.bps > 0) parts.push(speedWords(status.bps));
  summary.textContent = parts.join(" · ");
  itemsEl.textContent = "";
  for (const it of (status.items ?? []).slice(0, 5)) {
    const li = document.createElement("li");
    li.className = "status-item";
    const row = document.createElement("div");
    row.className = "status-row";
    const name = document.createElement("span");
    name.className = "status-name";
    name.textContent = it.name;
    name.title = it.name;
    const meta = document.createElement("span");
    meta.className = "status-meta";
    const pct = it.size > 0 ? Math.min(100, Math.round((it.done / it.size) * 100)) : null;
    meta.textContent = it.state === "queued" ? "Queued" : [pct !== null ? `${pct}%` : sizeWords(it.done), speedWords(it.bps)].filter(Boolean).join(" · ");
    row.append(name, meta);
    li.append(row);
    if (pct !== null) {
      const bar = document.createElement("div");
      bar.className = "status-bar";
      const fill = document.createElement("div");
      fill.className = "status-fill";
      fill.style.width = `${pct}%`;
      bar.append(fill);
      li.append(bar);
    }
    itemsEl.append(li);
  }
}

async function pollStatus() {
  const st = await ask({ type: "app-status" }).catch(() => null);
  renderStatus(st);
}

async function showState() {
  const state = await ask({ type: "state" });
  find("state").textContent = APP_WORDS[state] ?? "";
  find("state").dataset.state = state;
  if (state === "ready") {
    void pollStatus();
    const timer = setInterval(() => void pollStatus(), 1500);
    timer?.unref?.();
    globalThis.addEventListener?.("pagehide", () => clearInterval(timer), { once: true });
  }
  return state;
}

const activeTab = async () => (await browser.tabs.query({ active: true, currentWindow: true }))[0];

async function showFound() {
  const tab = await activeTab();
  const entries = tab ? await ask({ type: "list", tabId: tab.id }) : [];
  const parts = { title: find("found"), list: find("list"), more: find("more"), empty: find("empty"), several: find("several") };
  const about = ({ kind, url }, message) => ask({ ...message, tabId: tab.id, url: kind === PAGE ? undefined : url });
  const actions = {
    download: (entry, pick) => about(entry, { type: "download", ...pick }),
    downloadMany: (chosen, options = {}) => ask({ type: "download-many", tabId: tab.id, urls: chosen.map(({ url }) => url), ...options }),
    choose: (entry) => about(entry, { type: "choose" }),
    openPlaylist: (url) => ask({ type: "open-playlist", tabId: tab.id, url }),
    // Only a click may start a closed app.
    qualities: async (entry, isClick) => (isClick || (await ready) === "ready" ? about(entry, { type: "qualities", start: isClick }) : null),
  };
  showEntries(document, parts, entries ?? [], actions);
  showCheck(find("check"), !entries?.length && isWeb(tab?.url ?? ""), () => {
    showEntries(document, parts, [{ kind: PAGE, name: tab.title || tab.url }], actions, true);
  });
  const drmNote = find("drm-note");
  if (drmNote && tab) {
    const isDrm = await ask({ type: "tab-drm", tabId: tab.id }).catch(() => false);
    drmNote.hidden = !(isDrm === true && !(entries?.length > 0));
  }
  if (tab) {
    const stored = await browser.storage.session?.get(OPEN_MANY_KEY).catch(() => ({}));
    if (stored?.[OPEN_MANY_KEY] === tab.id) {
      await browser.storage.session?.remove(OPEN_MANY_KEY).catch(() => {});
      if (!parts.several.hidden) parts.several.click();
    }
  }
}

/** A field that somebody types in keeps its text. */
async function fillSettings(address = "") {
  const settings = await readSettings(browser);
  const { takeOver, smallerThan, notFrom, floatingButton, hiddenOn, skipExtensions, buttonCorner, hideInFullscreen, siteRules } = settings;
  find("take-over").checked = takeOver;
  find("floating-button").checked = floatingButton;
  const cornerEl = find("button-corner");
  if (cornerEl) cornerEl.value = buttonCorner ?? "top-right";
  const fullEl = find("hide-in-fullscreen");
  if (fullEl) fullEl.checked = hideInFullscreen === true;
  for (const [id, value] of [["smaller-than", smallerThan || ""], ["skip-extensions", skipExtensions ?? ""], ["not-from", notFrom], ["hidden-on", hiddenOn]]) {
    const el = find(id);
    if (el && document.activeElement !== el) el.value = value;
  }
  const host = isWeb(address) ? hostOf(address) : "";
  const section = find("site-section");
  if (section) {
    section.hidden = !host;
    if (host) {
      const rule = ruleFor(settings, address);
      find("site-host").textContent = host;
      find("site-take-over").checked = letsAppHave(settings, null, [address]);
      find("site-floating").checked = effectiveFloatingButton(settings, address);
      const siteMin = find("site-smaller-than");
      if (siteMin && document.activeElement !== siteMin) {
        siteMin.value = typeof rule?.smallerThan === "number" ? String(rule.smallerThan) : "";
      }
      find("site-reset").hidden = !rule;
    }
  }
  renderSiteRules(siteRules);
}

function renderSiteRules(siteRules) {
  const wrap = find("site-rules-wrap");
  const list = find("site-rules-list");
  if (!wrap || !list) return;
  const entries = Object.entries(siteRules ?? {}).sort(([a], [b]) => a.localeCompare(b));
  wrap.hidden = entries.length === 0;
  list.textContent = "";
  for (const [host, rule] of entries) {
    const item = document.createElement("li");
    const tags = [];
    if (typeof rule.takeOver === "boolean") tags.push(rule.takeOver ? "takeover on" : "takeover off");
    if (typeof rule.floatingButton === "boolean") tags.push(rule.floatingButton ? "button on" : "button off");
    if (typeof rule.smallerThan === "number") tags.push(`>=${rule.smallerThan} MB`);
    const label = document.createElement("span");
    label.textContent = `${host}${tags.length ? ` (${tags.join(", ")})` : ""}`;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `Remove rule for ${host}`);
    remove.addEventListener("click", async () => {
      const cur = await readSettings(browser);
      await saveSettings(browser, { siteRules: removeSiteRule(cur.siteRules, host) });
    });
    item.append(label, remove);
    list.append(item);
  }
}

async function showSettings() {
  const address = (await activeTab())?.url ?? "";
  await fillSettings(address);
  // The window can close at any time, so each change is kept at once.
  const keep = (id, change) => find(id)?.addEventListener("input", ({ target }) => saveSettings(browser, change(target)));
  keep("take-over", ({ checked }) => ({ takeOver: checked }));
  keep("smaller-than", ({ value }) => ({ smallerThan: Math.max(0, Number(value) || 0) }));
  keep("button-corner", ({ value }) => ({ buttonCorner: value }));
  keep("hide-in-fullscreen", ({ checked }) => ({ hideInFullscreen: checked }));
  keep("skip-extensions", ({ value }) => ({ skipExtensions: value }));
  keep("not-from", ({ value }) => ({ notFrom: value }));
  keep("floating-button", ({ checked }) => ({ floatingButton: checked }));
  keep("hidden-on", ({ value }) => ({ hiddenOn: value }));

  const host = isWeb(address) ? hostOf(address) : "";
  if (host) {
    find("site-take-over").addEventListener("input", async ({ target }) => {
      const cur = await readSettings(browser);
      await saveSettings(browser, { siteRules: setSiteRule(cur.siteRules, address, { takeOver: target.checked }) });
    });
    find("site-floating").addEventListener("input", async ({ target }) => {
      const cur = await readSettings(browser);
      await saveSettings(browser, { siteRules: setSiteRule(cur.siteRules, address, { floatingButton: target.checked }) });
    });
    find("site-smaller-than")?.addEventListener("input", async ({ target }) => {
      const cur = await readSettings(browser);
      const raw = target.value.trim();
      const smallerThan = raw === "" ? null : Math.max(0, Number(raw) || 0);
      await saveSettings(browser, { siteRules: setSiteRule(cur.siteRules, address, { smallerThan }) });
    });
    find("site-reset").addEventListener("click", async () => {
      const cur = await readSettings(browser);
      await saveSettings(browser, { siteRules: resetSite(cur.siteRules, address) });
    });
  }

  const list = find("hidden-on");
  const again = find("show-again");
  const showAgain = async () => {
    const cur = await readSettings(browser);
    again.hidden = !isHidden({ ...cur, hiddenOn: list.value }, address);
  };
  list.addEventListener("input", () => void showAgain());
  again.addEventListener("click", async () => {
    const cur = await readSettings(browser);
    const change = showAt({ ...cur, hiddenOn: list.value }, address);
    list.value = change.hiddenOn;
    await saveSettings(browser, change);
    await showAgain();
  });
  await showAgain();
  // The app can change them too.
  browser.storage.onChanged.addListener((_, area) => {
    if (area === "local") void fillSettings(address).then(showAgain);
  });
}

find("open-app")?.addEventListener("click", () => {
  void ask({ type: "app-focus" }).catch(() => {});
});
find("speed-limit")?.addEventListener("click", async () => {
  const next = !(lastStatus?.limiter === true);
  const updated = await ask({ type: "app-limiter", on: next }).catch(() => null);
  if (updated) renderStatus(updated);
});

find("version").textContent = `blood-dm v${browser.runtime.getManifest().version}`;
const ready = showState();
showPages({ permission: find("permission"), pages: find("pages"), allow: find("allow") }, browser.permissions, showFound);
showSettings();
