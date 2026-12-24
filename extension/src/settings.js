import { isWeb, parse } from "./rules.js";

export const DEFAULTS = { takeOver: true, smallerThan: 0, notFrom: "", floatingButton: true, hiddenOn: "" };

export async function readSettings(browser) {
  return { ...DEFAULTS, ...(await browser.storage.local.get(Object.keys(DEFAULTS))) };
}

/** The hosts in a text with one site per line. People also paste whole addresses. */
function hosts(text) {
  return text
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

export function isHidden({ hiddenOn }, address) {
  return names(hiddenOn, address);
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
export function letsAppHave({ takeOver, smallerThan, notFrom }, size, addresses) {
  if (!takeOver || (size >= 0 && size !== null && size < smallerThan * 1024 * 1024)) return false;
  return !addresses.some((address) => names(notFrom, address));
}
