import { isWeb, parse } from "./rules.js";

export const DEFAULTS = { takeOver: true, smallerThan: 0, notFrom: "", floatingButton: true, hiddenOn: "", siteRules: {} };

/** Cap per-site rules to keep extension storage bounded. */
const MAX_SITE_RULES = 256;

/** When somebody changed a setting last, here or in the app. */
export const CHANGED = "settingsChanged";

export async function readSettings(browser) {
  const stored = await browser.storage.local.get(Object.keys(DEFAULTS));
  const rawRules = stored.siteRules && typeof stored.siteRules === "object" && !Array.isArray(stored.siteRules) ? stored.siteRules : {};
  return { ...DEFAULTS, ...stored, siteRules: rawRules };
}

/** Keeps a change that a person made. */
export async function saveSettings(browser, change) {
  const { [CHANGED]: last = 0 } = await browser.storage.local.get(CHANGED);
  await browser.storage.local.set({ ...change, [CHANGED]: Math.max(browser.now(), last + 1) });
}

/** Settings from before the app knew them have no time, but they count more than those that nobody ever changed. */
export async function settingsTime(browser) {
  const stored = await browser.storage.local.get([CHANGED, ...Object.keys(DEFAULTS)]);
  if (CHANGED in stored) return stored[CHANGED];
  return Object.entries(stored).some(([key, value]) => {
    if (key === "siteRules") return Boolean(value && typeof value === "object" && Object.keys(value).length > 0);
    return value !== DEFAULTS[key];
  })
    ? 1
    : 0;
}

/** Normalized lowercase hostname for a URL or bare domain, or empty string when invalid. */
export function hostOf(address) {
  if (typeof address !== "string") return "";
  const trimmed = address.trim();
  if (!trimmed) return "";
  const host = parse(trimmed.includes("://") ? trimmed : `http://${trimmed}`)?.hostname ?? "";
  return host.toLowerCase();
}

/** Most-specific per-site rule matching `address` (exact host first, then parent domains), or null. */
export function ruleFor(settings, address) {
  const rules = settings?.siteRules;
  if (!rules || typeof rules !== "object") return null;
  let host = hostOf(address);
  while (host) {
    const rule = rules[host];
    if (rule && typeof rule === "object") return { host, ...rule };
    const dot = host.indexOf(".");
    if (dot < 0) break;
    host = host.slice(dot + 1);
  }
  return null;
}

/** Returns a new `siteRules` object with `patch` merged for `address`. Null/undefined fields revert to inherit. */
export function setSiteRule(siteRules, address, patch) {
  const host = hostOf(address);
  const next = { ...(siteRules && typeof siteRules === "object" ? siteRules : {}) };
  if (!host) return next;
  const merged = { ...(next[host] && typeof next[host] === "object" ? next[host] : {}) };
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (value === null || value === undefined) delete merged[key];
    else merged[key] = value;
  }
  if (Object.keys(merged).length === 0) {
    delete next[host];
  } else {
    if (!(host in next) && Object.keys(next).length >= MAX_SITE_RULES) {
      delete next[Object.keys(next)[0]];
    }
    next[host] = merged;
  }
  return next;
}

/** Returns a new `siteRules` object without `host`. */
export function removeSiteRule(siteRules, host) {
  const next = { ...(siteRules && typeof siteRules === "object" ? siteRules : {}) };
  delete next[hostOf(host)];
  return next;
}

/** The hosts in a text with one site per line. People also paste whole addresses. */
function hosts(text) {
  return (text ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => parse(line.includes("://") ? line : `http://${line}`)?.hostname)
    .filter(Boolean);
}

function names(text, address) {
  const host = parse(address)?.hostname;
  return Boolean(host) && hosts(text).some((site) => host === site || host.endsWith(`.${site}`));
}

export function isHidden(settings, address) {
  const rule = ruleFor(settings, address);
  if (rule && typeof rule.floatingButton === "boolean") return !rule.floatingButton;
  return names(settings?.hiddenOn, address);
}

/** Effective floating-button visibility for `address`, honoring per-site overrides first. */
export function effectiveFloatingButton(settings, address) {
  const rule = ruleFor(settings, address);
  if (rule && typeof rule.floatingButton === "boolean") return rule.floatingButton;
  return Boolean(settings?.floatingButton) && !names(settings?.hiddenOn, address);
}

/** The text of `hiddenOn` with the site of this address, and once only. */
export function withSite(hiddenOn, address) {
  if (!isWeb(address) || names(hiddenOn, address)) return hiddenOn;
  return [hiddenOn.trimEnd(), parse(address).hostname].filter(Boolean).join("\n");
}

/** The text of `hiddenOn` without every line that hides the button at this address. */
export function withoutSite(hiddenOn, address) {
  return hiddenOn
    .split("\n")
    .filter((line) => !names(line, address))
    .join("\n");
}

/** Whether the settings let the app have a file. `size` is null or negative when nobody knows it. */
export function letsAppHave(settings, size, addresses) {
  const { takeOver, smallerThan, notFrom } = settings;
  let rule = null;
  for (const address of addresses) {
    rule = ruleFor(settings, address);
    if (rule) break;
  }
  const allowTakeOver = typeof rule?.takeOver === "boolean" ? rule.takeOver : Boolean(takeOver);
  const minMb = typeof rule?.smallerThan === "number" && Number.isFinite(rule.smallerThan) ? rule.smallerThan : smallerThan;
  if (!allowTakeOver || (size >= 0 && size !== null && size < minMb * 1024 * 1024)) return false;
  if (typeof rule?.takeOver === "boolean") return rule.takeOver;
  return !addresses.some((address) => names(notFrom, address));
}
