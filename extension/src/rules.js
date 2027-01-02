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
/** The same lists as in the app. `overlay.js` has its own copy, because it cannot import. */
const ENDINGS = {
  archive: "zip zipx rar 7z tar gz tgz bz2 tbz2 xz txz zst lz4 lzma cab iso img",
  program: "exe msi msix msixbundle appx appxbundle apk xapk dmg pkg deb rpm appimage jar bat ps1",
  document: "pdf epub mobi azw3 doc docx xls xlsx ppt pptx odt ods odp rtf csv tsv txt md djvu srt vtt ass",
  image: "jpg jpeg png gif webp avif bmp tif tiff svg ico heic",
  audio: "mp3 m4a aac flac wav ogg oga opus wma",
  video: "mp4 m4v mkv webm mov avi wmv flv mpg mpeg ogv 3gp ts",
  file: "bin torrent psd ttf otf",
};
const KIND_BY_ENDING = new Map(Object.entries(ENDINGS).flatMap(([kind, list]) => list.split(" ").map((ext) => [ext, kind])));
export const FILE_KINDS = new Set(Object.keys(ENDINGS));
/** Types of files that browsers save and do not show, except PDF. */
const ENDING_BY_TYPE = new Map(Object.entries({
  "application/zip": "zip",
  "application/x-zip-compressed": "zip",
  "application/x-7z-compressed": "7z",
  "application/vnd.rar": "rar",
  "application/x-rar-compressed": "rar",
  "application/x-tar": "tar",
  "application/gzip": "gz",
  "application/x-gzip": "gz",
  "application/x-bzip2": "bz2",
  "application/x-xz": "xz",
  "application/zstd": "zst",
  "application/vnd.ms-cab-compressed": "cab",
  "application/x-iso9660-image": "iso",
  "application/x-msdownload": "exe",
  "application/x-msdos-program": "exe",
  "application/vnd.microsoft.portable-executable": "exe",
  "application/x-msi": "msi",
  "application/vnd.android.package-archive": "apk",
  "application/x-apple-diskimage": "dmg",
  "application/vnd.debian.binary-package": "deb",
  "application/x-debian-package": "deb",
  "application/x-rpm": "rpm",
  "application/x-redhat-package-manager": "rpm",
  "application/java-archive": "jar",
  "application/pdf": "pdf",
  "application/epub+zip": "epub",
  "application/x-mobipocket-ebook": "mobi",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.oasis.opendocument.text": "odt",
  "application/vnd.oasis.opendocument.spreadsheet": "ods",
  "application/vnd.oasis.opendocument.presentation": "odp",
  "application/rtf": "rtf",
  "text/csv": "csv",
  "application/x-bittorrent": "torrent",
}));
const FRAMES = ["main_frame", "sub_frame"];
const HTML = new Set(["text/html", "application/xhtml+xml"]);
/** Parts of the browser itself, which it installs. */
const EXTENSION_TYPES = new Set(["application/x-chrome-extension", "application/x-xpinstall"]);
// These endings are mostly the pages or the parts of a site. Only the server or a `download` attribute makes them a file.
const UNSURE = new Set(["ts", "md", "txt"]);
const NAME_PARAMETERS = new Set(["filename", "file_name", "file", "fname", "download", "response-content-disposition", "rscd"]);
// Some sites name every answer of their scripts like this, so that no browser runs it.
const NO_NAMES = /^(f|json|response|api|data)\.(txt|bin|json)$/i;
const SCRIPT_TYPE = /json|javascript|^text\/(plain|css|xml)$|^application\/(xml|x-protobuf|grpc)/;
const LONGEST_NAME = 255;
/**
 * The endings that a browser puts in the place of the real one, because the server called the file by a common type.
 * Firefox on Linux takes the first one that the system lists for a type, and for JavaScript that is `es`.
 */
const ENDINGS_OF_BROWSER = new Map(Object.entries({
  "text/plain": ["txt"],
  "text/html": ["html", "htm"],
  "text/xml": ["xml"],
  "application/xml": ["xml"],
  "application/json": ["json"],
  "text/javascript": ["js", "es"],
  "application/javascript": ["js", "es"],
  "text/css": ["css"],
}));
/** Programs that send a file. Their own ending says nothing about it. */
const SCRIPT_ENDINGS = new Set(["php", "phtml", "asp", "aspx", "ashx", "jsp", "jspx", "cgi", "do", "action", "cfm"]);
/** Files that never have an ending. */
const BARE_NAMES = new Set(
  "makefile gnumakefile dockerfile containerfile jenkinsfile vagrantfile gemfile rakefile procfile brewfile justfile pipfile license licence copying notice readme authors contributors changelog changes todo codeowners pkgbuild kconfig kbuild md5sums sha1sums sha256sums sha512sums".split(" "),
);
/** Types that Firefox shows in the tab, or plays there. It also shows most kinds of text. */
const SHOWN_TYPE = /^(text|image|audio|video|multipart)\/|\+(xml|json)$|^application\/(xml|json|pdf|ogg|(x-)?(java|ecma)script|http-index-format)$/;
const PAGE_TYPE = /^(text|video|audio|image)\/|^application\/(xhtml\+xml|xml|json|pdf)$/;

export const SMALLEST_MEDIA = 500 * 1024;

export function parse(address, page) {
  try {
    return new URL(address, page);
  } catch {
    return null;
  }
}

/** The site whose page made a file. `URL` itself knows none for `filesystem:` addresses. */
export function madeOrigin(address) {
  return parse(address.replace(/^filesystem:/i, ""))?.origin ?? "";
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

function decoded(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
}

/** Only the name: a server or a page can put folders before it. */
export function plainName(text) {
  return text.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(-LONGEST_NAME);
}

/** The ending and the kind of a file with this name: `{ext, kind}`. `ext` is "" when the ending is no known one. */
export function kindOfName(name) {
  const ext = /\.(tar\.(?:gz|xz|bz2|zst)|\w+)$/i.exec(name)?.[1].toLowerCase() ?? "";
  if (ext.startsWith("tar.")) return { ext, kind: "archive" };
  return KIND_BY_ENDING.has(ext) ? { ext, kind: KIND_BY_ENDING.get(ext) } : { ext: "", kind: "file" };
}

const isFileName = (name) => /[^.]\.\w+$/.test(name) && kindOfName(name).ext !== "";

/** The name of the file in an address, or "" when the address does not look like one. */
export function nameInAddress(address) {
  const url = parse(address);
  if (!url || /\.html?$/i.test(url.pathname)) return "";
  // These show the file inside a page.
  if (/(^|\.)git(hub|lab)\.com$/.test(url.hostname) && url.pathname.includes("/blob/") && !url.searchParams.has("raw")) return "";
  const [last = "", before = ""] = url.pathname.split("/").filter(Boolean).map((part) => decoded(part) ?? part).reverse();
  const inPath = /^download$/i.test(last) ? before : last;
  if (isFileName(inPath) && !/^\w+:/.test(inPath)) return plainName(inPath);
  for (const [key, value] of url.searchParams) {
    if (!NAME_PARAMETERS.has(key.toLowerCase())) continue;
    const name = plainName(/^\s*(attachment|inline)\b/i.test(value) ? nameInDisposition(value) : value);
    if (isFileName(name)) return name;
  }
  return "";
}

/** The name that the server gives the file, or "". */
function givenName(headers) {
  return nameInDisposition(headerValue(headers, "content-disposition"));
}

function nameInDisposition(text) {
  const coded = decoded(/;\s*filename\*\s*=\s*"?[\w-]+'[\w-]*'([^;\s"]+)/i.exec(text)?.[1] ?? "");
  if (coded) return plainName(coded);
  const [, quoted, bare] = /;\s*filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;\s]+))/i.exec(text) ?? [];
  // Some servers send a whole Windows path, so a backslash before a letter is no escape.
  const name = quoted?.replace(/\\(["\\])/g, "$1") ?? bare ?? "";
  return plainName(decoded(name) ?? name);
}

function kindOf(type) {
  return type.startsWith("video/") ? "video" : type.startsWith("audio/") ? "audio" : null;
}

function isSegment(url, type) {
  return SEGMENT_TYPES.has(type) || SEGMENT_PATH.test(url.pathname);
}

function isAttachment(headers) {
  return /^\s*attachment/i.test(headerValue(headers, "content-disposition"));
}

/** `{url, kind: "file", fileKind, ext, type, size, name}` for a response that is a file to keep and not a part of the page, or null. */
function classifyFile({ url, type: place, statusCode, responseHeaders }) {
  const type = contentType(responseHeaders);
  const given = givenName(responseHeaders);
  if (EXTENSION_TYPES.has(type)) return null;
  if (isAttachment(responseHeaders)) {
    if (HTML.has(type) && !given) return null;
    if (!FRAMES.includes(place) && SCRIPT_TYPE.test(type) && (!given || NO_NAMES.test(given))) return null;
  } else {
    if (![...FRAMES, "other"].includes(place)) return null;
    const isPlain = FILE_TYPES.has(type);
    if (!isPlain && !ENDING_BY_TYPE.has(type)) return null;
    const { ext, kind } = kindOfName(given || nameInAddress(url));
    if (isPlain && (!["archive", "program", "document"].includes(kind) || UNSURE.has(ext))) return null;
  }
  const name = given || nameInAddress(url);
  const known = kindOfName(name);
  const ext = known.ext || (ENDING_BY_TYPE.get(type) ?? "");
  const fileKind = KIND_BY_ENDING.get(ext) ?? known.kind;
  return { url: withoutFragment(url), kind: "file", fileKind, ext, type, size: totalSize(statusCode, responseHeaders) || null, name };
}

/** What a response says of its file. `size` is null for a packed answer, because that does not say how long the file is. */
export function describeAnswer({ statusCode, responseHeaders }) {
  const isPacked = headerValue(responseHeaders, "content-encoding") !== "";
  const size = isPacked ? null : totalSize(statusCode, responseHeaders);
  return { name: givenName(responseHeaders), type: contentType(responseHeaders), size, isPacked, isAttachment: isAttachment(responseHeaders) };
}

const endingAt = (name) => {
  const at = name.lastIndexOf(".");
  // `v1.2` has no ending.
  return at > 0 && /^\.[\w~+-]*[a-z][\w~+-]*$/i.test(name.slice(at)) ? at : name.length;
};

/**
 * The name for a file that the server gave none. Browsers call `a.ini` from the server `a.txt` when it comes as plain text,
 * and put a number behind a name that they have already. The address still has the real one.
 */
export function realName(name, address, type) {
  const own = plainName(fileName(address));
  const shown = name.replace(/ ?\(\d+\)(?=(\.[^.]*)?$)/, "");
  if (!own || shown === own) return name;
  const [at, ownAt] = [endingAt(shown), endingAt(own)];
  const ownEnding = own.slice(ownAt + 1).toLowerCase();
  // Chromium takes the dot of `.gitignore` away, and Firefox makes `Untitled.gitignore` of it.
  const isRenamed = (whole) => [whole, whole.replace(/^\./, ""), whole.replace(/^\./, "_")].includes(shown.slice(0, at));
  if (own.startsWith(".") && (isRenamed(own) || own.slice(1) === shown.replace(/^_/, "") || (ownEnding === "" && shown.slice(at) === own))) return own;
  if (!ENDINGS_OF_BROWSER.get(type)?.includes(shown.slice(at + 1).toLowerCase())) return name;
  if (ownEnding) return !SCRIPT_ENDINGS.has(ownEnding) && isRenamed(own.slice(0, ownAt)) ? own : name;
  return BARE_NAMES.has(own.toLowerCase()) && isRenamed(own) ? own : name;
}

/** Whether Firefox saves this answer and does not show it, so that the app can have it instead. */
export function isFileAnswer({ url, type: place, method, statusCode, responseHeaders }) {
  if (method !== "GET" || statusCode !== 200 || !FRAMES.includes(place)) return false;
  const type = contentType(responseHeaders);
  if (!isForApp(type, [url])) return false;
  if (isAttachment(responseHeaders)) return true;
  if (type === "" || type === "application/pdf" || PLAYLIST_TYPES.has(type)) return false;
  // Firefox can show a PDF that has the type of a plain file.
  if (FILE_TYPES.has(type)) return kindOfName(nameInAddress(url)).ext !== "pdf";
  return ENDING_BY_TYPE.has(type) || !SHOWN_TYPE.test(type);
}

/** Whether the address is one of a file that a page made itself. Only the browser can read it. */
export function isMade(address) {
  return /^(blob|data|filesystem):/i.test(address);
}

/** Whether the app can have a download of this type and with these addresses at all. */
export function isForApp(type, addresses) {
  return !EXTENSION_TYPES.has(type) && (addresses.every(isWeb) || addresses.every(isMade));
}

/** Whether browsers show a file of this type as a page, so that somebody can also save it from there. */
export function isPageType(type) {
  return HTML.has(type) || type === "multipart/related";
}

/** What a response offers: `{url, kind, type, size}` with kind "playlist", "video", "audio" or "file", or null. */
export function classify(details) {
  if (details.method !== "GET" || (details.statusCode !== 200 && details.statusCode !== 206)) return null;
  const media = classifyMedia(details);
  if (media === undefined || (media === null && isAttachment(details.responseHeaders))) return classifyFile(details);
  return media;
}

/** Undefined when the response is no media at all, null for a part or a piece that is too small. */
function classifyMedia({ url: address, statusCode, responseHeaders }) {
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
  if (!kind) return undefined;
  if (size !== null && size < SMALLEST_MEDIA) return null;
  if (!name && isAttachment(responseHeaders)) name = givenName(responseHeaders);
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
  { hosts: ["bsky.app"], sure: false, find: byPath(/^\/profile\/[\w.:-]+\/post\/([\w-]+)(?=\/|$)/) },
  { hosts: ["threads.net", "threads.com"], sure: false, find: byPath(/^\/@[\w.-]+\/post\/([\w-]+)(?=\/|$)/) },
];

/** The clean address of a page that is about one video: `{id, url, sure}`, or null. */
export function videoPage(address) {
  const url = parse(address);
  if (!url || !isWeb(address)) return null;
  const site = VIDEO_SITES.find(({ hosts }) => isOnSite(url.hostname, hosts));
  const page = site?.find(url);
  return page ? { id: `${site.hosts[0]} ${page.id}`, url: page.url, sure: site.sure } : null;
}

/** Returns a clean YouTube playlist URL when `address` carries a non-mix `&list=` parameter, else `""`. */
export function playlistUrl(address) {
  const url = parse(address);
  if (!url || !isWeb(address) || !isOnSite(url.hostname, YOUTUBE)) return "";
  const list = url.searchParams.get("list") ?? "";
  if (!/^[A-Za-z0-9_-]{10,128}$/.test(list)) return "";
  // Radio/auto-mix playlists (`RD...`) on watch pages are infinite mixes, not explicit playlists.
  if (url.pathname !== "/playlist" && /^RD/i.test(list)) return "";
  return `https://www.youtube.com/playlist?list=${list}`;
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

const SOCIAL_FEED_HOSTS = [...X, "reddit.com", "instagram.com", "facebook.com", "tiktok.com", "bsky.app", "threads.net", "threads.com"];

/** The post of a social feed (X, Reddit, Instagram, Facebook, TikTok, Bluesky, Threads) that a video belongs to, or null. */
export function socialPost(address, tabUrl) {
  const [post, tab] = [parse(address), parse(tabUrl)];
  if (!post || !tab || post.origin !== tab.origin || !isOnSite(tab.hostname, SOCIAL_FEED_HOSTS)) return null;
  const page = videoPage(address);
  if (!page) return null;
  const parts = post.pathname.split("/").filter(Boolean);
  let author = "";
  if (isOnSite(tab.hostname, X)) author = parts[0] ?? "";
  else if (isOnSite(tab.hostname, ["reddit.com"])) author = parts[0] === "r" || parts[0] === "user" ? `${parts[0]}/${parts[1] ?? ""}` : "";
  else if (isOnSite(tab.hostname, ["bsky.app"])) author = parts[1] ?? "";
  else if (isOnSite(tab.hostname, ["tiktok.com", "threads.net", "threads.com"])) author = (parts[0] ?? "").replace(/^@/, "");
  return { url: page.url, author };
}

/** The post of a timeline on X that a page says a video belongs to: `{url, author}`, or null. */
export function postOnX(address, tabUrl) {
  const [post, tab] = [parse(address), parse(tabUrl)];
  if (!post || post.origin !== tab?.origin || !isOnSite(tab.hostname, X)) return null;
  return socialPost(address, tabUrl);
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
  if (isAttachment(responseHeaders)) return false;
  const type = contentType(responseHeaders);
  if (ENDING_BY_TYPE.has(type) && type !== "application/pdf") return false;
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
  return decoded(last) ?? last;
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
