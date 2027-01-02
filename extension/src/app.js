import { isFirefox } from "./rules.js";

const HOST = "com.blood_dm.host";
const ANSWER_WITHIN = 5000;
// The native host waits up to 15 seconds for an app that starts.
const HOST_ANSWERS_WITHIN = 5000;
const HOST_STARTS_WITHIN = 20_000;
/** To ask a closed app starts a program each time. */
const CLOSED_FOR = 60_000;
const LARGEST_BODY = 1024 * 1024;

/** Why the app did not take something: "not_installed", "not_running", "not_started", "busy", "bad_address", "unknown", "too_old", "slow" or "failed". */
export class AppError extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

const REASONS = { 400: "bad_address", 404: "unknown", 409: "gone", 503: "busy" };
const RELOADED_VERSION = "reloadedForVersion";
const APP_VERSION = "x-blood-dm-version";

export function isNewerVersion(latest, current) {
  const a = parseSemver(latest);
  const b = parseSemver(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

function parseSemver(text) {
  if (typeof text !== "string") return null;
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(text.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

export class App {
  #browser;
  #asking = null;
  #isReloading = false;
  /** Whether something here would be lost with a new start of the extension. */
  #work = [];
  port = null;

  constructor(browser) {
    this.#browser = browser;
    this.ready = this.#stored();
  }

  async state() {
    try {
      return (await this.#call("GET", "/v1/ping"))?.app === "blood-dm" ? "ready" : "closed";
    } catch (error) {
      return error.reason === "not_installed" ? "not_installed" : "closed";
    }
  }

  /** `isBusy` says whether a new start of the extension would break something now. The next answer of the app tries again. */
  waitsFor(isBusy) {
    this.#work.push(isBusy);
  }

  /**
   * Reloads the unpacked extension once when the app is newer, because its installer has put the new files into the same
   * folder. An extension from another folder keeps its old version after that. The browser empties `storage.session` with a
   * reload, so only `storage.local` can remember it, and without that memory there is no reload. Never fails.
   */
  async #maybeReload(appVersion) {
    const { runtime, storage } = this.#browser;
    if (this.#isReloading || !isNewerVersion(appVersion, runtime.getManifest?.()?.version)) return;
    if (this.#work.some((isBusy) => isBusy())) return;
    this.#isReloading = true;
    try {
      const { [RELOADED_VERSION]: seen } = await storage.local.get(RELOADED_VERSION);
      if (seen === appVersion) return;
      await storage.local.set({ [RELOADED_VERSION]: appVersion });
      runtime.reload?.();
    } catch {
      // The new version comes with the next start of the browser.
    } finally {
      this.#isReloading = false;
    }
  }

  /** For questions that nobody clicked for: whether the app runs, without asking for a closed one again and again. */
  async isOpen() {
    if (await this.#stored()) return true;
    const { closedUntil = 0 } = await this.#browser.storage.session.get("closedUntil");
    if (this.#browser.now() < closedUntil) return false;
    return this.#connect(false).then(() => true, () => false);
  }

  async add(download) {
    const { id } = (await this.#call("POST", "/v1/downloads", { body: download, start: true })) ?? {};
    if (!Number.isInteger(id)) throw new AppError("failed");
    return id;
  }

  /** Lets the app show the qualities of the video that a page is about, in a small window of its own. */
  async openPage(page) {
    try {
      await this.#call("POST", "/v1/pages", { body: page, start: true, quiet: true });
    } catch (error) {
      throw error.reason === "unknown" ? new AppError("too_old") : error;
    }
  }

  /** What a page or a playlist offers. The app answers at once, and mostly it has to be asked again. Its window stays away. */
  async probe(question, start) {
    try {
      return await this.#call("POST", "/v1/probe", { body: question, start, quiet: true });
    } catch (error) {
      throw error.reason === "unknown" ? new AppError("too_old") : error;
    }
  }

  /** Offers a download of the browser. The app asks in a small window of its own. The number is only for the two calls below. */
  async handOff(offer) {
    const { id } = (await this.#call("POST", "/v1/handoffs", { body: offer, start: true, quiet: true })) ?? {};
    if (!Number.isInteger(id)) throw new AppError("failed");
    return id;
  }

  /** Gives the app the next bytes of a file that a page made, for an offer with `content_bytes`. At most 1 MiB at once. */
  async content(id, at, bytes) {
    await this.#call("PUT", `/v1/handoffs/${id}/content/${at}`, { bytes });
  }

  /** Offers a complete file of the browser's own list, which the app moves. The number is for the two calls below too. */
  async offerFile(file) {
    const { id } = (await this.#call("POST", "/v1/files", { body: file, start: true, quiet: true })) ?? {};
    if (!Number.isInteger(id)) throw new AppError("failed");
    return id;
  }

  /** "waiting", "taken" or "refused". For a complete file "taken" says that the app has moved it. */
  async handoffState(id) {
    return (await this.#call("GET", `/v1/handoffs/${id}`))?.state;
  }

  async dropHandoff(id) {
    await this.#call("DELETE", `/v1/handoffs/${id}`);
  }

  async refreshes() {
    const list = await this.#call("GET", "/v1/refreshes");
    return Array.isArray(list) ? list : [];
  }

  async refresh(id, download) {
    await this.#call("POST", `/v1/refreshes/${id}`, { body: download });
  }

  /** Gives the app the settings of this browser, and returns those that count: the newer ones. */
  async syncSettings(settings) {
    return this.#call("PUT", "/v1/settings", { body: settings });
  }

  /** Read-only queue summary for the popup status strip. Never launches a closed app. */
  async status() {
    try {
      return await this.#call("GET", "/v1/status");
    } catch {
      return null;
    }
  }

  /** Raises and focuses the desktop window (starts the app if closed). */
  async focus() {
    await this.#call("POST", "/v1/focus", { body: {}, start: true });
  }

  /** Toggles the global speed limiter on or off and returns the updated AppStatus. */
  async setLimiter(on) {
    return this.#call("POST", "/v1/limiter", { body: { on: Boolean(on) } });
  }

  async #call(method, path, { body, bytes, start = false, quiet = false } = {}) {
    const text = body && JSON.stringify(body);
    if (text && new TextEncoder().encode(text).length >= LARGEST_BODY) throw new AppError("failed");
    for (let again = true; ; again = false) {
      const connection = await this.#connect(start, quiet);
      const response = await this.#send(connection, method, path, bytes ?? text);
      if (response && response.status !== 401 && response.status !== 403) {
        if (!response.ok) throw new AppError(REASONS[response.status] ?? "failed");
        if (response.status === 204) return null;
        const answer = await response.json().catch(() => {
          throw new AppError("failed");
        });
        const version = response.headers.get(APP_VERSION);
        if (version) await this.#maybeReload(version);
        return answer;
      }
      await this.#forget(connection);
      if (!again) throw new AppError("failed");
    }
  }

  async #send({ port, token }, method, path, body) {
    const headers = { Authorization: `Bearer ${token}` };
    if (body) headers["Content-Type"] = typeof body === "string" ? "application/json" : "application/octet-stream";
    try {
      return await this.#browser.fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers,
        body,
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(ANSWER_WITHIN),
      });
    } catch (error) {
      // The app may have the request already. To send it again could start the same download twice.
      if (error?.name === "TimeoutError") throw new AppError("failed");
      return null;
    }
  }

  async #stored() {
    const { connection } = await this.#browser.storage.session.get("connection");
    this.port = connection?.port ?? null;
    return connection ?? null;
  }

  async #forget({ token, port }) {
    const now = await this.#stored();
    if (now?.token === token && now.port === port) await this.#browser.storage.session.remove("connection");
  }

  async #connect(start, quiet = false) {
    const stored = await this.#stored();
    if (stored) return stored;
    // A quiet start keeps the window away, so it does not do for somebody who wants to see the app.
    const isSame = this.#asking && (!start || (this.#asking.start && (quiet || !this.#asking.quiet)));
    if (isSame) return this.#asking.answer;
    const asking = { start, quiet, answer: this.#askHost(start, quiet) };
    this.#asking = asking;
    try {
      return await asking.answer;
    } finally {
      if (this.#asking === asking) this.#asking = null;
    }
  }

  /** In Firefox every installation has another origin, so the app must hear it. Chromium has a fixed one. */
  #origin() {
    return isFirefox(this.#browser) ? { origin: this.#browser.runtime.getURL("").replace(/\/$/, "") } : {};
  }

  /** `quiet`: an app that has to start stays in the tray. */
  async #askHost(start, quiet) {
    let answer;
    try {
      const asked = this.#browser.runtime.sendNativeMessage(HOST, { type: "connect", start, ...(start && quiet && { quiet }), ...this.#origin() });
      const settled = asked.then((value) => (answer = value ?? {}), () => (answer = { error: "not_installed" }));
      await this.#browser.within(settled, start ? HOST_STARTS_WITHIN : HOST_ANSWERS_WITHIN);
    } catch {
      answer ??= { error: start ? "not_started" : "not_running" };
    }
    const { port, token, error } = answer;
    if (error) {
      await this.#browser.storage.session.set({ closedUntil: this.#browser.now() + CLOSED_FOR });
      throw new AppError(error);
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== "string") throw new AppError("failed");
    await this.#browser.storage.session.set({ connection: { port, token }, closedUntil: 0 });
    this.port = port;
    return { port, token };
  }
}
