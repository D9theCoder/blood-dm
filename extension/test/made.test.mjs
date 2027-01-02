import assert from "node:assert/strict";
import { test } from "node:test";
import { openMade } from "../src/made.js";
import { madeOrigin } from "../src/rules.js";
import { connected, determine, fakeApp, fakeBrowser, fakeFrame, settle, until, wake } from "./fake.mjs";

const SITE = "https://a.test";
const TAKEN = ["pause 1", "cancel 1", "erase 1", "suggest 1"];
const MB = 1024 * 1024;

async function setup(t, options) {
  const browser = fakeBrowser();
  const app = await fakeApp(t, options);
  await connected(browser, app);
  const frame = fakeFrame(SITE);
  browser.openTabs.set(1, { url: `${SITE}/editor`, frames: [frame] });
  return { browser, app, frame, worker: wake(browser) };
}

async function download(all, url, more = {}) {
  await determine(all, { id: 1, url, finalUrl: url, state: "in_progress", filename: "notes.ini", mime: "text/plain", totalBytes: 0, referrer: `${SITE}/`, incognito: false, ...more });
  await settle();
}

const bytesIn = ({ app }, id = 1) => Buffer.concat(app.contents.get(id));

test("the app gets the bytes of a file that a page made", async (t) => {
  const all = await setup(t);
  const url = all.frame.make("[a]\nb = 1\n");
  await download(all, url, { totalBytes: 10 });
  assert.deepEqual(all.browser.log, TAKEN);
  assert.deepEqual(all.app.offered.get(1), {
    url, page_url: `${SITE}/editor`, file_name: "notes.ini", headers: [], final_url: "", final_headers: [], mime: "text/plain", size_bytes: 10, content_bytes: 10,
  });
  assert.equal(bytesIn(all).toString(), "[a]\nb = 1\n");
});

test("a page may take the address away right after the click", async (t) => {
  const all = await setup(t);
  const url = all.frame.make("gone");
  all.frame.takeAway(url);
  await download(all, url);
  assert.deepEqual(all.browser.log, TAKEN);
  assert.equal(bytesIn(all).toString(), "gone");

  // Not for long, and not for every file (both unrevoked and revoked maps stay bounded).
  const old = all.frame.make("old");
  all.frame.takeAway(old);
  all.frame.late();
  const first = all.frame.make("first");
  all.frame.takeAway(first);
  for (let i = 0; i < 20; i++) all.frame.takeAway(all.frame.make(String(i)));
  const leaked = all.frame.make("leaked");
  for (let i = 0; i < 64; i++) all.frame.make(`u${i}`);
  all.frame.takeAway(leaked);
  for (const address of [old, first, leaked]) {
    all.browser.log.length = 0;
    await download(all, address);
    assert.deepEqual(all.browser.log, ["suggest 1"]);
  }
});

test("the page keeps its own way to make files", () => {
  const { page } = fakeFrame(SITE);
  assert.equal(page.URL.createObjectURL.name, "createObjectURL");
  assert.equal(page.URL.revokeObjectURL("blob:https://a.test/unknown"), undefined);
  assert.match(page.URL.createObjectURL({ stream: true }), /^blob:/);
});

test("a page without the script that keeps files gives those that it still has", async (t) => {
  const all = await setup(t);
  all.frame = fakeFrame(SITE, { hasKeeper: false });
  all.browser.openTabs.set(1, { url: SITE, frames: [all.frame] });
  await download(all, all.frame.make("still here"));
  assert.equal(bytesIn(all).toString(), "still here");
});

test("a page cannot give another address for the file than one of its own", async (t) => {
  const all = await setup(t);
  all.frame.document.addEventListener("blood-dm-file-wanted", () => {
    for (const detail of ["https://bank.test/", 7]) all.frame.document.dispatchEvent(new CustomEvent("blood-dm-file", { detail }));
  });
  await download(all, `blob:${SITE}/unknown`);
  assert.deepEqual(all.browser.log, ["suggest 1"]);
  assert.equal(all.app.offered.size, 0);
});

test("a large file arrives whole and in order", async (t) => {
  const all = await setup(t);
  const bytes = Buffer.from(Uint8Array.from({ length: 2 * MB + 5 }, (_, i) => i * 31));
  await download(all, all.frame.make(bytes), { filename: "big.bin", mime: "" });
  assert.deepEqual(all.app.contents.get(1).map(({ length }) => length), [MB, MB, 5]);
  assert.ok(bytesIn(all).equals(bytes));
  assert.deepEqual(all.browser.log, TAKEN);
});

test("an empty file is a file too", async (t) => {
  const all = await setup(t);
  await download(all, all.frame.make());
  assert.deepEqual([all.app.offered.get(1).content_bytes, bytesIn(all).length], [0, 0]);
  assert.deepEqual(all.browser.log, TAKEN);
});

test("the frame that made the file has it, in any tab but only of the same kind of window", async (t) => {
  const all = await setup(t);
  const other = fakeFrame("https://b.test");
  all.browser.openTabs.set(2, { url: "https://b.test/", frames: [other, all.frame] });
  all.browser.openTabs.set(3, { url: "https://store.test/", frames: [] });
  all.browser.openTabs.set(1, { url: SITE, frames: [fakeFrame(SITE)] });
  const url = all.frame.make("in a frame");
  await download(all, url);
  assert.equal(bytesIn(all).toString(), "in a frame");
  assert.equal(all.app.offered.get(1).page_url, "https://b.test/");
  all.browser.log.length = 0;
  await download(all, url, { incognito: true });
  assert.deepEqual(all.browser.log, ["suggest 1"]);
});

test("a tab that never answers holds the browser only for a moment", async (t) => {
  const all = await setup(t);
  const { executeScript } = all.browser.scripting;
  let asked = false;
  all.browser.scripting.executeScript = (what) => (what.func ? ((asked = true), new Promise(() => {})) : executeScript(what));
  const going = download(all, all.frame.make("x"));
  await until(() => asked);
  await settle();
  all.browser.pass(3000);
  await going;
  assert.deepEqual(all.browser.log, ["suggest 1"]);
});

test("a data: address is its own file, and the app gets only the start of the address", async (t) => {
  const all = await setup(t);
  const long = "abc".repeat(5000);
  for (const [url, bytes, start] of [
    [`data:text/plain;base64,${Buffer.from("k = ü").toString("base64")}`, "k = ü", "data:text/plain;base64,"],
    [`data:text/plain;charset=utf-8,${long}`, long, "data:text/plain;charset=utf-8,"],
    ["DATA:,a%20b,c", "a b,c", "DATA:,"],
  ]) {
    all.browser.log.length = 0;
    await download(all, url);
    assert.deepEqual(all.browser.log, TAKEN);
    const id = all.app.offered.size;
    assert.equal(bytesIn(all, id).toString(), bytes);
    const { url: sent, page_url, content_bytes } = all.app.offered.get(id);
    assert.deepEqual([sent, page_url, content_bytes], [start, `${SITE}/`, Buffer.byteLength(bytes)]);
  }
});

test("the browser keeps a file whose size is another one, or that the settings leave to it", async (t) => {
  for (const [settings, more] of [
    [{}, { totalBytes: 3 }],
    [{ takeOver: false }, {}],
    [{ smallerThan: 1 }, {}],
    [{ notFrom: "a.test" }, {}],
  ]) {
    const all = await setup(t);
    await all.browser.storage.local.set(settings);
    await download(all, all.frame.make("x"), more);
    assert.deepEqual(all.browser.log, ["suggest 1"]);
    assert.equal(all.app.offered.size, 0);
  }
});

test("the browser keeps the file when the app refuses it, stops or cannot have all of its bytes", async (t) => {
  const BACK = ["pause 1", "resume 1", "suggest 1"];
  const old = await setup(t, { status: 400 });
  await download(old, old.frame.make("x"));
  assert.deepEqual(old.browser.log, BACK);

  const full = await setup(t);
  full.app.refusesContent = true;
  await download(full, full.frame.make("x"));
  assert.deepEqual(full.browser.log, BACK);
  await until(() => full.app.dropped.length > 0);

  const closed = await setup(t);
  const { executeScript } = closed.browser.scripting;
  closed.browser.scripting.executeScript = async (what) => {
    if (what.args.length === 3) throw new Error("The tab was closed.");
    return executeScript(what);
  };
  await download(closed, closed.frame.make("x"));
  assert.deepEqual(closed.browser.log, BACK);

  const slow = await setup(t);
  const read = slow.browser.scripting.executeScript;
  slow.browser.scripting.executeScript = async (what) => {
    if (what.args.length === 3) slow.browser.pass(2500);
    return read(what);
  };
  await download(slow, slow.frame.make(Buffer.alloc(9 * MB)));
  assert.deepEqual(slow.browser.log, BACK);
  assert.ok(slow.app.contents.get(1).length <= 2);
});

test("Firefox reports such a file when it is complete, and removes it after the app has the bytes", async (t) => {
  const all = await setup(t);
  delete all.browser.downloads.onDeterminingFilename;
  all.browser.own = "moz-extension://5b0d3c1e-7a42-4c55-9f0e-3f2f6a1d9c77/";
  const url = all.frame.make("made");
  const item = { id: 1, url, state: "complete", filename: "/dl/made.ini", mime: "text/plain", totalBytes: 4, incognito: false };
  all.browser.items.set(1, item);
  await all.worker.takeover.created({ ...item, state: "in_progress", totalBytes: -1 });
  assert.deepEqual(all.browser.log, ["cancel 1", "remove 1", "erase 1"]);
  assert.deepEqual([all.app.offered.get(1).file_name, bytesIn(all).toString()], ["made.ini", "made"]);
});

test("a file that is too large alone is not kept, and pushes out no other", async (t) => {
  const all = await setup(t);
  const { page } = all.frame;
  const address = (name) => page.URL.createObjectURL(name);
  // Only `size` counts here, so the test needs no memory for it.
  const sized = (size) => Object.defineProperty(new Blob(["x"]), "size", { value: size });
  const small = all.frame.make("small");
  const [huge, full] = [address(sized(128 * MB + 1)), address(sized(128 * MB - 5))];
  for (const one of [small, huge, full]) all.frame.takeAway(one);
  const kept = [];
  all.frame.document.addEventListener("blood-dm-file", ({ detail }) => kept.push(detail));
  const has = (one) => {
    kept.length = 0;
    all.frame.document.dispatchEvent(new CustomEvent("blood-dm-file-wanted", { detail: one }));
    return kept.length === 1;
  };
  assert.deepEqual([small, huge, full].map(has), [true, false, true]);
  await download(all, small);
  assert.equal(bytesIn(all).toString(), "small");
});

test("a size that is no number does not break the limit of the kept files", async (t) => {
  const all = await setup(t);
  const { page } = all.frame;
  for (const size of [Infinity, NaN, -1, "9"]) {
    const odd = page.URL.createObjectURL(Object.defineProperty(new Blob(["x"]), "size", { value: size }));
    all.frame.takeAway(odd);
  }
  const sized = () => page.URL.createObjectURL(Object.defineProperty(new Blob(["x"]), "size", { value: 100 * MB }));
  const [first, second] = [sized(), sized()];
  // The second one pushed the first one out, and came in itself.
  all.frame.takeAway(first);
  all.frame.takeAway(second);
  let kept = 0;
  all.frame.document.addEventListener("blood-dm-file", () => kept++);
  for (const detail of [first, second]) all.frame.document.dispatchEvent(new CustomEvent("blood-dm-file-wanted", { detail }));
  assert.equal(kept, 1);
});

const waiting = (frame) => frame.run(() => globalThis.__bloodDmFiles?.size ?? 0, []);

test("only the tab that gives the file holds it, when several tabs of the site have it", async (t) => {
  const all = await setup(t);
  const twins = [all.frame, fakeFrame(SITE), fakeFrame(SITE)];
  all.browser.openTabs.set(1, { url: `${SITE}/editor`, frames: twins.slice(0, 2) });
  all.browser.openTabs.set(2, { url: `${SITE}/other`, frames: [twins[2]] });
  // All of them have a file at the same address, as with `filesystem:`.
  const [url] = twins.map((frame) => frame.make("same"));
  const file = await openMade(all.browser, url, false);
  await settle();
  const held = await Promise.all(twins.map(waiting));
  assert.ok(held.join() === "1,1,0" || held.join() === "0,0,1", held.join());
  assert.equal(Buffer.from(await file.read(0)).toString(), "same");
  await file.close();
  assert.deepEqual(await Promise.all(twins.map(waiting)), [0, 0, 0]);
});

test("the site of a file that a page made is known, also for filesystem: addresses", async (t) => {
  for (const [address, site] of [
    ["filesystem:https://a.test/temporary/a.zip", "https://a.test"],
    ["FileSystem:https://a.test:8443/persistent/a.zip", "https://a.test:8443"],
    ["blob:https://a.test/5f", "https://a.test"],
    ["https://a.test/x", "https://a.test"],
    ["filesystem:", ""],
    ["", ""],
  ]) assert.equal(madeOrigin(address), site, address);

  // Nothing but the address names the site here.
  const url = `filesystem:${SITE}/temporary/notes.ini`;
  for (const [settings, log] of [
    [{}, TAKEN],
    [{ notFrom: "b.test" }, TAKEN],
    [{ notFrom: "a.test" }, ["suggest 1"]],
    [{ siteRules: { "a.test": { takeOver: false } } }, ["suggest 1"]],
  ]) {
    const all = await setup(t);
    all.browser.openTabs.set(1, { url: "", frames: [all.frame] });
    all.frame.put(url, "x");
    await all.browser.storage.local.set(settings);
    await download(all, url, { referrer: "" });
    assert.deepEqual([all.browser.log, all.app.offered.size], [log, log === TAKEN ? 1 : 0], JSON.stringify(settings));
  }
});
