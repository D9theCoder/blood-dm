import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULTS,
  effectiveFloatingButton,
  hideAt,
  isHidden,
  letsAppHave,
  readSettings,
  removeSiteRule,
  resetSite,
  ruleFor,
  saveSettings,
  setSiteRule,
  showAt,
  showsButtonIn,
} from "../src/settings.js";
import { fakeBrowser, wake } from "./fake.mjs";

const MB = 1024 * 1024;

test("per-site rules match exact host and parent domains", () => {
  const rules = setSiteRule({}, "https://youtube.com/watch?v=1", { floatingButton: false, takeOver: false });
  assert.deepEqual(ruleFor({ siteRules: rules }, "https://www.youtube.com/watch?v=2"), {
    host: "youtube.com",
    floatingButton: false,
    takeOver: false,
  });
  assert.equal(ruleFor({ siteRules: rules }, "https://notyoutube.com/watch"), null);
});

test("per-site floatingButton overrides global floatingButton and hiddenOn", () => {
  const rules = setSiteRule({}, "https://vimeo.com", { floatingButton: false });
  const settings = { ...DEFAULTS, floatingButton: true, siteRules: rules };
  assert.equal(effectiveFloatingButton(settings, "https://player.vimeo.com/video/1"), false);
  assert.equal(isHidden(settings, "https://player.vimeo.com/video/1"), true);
  assert.equal(effectiveFloatingButton(settings, "https://example.com/v"), true);

  // Explicit per-site enable overrides global off + hiddenOn.
  const forceOn = {
    ...DEFAULTS,
    floatingButton: false,
    hiddenOn: "trusted.example",
    siteRules: setSiteRule({}, "trusted.example", { floatingButton: true }),
  };
  assert.equal(effectiveFloatingButton(forceOn, "https://trusted.example/clip"), true);
  assert.equal(isHidden(forceOn, "https://trusted.example/clip"), false);
});

test("per-site takeOver and smallerThan override global download takeover", () => {
  const rules = setSiteRule(
    setSiteRule({}, "docs.example", { takeOver: false }),
    "big.example",
    { takeOver: true, smallerThan: 50 },
  );
  const settings = { ...DEFAULTS, takeOver: true, smallerThan: 1, siteRules: rules };

  assert.equal(letsAppHave(settings, 100 * 1024 * 1024, ["https://docs.example/file.zip"]), false);
  assert.equal(letsAppHave(settings, 10 * 1024 * 1024, ["https://big.example/file.zip"]), false);
  assert.equal(letsAppHave(settings, 60 * 1024 * 1024, ["https://big.example/file.zip"]), true);

  // Clearing all fields or removing a host cleans up the entry.
  const cleared = setSiteRule(rules, "docs.example", { takeOver: null });
  assert.equal("docs.example" in cleared, false);
  const removed = removeSiteRule(cleared, "big.example");
  assert.deepEqual(removed, {});
});

test("a host with the name of something that every object has is a host like others", () => {
  for (const name of ["constructor", "toString", "valueOf", "hasOwnProperty", "__proto__"]) {
    for (const address of [`http://${name}/file.zip`, `https://a.${name}/`]) {
      assert.equal(ruleFor({ siteRules: {} }, address), null, address);
      assert.equal(letsAppHave({ ...DEFAULTS, siteRules: {} }, 5 * MB, [address]), true, address);
      assert.equal(effectiveFloatingButton({ ...DEFAULTS, siteRules: {} }, address), true, address);
    }
  }
  const rules = setSiteRule({}, "http://constructor/", { takeOver: false });
  assert.deepEqual(Object.keys(rules), ["constructor"]);
  assert.equal(letsAppHave({ ...DEFAULTS, siteRules: rules }, 5 * MB, ["http://constructor/file.zip"]), false);
  assert.deepEqual(setSiteRule(rules, "http://constructor/", { takeOver: null }), {});

  const none = setSiteRule({}, "http://__proto__/", { takeOver: false });
  assert.deepEqual(Object.keys(none), []);
  assert.equal(Object.getPrototypeOf(none), Object.prototype);
});

test("a rule that is broken or empty says nothing", () => {
  for (const siteRules of [null, "x", [], { "a.test": null }, { "a.test": "no" }, { "a.test": { takeOver: "no", smallerThan: NaN, floatingButton: 0 } }]) {
    const settings = { ...DEFAULTS, siteRules };
    assert.equal(letsAppHave(settings, 5 * MB, ["https://a.test/x"]), true);
    assert.equal(effectiveFloatingButton(settings, "https://a.test/x"), true);
  }
});

test("a more exact host keeps what its parent says about other things", () => {
  const siteRules = { "a.test": { takeOver: false, floatingButton: false, smallerThan: 9 }, "cdn.a.test": { floatingButton: true } };
  const settings = { ...DEFAULTS, siteRules };
  assert.equal(effectiveFloatingButton(settings, "https://cdn.a.test/v"), true);
  assert.equal(isHidden(settings, "https://cdn.a.test/v"), false);
  assert.equal(effectiveFloatingButton(settings, "https://www.a.test/v"), false);
  assert.equal(letsAppHave(settings, 100 * MB, ["https://cdn.a.test/x"]), false);
  const allowed = { ...settings, siteRules: { ...siteRules, "cdn.a.test": { takeOver: true } } };
  assert.equal(letsAppHave(allowed, 10 * MB, ["https://cdn.a.test/x"]), true);
  assert.equal(letsAppHave(allowed, 8 * MB, ["https://cdn.a.test/x"]), false);
});

test("the switch and the size come from the addresses one by one", () => {
  const page = "https://page.test/list";
  const file = "https://files.test/x.zip";
  const lets = (siteRules, size, more = {}) => letsAppHave({ ...DEFAULTS, ...more, siteRules }, size, [page, file]);

  // The first address has a rule about something else.
  assert.equal(lets({ "page.test": { floatingButton: true }, "files.test": { takeOver: false } }, 5 * MB), false);
  assert.equal(lets({ "page.test": { floatingButton: false }, "files.test": { smallerThan: 10 } }, 5 * MB), false);
  assert.equal(lets({ "page.test": { floatingButton: false }, "files.test": { smallerThan: 10 } }, 15 * MB), true);

  // One has the switch and the other the size.
  const both = { "page.test": { takeOver: true }, "files.test": { smallerThan: 10 } };
  assert.equal(lets(both, 5 * MB, { takeOver: false }), false);
  assert.equal(lets(both, 15 * MB, { takeOver: false, notFrom: "files.test" }), true);

  // Both have it: the first address counts.
  assert.equal(lets({ "page.test": { takeOver: true }, "files.test": { takeOver: false } }, 5 * MB), true);
  assert.equal(lets({ "page.test": { smallerThan: 0 }, "files.test": { smallerThan: 10 } }, 5 * MB, { smallerThan: 20 }), true);

  // Nobody has it.
  assert.equal(lets({}, 5 * MB, { notFrom: "files.test" }), false);
  assert.equal(lets({}, 5 * MB, { takeOver: false }), false);
  assert.equal(lets({}, -1, { smallerThan: 10 }), true);
});

test("a reset at a page takes away the rule of its parent domain, and no other", () => {
  const rules = { "a.test": { takeOver: false }, "b.test": { takeOver: false } };
  assert.deepEqual(resetSite(rules, "https://www.shop.a.test/x"), { "b.test": { takeOver: false } });
  assert.deepEqual(resetSite({ ...rules, "shop.a.test": { smallerThan: 3 } }, "https://shop.a.test/x"), rules);
  assert.deepEqual(resetSite(rules, "https://c.test/"), rules);
  assert.deepEqual(resetSite(rules, "about:blank"), rules);
  assert.deepEqual(rules, { "a.test": { takeOver: false }, "b.test": { takeOver: false } });
});

test("the button shows again at a page that a parent domain hides, and other rules stay", () => {
  const page = "https://m.video.a.test/watch";
  const settings = {
    ...DEFAULTS,
    hiddenOn: "b.test\na.test",
    siteRules: { "a.test": { floatingButton: false, takeOver: false }, "video.a.test": { floatingButton: false }, "b.test": { floatingButton: false } },
  };
  assert.equal(isHidden(settings, page), true);
  const change = showAt(settings, page);
  assert.deepEqual(change, { hiddenOn: "b.test", siteRules: { "a.test": { takeOver: false }, "b.test": { floatingButton: false } } });
  assert.equal(effectiveFloatingButton({ ...settings, ...change }, page), true);
});

test("the button can be hidden at a page where a rule shows it", () => {
  const settings = { ...DEFAULTS, siteRules: { "a.test": { floatingButton: true, smallerThan: 4 } } };
  for (const address of ["https://a.test/v", "https://www.a.test/v"]) {
    const next = { ...settings, ...hideAt(settings, address) };
    assert.equal(isHidden(next, address), true, address);
    assert.equal(letsAppHave(next, 3 * MB, [address]), false);
    assert.equal(isHidden({ ...next, ...showAt(next, address) }, address), false, address);
  }
  assert.deepEqual(hideAt(DEFAULTS, "https://a.test/v"), { hiddenOn: "a.test" });
});

test("the page decides about the button in its frames, and a site of a frame can only hide it", () => {
  const page = "https://page.test/v";
  const embed = "https://embed.test/player";
  const shows = (settings, frame = embed, at = page) => showsButtonIn({ ...DEFAULTS, ...settings }, at, frame);
  const rules = (page, embed) => ({ siteRules: { ...(page !== null && { "page.test": { floatingButton: page } }), ...(embed !== null && { "embed.test": { floatingButton: embed } }) } });

  assert.equal(shows({}), true);
  assert.equal(shows({ floatingButton: false }), false);
  assert.equal(shows({ floatingButton: false, ...rules(true, null) }), true);
  assert.equal(shows({ floatingButton: false, ...rules(null, true) }), false);
  assert.equal(shows(rules(false, null)), false);
  assert.equal(shows(rules(false, true)), false);
  assert.equal(shows(rules(null, false)), false);
  assert.equal(shows(rules(true, false)), false);
  assert.equal(shows({ hiddenOn: "embed.test" }), false);
  assert.equal(shows({ hiddenOn: "embed.test", ...rules(true, null) }), false);
  assert.equal(shows({ hiddenOn: "embed.test", ...rules(true, true) }), true);
  assert.equal(shows({ hiddenOn: "page.test", ...rules(true, null) }), true);

  for (const frame of ["about:blank", "about:srcdoc", "blob:https://embed.test/1", "", undefined]) {
    assert.equal(shows({ floatingButton: false, ...rules(true, null) }, frame), true, String(frame));
    assert.equal(shows(rules(false, null), frame), false, String(frame));
    assert.equal(shows({ floatingButton: false }, frame), false, String(frame));
    assert.equal(shows({}, frame), true, String(frame));
  }
  // The browser does not always tell the address of the tab.
  assert.equal(shows({}, embed, undefined), true);
  assert.equal(shows({ floatingButton: false }, "about:blank", undefined), false);
});

test("the button of a frame without an address follows the rule of the page", async () => {
  const browser = fakeBrowser();
  const { requests } = wake(browser);
  const url = "https://page.test/v";
  const frame = { id: "own", frameId: 2, url: "about:blank", tab: { id: 1, url } };
  const shows = async (from) => (await requests.answer({ type: "overlay-state" }, from)).show;
  await saveSettings(browser, { floatingButton: false });
  assert.equal(await shows(frame), false);
  await saveSettings(browser, { siteRules: { "page.test": { floatingButton: true } } });
  assert.equal(await shows(frame), true);
  await requests.answer({ type: "overlay-hide" }, frame);
  assert.equal(await shows(frame), false);
  assert.equal(await shows({ ...frame, frameId: 0, url }), false);
  assert.equal((await readSettings(browser)).hiddenOn, "page.test");
});

test("skipExtensions excludes matching file types globally and per-site while allowing other files", () => {
  const settings = { ...DEFAULTS, takeOver: true, skipExtensions: ".PDF, ics; tar.gz" };
  assert.equal(letsAppHave(settings, 10 * MB, ["https://a.test/manual.pdf"], "manual.pdf"), false);
  assert.equal(letsAppHave(settings, 10 * MB, ["https://a.test/invite.ics"], ""), false);
  assert.equal(letsAppHave(settings, 10 * MB, ["https://a.test/src.tar.gz"], "src.tar.gz"), false);
  assert.equal(letsAppHave(settings, 10 * MB, ["https://a.test/app.zip"], "app.zip"), true);

  // Per-site rule can clear skipExtensions to intercept PDFs on a specific host.
  const siteOverride = {
    ...settings,
    siteRules: setSiteRule({}, "books.test", { skipExtensions: "" }),
  };
  assert.equal(letsAppHave(siteOverride, 10 * MB, ["https://books.test/book.pdf"], "book.pdf"), true);
});

