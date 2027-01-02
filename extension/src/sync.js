import { CHANGED, readSettings, settingsTime } from "./settings.js";

const AFTER = "syncAfter";
const AFTER_ANSWER = 3000;
// To ask a closed app starts a program each time.
const AFTER_SILENCE = 60_000;
const TYPING = 400;
const LARGEST_SMALLEST = 1_000_000;

function encodeSiteRules(siteRules) {
  if (!siteRules || typeof siteRules !== "object" || Array.isArray(siteRules)) return "";
  const entries = Object.entries(siteRules).sort(([a], [b]) => a.localeCompare(b));
  return entries.length > 0 ? JSON.stringify(Object.fromEntries(entries)) : "";
}

function decodeSiteRules(text) {
  if (typeof text !== "string" || !text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const clean = {};
    for (const [host, rule] of Object.entries(parsed)) {
      if (host === "__proto__" || host === "constructor" || host === "prototype") continue;
      if (rule && typeof rule === "object" && !Array.isArray(rule)) clean[host] = rule;
    }
    return clean;
  } catch {
    return null;
  }
}

function toApp(settings, changed) {
  const { takeOver, floatingButton, smallerThan, notFrom, hiddenOn, skipExtensions, siteRules } = settings;
  return {
    changed,
    take_over: takeOver,
    floating_button: floatingButton,
    smaller_than: Math.min(LARGEST_SMALLEST, Math.max(0, Number(smallerThan) || 0)),
    not_from: notFrom,
    hidden_on: hiddenOn,
    skip_extensions: typeof skipExtensions === "string" ? skipExtensions : "",
    site_rules: encodeSiteRules(siteRules),
  };
}

/** Null when the answer holds no settings. */
function fromApp(answer) {
  const { changed, take_over, floating_button, smaller_than, not_from, hidden_on, skip_extensions, site_rules } = answer ?? {};
  const isRight =
    Number.isSafeInteger(changed) &&
    [take_over, floating_button].every((one) => typeof one === "boolean") &&
    Number.isFinite(smaller_than) &&
    [not_from, hidden_on].every((one) => typeof one === "string") &&
    (skip_extensions === undefined || typeof skip_extensions === "string") &&
    (site_rules === undefined || typeof site_rules === "string");
  if (!isRight) return null;
  const decodedRules = site_rules === undefined ? undefined : decodeSiteRules(site_rules);
  if (decodedRules === null) return null;
  return {
    [CHANGED]: changed,
    takeOver: take_over,
    floatingButton: floating_button,
    smallerThan: smaller_than,
    notFrom: not_from,
    hiddenOn: hidden_on,
    ...(skip_extensions !== undefined && { skipExtensions: skip_extensions }),
    ...(decodedRules !== undefined && { siteRules: decodedRules }),
  };
}

/** Keeps the settings that the app shows too the same on both sides. The newer change wins. */
export class Sync {
  #browser;
  #app;
  #asking = null;
  #again = false;
  #waits = false;

  constructor(browser, app) {
    this.#browser = browser;
    this.#app = app;
  }

  /** For moments that come often: asks only when the last answer is some time ago. */
  async soon() {
    const { [AFTER]: after = 0 } = await this.#browser.storage.session.get(AFTER);
    if (this.#browser.now() >= after || this.#asking) await this.run();
  }

  /** Somebody changed a setting here. A text comes letter by letter. */
  async changed() {
    if (this.#waits) return;
    this.#waits = true;
    await this.#browser.wait(TYPING);
    this.#waits = false;
    await this.run();
  }

  run() {
    if (this.#asking) {
      this.#again = true;
      return this.#asking;
    }
    this.#asking = this.#askUntilSame().finally(() => (this.#asking = null));
    return this.#asking;
  }

  async #askUntilSame() {
    do {
      this.#again = false;
      const answered = await this.#ask().catch(() => false);
      const after = this.#browser.now() + (answered ? AFTER_ANSWER : AFTER_SILENCE);
      await this.#browser.storage.session.set({ [AFTER]: after });
      if (!answered) return;
    } while (this.#again);
  }

  async #ask() {
    const { local } = this.#browser.storage;
    const mine = await settingsTime(this.#browser);
    const sent = toApp(await readSettings(this.#browser), mine);
    const theirs = fromApp(await this.#app.syncSettings(sent));
    if (!theirs) return false;
    if ((await settingsTime(this.#browser)) !== mine) {
      this.#again = true;
      return true;
    }
    const isSame = JSON.stringify(theirs) === JSON.stringify(fromApp(sent));
    if (theirs[CHANGED] >= mine && !isSame) await local.set(theirs);
    return true;
  }
}
