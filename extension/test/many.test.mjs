import assert from "node:assert/strict";
import { test } from "node:test";
import { filesOf, showMany } from "../src/many.js";
import { connected, fakeApp, fakeBrowser, wake } from "./fake.mjs";

const PAGE = "https://a.test/page";

class Element {
  constructor(name) {
    Object.assign(this, { name, children: [], attributes: {}, listeners: {}, hidden: false });
  }
  setAttribute(name, value) {
    this.attributes[name] = value;
  }
  getAttribute(name) {
    return this.attributes[name] ?? null;
  }
  append(...children) {
    this.children.push(...children);
  }
  replaceChildren(...children) {
    this.children = children;
  }
  addEventListener(type, listener) {
    this.listeners[type] = listener;
  }
  fire(type) {
    return this.listeners[type]?.({ target: this });
  }
  all() {
    return this.children.flatMap((child) => [child, ...child.all()]);
  }
  find(className) {
    return this.all().filter((one) => one.className?.split(" ").includes(className));
  }
}

const document = { createElement: (name) => new Element(name) };
const file = (name, fileKind) => ({ url: `https://a.test/${name}`, kind: "file", fileKind, name, size: null });
const FILES = [file("a.zip", "archive"), file("b.pdf", "document"), file("c.zip", "archive")];

function opened(files, send = async (chosen) => ({ sent: chosen.length })) {
  const list = new Element("ul");
  let backs = 0;
  showMany(document, list, files, send, () => backs++);
  const one = (className) => list.find(className)[0];
  return { list, one, backs: () => backs, boxes: list.find("many-box"), go: one("many-go"), all: one("many-all"), filter: one("many-filter"), reason: one("reason") };
}

test("only what needs no question about its quality can be chosen together", () => {
  const entries = [...FILES, { kind: "page", url: "p" }, { kind: "playlist", url: "l" }, { kind: "video", url: "v" }, { kind: "video", url: "x", extra: true }];
  assert.deepEqual(filesOf(entries).map(({ url }) => url), [...FILES.map(({ url }) => url), "v"]);
});

test("the filter hides the other types, and they are not sent", async () => {
  const sent = [];
  const { go, filter, list, all, reason, backs, one } = opened(FILES, async (chosen) => (sent.push(...chosen.map(({ name }) => name)), { sent: chosen.length }));
  assert.equal(go.textContent, "Download 3 files");
  filter.value = "archive";
  filter.fire("change");
  assert.deepEqual([go.textContent, list.find("many").map(({ hidden }) => hidden)], ["Download 2 files", [false, true, false]]);
  await go.fire("click");
  assert.deepEqual([sent, reason.textContent, go.getAttribute("aria-disabled")], [["a.zip", "c.zip"], "Sent 2 files to blood-dm.", "true"]);
  all.fire("click");
  assert.equal(go.textContent, "Download 2 files");
  all.fire("click");
  assert.equal(go.textContent, "Download 0 files");
  one("many-back").fire("click");
  assert.equal(backs(), 1);
});

test("after an error the next click sends only the rest", async () => {
  const { go, boxes, reason } = opened(FILES, async () => ({ sent: 1, error: "not_installed" }));
  await go.fire("click");
  assert.deepEqual(boxes.map(({ checked }) => checked), [false, true, true]);
  assert.match(reason.textContent, /^Sent 1 of 3 files\. ./);
  assert.equal(go.textContent, "Download 2 files");
  const broken = opened(FILES, async () => Promise.reject(new Error("gone")));
  await broken.go.fire("click");
  assert.deepEqual([broken.reason.className, broken.go.textContent], ["reason error", "Download 3 files"]);
});

test("one type needs no filter, and two clicks send once", async () => {
  let calls = 0;
  const { go, filter } = opened([FILES[0], FILES[2]], async (chosen) => (calls++, { sent: chosen.length }));
  assert.equal(filter.hidden, true);
  await Promise.all([go.fire("click"), go.fire("click")]);
  assert.equal(calls, 1);
});

test("the worker sends each file with the headers of the browser, and stops at one that is gone", async (t) => {
  const browser = fakeBrowser();
  const app = await fakeApp(t);
  await connected(browser, app);
  browser.openTabs.set(1, { url: PAGE, title: "Page" });
  browser.jar = [{ name: "a", value: "1", path: "/" }];
  const { requests } = wake(browser);
  const sender = { tab: { id: 1, url: PAGE }, frameId: 0, url: PAGE };
  await requests.answer({ type: "overlay-files", files: FILES.map(({ url }) => ({ url })) }, sender);
  const urls = FILES.map(({ url }) => url);
  assert.deepEqual(await requests.answer({ type: "download-many", tabId: 1, urls }), { sent: 3 });
  assert.deepEqual([1, 2, 3].map((id) => app.added.get(id).url), urls);
  assert.equal(app.added.get(2).headers.find(({ name }) => name === "Cookie").value, "a=1");
  assert.deepEqual(await requests.answer({ type: "download-many", tabId: 1, urls: [urls[0], "https://other.test/x"] }), { sent: 1, error: "gone" });
  assert.deepEqual(await requests.answer({ type: "download-many", tabId: 1, urls: [5] }), { sent: 0, error: "gone" });
  assert.deepEqual(await requests.answer({ type: "download-many", tabId: 1 }), { sent: 0 });
  // A page may not do this.
  assert.equal(await requests.answer({ type: "download-many", tabId: 1, urls }, sender), null);
});
