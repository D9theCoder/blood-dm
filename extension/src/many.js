import { element } from "./pick.js";
import { fileKindWords, kindWords, reasonWords } from "./words.js";

const ALL = "";
const isFile = ({ kind }) => kind === "file" || kind === "video" || kind === "audio";
const typeOf = ({ kind, fileKind }) => (kind === "file" ? fileKind : kind);
const countWords = (count) => (count === 1 ? "1 file" : `${count} files`);

/** The entries that can be loaded together, because nobody has to choose a quality for them. */
export const filesOf = (entries) => entries.filter((entry) => isFile(entry) && !entry.extra);

function rowOf(document, entry) {
  const item = element(document, "li", "row many");
  const label = element(document, "label", "many-label");
  const box = element(document, "input", "many-box");
  box.type = "checkbox";
  box.checked = true;
  const texts = element(document, "div", "texts");
  const name = element(document, "div", "name", entry.name);
  name.title = entry.name;
  texts.append(name, element(document, "div", "kind", kindWords(entry)));
  label.append(box, texts);
  item.append(label);
  return { item, box, entry };
}

/**
 * Shows `files` in `list` with a box for each, a filter for their types and one button for all. Only what is in sight
 * counts. `send` gets the chosen entries and answers `{sent, error}`. `back` shows the ordinary list again.
 */
export function showMany(document, list, files, send, back) {
  const rows = files.map((entry) => rowOf(document, entry));
  const types = [...new Set(files.map(typeOf))];
  const head = element(document, "li", "row many-head");
  const filter = element(document, "select", "many-filter");
  filter.setAttribute("aria-label", "Type of file");
  for (const type of [ALL, ...types]) {
    const option = element(document, "option", "", type === ALL ? "All types" : fileKindWords(type));
    option.value = type;
    filter.append(option);
  }
  filter.value = ALL;
  filter.hidden = types.length < 2;
  const all = Object.assign(element(document, "button", "many-all", ""), { type: "button" });
  head.append(filter, all);

  const foot = element(document, "li", "row many-foot");
  const go = Object.assign(element(document, "button", "download many-go", ""), { type: "button" });
  const leave = Object.assign(element(document, "button", "many-back", "Back"), { type: "button" });
  const reason = element(document, "div", "reason");
  reason.setAttribute("role", "status");
  foot.append(reason, leave, go);

  let isSending = false;
  const inSight = () => rows.filter(({ item }) => !item.hidden);
  const chosen = () => inSight().filter(({ box }) => box.checked);
  const update = () => {
    for (const { item, entry } of rows) item.hidden = filter.value !== ALL && typeOf(entry) !== filter.value;
    const count = chosen().length;
    all.textContent = count === inSight().length ? "Select none" : "Select all";
    go.textContent = isSending ? "Downloading…" : `Download ${countWords(count)}`;
    go.setAttribute("aria-disabled", isSending || count === 0 ? "true" : "false");
  };
  filter.addEventListener("change", update);
  for (const { box } of rows) box.addEventListener("change", update);
  all.addEventListener("click", () => {
    const wanted = chosen().length !== inSight().length;
    for (const { box } of inSight()) box.checked = wanted;
    update();
  });
  leave.addEventListener("click", back);
  go.addEventListener("click", async () => {
    const wanted = isSending ? [] : chosen();
    if (wanted.length === 0) return;
    isSending = true;
    reason.textContent = "";
    update();
    const { sent = 0, error = "failed" } = (await send(wanted.map(({ entry }) => entry)).catch(() => null)) ?? {};
    isSending = false;
    // They come in this order, so the first ones are there. Another click sends only the rest.
    for (const { box } of wanted.slice(0, sent)) box.checked = false;
    const isDone = sent === wanted.length;
    reason.className = isDone ? "reason" : "reason error";
    reason.textContent = isDone ? `Sent ${countWords(sent)} to blood-dm.` : `${sent > 0 ? `Sent ${sent} of ${wanted.length} files. ` : ""}${reasonWords(error)}`;
    update();
  });
  update();
  list.replaceChildren(head, ...rows.map(({ item }) => item), foot);
}
