import { madeOrigin } from "./rules.js";

/** The most that the app takes at once. */
const PART = 1024 * 1024;
/** A tab that does not answer, for example because it waits for its page, must not hold the others up. */
const TAB_ANSWERS_WITHIN = 3000;

/** Runs in every frame of a tab, so it uses nothing from here. Only a frame of the site that made a file can read it. */
async function openInPage(address, key) {
  const KEEP = 30_000;
  const read = (from) => fetch(from).then((answer) => answer.blob()).catch(() => null);
  const inner = address.replace(/^filesystem:/i, "");
  const origin = new URL(inner).origin;
  if (origin === "null" || origin !== globalThis.origin) return null;
  // `keeper.js` has the file when the page has already taken the address away. The page itself could answer too, but only
  // with a file of its own.
  let kept = "";
  const hear = ({ detail }) => {
    if (typeof detail === "string" && detail.startsWith("blob:")) kept = detail;
  };
  document.addEventListener("blood-dm-file", hear);
  // Firefox isolates `CustomEvent.detail` between content scripts and the page world unless cloned.
  const init = typeof cloneInto === "function" ? cloneInto({ detail: address }, document.defaultView) : { detail: address };
  document.dispatchEvent(new CustomEvent("blood-dm-file-wanted", init));
  document.removeEventListener("blood-dm-file", hear);
  const file = (await read(address)) ?? (kept && (await read(kept)));
  if (!file) return null;
  const files = (globalThis.__bloodDmFiles ??= new Map());
  files.set(key, file);
  setTimeout(() => files.delete(key), KEEP);
  return file.size;
}

/** Runs in the frame that has the file. The answer can only be text. */
function readInPage(key, from, to) {
  const file = globalThis.__bloodDmFiles?.get(key);
  if (!file) return null;
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(",") + 1));
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file.slice(from, to));
  });
}

/** Drops the file reference in the frame once reading finishes or aborts. */
function dropInPage(key) {
  globalThis.__bloodDmFiles?.delete(key);
}

async function openInTab(browser, { id, url }, address, key) {
  const run = (target, func, args) => browser.scripting.executeScript({ target: { tabId: id, ...target }, func, args, injectImmediately: true });
  const answers = await browser.within(run({ allFrames: true }, openInPage, [address, key]), TAB_ANSWERS_WITHIN);
  const found = answers.filter(({ result }) => Number.isInteger(result));
  if (found.length === 0) throw new Error("not in this tab");
  const [{ frameId, result: size }] = found;
  return {
    size,
    page: url ?? "",
    async read(from) {
      const [{ result }] = await run({ frameIds: [frameId] }, readInPage, [key, from, from + PART]);
      if (typeof result !== "string") throw new Error("the page is gone");
      return bytesOf(await browser.fetch(`data:;base64,${result}`));
    },
    async close() {
      await run({ frameIds: found.map((one) => one.frameId) }, dropInPage, [key]).catch(() => {});
    },
  };
}

const bytesOf = async (answer) => new Uint8Array(await answer.arrayBuffer());

/**
 * A file that a page made itself: `{size, page, read(from)}`, where `read` gives the next bytes. Null when nobody has it any
 * more. Such a file has no address that the app could load.
 */
export async function openMade(browser, address, isPrivate) {
  if (/^data:/i.test(address)) {
    const bytes = await browser.fetch(address).then(bytesOf, () => null);
    return bytes && { size: bytes.length, page: "", read: async (from) => bytes.subarray(from, from + PART) };
  }
  const key = Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
  const tabs = (await browser.tabs.query({})).filter((tab) => !tab.discarded && Boolean(tab.incognito) === Boolean(isPrivate));
  const isOwn = ({ url = "" }) => madeOrigin(url) === madeOrigin(address);
  // Mostly a tab of the same site has it. Another page can also have that site in a frame.
  for (const some of [tabs.filter(isOwn), tabs.filter((tab) => !isOwn(tab))]) {
    const opening = some.map((tab) => openInTab(browser, tab, address, key));
    const found = await Promise.any(opening).catch(() => null);
    if (!found) continue;
    // Several tabs can have a `filesystem:` file, and one is enough.
    for (const one of opening) void one.then((other) => other !== found && other.close(), () => {});
    return found;
  }
  return null;
}
