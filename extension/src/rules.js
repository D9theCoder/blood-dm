const PLAYLIST_TYPES = new Set([
  "application/vnd.apple.mpegurl",
  "application/x-mpegurl",
  "audio/mpegurl",
  "audio/x-mpegurl",
  "application/dash+xml",
]);
const GENERIC_TYPES = new Set([
  "",
  "application/octet-stream",
  "binary/octet-stream",
  "text/plain",
  "application/xml",
  "text/xml",
]);
const SEGMENT_TYPES = new Set(["video/mp2t", "video/iso.segment"]);
const SEGMENT_PATH = /\.(ts|m4s|cmfv|cmfa)$/i;
const PLAYLIST_PATH = /\.(m3u8|mpd)$/i;
const PLAYBACK_ONLY = ["range", "rn", "rbuf", "ump", "srfvp"];
const PASSED_ON = new Set(["cookie", "referer", "user-agent", "origin", "authorization", "accept", "accept-language"]);
const PAGE_TYPE = /^(text|video|audio|image)\/|^application\/(xhtml\+xml|xml|json|pdf)$/;

export const SMALLEST_MEDIA = 500 * 1024;

export function parse(address, page) {
  try {
    return new URL(address, page);
  } catch {
    return null;
  }
}

export function isWeb(address) {
  const url = parse(address);
  return url !== null && (url.protocol === "http:" || url.protocol === "https:");
}

export function isFirefox(browser) {
  return browser.runtime.getURL("").startsWith("moz-extension:");
}

export function withoutFragment(address) {
  const url = parse(address);
  if (!url) return "";
  url.hash = "";
  return url.href;
}

export function isPlayback(url) {
  return url.pathname === "/videoplayback" && url.hostname.endsWith(".googlevideo.com");
}

/** The address of the whole file: a player asks googlevideo for one piece after the other. */
export function wholeAddress(address) {
  const url = parse(address);
  if (!url) return "";
  url.hash = "";
  if (isPlayback(url)) {
    url.search = url.search
      .slice(1)
      .split("&")
      .filter((parameter) => !PLAYBACK_ONLY.includes(parameter.split("=")[0]))
      .join("&");
  }
  return url.href;
}

export function headerValue(headers, name) {
  return headers?.find((header) => header.name.toLowerCase() === name)?.value ?? "";
}

export function headersToPass(headers) {
  return (headers ?? [])
    .filter(({ name, value }) => {
      const lower = name.toLowerCase();
      if (typeof value !== "string") return false;
      if (lower === "origin" && /^(chrome|moz)-extension:/.test(value)) return false;
      return PASSED_ON.has(lower) || lower.startsWith("x-");
    })
    .slice(0, 100)
    .map(({ name, value }) => ({ name, value }));
}

export function contentType(headers) {
  return headerValue(headers, "content-type").split(";")[0].trim().toLowerCase();
}

function positive(text) {
  return /^\d+$/.test(text) && Number(text) > 0 ? Number(text) : null;
}

function totalSize(status, headers) {
  const total = /\/(\d+)\s*$/.exec(headerValue(headers, "content-range"));
  if (total) return positive(total[1]);
  return status === 200 ? positive(headerValue(headers, "content-length").trim()) : null;
}

/** What a response offers: `{url, kind, type, size}` with kind "playlist", "video" or "audio", or null. */
export function classify({ url: address, method, statusCode, responseHeaders }) {
  if (method !== "GET" || (statusCode !== 200 && statusCode !== 206)) return null;
  const url = parse(address);
  if (!url) return null;
  let type = contentType(responseHeaders);
  let size = totalSize(statusCode, responseHeaders);

  if (isPlayback(url)) {
    const whole = positive(url.searchParams.get("clen") ?? "");
    const isPiece = type === "application/vnd.yt-ump" || PLAYBACK_ONLY.some((name) => url.searchParams.has(name));
    if (!whole && isPiece) return null;
    type = (url.searchParams.get("mime") ?? type).split(";")[0].trim().toLowerCase();
    size = whole ?? size;
  } else {
    if (PLAYLIST_TYPES.has(type) || (GENERIC_TYPES.has(type) && PLAYLIST_PATH.test(url.pathname))) {
      return { url: wholeAddress(address), kind: "playlist", type, size: null };
    }
    if (SEGMENT_TYPES.has(type) || SEGMENT_PATH.test(url.pathname)) return null;
  }

  const kind = type.startsWith("video/") ? "video" : type.startsWith("audio/") ? "audio" : null;
  if (!kind || size === null || size < SMALLEST_MEDIA) return null;
  return { url: wholeAddress(address), kind, type, size };
}

/** A click on a file link is also a page request, but the page in the tab stays. */
export function opensPage({ statusCode, responseHeaders }) {
  if (statusCode === 204 || statusCode === 205 || (statusCode >= 300 && statusCode < 400)) return false;
  if (/^\s*attachment/i.test(headerValue(responseHeaders, "content-disposition"))) return false;
  const type = contentType(responseHeaders);
  return type === "" || PAGE_TYPE.test(type);
}

/** Pages add and take away parameters of their own address while they run. That is no new page. */
export function samePage(one, other) {
  const a = parse(one);
  const b = parse(other);
  if (!a || !b || a.origin !== b.origin || a.pathname !== b.pathname) return false;
  const shared = [...a.searchParams.keys()].filter((name) => b.searchParams.has(name));
  if (shared.some((name) => a.searchParams.get(name) !== b.searchParams.get(name))) return false;
  const names = (url) => new Set(url.searchParams.keys()).size;
  return new Set(shared).size === Math.min(names(a), names(b));
}

export function fileName(address) {
  const last = parse(address)?.pathname.split("/").pop() ?? "";
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

/** On googlevideo every file has the same path, so its format and length say which one it is. */
function samePlayback(a, b) {
  if (!isPlayback(a) || !isPlayback(b)) return !isPlayback(a) && !isPlayback(b);
  return ["itag", "clen"].every((name) => a.searchParams.get(name) === b.searchParams.get(name));
}

export function samePath(one, other) {
  const a = parse(one);
  const b = parse(other);
  return a !== null && b !== null && a.pathname === b.pathname && samePlayback(a, b);
}

export function sameFile(one, other) {
  const a = parse(one);
  const b = parse(other);
  const name = fileName(one);
  return a !== null && b !== null && name !== "" && name === fileName(other) && samePlayback(a, b);
}
