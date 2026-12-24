import { kindWords, reasonWords } from "./words.js";

function element(document, name, className, text) {
  const made = document.createElement(name);
  made.className = className;
  if (text) made.textContent = text;
  return made;
}

function row(document, entry, onDownload) {
  const item = element(document, "li", "row");
  const texts = element(document, "div", "texts");
  const name = element(document, "div", "name", entry.name);
  name.title = entry.name;
  const kind = element(document, "div", "kind", kindWords(entry));
  const reason = element(document, "div", "reason");
  reason.setAttribute("role", "status");
  texts.append(name, kind, reason);

  const button = element(document, "button", "download", "Download");
  button.type = "button";
  button.setAttribute("aria-label", `Download ${entry.name}`);
  const waits = (yes) => button.setAttribute("aria-disabled", String(yes));
  button.addEventListener("click", async () => {
    if (button.getAttribute("aria-disabled") === "true") return;
    waits(true);
    reason.textContent = "";
    const answer = await onDownload(entry).catch(() => null);
    if (answer && !answer.error) {
      button.textContent = "Sent";
      button.setAttribute("aria-label", `Sent ${entry.name}`);
      return;
    }
    reason.textContent = reasonWords(answer?.error);
    waits(false);
  });
  item.append(texts, button);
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
export function showCheck({ check, reason }, isPossible, onCheck) {
  check.hidden = !isPossible;
  reason.textContent = "";
  check.onclick = async () => {
    if (check.getAttribute("aria-disabled") === "true") return;
    check.setAttribute("aria-disabled", "true");
    reason.textContent = "";
    const answer = await onCheck().catch(() => null);
    if (answer && !answer.error) {
      check.textContent = "Sent to blood-dm";
      return;
    }
    reason.textContent = reasonWords(answer?.error);
    check.setAttribute("aria-disabled", "false");
  };
}

/** Shows the found videos in `list`. The parts of a playlist wait behind the button `more`. */
export function showEntries(document, { list, more, empty }, entries, onDownload) {
  const shown = entries.filter((entry) => !entry.extra);
  const waiting = entries.filter((entry) => entry.extra);
  empty.hidden = entries.length > 0;
  list.hidden = entries.length === 0;
  list.replaceChildren(...shown.map((entry) => row(document, entry, onDownload)));
  more.hidden = waiting.length === 0;
  more.textContent = `Show ${waiting.length} more`;
  more.onclick = () => {
    const rows = waiting.map((entry) => row(document, entry, onDownload));
    list.append(...rows);
    more.hidden = true;
    rows[0].querySelector("button").focus();
  };
}
