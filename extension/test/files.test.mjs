import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { classify, kindOfName, nameInAddress, opensPage, plainName } from "../src/rules.js";
import { badgeWords, kindWords, nameForApp, nameWords, reasonWords } from "../src/words.js";
import { connected, fakeApp, fakeBrowser, load, settle, wake } from "./fake.mjs";

const PAGE = "https://a.test/page";
const sender = (more = {}) => ({ id: "own", frameId: 0, url: PAGE, tab: { id: 1, url: PAGE }, ...more });
const response = (type, headers, url = "https://a.test/get", more = {}) => ({
  url, type, method: "GET", statusCode: 200, responseHeaders: Object.entries(headers).map(([name, value]) => ({ name, value: String(value) })), ...more,
});
const names = async (sniffer) => (await sniffer.entries(1)).map(({ url }) => url.split("/").at(-1));

test("the ending of a name gives its kind", () => {
  const kinds = { "a.zip": "archive", "A.TAR.GZ": "archive", "a.b.7z": "archive", "a.msi": "program", "a.pdf": "document", "a.png": "image", "a.flac": "audio", "a.mkv": "video", "a.torrent": "file", "a.xyz": "file", a: "file" };
  for (const [name, kind] of Object.entries(kinds)) assert.equal(kindOfName(name).kind, kind, name);
  assert.deepEqual([kindOfName("A.TAR.GZ").ext, kindOfName("a.gz").ext, kindOfName("a.xyz").ext], ["tar.gz", "gz", ""]);
});

test("names in addresses, also behind a word or in a parameter", () => {
  assert.equal(nameInAddress("https://sf.test/projects/x/files/x.tar.gz/download"), "x.tar.gz");
  assert.equal(nameInAddress("https://a.test/get?filename=a%20b.zip"), "a b.zip");
  assert.equal(nameInAddress("https://s3.test/k?response-content-disposition=attachment%3B%20filename%3D%22b.zip%22"), "b.zip");
  assert.equal(nameInAddress("https://a.test/dir%2Fa.zip"), "a.zip");
  for (const none of ["https://a.test/", "https://a.zip/", "https://a.test/viewer.html?file=a.pdf", "https://a.test/?q=a.zip"]) assert.equal(nameInAddress(none), "", none);
});

test("names from a server lose their folders", () => {
  const named = (disposition) => classify(response("main_frame", { "Content-Disposition": `attachment; ${disposition}` })).name;
  assert.equal(named('filename="C:\\temp\\new\\a.zip"'), "a.zip");
  assert.equal(named("filename*=UTF-8''..%2F..%2Fa.zip"), "a.zip");
  assert.equal(named('filename="a%20b.zip"'), "a b.zip");
  assert.equal(named('filename="100% a.zip"'), "100% a.zip");
  assert.equal(named('filename="say \\"hi\\".zip"'), 'say "hi".zip');
  assert.equal(plainName("a\u0000b/c\n.zip"), "c.zip");
  assert.equal(classify(response("media", { "Content-Type": "video/mp4", "Content-Length": 9e6, "Content-Disposition": "attachment; filename=Film.mp4" })).name, "Film.mp4");
});

test("files are known by their headers, and the noise of a page is not", () => {
  const ATTACHED = { "Content-Disposition": 'attachment; filename="r.xlsx"' };
  const files = [
    ["main_frame", { "Content-Type": "application/zip" }, "archive", "zip"],
    ["sub_frame", { "Content-Type": "application/octet-stream", "Content-Disposition": "inline; filename=setup.exe" }, "program", "exe"],
    ["other", { "Content-Type": "application/pdf" }, "document", "pdf"],
    ["xmlhttprequest", { "Content-Type": "application/json", ...ATTACHED }, "document", "xlsx"],
    ["main_frame", { "Content-Type": "text/html", ...ATTACHED }, "document", "xlsx"],
    ["main_frame", { "Content-Disposition": "attachment", "Content-Length": 5 }, "file", ""],
  ];
  for (const [place, headers, fileKind, ext] of files) {
    const found = classify(response(place, headers));
    assert.deepEqual([found?.kind, found?.fileKind, found?.ext], ["file", fileKind, ext], JSON.stringify(headers));
  }
  const noise = [
    ["xmlhttprequest", { "Content-Type": "application/zip" }],
    ["xmlhttprequest", { "Content-Type": "application/json" }],
    ["xmlhttprequest", { "Content-Type": "application/json", "Content-Disposition": 'attachment; filename="response.bin"' }],
    ["xmlhttprequest", { "Content-Type": "text/javascript", "Content-Disposition": "attachment; filename=f.txt" }],
    ["other", { "Content-Type": "image/x-icon" }, "https://a.test/favicon.ico"],
    ["other", { "Content-Type": "font/ttf" }, "https://a.test/a.ttf"],
    ["other", { "Content-Type": "application/octet-stream" }, "https://a.test/a.ttf"],
    ["main_frame", { "Content-Type": "text/html" }, "https://a.test/a.zip"],
    ["main_frame", { "Content-Type": "text/html", "Content-Disposition": "attachment" }],
    ["main_frame", { "Content-Type": "application/x-chrome-extension" }, "https://a.test/a.crx"],
    ["main_frame", { "Content-Type": "application/zip" }, undefined, { method: "POST" }],
  ];
  for (const [place, headers, url, more] of noise) assert.equal(classify(response(place, headers, url, more)), null, JSON.stringify(headers));
  assert.ok(!opensPage(response("main_frame", { "Content-Type": "text/csv" })) && opensPage(response("main_frame", { "Content-Type": "application/pdf" })));
});

test("links and requests are one list behind the videos, and each file comes once", async () => {
  const browser = fakeBrowser();
  const { sniffer, requests } = wake(browser);
  const see = (list, from = sender()) => requests.answer({ type: "overlay-files", files: list.map((name) => ({ url: `https://a.test/${name}`, name, label: "" })) }, from);
  await see(["a.zip", "b.exe", "film.mp4"]);
  await see(["frame.pdf"], sender({ frameId: 4, url: "https://a.test/frame" }));
  assert.deepEqual(await names(sniffer), ["a.zip", "b.exe", "film.mp4", "frame.pdf"]);
  assert.equal(browser.badges.get(1), "4");

  await load(sniffer, "https://a.test/film.mp4", { headers: { "Content-Type": "video/mp4", "Content-Length": 9e6 } });
  await load(sniffer, "https://a.test/b.exe", { type: "main_frame", sent: { Cookie: "a=1" }, headers: { "Content-Type": "application/x-msdownload", "Content-Length": 2048 } });
  assert.deepEqual(await names(sniffer), ["film.mp4", "b.exe", "a.zip", "frame.pdf"]);
  assert.equal(browser.badges.get(1), "4");
  await see(["b.exe", "c.7z"]);
  assert.deepEqual(await names(sniffer), ["film.mp4", "b.exe", "frame.pdf", "c.7z"]);
  const file = (await sniffer.entries(1))[1];
  assert.deepEqual([file.size, file.headers], [2048, [{ name: "Cookie", value: "a=1" }]]);

  await load(sniffer, "https://a.test/frame", { type: "sub_frame", frame: 4, headers: { "Content-Type": "text/html" } });
  assert.deepEqual(await names(sniffer), ["film.mp4", "b.exe", "c.7z"]);
  await load(sniffer, "https://a.test/next", { type: "main_frame", headers: { "Content-Type": "text/html" } });
  assert.deepEqual(await names(sniffer), []);
  assert.equal(browser.badges.get(1), "");
});

test("a link that leads somewhere else is the same file", async () => {
  const { sniffer, requests } = wake(fakeBrowser());
  const files = [{ url: "https://a.test/get/a.zip", name: "a.zip" }];
  await requests.answer({ type: "overlay-files", files }, sender());
  const common = { requestId: "x", method: "GET", tabId: 1, frameId: 0, type: "main_frame" };
  await sniffer.sent({ ...common, url: files[0].url, requestHeaders: [] });
  await sniffer.sent({ ...common, url: "https://cdn.test/1", requestHeaders: [] });
  await sniffer.received({ ...common, ...response("main_frame", { "Content-Type": "application/zip" }, "https://cdn.test/1") });
  await requests.answer({ type: "overlay-files", files }, sender());
  assert.deepEqual((await sniffer.entries(1)).map(({ url }) => url), ["https://cdn.test/1"]);
});

test("links from a page are checked and counted, and never push a video out", async () => {
  const browser = fakeBrowser();
  await browser.storage.session.set({ connection: { port: 4567, token: "t" } });
  const { sniffer, requests } = wake(browser);
  const see = (files) => requests.answer({ type: "overlay-files", files }, sender());
  for (const files of [undefined, "x", { length: 3 }, [null, 5, {}, { url: 5 }, { url: "javascript:a.zip" }, { url: "file:///C:/a.zip" }, { url: `https://a.test/${"a".repeat(9000)}.zip` }, { url: "http://127.0.0.1:4567/a.zip" }]]) await see(files);
  assert.deepEqual(await sniffer.entries(1), []);
  await see([{ url: "https://a.test/a.zip#x", name: "..\\..\\evil\u0007.exe", label: "x".repeat(500), headers: [{ name: "Cookie", value: "x" }] }]);
  const [{ url, name, label, headers, ext }] = await sniffer.entries(1);
  assert.deepEqual([url, name, label.length, headers, ext], ["https://a.test/a.zip", "evil.exe", 200, null, "exe"]);
  await load(sniffer, "https://a.test/a.mp4", { headers: { "Content-Type": "video/mp4", "Content-Length": 9e6 } });
  await see(Array.from({ length: 500 }, (_, i) => ({ url: `https://a.test/${i}.zip` })));
  const entries = await sniffer.entries(1);
  assert.deepEqual([entries.length, entries[0].kind], [101, "video"]);
});

test("files wake up with the worker, and an older saved tab still works", async () => {
  const browser = fakeBrowser();
  await browser.storage.session.set({ "tab-1": { page: PAGE, frames: {}, framePages: {}, entries: [] } });
  const { requests } = wake(browser);
  await requests.answer({ type: "overlay-files", files: [{ url: "https://a.test/a.zip" }] }, sender());
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(await names(wake(browser).sniffer), ["a.zip"]);
});

test("a click on a file sends it with its name, and the list says what it is", async (t) => {
  const browser = fakeBrowser();
  const app = await fakeApp(t);
  await connected(browser, app);
  browser.openTabs.set(1, { url: PAGE, title: "Page" });
  browser.jar = [{ name: "a", value: "1", path: "/" }];
  const { requests } = wake(browser);
  const url = "https://a.test/x.tar.gz";
  await requests.answer({ type: "overlay-files", files: [{ url, name: "", label: "Get it" }] }, sender());
  assert.deepEqual(await requests.answer({ type: "list", tabId: 1 }), [{ url, kind: "file", size: null, extra: false, name: "x.tar.gz", fileKind: "archive", badge: "TAR.GZ" }]);
  assert.deepEqual(await requests.answer({ type: "download", tabId: 1, url }), {});
  const { headers, ...sent } = app.added.get(1);
  assert.deepEqual(sent, { url, page_url: PAGE, file_name: "x.tar.gz", stream: false });
  assert.equal(headers.find(({ name }) => name === "Cookie").value, "a=1");
  assert.deepEqual((await requests.answer({ type: "qualities", tabId: 1, url })).qualities, [{ format: "", label: "Archive TAR.GZ", words: "" }]);
  // The button is about videos only.
  assert.deepEqual((await requests.answer({ type: "overlay-open" }, sender())).entries, []);
});

test("the files that the app finds can be downloaded, and no other address", async (t) => {
  const browser = fakeBrowser();
  const app = await fakeApp(t);
  await connected(browser, app);
  browser.openTabs.set(1, { url: PAGE, title: "Page" });
  browser.openTabs.set(2, { url: "https://b.test/", title: "Other" });
  browser.stores = [{ id: "0", tabIds: [1, 2] }];
  const { requests, sniffer } = wake(browser);
  await sniffer.tabUpdated(1, { url: PAGE });
  const url = "https://cdn.test/app-setup";
  const file = { url, name: "x/Setup.exe", ext: "exe", kind: "program", size_bytes: 2048 };
  app.probes = [{ status: "ready", title: "", kind: "page", qualities: [], files: [file, { url: "file:///C:/x" }, null, { ...file, url: "https://cdn.test/2", kind: "<b>", ext: "<b>", name: 5, size_bytes: -1 }], needs_tool: "yt-dlp", error: "" }];
  const found = await requests.answer({ type: "qualities", tabId: 1, start: true });
  assert.deepEqual([found.error, found.needsTool, found.qualities], [undefined, "yt-dlp", []]);
  assert.deepEqual(found.files, [
    { url, kind: "file", size: 2048, extra: false, name: "Setup.exe", fileKind: "program", badge: "EXE", words: "Program, 2 KB" },
    { url: "https://cdn.test/2", kind: "file", size: null, extra: false, name: "2", fileKind: "file", badge: "FILE", words: "File" },
  ]);
  assert.deepEqual(await requests.answer({ type: "download", tabId: 1, url }), {});
  assert.deepEqual([app.added.get(1).url, app.added.get(1).file_name, app.added.get(1).page_url], [url, "Setup.exe", PAGE]);
  // The popup can stay open while the worker sleeps.
  await settle();
  assert.deepEqual(await wake(browser).requests.answer({ type: "download", tabId: 1, url }), {});
  for (const [tabId, address] of [[2, url], [1, "https://cdn.test/other"]]) assert.deepEqual(await requests.answer({ type: "download", tabId, url: address }), { error: "gone" });
  await sniffer.tabUpdated(1, { url: "https://a.test/next" });
  assert.deepEqual(await requests.answer({ type: "download", tabId: 1, url }), { error: "gone" });

  app.probes = [{ status: "empty", title: "", kind: "page", qualities: [], files: [], needs_tool: "", error: "" }];
  const empty = await requests.answer({ type: "qualities", tabId: 2, start: true });
  assert.deepEqual(empty, { name: "Other", qualities: [], needsTool: "", picker: null });
});

test("the words are about files", () => {
  const file = (more) => ({ kind: "file", url: "https://a.test/get?id=1", ...more });
  const words = { archive: "Archive", program: "Program", document: "Document", image: "Image", file: "File", audio: "Sound", video: "Video" };
  for (const [fileKind, word] of Object.entries(words)) assert.equal(kindWords(file({ fileKind })), word);
  assert.equal(kindWords(file({ fileKind: "archive", size: 24 * 1024 * 1024 })), "Archive, 24 MB");
  assert.deepEqual([badgeWords({ ext: "tar.gz" }), badgeWords({ ext: "" })], ["TAR.GZ", "FILE"]);
  assert.deepEqual([nameWords(file({ label: "Get it" }), "Page"), nameForApp(file({ label: "Get it" }), "Page")], ["Get it", null]);
  assert.equal(reasonWords("none"), "No downloadable files or media found here.");
  assert.equal(reasonWords("gone"), "The page changed. Load it again, then try once more.");
  for (const name of ["src/words.js", "src/overlay.js", "src/popup-view.js", "popup.html"]) {
    assert.doesNotMatch(readFileSync(new URL(`../${name}`, import.meta.url), "utf8"), /There is no video|No videos found|Play the video/);
  }
});
