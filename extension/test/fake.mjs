import http from "node:http";
import { App } from "../src/app.js";
import { Refresh } from "../src/refresh.js";
import { Requests } from "../src/requests.js";
import { Sniffer } from "../src/sniffer.js";
import { Sync } from "../src/sync.js";
import { Takeover } from "../src/takeover.js";

export const OWN_ID = "jfkpkoffdaclggofoacehilaefkdgjib";

function area() {
  const values = new Map();
  return {
    values,
    async get(key) {
      const keys = key === null ? [...values.keys()] : [key].flat();
      return Object.fromEntries(keys.filter((k) => values.has(k)).map((k) => [k, structuredClone(values.get(k))]));
    },
    async set(changes) {
      for (const [key, value] of Object.entries(changes)) values.set(key, structuredClone(value));
    },
    async remove(keys) {
      for (const key of [keys].flat()) values.delete(key);
    },
  };
}

/** A browser in memory. Its clock runs only when somebody waits. */
export function fakeBrowser() {
  const items = new Map();
  const alarms = new Map();
  const browser = {
    time: 1_000_000,
    log: [],
    openTabs: new Map(),
    badges: new Map(),
    items,
    alarmsSet: alarms,
    native: () => {
      throw new Error("Specified native messaging host not found.");
    },
    nativeCalls: [],
    storage: { session: area(), local: area() },
    tabs: {
      async get(id) {
        if (!browser.openTabs.has(id)) throw new Error("No tab");
        return { id, ...browser.openTabs.get(id) };
      },
      async query() {
        return [...browser.openTabs].map(([id, tab]) => ({ id, ...tab }));
      },
    },
    downloads: {
      async pause(id) {
        browser.log.push(`pause ${id}`);
        if (items.get(id)?.state !== "in_progress") throw new Error("Download must be in progress");
        items.get(id).paused = true;
      },
      async resume(id) {
        browser.log.push(`resume ${id}`);
        if (!items.has(id)) throw new Error("Invalid download id");
        items.get(id).paused = false;
      },
      async cancel(id) {
        browser.log.push(`cancel ${id}`);
        if (items.get(id)?.state === "in_progress") items.get(id).state = "interrupted";
      },
      async erase({ id }) {
        browser.log.push(`erase ${id}`);
        items.delete(id);
      },
      async search({ id }) {
        return items.has(id) ? [{ ...items.get(id) }] : [];
      },
    },
    alarms: {
      get: async (name) => alarms.get(name),
      create: async (name, info) => void alarms.set(name, info),
      clear: async (name) => alarms.delete(name),
    },
    placed: [],
    scripting: {
      async executeScript({ target, files, world = "ISOLATED" }) {
        if (browser.openTabs.get(target.tabId).url.startsWith("https://store.test")) throw new Error("Cannot access contents of the page");
        browser.placed.push([target, files, world]);
      },
    },
    action: { setBadgeText: async ({ tabId, text }) => void browser.badges.set(tabId, text) },
    own: `chrome-extension://${OWN_ID}/`,
    runtime: {
      getURL: (path) => browser.own + path,
      async sendNativeMessage(host, message) {
        browser.nativeCalls.push({ host, ...message });
        return browser.native(message);
      },
    },
    userAgent: "Fake/1.0",
    jar: [],
    stores: [{ id: "0", tabIds: [1] }],
    cookiesAsked: [],
    cookies: {
      getAllCookieStores: async () => structuredClone(browser.stores),
      async getAll({ url, storeId }) {
        browser.cookiesAsked.push({ url, storeId });
        const { protocol, hostname, pathname } = new URL(url);
        return browser.jar.filter(
          ({ domain = "a.test", path, secure, store = "0" }) =>
            store === storeId && domain === hostname && pathname.startsWith(path) && (!secure || protocol === "https:"),
        );
      },
    },
    fetch: (...request) => fetch(...request),
    now: () => browser.time,
    async wait(time) {
      browser.time += time;
      await new Promise((resolve) => setTimeout(resolve, 1));
    },
  };
  return browser;
}

/** The worker of the extension. Called again with the same browser it is a worker that woke up. */
export function wake(browser) {
  const app = new App(browser);
  const sniffer = new Sniffer(browser, app);
  const refresh = new Refresh(browser, app, sniffer);
  const sync = new Sync(browser, app);
  const takeover = new Takeover(browser, app, sniffer, refresh, sync);
  const requests = new Requests(browser, app, sniffer, refresh, sync);
  return { app, sniffer, refresh, sync, takeover, requests };
}

export const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

let lastRequest = 0;

/** One request with its answer, as the browser reports it. */
export async function load(sniffer, url, { headers = {}, sent = { "User-Agent": "UA" }, method = "GET", status = 200, tab = 1, frame = 0, type = "xmlhttprequest", initiator, originUrl } = {}) {
  const list = (object) => Object.entries(object).map(([name, value]) => ({ name, value: String(value) }));
  const common = { requestId: String(++lastRequest), url, method, tabId: tab, frameId: frame, type, initiator, originUrl };
  await Promise.all([
    sniffer.sent({ ...common, requestHeaders: list(sent) }),
    sniffer.received({ ...common, statusCode: status, responseHeaders: list(headers) }),
    sniffer.finished(common),
  ]);
}

/** The app behind a real local server. `states(id)` says how a download goes on. */
export async function fakeApp(test, { token = "secret", states = () => "running", status = 201 } = {}) {
  const app = { token, states, status, forgets: 0, added: new Map(), pages: [], pageStatus: 204, probes: [], probed: [],  removed: [], refreshes: [], refreshed: [], calls: [], refused401: 0, settings: null, synced: [] };
  let nextId = 0;
  const server = http.createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    const answer = (code, value) => {
      response.writeHead(code, { "Content-Type": "application/json" });
      response.end(value === undefined ? "" : JSON.stringify(value));
    };
    if (request.url === "/v1/settings" && request.headers.authorization === `Bearer ${app.token}`) {
      if (!app.settings) return answer(404);
      const theirs = JSON.parse(body);
      app.synced.push(theirs);
      if (theirs.changed > app.settings.changed) app.settings = theirs;
      return answer(200, app.settings);
    }
    app.calls.push(`${request.method} ${request.url}`);
    if (app.forbidden > 0) {
      app.forbidden--;
      return answer(403);
    }
    if (request.headers.authorization !== `Bearer ${app.token}`) {
      app.refused401++;
      return answer(401);
    }
    const id = Number(request.url.split("/")[3]);
    if (request.url === "/v1/ping") return answer(200, { app: "blood-dm" });
    if (request.url === "/v1/refreshes") return answer(200, app.refreshes);
    if (request.url.startsWith("/v1/refreshes/")) {
      app.refreshed.push({ id, ...JSON.parse(body) });
      return answer(204);
    }
    if (request.method === "POST" && request.url === "/v1/pages") {
      if (app.pageStatus === 204) app.pages.push(JSON.parse(body));
      return answer(app.pageStatus);
    }
    if (request.method === "POST" && request.url === "/v1/probe") {
      app.probed.push(JSON.parse(body));
      const found = app.probes.length > 1 ? app.probes.shift() : app.probes[0];
      return typeof found === "number" || !found ? answer(found ?? 404) : answer(200, found);
    }
    if (request.method === "POST") {
      if (app.status !== 201) return answer(app.status);
      const video = JSON.parse(body);
      if (video.format_id && app.forgets-- > 0) return answer(409);
      app.added.set(++nextId, video);
      return answer(201, { id: nextId });
    }
    if (request.method === "DELETE") {
      app.removed.push(id);
      return answer(204);
    }
    if (!app.added.has(id)) return answer(404);
    return answer(200, { state: app.states(id, app.added.get(id)) });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  app.port = server.address().port;
  app.close = () => new Promise((resolve) => (server.closeAllConnections(), server.close(resolve)));
  test.after(app.close);
  return app;
}

export async function connected(browser, { port, token }) {
  browser.native = () => ({ port, token });
  await browser.storage.session.set({ connection: { port, token } });
}
