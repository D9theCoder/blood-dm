import { fileName, nameInAddress } from "./rules.js";

export const APP_WORDS = {
  ready: "Ready",
  closed: "Closed. It opens when you download something.",
  not_installed: "blood-dm is not installed on this PC",
};

const REASON_WORDS = {
  not_installed: "blood-dm is not installed on this PC.",
  not_running: "blood-dm did not open. Try again.",
  not_started: "blood-dm did not open. Try again.",
  busy: "blood-dm is busy. Try again soon.",
  bad_address: "blood-dm cannot use this link.",
  too_old: "Update blood-dm, then try again.",
  slow: "This takes too long. Try again soon.",
  none: "No downloadable files or media found here.",
  gone: "The page changed. Load it again, then try once more.",
};

const EXTENSIONS = {
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "audio/mp4": ".m4a",
  "audio/webm": ".webm",
  "audio/mpeg": ".mp3",
};

const KIND_WORDS = {
  archive: "Archive",
  program: "Program",
  document: "Document",
  image: "Image",
  audio: "Sound",
  video: "Video",
  file: "File",
};

export const fileKindWords = (kind) => KIND_WORDS[kind] ?? KIND_WORDS.file;

export function reasonWords(reason) {
  return REASON_WORDS[reason] ?? "This did not work. Try again.";
}

export function sizeWords(bytes) {
  const units = ["KB", "MB", "GB", "TB"];
  let size = bytes / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit++;
  }
  const number = size < 10 ? Math.floor(size * 10) / 10 : Math.floor(size);
  return `${number} ${units[unit]}`;
}

const SIZE_UNITS = { KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 };

/** Parses an approximate formatted size like `~1.2 GB` inside a picker label into bytes, or 0. */
export function approxBytes(text) {
  const match = /~(\d+(?:\.\d+)?)\s*(KB|MB|GB|TB)\b/.exec(String(text ?? ""));
  if (!match) return 0;
  return Math.round(Number(match[1]) * SIZE_UNITS[match[2]]);
}

/** The codec families that yt-dlp names. The first codec of a stream decides its family. */
const CODEC_FAMILIES = [
  ["avc", "H.264"],
  ["hvc", "HEVC"],
  ["hev", "HEVC"],
  ["dvh", "HEVC"],
  ["dva", "HEVC"],
  ["vp09", "VP9"],
  ["vp9", "VP9"],
  ["vp8", "VP8"],
  ["av01", "AV1"],
  ["mp4v", "MPEG-4"],
];

/** The family of the first codec in a yt-dlp codec string, such as "AV1". Unknown codecs have no words. */
export function codecWords(codecs) {
  const first = typeof codecs === "string" ? (codecs.split(",")[0] ?? "").trim().toLowerCase() : "";
  for (const [prefix, family] of CODEC_FAMILIES) if (first.startsWith(prefix)) return family;
  return "";
}

function pictureWords({ height, frame_rate: rate }) {
  if (!(height > 0)) return "Video";
  const fps = rate >= 45 ? Math.round(rate) : 0;
  return `${Math.round(height)}p${fps || ""}`;
}

/** The short note on a picture that says whether it brings its own sound: "with sound" or "video only". */
export function videoTagWords(format) {
  return format.sound === true ? "with sound" : "video only";
}

/** The label of a picture stream: "2160p60 · MP4 (AV1) · ~1.2 GB · video only". Unknown parts are left out. */
export function formatVideoWords(format, { tag = false } = {}) {
  const parts = [pictureWords(format)];
  const container = typeof format.ext === "string" && format.ext ? format.ext.toUpperCase() : "";
  const codec = codecWords(format.codecs);
  const kind = container && codec ? `${container} (${codec})` : container || codec;
  if (kind) parts.push(kind);
  if (format.size_bytes > 0) parts.push(`~${sizeWords(format.size_bytes)}`);
  if (tag) parts.push(videoTagWords(format));
  return parts.join(" · ");
}

/** Bits per second as a short bitrate, such as "129 kbps" or "4.5 Mbps". Unknown bitrates have no words. */
export function bitrateWords(bandwidth) {
  if (typeof bandwidth !== "number" || !Number.isFinite(bandwidth) || !(bandwidth > 0)) return "";
  const kbps = bandwidth / 1000;
  if (kbps >= 999.5) return `${Math.round(kbps / 100) / 10} Mbps`;
  if (kbps >= 10) return `${Math.round(kbps)} kbps`;
  return `${Math.round(kbps * 10) / 10} kbps`;
}

/** The label of a sound stream: "English · M4A · 129 kbps · ~5 MB". The language is shown only when pages have several. */
export function formatSoundWords(format, { language = false } = {}) {
  const parts = [];
  const name = typeof format.language === "string" ? format.language.trim() : "";
  if (language && name) parts.push(name);
  if (typeof format.ext === "string" && format.ext) parts.push(format.ext.toUpperCase());
  const bitrate = bitrateWords(format.bandwidth);
  if (bitrate) parts.push(bitrate);
  if (format.size_bytes > 0) parts.push(`~${sizeWords(format.size_bytes)}`);
  return parts.length > 0 ? parts.join(" · ") : "Audio";
}

/** The kind of a file as its ending, such as "MP4". */
export function endingOf({ url, type, name, ext }) {
  if (ext) return ext.toUpperCase();
  const own = /\.(\w{2,4})$/.exec(name ?? fileName(url))?.[1] ?? "";
  return (EXTENSIONS[type]?.slice(1) ?? own).toUpperCase();
}

/** The short sign before the name of a file, such as "TAR.GZ". */
export function badgeWords({ ext }) {
  return ext ? ext.toUpperCase() : "FILE";
}

export function kindWords({ kind, fileKind, size }) {
  if (kind === "page") return "Video page";
  const word = KIND_WORDS[kind === "file" ? fileKind : kind] ?? "Video";
  return size ? `${word}, ${sizeWords(size)}` : word;
}

/** The last part of an address without an ending, such as "videoplayback", is no name of a file. */
function ownName({ kind, url, name: given }) {
  const name = given ?? fileName(url);
  return kind !== "playlist" && kind !== "page" && /.\.\w{1,5}$/.test(name) ? name : null;
}

/** Sites put a number of messages and their own name around the title of the video. */
function videoTitle(title) {
  return title?.replace(/^\(\d+\+?\)\s+/, "").replace(/ - YouTube( Music)?$/, "").trim();
}

export function nameWords(entry, title) {
  if (entry.post) return `Post by @${entry.post}`;
  if (entry.kind === "page") return videoTitle(title) || new URL(entry.url).hostname;
  if (entry.kind === "file") return entry.name || nameInAddress(entry.url) || entry.label || fileName(entry.url) || new URL(entry.url).hostname;
  return ownName(entry) ?? (title || new URL(entry.url).hostname);
}

export function nameForApp(entry, title) {
  // The title of a timeline says nothing about one post in it. The app finds a name itself.
  if (entry.post) return null;
  if (entry.kind === "page") return videoTitle(title) || null;
  if (entry.kind === "file") return entry.name || nameInAddress(entry.url) || null;
  const own = ownName(entry);
  if (own || !title) return own;
  if (entry.kind === "playlist") return title;
  const extension = EXTENSIONS[entry.type];
  return extension ? title + extension : null;
}
