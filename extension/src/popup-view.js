import { kindWords, reasonWords } from "./words.js";

function element(document, name, className, text) {
  const made = document.createElement(name);
  made.className = className;
  if (text) made.textContent = text;
  return made;
}

/** The page itself, when no video is known on it. */
export const PAGE = "this-page";
/** Only the app knows what is behind these. */
const LISTED = ["page", "playlist", PAGE];

/** Lets `button` act once, or again after an error. `tell` shows what happens now, `fail` what went wrong. */
function once(button, act, { tell, fail, during, after }) {
  button.addEventListener("click", async () => {
    if (button.getAttribute("aria-disabled") === "true") return;
    button.setAttribute("aria-disabled", "true");
    fail("");
    tell(during);
    const answer = await act().catch(() => null);
    const failed = !answer || Boolean(answer.error);
    tell(failed ? "" : after);
    if (!failed) return;
    fail(reasonWords(answer?.error));
    button.setAttribute("aria-disabled", "false");
  });
}

function textsOf(document, entry) {
  const texts = element(document, "div", "texts");
  const name = element(document, "div", "name", entry.name);
  name.title = entry.name;
  const reason = element(document, "div", "reason");
  reason.setAttribute("role", "status");
  const say = (text, isError = false) => {
    reason.className = isError ? "reason error" : "reason";
    reason.textContent = text;
  };
  return { texts, name, reason, say };
}

/** An ordinary file, which has only one quality. */
function fileRow(document, entry, { download }) {
  const item = element(document, "li", "row");
  const { texts, name, reason, say } = textsOf(document, entry);
  texts.append(name, element(document, "div", "kind", kindWords(entry)), reason);
  const button = element(document, "button", "download", "Download");
  button.type = "button";
  button.setAttribute("aria-label", `Download ${entry.name}`);
  const tell = (text) => {
    button.textContent = text || "Download";
    button.setAttribute("aria-label", `${text || "Download"} ${entry.name}`);
  };
  once(button, () => download(entry), { tell, fail: (text) => say(text, true), during: "Downloading…", after: "Started" });
  item.append(texts, button);
  return item;
}

/** A page or a playlist with its qualities. With `now` they are looked for at once, else after a click. */
function listedRow(document, entry, actions, now, isClick) {
  const item = element(document, "li", "row listed");
  const { texts, name, reason, say } = textsOf(document, entry);
  texts.append(name, reason);
  const look = element(document, "button", "download", "Qualities");
  look.type = "button";
  look.setAttribute("aria-label", `Show the qualities of ${entry.name}`);
  const list = element(document, "div", "qualities");
  const button = (className, text) => Object.assign(element(document, "button", className, text), { type: "button" });
  const open = (className, text) => {
    const made = button(className, text);
    once(made, () => actions.choose(entry), { tell: say, fail: (words) => say(words, true), during: "Opening blood-dm…", after: "Sent to blood-dm" });
    return made;
  };

  const show = ({ name: title, qualities, needsTool, error }) => {
    if (title) name.textContent = name.title = title;
    if (error) say(error, true);
    else say(qualities.length > 0 ? "" : `This video needs ${needsTool}, free software.`);
    const rows = qualities.map(({ format, label, words }) => {
      const made = button("quality", "");
      const state = element(document, "span", "state");
      made.append(element(document, "span", "label", label), element(document, "span", "size", words && `· ${words}`), state);
      const tell = (text) => (state.textContent = text);
      once(made, () => actions.download(entry, format), { tell, fail: (words) => say(words, true), during: "Downloading…", after: "Started" });
      return made;
    });
    if (needsTool) rows.push(open("install", rows.length > 0 ? `Install ${needsTool} for more qualities` : `Install ${needsTool} in blood-dm`));
    rows.push(open("choose", qualities.length > 0 ? "Choose folder in blood-dm…" : "Open in blood-dm"));
    list.replaceChildren(...rows);
    look.hidden = !error;
    look.textContent = "Try again";
    look.setAttribute("aria-label", `Look for the qualities of ${entry.name} again`);
  };

  const find = async (clicked) => {
    if (look.getAttribute("aria-disabled") === "true") return;
    look.setAttribute("aria-disabled", "true");
    say("Finding qualities…");
    const found = await actions.qualities(entry, clicked).catch(() => ({ error: reasonWords(), qualities: [], needsTool: "" }));
    look.setAttribute("aria-disabled", "false");
    if (found) show(found);
    else say("");
  };
  look.addEventListener("click", () => find(true));
  item.append(texts, look, list);
  if (now) void find(isClick);
  return item;
}

/** People can take the right to see pages away. Then the window asks for it before anything else. */
export async function showPages({ permission, pages, allow }, permissions, showFound) {
  const all = { origins: ["<all_urls>"] };
  const allowed = await permissions.contains(all);
  permission.hidden = allowed;
  pages.hidden = !allowed;
  // The browser accepts the question only as the first thing after the click.
  allow.onclick = () => permissions.request(all).then(() => showPages({ permission, pages, allow }, permissions, showFound));
  if (allowed) await showFound();
}

/** The way for a page without a known video: the app can look at it. */
export function showCheck(check, isPossible, onCheck) {
  check.hidden = !isPossible;
  check.onclick = () => {
    check.hidden = true;
    onCheck();
  };
}

/** Shows the found videos in `list`. The first one gets its qualities at once. The parts of a playlist wait behind the button `more`. */
export function showEntries(document, { list, more, empty }, entries, actions, isClick = false) {
  const shown = entries.filter((entry) => !entry.extra);
  const waiting = entries.filter((entry) => entry.extra);
  const row = (entry) => (LISTED.includes(entry.kind) ? listedRow(document, entry, actions, entry === shown[0], isClick) : fileRow(document, entry, actions));
  empty.hidden = entries.length > 0;
  list.hidden = entries.length === 0;
  list.replaceChildren(...shown.map(row));
  more.hidden = waiting.length === 0;
  more.textContent = `Show ${waiting.length} more`;
  more.onclick = () => {
    const rows = waiting.map(row);
    list.append(...rows);
    more.hidden = true;
    rows[0].querySelector("button").focus();
  };
}
