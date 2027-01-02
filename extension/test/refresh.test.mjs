import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { linksToFile } from "../src/links.js";
import { connected, fakeApp, fakeBrowser, load, OWN_ID, wake } from "./fake.mjs";

async function site(t, answer) {
  const asked = [];
  const server = http.createServer((request, response) => {
    asked.push(`${request.url} ${request.headers.range ?? "page"}`);
    const [status, body] = answer(request.url);
    response.writeHead(status, { "Content-Type": "text/html" });
    response.end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => (server.closeAllConnections(), server.close()));
  // Node resolves localhost itself, so the site has another name than the app.
  return { asked, origin: `http://localhost:${server.address().port}` };
}

async function setup(t, { answer, tab = true }) {
  const browser = fakeBrowser();
  const app = await fakeApp(t);
  await connected(browser, app);
  const { asked, origin } = await site(t, answer);
  const page = `${origin}/watch?v=1`;
  if (tab) browser.openTabs.set(1, { url: `${page}#t=5` });
  const worker = wake(browser);
  const plainFetch = browser.fetch;
  browser.fetch = (url, options) => {
    void worker.sniffer.sent({
      url,
      method: "GET",
      requestId: "own",
      tabId: -1,
      initiator: `chrome-extension://${OWN_ID}`,
      requestHeaders: [{ name: "Cookie", value: "fresh=1" }],
    });
    return plainFetch(url, options);
  };
  await worker.refresh.handedOver(page);
  const old = `${origin}/v/film.mp4?sig=old`;
  app.refreshes = [{ id: 3, page_url: page, url: old, stream: false }];
  const seen = async (url, more) => {
    browser.time += 1000;
    await load(worker.sniffer, url, { sent: { Cookie: "seen=1" }, ...more });
  };
  return { browser, app, asked, origin, page, old, worker, seen };
}

test("(a) a newer address with the same path from the tab", async (t) => {
  const all = await setup(t, { answer: () => [206, "x"] });
  await all.seen(all.old);
  await all.seen(`${all.origin}/v/other.mp4?sig=new`);
  await all.seen(`${all.origin}/v/film.mp4?sig=elsewhere`, { tab: 2 });
  await all.seen(`${all.origin}/v/film.mp4?sig=new`);
  await all.worker.refresh.run();
  assert.deepEqual(all.app.refreshed, [
    {
      id: 3,
      url: `${all.origin}/v/film.mp4?sig=new`,
      page_url: all.page,
      file_name: null,
      headers: [{ name: "Cookie", value: "fresh=1" }],
      stream: false,
    },
  ]);
  assert.deepEqual(all.asked, ["/v/film.mp4?sig=new bytes=0-0"]);
});

test("(a) a request without known headers gets those of the check, or is not sent", async (t) => {
  for (const seenByListener of [true, false]) {
    const all = await setup(t, { answer: (url) => (url.startsWith("/watch") ? [200, ""] : [206, "x"]) });
    await all.seen(`${all.origin}/v/film.mp4?sig=new`, { sent: {}, type: "other" });
    assert.equal((await all.worker.sniffer.newerThan(1, all.old))[0].headers, null);
    if (!seenByListener) all.worker.sniffer.ownHeaders = async () => null;
    await all.worker.refresh.run();
    assert.deepEqual(all.app.refreshed.map(({ headers }) => headers), seenByListener ? [[{ name: "Cookie", value: "fresh=1" }]] : []);
  }
});

test("(a) an older address does not count", async (t) => {
  const all = await setup(t, { answer: (url) => (url.startsWith("/watch") ? [200, ""] : [206, "x"]) });
  await all.seen(`${all.origin}/v/film.mp4?sig=older`);
  await all.seen(all.old);
  await all.worker.refresh.run();
  assert.deepEqual(all.app.refreshed, []);
});

test("(b) the page has the new address", async (t) => {
  const all = await setup(t, {
    answer: (url) =>
      url.startsWith("/watch") ? [200, `<a href="/v/film.mp4?sig=old">old</a><a href="/w/film.mp4?a=1&amp;sig=new">new</a>`] : [200, "x"],
  });
  await all.worker.refresh.run();
  assert.deepEqual(all.app.refreshed.map(({ url }) => url), [`${all.origin}/w/film.mp4?a=1&sig=new`]);
  assert.deepEqual(all.asked, ["/watch?v=1 page", "/w/film.mp4?a=1&sig=new bytes=0-0"]);
});

test("a wrong candidate is not sent, and the next one counts", async (t) => {
  const all = await setup(t, {
    answer: (url) => {
      if (url.startsWith("/watch")) return [200, `<video src='/v/film.mp4?sig=good'></video>`];
      return url.includes("good") ? [206, "x"] : [403, ""];
    },
  });
  await all.seen(all.old);
  await all.seen(`${all.origin}/v/film.mp4?sig=bad`);
  await all.worker.refresh.run();
  assert.deepEqual(all.app.refreshed.map(({ url }) => url), [`${all.origin}/v/film.mp4?sig=good`]);
});

test("the headers of a check that failed are forgotten, and those of the one that worked go to the app", async (t) => {
  const all = await setup(t, {
    answer: (url) => (url.startsWith("/watch") ? [200, "<video src='/v/film.mp4?sig=good'></video>"] : url.includes("good") ? [206, "x"] : [403, ""]),
  });
  const { sniffer } = all.worker;
  const expected = new Set();
  const { expectOwn, forgetOwn, ownHeaders } = sniffer;
  sniffer.expectOwn = (url) => (expected.add(url), expectOwn.call(sniffer, url));
  sniffer.forgetOwn = (url) => (expected.delete(url), forgetOwn.call(sniffer, url));
  sniffer.ownHeaders = (url) => (expected.delete(url), ownHeaders.call(sniffer, url));
  await all.seen(all.old);
  const bad = `${all.origin}/v/film.mp4?sig=bad`;
  await all.seen(bad);
  await all.worker.refresh.run();
  assert.deepEqual([all.app.refreshed.length, all.app.refreshed[0].headers, [...expected]], [1, [{ name: "Cookie", value: "fresh=1" }], []]);
  assert.equal(await ownHeaders.call(sniffer, bad), undefined);
});

test("a private tab is not asked with the cookies of the other windows, and an ordinary one beside it is", async (t) => {
  const answer = (url) => (url.startsWith("/watch") ? [200, `<a href="/v/film.mp4?sig=new">x</a>`] : [206, "x"]);
  const all = await setup(t, { answer, tab: false });
  all.browser.openTabs.set(1, { url: all.page, incognito: true });
  await all.worker.refresh.run();
  assert.deepEqual([all.asked, all.app.refreshed], [[], []]);
  all.browser.openTabs.set(2, { url: all.page, incognito: false });
  await all.worker.refresh.run();
  assert.equal(all.app.refreshed.length, 1);
});

test("without its tab nothing happens", async (t) => {
  const all = await setup(t, { answer: () => [200, ""], tab: false });
  all.browser.openTabs.set(5, { url: `${all.origin}/watch?v=2` });
  await all.worker.refresh.run();
  assert.deepEqual(all.asked, []);
  assert.equal((await all.browser.storage.session.get("tries")).tries, undefined);
});

test("one try in 2 minutes and 5 in total, also after the worker slept", async (t) => {
  const all = await setup(t, { answer: () => [200, "nothing here"] });
  await all.worker.refresh.run();
  all.browser.time += 119_000;
  await all.worker.refresh.run();
  assert.equal(all.asked.length, 1);
  for (let i = 0; i < 8; i++) {
    all.browser.time += 121_000;
    await wake(all.browser).refresh.run();
  }
  assert.equal(all.asked.length, 5);
});

const period = (browser) => browser.alarmsSet.get("refresh")?.periodInMinutes;
const DAY = 24 * 60 * 60 * 1000;

test("the alarm ends 7 days after the last handover", async (t) => {
  const all = await setup(t, { answer: () => [200, ""] });
  all.browser.time += 7 * DAY - 1;
  await all.worker.refresh.run();
  assert.equal(period(all.browser), 0.5);
  const calls = all.app.calls.length;
  all.browser.time += 1;
  await all.worker.refresh.run();
  assert.equal(period(all.browser), undefined);
  assert.equal(all.app.calls.length, calls);
});

test("after a restart of the browser the link still gets renewed", async (t) => {
  const all = await setup(t, { answer: (url) => (url.startsWith("/watch") ? [200, `<a href="/v/film.mp4?sig=new">x</a>`] : [206, "x"]) });
  all.browser.storage.session.values.clear();
  all.browser.alarmsSet.clear();
  all.browser.time += 3 * DAY;
  const { refresh, sniffer } = wake(all.browser);
  sniffer.ownHeaders = async () => [{ name: "Cookie", value: "fresh=1" }];
  await refresh.schedule();
  assert.equal(period(all.browser), 0.5);
  await refresh.run();
  assert.deepEqual(all.app.refreshed.map(({ url }) => url), [`${all.origin}/v/film.mp4?sig=new`]);
});

test("without any handover a restart sets no alarm", async () => {
  const browser = fakeBrowser();
  await wake(browser).refresh.schedule();
  assert.equal(browser.alarmsSet.size, 0);
});

test("a closed app is asked every 5 minutes, never started, and every 30 seconds when it answers again", async (t) => {
  const all = await setup(t, { answer: () => [200, ""] });
  const { native } = all.browser;
  const close = async () => {
    await all.browser.storage.session.remove("connection");
    all.browser.native = () => ({ error: "not_running" });
    await all.worker.refresh.run();
    assert.equal(period(all.browser), 5);
  };
  await close();
  assert.deepEqual(all.browser.nativeCalls.map(({ start }) => start), [false]);
  await wake(all.browser).refresh.schedule();
  assert.equal(period(all.browser), 5);

  all.browser.native = native;
  await all.worker.refresh.run();
  assert.equal(period(all.browser), 0.5);

  await close();
  await all.worker.refresh.handedOver("");
  assert.equal(period(all.browser), 0.5);

  await close();
  assert.equal(await all.worker.requests.answer({ type: "state" }), "closed");
  assert.equal(period(all.browser), 5);
  all.browser.native = native;
  assert.equal(await all.worker.requests.answer({ type: "state" }), "ready");
  assert.equal(period(all.browser), 0.5);
});

test("an alarm that need not change is not set again, because it would start to count again", async (t) => {
  const all = await setup(t, { answer: () => [200, ""] });
  let created = 0;
  all.browser.alarms.create = async () => void created++;
  await all.worker.refresh.run();
  await all.worker.refresh.handedOver(all.page);
  await wake(all.browser).refresh.schedule();
  assert.equal(created, 0);
});

test("links come from attributes and JSON only", () => {
  const expired = "https://cdn.test/a/film%20one.mp4?s=old";
  const page = `
    <p>https://cdn.test/a/film%20one.mp4?s=text</p>
    <a title="x" href=https://cdn.test/film%20one.mp4?s=1>
    <div data-config="{&quot;u&quot;:&quot;https:\\/\\/cdn.test\\/film one.mp4?s=2&amp;b=1&quot;}"></div>
    <div data-src='//cdn.test/b/film%20one.mp4?s=3'></div>
    <script>let it = "don't"; x = {"u":"https:\\/\\/cdn.test\\/film%20one.mp4?s=4\\u0026b=2"}</script>
    <script>y = "{\\"u\\":\\"https:\\\\/\\\\/cdn.test\\\\/film%20one.mp4?s=5\\"}"</script>
    <a href="https://cdn.test/a/film%20one.mp4?s=old"></a>
    <a href="https://cdn.test/film%20one.mp4.html"></a>
    <a href="javascript:film%20one.mp4"></a>
    <a href="http://127.0.0.1:80/film%20one.mp4"></a>`;
  assert.deepEqual(linksToFile(page, "https://site.test/watch", expired), [
    "https://cdn.test/film%20one.mp4?s=1",
    "https://cdn.test/film%20one.mp4?s=2&b=1",
    "https://cdn.test/b/film%20one.mp4?s=3",
    "https://cdn.test/film%20one.mp4?s=4&b=2",
    "https://cdn.test/film%20one.mp4?s=5",
  ]);
  assert.deepEqual(linksToFile(`{"u":"/x/film one.mp4?s=6"}`, "https://site.test/", expired), ["https://site.test/x/film%20one.mp4?s=6"]);
});

test("a page of 5 MB that wants to block the search does not", () => {
  const start = performance.now();
  for (const unit of ["<script", "\\", ' data-a="', "&#x", '"', " href"]) {
    linksToFile(`<script>${unit.repeat((5 * 1024 * 1024) / unit.length)}`, "https://a.test/", "https://a.test/film.mp4");
  }
  assert.ok(performance.now() - start < 15_000);
});
