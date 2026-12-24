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
const FILE_TYPES = new Set(["", "application/octet-stream", "binary/octet-stream"]);
const TYPES_BY_ENDING = {
  mp4: "video/mp4",
  webm: "video/webm",
  mkv: "video/x-matroska",
  mov: "video/quicktime",
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  flac: "audio/flac",
};
const SEGMENT_TYPES = new Set(["video/mp2t", "video/iso.segment"]);
// Some servers write a slash after the file.
const SEGMENT_PATH = /\.(ts|m4s|cmfv|cmfa)\/*$/i;
const PLAYLIST_PATH = /\.(m3u8|mpd)\/*$/i;
const HINT_NAMES = new Set(["format", "type", "ext", "protocol", "output", "mime"]);
const HINTS = new Set(["m3u8", "hls", "mpd", "dash"]);
const LARGEST_PLAYLIST = 1024 * 1024;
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

/** Null when the answer does not say it. */
function totalSize(status, headers) {
  const total = /\/(\d+)\s*$/.exec(headerValue(headers, "content-range"));
  if (total) return Number(total[1]);
  const length = headerValue(headers, "content-length").trim();
  return status === 200 && /^\d+$/.test(length) ? Number(length) : null;
}

function typeByEnding(path) {
  return TYPES_BY_ENDING[/\.(\w+)\/*$/.exec(path)?.[1].toLowerCase()] ?? "";
}

/** `?format=m3u8` and the like. */
function hintsPlaylist({ searchParams }) {
  return [...searchParams].some(([name, value]) => HINT_NAMES.has(name.toLowerCase()) && HINTS.has(value.toLowerCase()));
}

/** The name that the server gives the file, or "". */
function givenName(headers) {
  const text = headerValue(headers, "content-disposition");
  const coded = /;\s*filename\*\s*=\s*[\w-]+'[\w-]*'([^;\s]+)/i.exec(text)?.[1];
  if (coded) {
    try {
      return decodeURIComponent(coded);
    } catch {
      // The plain name is there for this case.
    }
  }
  const [, quoted, bare] = /;\s*filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;\s]+))/i.exec(text) ?? [];
  return quoted?.replace(/\\(.)/g, "$1") ?? bare ?? "";
}

function kindOf(type) {
  return type.startsWith("video/") ? "video" : type.startsWith("audio/") ? "audio" : null;
}

function isSegment(url, type) {
  return SEGMENT_TYPES.has(type) || SEGMENT_PATH.test(url.pathname);
}

/** What a response offers: `{url, kind, type, size}` with kind "playlist", "video" or "audio", or null. */
export function classify({ url: address, method, statusCode, responseHeaders }) {
  if (method !== "GET" || (statusCode !== 200 && statusCode !== 206)) return null;
  const url = parse(address);
  if (!url) return null;
  let type = contentType(responseHeaders);
  let size = totalSize(statusCode, responseHeaders);
  let name = "";

  if (isPlayback(url)) {
    const whole = positive(url.searchParams.get("clen") ?? "");
    const isPiece = type === "application/vnd.yt-ump" || PLAYBACK_ONLY.some((name) => url.searchParams.has(name));
    if (!whole && isPiece) return null;
    type = (url.searchParams.get("mime") ?? type).split(";")[0].trim().toLowerCase();
    size = whole ?? size;
  } else {
    if (isSegment(url, type) && !PLAYLIST_TYPES.has(type)) return null;
    const given = givenName(responseHeaders);
    const isList = PLAYLIST_PATH.test(url.pathname) || PLAYLIST_PATH.test(given) || (hintsPlaylist(url) && !(size > LARGEST_PLAYLIST));
    if (PLAYLIST_TYPES.has(type) || (GENERIC_TYPES.has(type) && isList)) {
      return { url: wholeAddress(address), kind: "playlist", type, size: null };
    }
    if (FILE_TYPES.has(type)) {
      type = typeByEnding(url.pathname);
      if (!type && !SEGMENT_PATH.test(given)) {
        type = typeByEnding(given);
        name = type && given;
      }
    }
  }

  const kind = kindOf(type);
  if (!kind || (size !== null && size < SMALLEST_MEDIA)) return null;
  return { url: wholeAddress(address), kind, type, size, ...(name && { name }) };
}

/** What the address of a player in a page offers, in the form of `classify`, or null. */
export function classifySource(address, isAudio, isPlaylist = false) {
  const url = parse(address);
  if (!url || !isWeb(address) || isSegment(url, "")) return null;
  if (isPlaylist || PLAYLIST_PATH.test(url.pathname) || hintsPlaylist(url)) return { url: wholeAddress(address), kind: "playlist", type: "", size: null };
  const type = isPlayback(url) ? (url.searchParams.get("mime") ?? "") : typeByEnding(url.pathname);
  return { url: wholeAddress(address), kind: kindOf(type) ?? (isAudio ? "audio" : "video"), type, size: null };
}

/** Whether an answer shows that a video plays, also when it gives no file: YouTube asks with POST for mixed pieces. */
export function showsMedia({ url: address, method, statusCode, responseHeaders }) {
  if ((method !== "GET" && method !== "POST") || (statusCode !== 200 && statusCode !== 206)) return false;
  const url = parse(address);
  if (!url) return false;
  if (isPlayback(url)) return true;
  if (method === "POST") return isOnSite(url.hostname, YOUTUBE) && url.pathname === "/youtubei/v1/player";
  const type = contentType(responseHeaders);
  return type.startsWith("video/") || isSegment(url, type);
}

const YOUTUBE = ["youtube.com", "youtube-nocookie.com", "youtu.be"];
const YOUTUBE_ID = /^[\w-]{11}$/;
// These have the length of an id.
const NO_YOUTUBE_ID = new Set(["videoseries", "live_stream"]);

function isOnSite(host, sites) {
  return sites.some((site) => host === site || host.endsWith(`.${site}`));
}

function youTubePage({ hostname, pathname, searchParams }) {
  const [, first, second] = pathname.split("/");
  const id = isOnSite(hostname, ["youtu.be"])
    ? first
    : first === "watch"
      ? searchParams.get("v")
      : ["shorts", "embed", "live", "v"].includes(first)
        ? second
        : null;
  if (!id || !YOUTUBE_ID.test(id) || NO_YOUTUBE_ID.has(id)) return null;
  return { id, url: `https://www.youtube.com/${first === "shorts" ? "shorts/" : "watch?v="}${id}` };
}

/** A rule for sites that have the video in the path. The first group that matches is its id. */
function byPath(pattern, parameter) {
  return ({ hostname, pathname, searchParams }) => {
    const match = pattern.exec(pathname);
    if (!match) return null;
    const value = parameter && searchParams.get(parameter);
    const query = value && /^\w+$/.test(value) ? `?${parameter}=${value}` : "";
    return { id: match.slice(1).find(Boolean) + query, url: `https://${hostname}${match[0]}${query}` };
  };
}

function facebookPage(url) {
  const id = url.searchParams.get("v") ?? "";
  if (/^\/watch(\/live)?\/?$/.test(url.pathname)) return /^\d+$/.test(id) ? { id, url: `https://${url.hostname}/watch?v=${id}` } : null;
  return byPath(/^\/(?:reel\/(\d+)|[^/]+\/videos\/(?:[^/]+\/)?(\d+))(?=\/|$)/)(url);
}

const X = ["x.com", "twitter.com"];

/** `sure` is false where many pages have no video. The first rule for a host counts. */
const VIDEO_SITES = [
  { hosts: YOUTUBE, sure: true, find: youTubePage },
  { hosts: ["player.vimeo.com"], sure: true, find: byPath(/^\/video\/(\d+)(?=\/|$)/, "h") },
  {
    hosts: ["vimeo.com"],
    sure: true,
    find: byPath(/^\/(?:channels\/[\w-]+\/|groups\/[\w-]+\/videos\/)?(\d+)(?:\/[0-9a-f]{6,})?(?=\/|$)/),
  },
  { hosts: ["clips.twitch.tv"], sure: true, find: byPath(/^\/(?!embed(?:\/|$))([\w-]+)(?=\/|$)/) },
  { hosts: ["twitch.tv"], sure: true, find: byPath(/^\/(?:videos\/(\d+)|\w+\/clip\/([\w-]+))(?=\/|$)/) },
  { hosts: ["tiktok.com"], sure: true, find: byPath(/^\/@[\w.-]*\/video\/(\d+)(?=\/|$)/) },
  { hosts: ["bilibili.com"], sure: true, find: byPath(/^\/video\/(\w+)(?=\/|$)/, "p") },
  { hosts: ["dailymotion.com"], sure: true, find: byPath(/^\/(?:embed\/)?video\/(\w+)(?=\/|$)/) },
  { hosts: X, sure: false, find: byPath(/^\/\w+(?:\/web)?\/status\/(\d+)(?=\/|$)/) },
  { hosts: ["facebook.com"], sure: false, find: facebookPage },
  { hosts: ["instagram.com"], sure: false, find: byPath(/^\/(?:[\w.]+\/)?(?:reels?|p)\/(?!audio\/)([\w-]+)(?=\/|$)/) },
  { hosts: ["reddit.com"], sure: false, find: byPath(/^\/(?:(?:r|user)\/[\w-]+\/)?comments\/(\w+)(?=\/|$)/) },
];

/** The clean address of a page that is about one video: `{id, url, sure}`, or null. */
export function videoPage(address) {
  const url = parse(address);
  if (!url || !isWeb(address)) return null;
  const site = VIDEO_SITES.find(({ hosts }) => isOnSite(url.hostname, hosts));
  const page = site?.find(url);
  return page ? { id: `${site.hosts[0]} ${page.id}`, url: page.url, sure: site.sure } : null;
}

// Files of googlevideo with picture and sound together. All others have only one of them.
const COMPLETE_FORMATS = new Set(["17", "18", "22", "36", "37", "38", "43", "44", "45", "46", "59", "78"]);

/** The format of a googlevideo file with only the picture or only the sound, or null. */
export function partFormat(address) {
  const url = parse(address);
  if (!url || !isPlayback(url)) return null;
  const format = url.searchParams.get("itag") ?? "";
  return COMPLETE_FORMATS.has(format) ? null : format;
}

/** The post of a timeline on X that a page says a video belongs to: `{url, author}`, or null. */
export function postOnX(address, tabUrl) {
  const [post, tab] = [parse(address), parse(tabUrl)];
  if (!post || post.origin !== tab?.origin || !isOnSite(tab.hostname, X)) return null;
  const page = videoPage(address);
  return page && { url: page.url, author: post.pathname.split("/")[1] };
}

/** Whether a file is only a part of what the page of its video gives: picture or sound of YouTube, a playlist of X. */
export function belongsToPage(address, pages) {
  if (partFormat(address) !== null) return pages.some(isYouTube);
  return isOnSite(parse(address)?.hostname ?? "", ["video.twimg.com", "pscp.tv"]) && pages.some((page) => isOnSite(parse(page)?.hostname ?? "", X));
}

export function isYouTube(address) {
  return isOnSite(parse(address)?.hostname ?? "", YOUTUBE);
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
  const last = parse(address)?.pathname.replace(/\/+$/, "").split("/").pop() ?? "";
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
