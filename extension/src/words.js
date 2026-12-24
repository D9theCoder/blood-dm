import { fileName } from "./rules.js";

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
  gone: "The page changed. Play the video again.",
};

const EXTENSIONS = {
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "audio/mp4": ".m4a",
  "audio/webm": ".webm",
  "audio/mpeg": ".mp3",
};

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

export function kindWords({ kind, size }) {
  const word = kind === "audio" ? "Sound" : "Video";
  return size ? `${word}, ${sizeWords(size)}` : word;
}

/** The last part of an address without an ending, such as "videoplayback", is no name of a file. */
function ownName({ kind, url }) {
  const name = fileName(url);
  return kind !== "playlist" && /.\.\w{1,5}$/.test(name) ? name : null;
}

export function nameWords(entry, title) {
  return ownName(entry) ?? (title || new URL(entry.url).hostname);
}

export function nameForApp(entry, title) {
  const own = ownName(entry);
  if (own || !title) return own;
  if (entry.kind === "playlist") return title;
  const extension = EXTENSIONS[entry.type];
  return extension ? title + extension : null;
}
