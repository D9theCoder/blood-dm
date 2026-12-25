import { AppError } from "./app.js";
import { pauses } from "./poll.js";
import { FILE_KINDS, isWeb, kindOfName, nameInAddress, plainName, withoutFragment } from "./rules.js";
import { formatSoundWords, formatVideoWords, sizeWords, videoTagWords } from "./words.js";

const KEEP = 5 * 60_000;
/** The same limit as in `requests.js`: a format id is never longer than this. */
const LONGEST_FORMAT = 1000;
/** So that a page without a video is not asked about again and again. */
const KEEP_NOTHING = 15_000;
const MOST_KEPT = 20;
const MOST_FILES = 40;
/** yt-dlp needs some seconds for a page, and a page can have several players. */
const ANSWER_WITHIN = 90_000;
const TOOL = /^[\w &.-]{1,40}$/;

/** What a menu shows of one quality. Nothing here tells a page an address or a cookie. */
function shown({ label, ext, size_bytes: size, format_id: format }) {
  return { format, label: ext ? `${label} ${ext.toUpperCase()}` : label, words: size > 0 ? `~${sizeWords(size)}` : "" };
}

/** The files that the app found in a page, in the form of the sniffer. */
function filesIn(files) {
  if (!Array.isArray(files)) return [];
  return files
    .filter((one) => typeof one?.url === "string" && isWeb(one.url))
    .slice(0, MOST_FILES)
    .map(({ url, name, ext, kind, size_bytes: size }) => {
      const own = typeof name === "string" ? plainName(name) : "";
      const byName = kindOfName(own || nameInAddress(url));
      return {
        url: withoutFragment(url),
        kind: "file",
        fileKind: FILE_KINDS.has(kind) ? kind : byName.kind,
        ext: typeof ext === "string" && /^[\w.]{1,12}$/.test(ext) ? ext.toLowerCase() : byName.ext,
        type: "",
        size: size > 0 ? size : null,
        name: own,
        headers: null,
        extra: false,
        frame: 0,
      };
    });
}

/** Items of one group kept together, with the groups in the order in which they first appear. */
function grouped(items, keyOf) {
  const keys = [];
  const buckets = new Map();
  for (const item of items) {
    const key = keyOf(item);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = [];
      buckets.set(key, bucket);
      keys.push(key);
    }
    bucket.push(item);
  }
  return keys.flatMap((key) => buckets.get(key));
}

/** The picker of a film: every picture and sound that the app sent, with labels. Null when the answer has none. */
function pickerIn(videos, sounds, canMerge) {
  const listed = (list) =>
    (Array.isArray(list) ? list : [])
      .filter((one) => typeof one?.id === "string" && one.id !== "" && one.id.length <= LONGEST_FORMAT)
      .map((one) => ({ id: one.id, raw: one }));
  const allVideos = listed(videos);
  const allSounds = listed(sounds);
  if (allVideos.length === 0 && allSounds.length === 0) return null;
  const languageOf = (raw) => (typeof raw.language === "string" ? raw.language.trim() : "");
  const heightOf = (raw) => (Number.isFinite(raw.height) && raw.height > 0 ? Math.round(raw.height) : 0);
  const languages = new Set(allSounds.map(({ raw }) => languageOf(raw)).filter(Boolean));
  const byLanguage = languages.size > 1;
  const hasSounds = allSounds.length > 0;
  // Groups tell the dropdowns where a divider goes: a picture tier for Video, a language for Sound.
  // The first item stays first, so the best format is still preselected.
  const videoList = grouped(allVideos, ({ raw }) => heightOf(raw)).map(({ id, raw }) => {
    const text = formatVideoWords(raw, { tag: false });
    const tag = hasSounds ? videoTagWords(raw) : "";
    const height = heightOf(raw);
    return { id, label: tag ? `${text} · ${tag}` : text, text, tag, sound: raw.sound === true, group: height > 0 ? `${height}p` : "Video" };
  });
  const soundList = grouped(allSounds, ({ raw }) => languageOf(raw)).map(({ id, raw }) => {
    const language = languageOf(raw);
    return { id, label: formatSoundWords(raw, { language: byLanguage }), group: language };
  });
  return { videos: videoList, sounds: soundList, canMerge: canMerge !== false };
}

function read({ status, title, qualities, files, needs_tool: tool, error, videos, sounds, can_merge: canMerge }) {
  const needsTool = typeof tool === "string" && TOOL.test(tool) ? tool : "";
  if (status === "error") return { error: "none", words: typeof error === "string" ? error : "", qualities: [], files: [], needsTool, picker: null };
  if (!Array.isArray(qualities)) throw new AppError("failed");
  return {
    title: typeof title === "string" ? title : "",
    qualities: qualities.map(shown),
    files: filesIn(files),
    needsTool,
    picker: pickerIn(videos, sounds, canMerge),
  };
}

/** Asks the app what a video offers. The answers are kept for some minutes, in memory only. */
export class Qualities {
  #browser;
  #app;
  /** By address, the last used at the end. An entry without `until` still waits for its answer. */
  #known = new Map();

  constructor(browser, app) {
    this.#browser = browser;
    this.#app = app;
  }

  /** A good answer that is here already, or null. */
  async cached(key) {
    const known = this.#known.get(key);
    return known?.isGood && known.until > this.#browser.now() ? this.#used(key, known).answer : null;
  }

  /**
   * `about` gives what the app needs for the question. It is called only when the answer is not known.
   * With `background` nobody clicked: an answer without anything counts too, for a short time.
   */
  async find(key, about, { start = false, again = false, background = false, tabId } = {}) {
    const known = this.#known.get(key);
    if (known && known.until === undefined) {
      known.isWanted ||= !background;
      try {
        return await known.answer;
      } catch (error) {
        // That question could not start the app, but a click may.
        if (background || known.start || !start) throw error;
        return this.find(key, about, { start, again, tabId });
      }
    }
    if (known && !again && known.until > this.#browser.now() && (known.isGood || background)) return this.#used(key, known).answer;

    const entry = { start, tabId, isWanted: !background, isGood: false, isStopped: false };
    entry.answer = this.#ask(about, entry, background);
    this.#used(key, entry);
    if (this.#known.size > MOST_KEPT) this.#known.delete(this.#known.keys().next().value);
    try {
      const answer = await entry.answer;
      // A program can be there a minute later, and a page can show its video then.
      const options = answer.picker ? answer.picker.videos.length + answer.picker.sounds.length : 0;
      entry.isGood = options + answer.qualities.length + answer.files.length > 0 && !answer.needsTool;
      entry.until = this.#browser.now() + (entry.isGood ? KEEP : KEEP_NOTHING);
      return answer;
    } catch (error) {
      entry.until = background ? this.#browser.now() + KEEP_NOTHING : 0;
      throw error;
    }
  }

  /** The page of this tab is another one now. A question that nobody waits for ends. */
  forget(tabId) {
    for (const [key, entry] of this.#known) {
      if (entry.tabId !== tabId) continue;
      entry.isStopped = true;
      this.#known.delete(key);
    }
  }

  drop(key) {
    this.#known.delete(key);
  }

  #used(key, entry) {
    this.#known.delete(key);
    this.#known.set(key, entry);
    return entry;
  }

  async #ask(about, entry, background) {
    const question = { ...(await about()), ...(background && { background: true }) };
    const end = this.#browser.now() + ANSWER_WITHIN;
    for (const pause = pauses(this.#browser); ; await pause()) {
      if (entry.isStopped && !entry.isWanted) throw new AppError("gone");
      const answer = await this.#app.probe(question, entry.start);
      if (answer?.status !== "working") return read(answer ?? {});
      if (this.#browser.now() >= end) throw new AppError("slow");
    }
  }
}
