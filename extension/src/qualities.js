import { AppError } from "./app.js";
import { sizeWords } from "./words.js";

const KEEP = 5 * 60_000;
const MOST_KEPT = 20;
const ASK_EVERY = 400;
/** yt-dlp needs some seconds for a page, and a page can have several players. */
const ANSWER_WITHIN = 90_000;
const TOOL = /^[\w &.-]{1,40}$/;

/** What a menu shows of one quality. Nothing here tells a page an address or a cookie. */
function shown({ label, ext, size_bytes: size, format_id: format }) {
  return { format, label: ext ? `${label} ${ext.toUpperCase()}` : label, words: size > 0 ? `~${sizeWords(size)}` : "" };
}

function read({ status, title, qualities, needs_tool: tool, error }) {
  const needsTool = typeof tool === "string" && TOOL.test(tool) ? tool : "";
  if (status === "error") return { error: "none", words: typeof error === "string" ? error : "", qualities: [], needsTool };
  if (!Array.isArray(qualities)) throw new AppError("failed");
  return { title: typeof title === "string" ? title : "", qualities: qualities.map(shown), needsTool };
}

/** Asks the app what a video offers. The answers are kept for some minutes, in memory only. */
export class Qualities {
  #browser;
  #app;
  /** By address. An entry without a time still waits for its answer. */
  #known = new Map();

  constructor(browser, app) {
    this.#browser = browser;
    this.#app = app;
  }

  /** `about` gives what the app needs for the question. It is called only when the answer is not known. */
  async find(url, about, { start = false, again = false } = {}) {
    const known = this.#known.get(url);
    if (known && !again && (known.until === undefined || known.until > this.#browser.now())) return known.answer;
    const entry = { answer: this.#ask(about, start) };
    this.#known.delete(url);
    this.#known.set(url, entry);
    if (this.#known.size > MOST_KEPT) this.#known.delete(this.#known.keys().next().value);
    try {
      const answer = await entry.answer;
      // A program can be there a minute later, and a page can show its video then.
      const isGood = answer.qualities.length > 0 && !answer.needsTool;
      entry.until = isGood ? this.#browser.now() + KEEP : 0;
      return answer;
    } catch (error) {
      if (this.#known.get(url) === entry) this.#known.delete(url);
      throw error;
    }
  }

  async #ask(about, start) {
    const question = await about();
    const end = this.#browser.now() + ANSWER_WITHIN;
    for (;;) {
      const answer = await this.#app.probe(question, start);
      if (answer?.status !== "working") return read(answer ?? {});
      if (this.#browser.now() >= end) throw new AppError("slow");
      await this.#browser.wait(ASK_EVERY);
    }
  }
}
