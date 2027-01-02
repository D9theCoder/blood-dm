import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeBrowser, settle } from "./fake.mjs";

class Element {
  constructor() {
    Object.assign(this, { children: [], dataset: {}, listeners: {}, hidden: false, checked: false, value: "", textContent: "" });
  }
  setAttribute() {}
  append(...children) {
    this.children.push(...children);
  }
  replaceChildren(...children) {
    this.children = children;
  }
  addEventListener(type, listener) {
    (this.listeners[type] ??= []).push(listener);
  }
  async fire(type) {
    for (const listener of this.listeners[type] ?? []) await listener({ target: this });
    await settle();
  }
}

test("the window at a page of a subdomain changes the rule of the parent domain that counts there", async () => {
  const browser = fakeBrowser();
  const url = "https://www.shop.a.test/x";
  Object.assign(browser.tabs, { query: async () => [{ id: 1, url, title: "Shop" }] });
  Object.assign(browser.runtime, { sendMessage: async ({ type }) => (type === "state" ? "ready" : []) });
  const permissions = { contains: async () => true };
  const other = { takeOver: false };
  await browser.storage.local.set({ siteRules: { "a.test": { takeOver: false, floatingButton: false }, "b.test": other } });

  const elements = new Map();
  const find = (id) => elements.get(id) ?? elements.set(id, new Element()).get(id);
  globalThis.document = { getElementById: find, createElement: () => new Element() };
  globalThis.chrome = { ...browser, permissions };
  await import("../popup.js");
  await settle();

  const rules = async () => (await browser.storage.local.get("siteRules")).siteRules;
  assert.deepEqual([find("site-host").textContent, find("site-reset").hidden, find("show-again").hidden], ["www.shop.a.test", false, false]);
  assert.deepEqual([find("site-take-over").checked, find("site-floating").checked], [false, false]);

  for (const [value, kept] of [["abc", 0], ["-3", 0], ["", 0], ["2.5", 2.5]]) {
    find("smaller-than").value = value;
    await find("smaller-than").fire("input");
    assert.equal((await browser.storage.local.get("smallerThan")).smallerThan, kept);
  }

  await find("show-again").fire("click");
  assert.deepEqual(await rules(), { "a.test": { takeOver: false }, "b.test": other });
  assert.deepEqual([find("show-again").hidden, find("site-floating").checked], [true, true]);

  await find("site-reset").fire("click");
  assert.deepEqual(await rules(), { "b.test": other });
  assert.deepEqual([find("site-reset").hidden, find("site-take-over").checked], [true, true]);
});
