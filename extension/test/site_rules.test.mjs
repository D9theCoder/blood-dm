import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULTS, effectiveFloatingButton, isHidden, letsAppHave, removeSiteRule, ruleFor, setSiteRule } from "../src/settings.js";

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
