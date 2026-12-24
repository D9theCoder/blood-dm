import { parse } from "./rules.js";

export const DEFAULTS = { takeOver: true, smallerThan: 0, notFrom: "" };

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

/** Whether the settings let the app have a file. `size` is null or negative when nobody knows it. */
export function letsAppHave({ takeOver, smallerThan, notFrom }, size, addresses) {
  if (!takeOver || (size >= 0 && size !== null && size < smallerThan * 1024 * 1024)) return false;
  const sites = hosts(notFrom);
  return !addresses.some((address) => {
    const host = parse(address)?.hostname;
    return host && sites.some((site) => host === site || host.endsWith(`.${site}`));
  });
}
