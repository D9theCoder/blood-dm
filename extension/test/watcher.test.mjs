import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const CODE = readFileSync(new URL("../src/watcher.js", import.meta.url), "utf8");
const LIST = "#EXTM3U\n#EXT-X-VERSION:3\n";
const MPD = '<?xml version="1.0"?>\n<!-- made by x -->\n<MPD xmlns="urn:mpeg:dash:schema:mpd:2011">';
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

class Request extends EventTarget {
  responseType = "";
  open(method, url) {
    this.url = url;
    return "opened";
  }
  getResponseHeader(name) {
    return this.headers[name] ?? null;
  }
  answer({ status = 200, headers = { "content-type": "text/plain" }, text }) {
    Object.assign(this, { status, headers, responseURL: this.url });
    if (this.responseType === "arraybuffer") this.response = new TextEncoder().encode(text).buffer;
    if (this.responseType === "json") Object.defineProperty(this, "responseText", { get: () => assert.fail("not this one"), configurable: true });
    else if (this.responseType === "") this.responseText = text;
    this.dispatchEvent(new Event("load"));
  }
}

/** A page with the watcher. `answers` gives the response for each address. */
function run(answers = {}) {
  const document = new EventTarget();
  const found = [];
  document.addEventListener("blood-dm-playlist", ({ detail }) => found.push(detail));
  const XMLHttpRequest = class extends Request {};
  Object.defineProperty(XMLHttpRequest.prototype, "open", { value: Request.prototype.open, writable: true, configurable: true });
  const response = (url) => {
    const { text = "", type = "text/plain", status = 200, more = {} } = answers[url];
    const made = new Response(status === 204 ? null : text, { status, headers: { "content-type": type, ...more } });
    return Object.defineProperty(made, "url", { value: url });
  };
  const native = async (url) => {
    if (answers[url] instanceof Error) throw answers[url];
    return response(url);
  };
  const sandbox = { document, XMLHttpRequest, EventTarget, CustomEvent, TextDecoder, Uint8Array };
  sandbox.window = Object.assign(sandbox, { fetch: native });
  vm.runInNewContext(CODE, sandbox);
  return { sandbox, document, found, native, XMLHttpRequest };
}

test("playlists behind addresses that say nothing are found, and the page gets its answer whole", async () => {
  const answers = {
    "https://a.test/play?id=1": { text: LIST + "x\n".repeat(5000) },
    "https://a.test/play?id=2": { text: MPD, type: "application/octet-stream" },
    "https://a.test/play?id=3": { text: `\uFEFF  ${LIST}`, type: "text/html; charset=utf-8" },
  };
  const { sandbox, found } = run(answers);
  for (const [url, { text }] of Object.entries(answers)) {
    const response = await sandbox.fetch(url);
    assert.ok(!response.bodyUsed);
    assert.equal(new TextDecoder("utf-8", { ignoreBOM: true }).decode(await response.arrayBuffer()), text);
  }
  await settle();
  assert.deepEqual(found, Object.keys(answers));
});

test("other answers are left alone", async () => {
  const none = {
    "https://a.test/text": { text: "hello #EXTM3U" },
    "https://a.test/json": { text: LIST, type: "application/json" },
    "https://a.test/video": { text: LIST, type: "video/mp4" },
    "https://a.test/known": { text: LIST, type: "application/vnd.apple.mpegurl" },
    "https://a.test/large": { text: LIST, more: { "content-length": "9000000" } },
    "https://a.test/error": { text: LIST, status: 404 },
    "https://a.test/empty": { status: 204 },
    "blob:https://a.test/1": { text: LIST },
  };
  const { sandbox, found } = run({ ...none, "https://a.test/broken": new TypeError("Failed to fetch") });
  for (const url of Object.keys(none)) await sandbox.fetch(url);
  await assert.rejects(sandbox.fetch("https://a.test/broken"), { message: "Failed to fetch" });
  await settle();
  assert.deepEqual(found, []);
});

test("requests of the older kind count too", () => {
  const { XMLHttpRequest, found } = run();
  const ask = (url, type, answer) => {
    const request = new XMLHttpRequest();
    assert.equal(request.open("GET", url), "opened");
    request.responseType = type;
    request.answer(answer);
    return request;
  };
  ask("https://a.test/1", "", { text: LIST });
  const bytes = ask("https://a.test/2", "arraybuffer", { text: MPD });
  assert.equal(new TextDecoder().decode(bytes.response), MPD);
  ask("https://a.test/3", "json", { text: LIST });
  ask("https://a.test/4", "", { text: "no" });
  ask("https://a.test/5", "", { text: LIST, status: 206 });
  assert.deepEqual(found, ["https://a.test/1", "https://a.test/2"]);
  const again = new XMLHttpRequest();
  for (const id of [6, 7, 7]) {
    again.open("GET", `https://a.test/${id}`);
    again.answer({ text: LIST });
  }
  assert.deepEqual(found.slice(2), ["https://a.test/6", "https://a.test/7"]);
});

test("a late listener hears the newest playlists again, and a second copy changes nothing", async () => {
  const answers = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`https://a.test/${i}`, { text: LIST }]));
  const { sandbox, document, found } = run(answers);
  const { fetch } = sandbox;
  vm.runInContext(CODE, vm.isContext(sandbox) ? sandbox : vm.createContext(sandbox));
  assert.equal(sandbox.fetch, fetch);
  for (const url of Object.keys(answers)) await sandbox.fetch(url);
  await settle();
  assert.equal(found.length, 30);
  document.dispatchEvent(new CustomEvent("blood-dm-playlists-wanted"));
  assert.deepEqual(found.slice(30), Object.keys(answers).slice(10));
});

test("a page that locks its functions stays as it is", () => {
  const document = new EventTarget();
  const sandbox = { document, EventTarget, CustomEvent, TextDecoder, Uint8Array };
  sandbox.window = sandbox;
  const fetch = () => {};
  Object.defineProperty(sandbox, "fetch", { value: fetch, writable: false });
  vm.runInNewContext(CODE, sandbox);
  assert.equal(sandbox.fetch, fetch);
});
