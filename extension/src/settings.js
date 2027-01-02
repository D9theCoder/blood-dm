import { fileName, isWeb, nameInAddress, parse, plainName } from "./rules.js";

export const DEFAULTS = {
  takeOver: true,
  smallerThan: 0,
  notFrom: "",
  floatingButton: true,
  hiddenOn: "",
  skipExtensions: "",
  buttonCorner: "top-right",
  hideInFullscreen: false,
  qualityPref: null,
  siteRules: {},
};

/** Cap per-site rules to keep extension storage bounded. */
const MAX_SITE_RULES = 256;

/** Parses comma/space/newline-separated file extensions into lowercase names without leading dots. */
export function parseExtensions(text) {
  const out = new Set();
  for (const part of String(text ?? "").split(/[\s,;]+/)) {
    const clean = part.replace(/^\.+/, "").trim().toLowerCase();
    if (/^[a-z0-9][a-z0-9.-]{0,14}$/.test(clean)) out.add(clean);
  }
  return out;
}

/** Extracts the lowercase extension of a filename or URL (supporting compound `.tar.*`), or `""`. */
export function extensionOf(fileOrUrl) {
  if (typeof fileOrUrl !== "string" || !fileOrUrl.trim()) return "";
  const raw = fileOrUrl.includes("://") ? nameInAddress(fileOrUrl) || fileName(fileOrUrl) : plainName(fileOrUrl);
  const name = raw.replace(/[?#].*$/, "").trim();
  const match = /[^.]\.(tar\.(?:gz|xz|bz2|zst)|[a-z0-9]{1,12})$/i.exec(name);
  return match ? match[1].toLowerCase() : "";
}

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

/** The rules for `address`, that of its exact host first and then those of its parent domains. */
function rulesFor(settings, address) {
  const rules = settings?.siteRules;
  const found = [];
  if (!rules || typeof rules !== "object") return found;
  for (let host = hostOf(address); host; host = host.includes(".") ? host.slice(host.indexOf(".") + 1) : "") {
    // Every object also has `constructor` and others, which are names of hosts too.
    const rule = Object.hasOwn(rules, host) ? rules[host] : null;
    if (rule && typeof rule === "object") found.push({ ...rule, host });
  }
  return found;
}

/** Most-specific per-site rule matching `address` (exact host first, then parent domains), or null. */
export function ruleFor(settings, address) {
  return rulesFor(settings, address)[0] ?? null;
}

const isSwitch = (value) => typeof value === "boolean";
const isSize = (value) => typeof value === "number" && Number.isFinite(value);

/** What the nearest rule that has a right `key` says about the first of these addresses that has such a rule, or undefined. */
function ruled(settings, addresses, key, isRight) {
  return addresses.flatMap((address) => rulesFor(settings, address)).find((rule) => isRight(rule[key]))?.[key];
}

/** Returns a new `siteRules` object with `patch` merged for `address`. Null/undefined fields revert to inherit. */
export function setSiteRule(siteRules, address, patch) {
  const host = hostOf(address);
  const next = { ...(siteRules && typeof siteRules === "object" ? siteRules : {}) };
  // An object cannot keep this one as a name of its own.
  if (!host || host === "__proto__") return next;
  const isKnown = Object.hasOwn(next, host);
  const merged = { ...(isKnown && typeof next[host] === "object" ? next[host] : {}) };
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (value === null || value === undefined) delete merged[key];
    else merged[key] = value;
  }
  if (Object.keys(merged).length === 0) {
    delete next[host];
  } else {
    if (!isKnown && Object.keys(next).length >= MAX_SITE_RULES) {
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

/** Returns a new `siteRules` object without the rule that counts at `address`, which can be that of a parent domain. */
export function resetSite(siteRules, address) {
  const rule = ruleFor({ siteRules }, address);
  return rule ? removeSiteRule(siteRules, rule.host) : { ...siteRules };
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
  const isOn = ruled(settings, [address], "floatingButton", isSwitch);
  return isOn === undefined ? names(settings?.hiddenOn, address) : !isOn;
}

/** Effective floating-button visibility for `address`, honoring per-site overrides first. */
export function effectiveFloatingButton(settings, address) {
  return ruled(settings, [address], "floatingButton", isSwitch) ?? (Boolean(settings?.floatingButton) && !names(settings?.hiddenOn, address));
}

/**
 * Whether a frame of a page may show the button. People know the site in the address bar, so the page decides. A frame from
 * another site can only hide the button. One without an address of its own, such as `about:blank`, has no say.
 */
export function showsButtonIn(settings, page, frame) {
  if (isWeb(frame ?? "") && isHidden(settings, frame)) return false;
  return isWeb(page ?? "") ? effectiveFloatingButton(settings, page) : Boolean(settings.floatingButton);
}

/** The change that hides the button at this address. */
export function hideAt(settings, address) {
  const hiddenOn = withSite(settings.hiddenOn, address);
  if (isHidden({ ...settings, hiddenOn }, address)) return { hiddenOn };
  // A rule shows the button here, and it counts more than the list.
  return { hiddenOn, siteRules: setSiteRule(settings.siteRules, address, { floatingButton: false }) };
}

/** The change after which nothing hides the button at this address any more: no line of the list, and no rule. */
export function showAt(settings, address) {
  let { siteRules } = settings;
  for (const { host, floatingButton } of rulesFor(settings, address)) {
    if (floatingButton === false) siteRules = setSiteRule(siteRules, host, { floatingButton: null });
  }
  return { hiddenOn: withoutSite(settings.hiddenOn, address), siteRules };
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
export function letsAppHave(settings, size, addresses, fileNameText = "") {
  const { takeOver, smallerThan, notFrom, skipExtensions } = settings;
  // Each has a rule of its own: one about the button at the page says nothing about the files of the server.
  const allowed = ruled(settings, addresses, "takeOver", isSwitch);
  const minMb = ruled(settings, addresses, "smallerThan", isSize) ?? smallerThan;
  if (!(allowed ?? takeOver) || (size >= 0 && size !== null && size < minMb * 1024 * 1024)) return false;
  const skippedText = ruled(settings, addresses, "skipExtensions", (v) => typeof v === "string") ?? skipExtensions;
  const skipped = parseExtensions(skippedText);
  if (skipped.size > 0) {
    const candidates = [fileNameText, ...(addresses ?? [])];
    const ext = candidates.map(extensionOf).find(Boolean) ?? "";
    if (ext && skipped.has(ext)) return false;
  }
  return allowed ?? !addresses.some((address) => names(notFrom, address));
}
