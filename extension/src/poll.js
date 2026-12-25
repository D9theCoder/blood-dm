const FIRST = [50, 100];
const OFTEN = 200;
const SELDOM = 400;
const LONG = 10_000;

/** Waits between two questions about the same thing: short at first, because most answers are there at once. */
export function pauses(browser) {
  const start = browser.now();
  let asked = 0;
  return () => browser.wait(FIRST[asked++] ?? (browser.now() - start < LONG ? OFTEN : SELDOM));
}
