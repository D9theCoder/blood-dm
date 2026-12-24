import { isFirefox } from "./rules.js";

const HOST = "com.blood_dm.host";
const ANSWER_WITHIN = 5000;
const LARGEST_BODY = 1024 * 1024;

/** Why the app did not take something: "not_installed", "not_running", "not_started", "busy", "bad_address", "unknown", "too_old", "slow" or "failed". */
export class AppError extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

const REASONS = { 400: "bad_address", 404: "unknown", 409: "gone", 503: "busy" };

export class App {
  #browser;
  #asking = null;
  port = null;

  constructor(browser) {
    this.#browser = browser;
    this.ready = this.#stored();
  }

  async state() {
    try {
      const { app } = await this.#call("GET", "/v1/ping");
      return app === "blood-dm" ? "ready" : "closed";
    } catch (error) {
      return error.reason === "not_installed" ? "not_installed" : "closed";
    }
  }

  async isInstalled() {
    try {
      await this.#connect(false);
      return true;
    } catch (error) {
      return error.reason !== "not_installed";
    }
  }

  async add(download) {
    const { id } = await this.#call("POST", "/v1/downloads", { body: download, start: true });
    if (!Number.isInteger(id)) throw new AppError("failed");
    return id;
  }

  /** Lets the app show the qualities of the video that a page is about. */
  async openPage(page) {
    try {
      await this.#call("POST", "/v1/pages", { body: page, start: true });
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

  async downloadState(id) {
    return (await this.#call("GET", `/v1/downloads/${id}`)).state;
  }

  async remove(id) {
    await this.#call("DELETE", `/v1/downloads/${id}`);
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

  async #call(method, path, { body, start = false, quiet = false } = {}) {
    const text = body && JSON.stringify(body);
    if (text && new TextEncoder().encode(text).length >= LARGEST_BODY) throw new AppError("failed");
    for (let again = true; ; again = false) {
      const connection = await this.#connect(start, quiet);
      const response = await this.#send(connection, method, path, text);
      if (response && response.status !== 401 && response.status !== 403) {
        if (!response.ok) throw new AppError(REASONS[response.status] ?? "failed");
        if (response.status === 204) return null;
        return response.json().catch(() => {
          throw new AppError("failed");
        });
      }
      await this.#forget(connection);
      if (!again) throw new AppError("failed");
    }
  }

  async #send({ port, token }, method, path, body) {
    const headers = { Authorization: `Bearer ${token}` };
    if (body) headers["Content-Type"] = "application/json";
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
    if (this.#asking && (this.#asking.start || !start)) return this.#asking.answer;
    const asking = { start, answer: this.#askHost(start, quiet) };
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
      answer = await this.#browser.runtime.sendNativeMessage(HOST, { type: "connect", start, ...(start && quiet && { quiet }), ...this.#origin() });
    } catch {
      throw new AppError("not_installed");
    }
    const { port, token, error } = answer ?? {};
    if (error) throw new AppError(error);
    if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== "string") throw new AppError("failed");
    await this.#browser.storage.session.set({ connection: { port, token } });
    this.port = port;
    return { port, token };
  }
}
