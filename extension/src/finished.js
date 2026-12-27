import { pauses } from "./poll.js";
import { isMade, parse, plainName, realName } from "./rules.js";
import { letsAppHave, readSettings } from "./settings.js";

export const FINISHED_ALARM = "finished";
const KEY = "finishing";
/** After this time the alarm asks for the answer of the user, so that the browser can stop this worker. */
const WATCH = 20_000;
const MINUTES = 0.5;
const MOST = 100;
const LONGEST_MADE_ADDRESS = 2000;

/** The app is gone, or it has forgotten the file. Its question is gone too then. */
const OVER = new Set(["unknown", "not_installed", "not_running", "not_started"]);

/** What the app may know of the address of a file that a page made: a `data:` address is the whole file. */
export const madeAddress = (address) => address.replace(/^(data:[^,]*,).*$/is, "$1").slice(0, LONGEST_MADE_ADDRESS);

/**
 * Downloads that only the browser can load. When one is complete, the app moves its file into its own folder and the browser
 * forgets it. Until the app says that it has the file, the browser keeps both the file and the entry.
 *
 * Only `follow` adds a download, and the path always comes from the list of the browser. No page can name one.
 */
export class Finished {
  #browser;
  #app;
  /** By the id of the browser's download: `{url, address, page, isNamed, isFree, isOffered, handoff}`. */
  #jobs = new Map();
  #running = new Set();
  #again = new Set();

  constructor(browser, app) {
    this.#browser = browser;
    this.#app = app;
    this.ready = this.#restore();
    app.waitsFor(() => this.#jobs.size > 0);
  }

  /**
   * The browser goes on with this download. `file` has the address, the page and whether the server gave a name. `isFree`
   * says later whether the app surely has nothing of it: the file must not come twice.
   */
  follow(id, file, isFree) {
    this.#jobs.set(id, { ...file, isFree: false, isOffered: false, handoff: null });
    void isFree.then((is) => this.#begin(id, is)).catch(() => {});
  }

  async #begin(id, isFree) {
    await this.ready;
    const job = this.#jobs.get(id);
    if (!isFree || !job) return this.#forget(id);
    job.isFree = true;
    for (const old of [...this.#jobs.keys()].slice(0, -MOST)) this.#jobs.delete(old);
    await this.#save();
    // A small file is often complete by now.
    return this.#finish(id);
  }

  async changed({ id, state }) {
    await this.ready;
    if (state?.current === "complete") {
      await this.#finish(id);
    } else if (state?.current === "interrupted" && this.#jobs.has(id)) {
      const [item] = await this.#browser.downloads.search({ id });
      if (!item || (item.exists === false && !item.canResume)) await this.#forget(id);
    }
  }

  /** Somebody took the entry out of the browser's list, so the app does not get the file any more. */
  async erased(id) {
    await this.ready;
    const handoff = this.#jobs.get(id)?.handoff ?? null;
    if (!this.#jobs.has(id)) return;
    await this.#forget(id);
    if (handoff !== null) await this.#app.dropHandoff(handoff).catch(() => {});
  }

  /** For the alarm. */
  async check() {
    await this.ready;
    await Promise.all([...this.#jobs.keys()].map((id) => this.#finish(id)));
    await this.#setAlarm();
  }

  async #finish(id) {
    if (this.#running.has(id)) {
      this.#again.add(id);
      return;
    }
    this.#running.add(id);
    try {
      do {
        this.#again.delete(id);
        const job = this.#jobs.get(id);
        if (job?.isFree && !(await this.#goOn(id, job))) await this.#forget(id);
      } while (this.#again.has(id));
    } catch {
      // The file stays in the browser.
      await this.#forget(id).catch(() => {});
    } finally {
      this.#running.delete(id);
    }
  }

  /** False when there is nothing more to do. */
  async #goOn(id, job) {
    const [item] = await this.#browser.downloads.search({ id });
    if (!item) return false;
    // One that failed can go on later.
    if (item.state !== "complete") return true;
    if (job.handoff === null) {
      // This worker ended before it knew the number. A second offer could ask the user twice.
      if (job.isOffered) return false;
      const file = await this.#describe(item, job);
      if (!file) return false;
      job.isOffered = true;
      await this.#save();
      job.handoff = await this.#app.offerFile(file);
      if (!this.#jobs.has(id)) {
        await this.#app.dropHandoff(job.handoff);
        return false;
      }
      await this.#save();
      return this.#watch(id, job);
    }
    return !(await this.#isDecided(id, job));
  }

  /** Null when the app may not have it. The settings can have changed, and only now the size is sure. */
  async #describe(item, { url, address, page, isNamed }) {
    const size = Number.isInteger(item.fileSize) && item.fileSize >= 0
      ? item.fileSize
      : Number.isInteger(item.totalBytes) && item.totalBytes > 0
        ? item.totalBytes
        : undefined;
    if (size === undefined || !item.filename || item.exists === false || item.byExtensionId) return null;
    const site = isMade(url) ? (parse(url)?.origin ?? "") : url;
    if (!letsAppHave(await readSettings(this.#browser), size, [page, site, address])) return null;
    const name = plainName(item.filename);
    const mime = item.mime ?? "";
    return {
      path: item.filename,
      url: isMade(url) ? madeAddress(url) : url,
      page_url: page,
      file_name: (isNamed || isMade(url) ? name : realName(name, address, mime)) || null,
      mime,
      size_bytes: size,
    };
  }

  /** Most answers come soon. */
  async #watch(id, job) {
    const end = this.#browser.now() + WATCH;
    for (const pause = pauses(this.#browser); this.#browser.now() < end; ) {
      await pause();
      if (!this.#jobs.has(id) || (await this.#isDecided(id, job))) return false;
    }
    await this.#setAlarm();
    return true;
  }

  /** The entry goes only after the app has moved the file. The file itself is never touched here. */
  async #isDecided(id, { handoff }) {
    const state = await this.#app.handoffState(handoff).catch(({ reason }) => (OVER.has(reason) ? "over" : "waiting"));
    if (state === "taken") {
      await this.#forget(id);
      await this.#browser.downloads.erase({ id }).catch(() => {});
    }
    return state !== "waiting";
  }

  async #setAlarm() {
    const isNeeded = [...this.#jobs.values()].some(({ handoff }) => handoff !== null);
    const { alarms } = this.#browser;
    const isSet = Boolean(await alarms.get(FINISHED_ALARM));
    if (isNeeded && !isSet) await alarms.create(FINISHED_ALARM, { periodInMinutes: MINUTES });
    if (!isNeeded && isSet) await alarms.clear(FINISHED_ALARM);
  }

  async #forget(id) {
    if (this.#jobs.delete(id)) {
      await this.#save();
      if (this.#jobs.size === 0) await this.#setAlarm();
    }
  }

  /** Pages can read `storage.local` through content scripts, so this is only in the memory of the browser. */
  #save() {
    const jobs = [...this.#jobs].filter(([, { isFree }]) => isFree);
    return this.#browser.storage.session.set({ [KEY]: Object.fromEntries(jobs) });
  }

  /** The browser stops this worker while nothing happens. */
  async #restore() {
    const { [KEY]: jobs = {} } = await this.#browser.storage.session.get(KEY);
    // `follow` can have been faster.
    for (const [id, job] of Object.entries(jobs)) if (!this.#jobs.has(Number(id))) this.#jobs.set(Number(id), job);
    for (const id of Object.keys(jobs)) void this.#finish(Number(id));
  }
}
