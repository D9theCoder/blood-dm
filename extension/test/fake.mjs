import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { App } from "../src/app.js";
import { Finished } from "../src/finished.js";
import { Menus } from "../src/menus.js";
import { Modifiers } from "../src/modifiers.js";
import { Refresh } from "../src/refresh.js";
import { Requests } from "../src/requests.js";
import { Sniffer } from "../src/sniffer.js";
import { Sync } from "../src/sync.js";
import { Takeover } from "../src/takeover.js";

export const OWN_ID = "jfkpkoffdaclggofoacehilaefkdgjib";

const KEEPER = readFileSync(new URL("../src/keeper.js", import.meta.url), "utf8");

/**
 * A frame of a page with `keeper.js`. `make` and `takeAway` are what the page does with a file, and `run` is what the browser
 * does with a function of the extension, in the world of its content scripts.
 */
export function fakeFrame(origin, { hasKeeper = true } = {}) {
  const document = new EventTarget();
  const files = new Map();
  const timers = [];
  let last = 0;
  class PageURL extends URL {
    static createObjectURL(file) {
      const address = `blob:${origin}/${++last}`;
      files.set(address, file);
      return address;
    }
    static revokeObjectURL(address) {
      files.delete(address);
    }
  }
  const common = { document, CustomEvent, EventTarget, Blob, setTimeout: (run, time) => timers.push([run, time]) };
  const page = vm.createContext({ ...common, URL: PageURL });
  page.window = page;
  if (hasKeeper) for (let twice = 0; twice < 2; twice++) vm.runInContext(KEEPER, page);
  const read = async (address) => {
    if (!files.has(address)) throw new TypeError("Failed to fetch");
    return new Response(files.get(address));
  };
  class FileReader {
    async readAsDataURL(file) {
      this.result = `data:;base64,${Buffer.from(await file.arrayBuffer()).toString("base64")}`;
      this.onload();
    }
  }
  const script = vm.createContext({ ...common, URL, fetch: read, FileReader, origin });
  return {
    page,
    document,
    make: (...parts) => page.URL.createObjectURL(new Blob(parts)),
    /** A file at an address that the browser gave it, such as a `filesystem:` one. */
    put: (address, ...parts) => void files.set(address, new Blob(parts)),
    takeAway: (address) => page.URL.revokeObjectURL(address),
    late: () => timers.splice(0).forEach(([run]) => run()),
    // Only what JSON has comes through.
    run: async (func, args) => JSON.parse(JSON.stringify((await vm.runInContext(`(${func})`, script)(...args)) ?? null)),
  };
}

function area(name, listeners) {
  const values = new Map();
  const tell = (keys) => listeners.forEach((listener) => listener(Object.fromEntries(keys.map((key) => [key, {}])), name));
  return {
    values,
    async get(key) {
      const keys = key === null ? [...values.keys()] : [key].flat();
      return Object.fromEntries(keys.filter((k) => values.has(k)).map((k) => [k, structuredClone(values.get(k))]));
    },
    async set(changes) {
      for (const [key, value] of Object.entries(changes)) values.set(key, structuredClone(value));
      tell(Object.keys(changes));
    },
    async remove(keys) {
      for (const key of [keys].flat()) values.delete(key);
      tell([keys].flat());
    },
  };
}

/** A browser in memory. Its clock runs only when somebody waits. */
export function fakeBrowser() {
  const items = new Map();
  const alarms = new Map();
  const changed = [];
  const limits = new Set();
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
    storage: { session: area("session", changed), local: area("local", changed), onChanged: { addListener: (listener) => changed.push(listener) } },
    tabsClosed: [],
    tabs: {
      async get(id) {
        if (!browser.openTabs.has(id)) throw new Error("No tab");
        const { frames, ...tab } = browser.openTabs.get(id);
        return { id, ...tab };
      },
      async query() {
        return [...browser.openTabs].map(([id, { frames, ...tab }]) => ({ id, ...tab }));
      },
      async remove(id) {
        browser.tabsClosed.push(id);
        browser.openTabs.delete(id);
      },
    },
    downloads: {
      onDeterminingFilename: {},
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
      async removeFile(id) {
        browser.log.push(`remove ${id}`);
        if (items.get(id)?.state !== "complete") throw new Error("Download must be complete");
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
      async executeScript({ target, files, func, args, world = "ISOLATED" }) {
        const { url, frames = [] } = browser.openTabs.get(target.tabId);
        if (url.startsWith("https://store.test")) throw new Error("Cannot access contents of the page");
        if (func) {
          const ids = target.allFrames ? [...frames.keys()] : target.frameIds;
          return Promise.all(ids.map(async (frameId) => ({ frameId, result: await frames[frameId].run(func, args) })));
        }
        browser.placed.push([target, files, world]);
      },
    },
    action: {
      setBadgeText: async ({ tabId, text }) => void browser.badges.set(tabId, text),
      openPopup: async () => {
        browser.popupsOpened++;
      },
    },
    popupsOpened: 0,
    menuItems: [],
    contextMenus: {
      async removeAll() {
        browser.menuItems = [];
      },
      create(item) {
        browser.menuItems.push(item);
      },
    },
    own: `chrome-extension://${OWN_ID}/`,
    manifestVersion: "0.9.0",
    reloads: 0,
    runtime: {
      getURL: (path) => browser.own + path,
      getManifest: () => ({ version: browser.manifestVersion }),
      reload: () => {
        browser.reloads++;
      },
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
      async getAll({ url, storeId, partitionKey }) {
        browser.cookiesAsked.push({ url, storeId, ...(partitionKey && { partitionKey }) });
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
      browser.pass(time);
      await new Promise((resolve) => setTimeout(resolve, 1));
    },
    pass(time) {
      browser.time += time;
      for (const limit of limits) if (limit.at <= browser.time) limit.stop();
    },
    within(answer, time) {
      let limit;
      const late = new Promise((_, reject) => (limit = { at: browser.time + time, stop: () => reject(new Error("too late")) }));
      limits.add(limit);
      return Promise.race([answer, late]).finally(() => limits.delete(limit));
    },
    limits,
  };
  return browser;
}

/** The worker of the extension. Called again with the same browser it is a worker that woke up. */
export function wake(browser) {
  const app = new App(browser);
  const sniffer = new Sniffer(browser, app);
  const refresh = new Refresh(browser, app, sniffer);
  const sync = new Sync(browser, app);
  const finished = new Finished(browser, app);
  const modifiers = new Modifiers();
  const menus = new Menus(browser, app, sniffer, refresh);
  const takeover = new Takeover(browser, app, sniffer, refresh, sync, finished, modifiers);
  const requests = new Requests(browser, app, sniffer, refresh, sync, modifiers, menus);
  return { app, sniffer, refresh, sync, finished, modifiers, menus, takeover, requests };
}

export const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** Waits for something that has to happen. On a busy computer `settle` alone can be too short for that. */
export async function until(happened) {
  for (let i = 0; !(await happened()); i++) {
    if (i > 1000) throw new Error(`This never happened: ${happened}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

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

/** Chromium with a new download: it asks for the name and shows "Save As" only after that. Resolves when it has its answer. */
export function determine({ browser, worker }, item) {
  browser.items.set(item.id, item);
  return new Promise((resolve) => {
    const held = worker.takeover.determining({ ...item }, (...given) => {
      browser.log.push(`suggest ${item.id}`);
      assert.deepEqual(given, []);
      resolve(true);
    });
    if (held !== true) resolve(held);
  });
}

/** The app behind a real local server. `states(id)` says what it does with an offered download. */
export async function fakeApp(test, { token = "secret", states = () => "taken", status = 201 } = {}) {
  const app = {
    token,
    states,
    status,
    forgets: 0,
    added: new Map(),
    offered: new Map(),
    files: new Map(),
    fileStatus: 201,
    contents: new Map(),
    dropped: [],
    pages: [],
    pageStatus: 204,
    probes: [],
    probed: [],
    removed: [],
    refreshes: [],
    refreshed: [],
    calls: [],
    refused401: 0,
    settings: null,
    synced: [],
    appStatus: { active: 0, queued: 0, bps: 0, limiter: false, limit_bps: 1_048_576, items: [] },
    focused: 0,
  };
  let nextId = 0;
  const server = http.createServer(async (request, response) => {
    const parts = [];
    for await (const part of request) parts.push(part);
    const bytes = Buffer.concat(parts);
    const body = bytes.toString();
    const answer = (code, value, version) => {
      response.writeHead(code, { "Content-Type": "application/json", ...(version && { "X-Blood-DM-Version": version }) });
      response.end(value === undefined ? "" : JSON.stringify(value));
    };
    if (request.url === "/v1/settings" && request.headers.authorization === `Bearer ${app.token}`) {
      if (!app.settings) return answer(404);
      const theirs = JSON.parse(body);
      app.synced.push(theirs);
      if (theirs.changed > app.settings.changed) app.settings = theirs;
      return answer(200, app.settings, app.version);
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
    if (request.method === "GET" && request.url === "/v1/status") return answer(200, app.appStatus, app.version);
    if (request.method === "POST" && request.url === "/v1/focus") {
      app.focused += 1;
      return answer(204);
    }
    if (request.method === "POST" && request.url === "/v1/limiter") {
      const parsed = JSON.parse(body);
      app.appStatus = { ...app.appStatus, limiter: Boolean(parsed.on) };
      return answer(200, app.appStatus);
    }
    const id = Number(request.url.split("/")[3]);
    if (request.url === "/v1/ping") return answer(200, { app: "blood-dm" }, app.version);
    if (request.url === "/v1/refreshes") return answer(200, app.refreshes);
    if (request.url.startsWith("/v1/refreshes/")) {
      app.refreshed.push({ id, ...JSON.parse(body) });
      return answer(204);
    }
    if (request.method === "POST" && request.url === "/v1/files") {
      if (app.fileStatus !== 201) return answer(app.fileStatus);
      app.files.set(++nextId, JSON.parse(body));
      app.offered.set(nextId, app.files.get(nextId));
      return answer(201, { id: nextId });
    }
    if (request.url.startsWith("/v1/handoffs")) {
      if (request.method === "POST") {
        await app.beforeOffer?.();
        if (app.status !== 201) return answer(app.status);
        app.offered.set(++nextId, JSON.parse(body));
        app.contents.set(nextId, []);
        return answer(201, { id: nextId });
      }
      if (request.method === "PUT") {
        const all = app.contents.get(id);
        const at = Number(request.url.split("/")[5]);
        if (request.headers["content-type"] !== "application/octet-stream" || bytes.length > 1024 * 1024) return answer(400);
        if (app.refusesContent || at !== all.reduce((sum, { length }) => sum + length, 0)) return answer(404);
        all.push(bytes);
        return answer(204);
      }
      if (request.method === "DELETE") {
        app.dropped.push(id);
        return answer(204);
      }
      return app.offered.has(id) ? answer(200, { state: app.states(id, app.offered.get(id)) }) : answer(404);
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
      if ((video.format_id || video.video_id || video.sound_id) && app.forgets-- > 0) return answer(409);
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
