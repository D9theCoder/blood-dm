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

/** Matches a case-insensitive glob pattern (* and ?) or plain substring against name/url. */
export function matchesQuery(entry, rawQuery) {
  const query = (rawQuery ?? "").trim().toLowerCase();
  if (!query) return true;
  const name = (entry.name ?? "").toLowerCase();
  const url = (entry.url ?? "").toLowerCase();
  if (!query.includes("*") && !query.includes("?")) {
    return name.includes(query) || url.includes(query);
  }
  const escaped = query.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  const regex = new RegExp(`^${escaped}$`, "i");
  return regex.test(name) || regex.test(url);
}

/** Strips path separators and control characters from an optional subfolder name. */
export function cleanSubfolder(raw) {
  return (raw ?? "").replace(/[/\\:*?"<>|\u0000-\u001f\u007f]/g, "").replace(/\.\.+/g, "").trim().slice(0, 120);
}

/**
 * Shows `files` in `list` with a box for each, a filter for their types and text/wildcards, optional subfolder and paused
 * mode, and one button for all. Only what is in sight counts. `send` gets the chosen entries (and optional `{subfolder, paused}`)
 * and answers `{sent, error}`. `back` shows the ordinary list again.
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
  const query = element(document, "input", "many-query");
  query.type = "text";
  query.placeholder = "Filter (*, e.g. *.pdf)";
  query.setAttribute("aria-label", "Filter files by name or wildcard");
  head.append(filter, all, query);

  const foot = element(document, "li", "row many-foot");
  const opts = element(document, "div", "many-opts");
  const subfolder = element(document, "input", "many-subfolder");
  subfolder.type = "text";
  subfolder.placeholder = "Subfolder (optional)";
  subfolder.setAttribute("aria-label", "Optional subfolder");
  const pausedLabel = element(document, "label", "many-paused");
  const pausedBox = element(document, "input", "");
  pausedBox.type = "checkbox";
  pausedLabel.append(pausedBox, element(document, "span", "", "Add paused"));
  opts.append(subfolder, pausedLabel);

  const go = Object.assign(element(document, "button", "download many-go", ""), { type: "button" });
  const leave = Object.assign(element(document, "button", "many-back", "Back"), { type: "button" });
  const reason = element(document, "div", "reason");
  reason.setAttribute("role", "status");
  foot.append(opts, reason, leave, go);

  let isSending = false;
  const inSight = () => rows.filter(({ item }) => !item.hidden);
  const chosen = () => inSight().filter(({ box }) => box.checked);
  const update = () => {
    for (const { item, entry } of rows) {
      const typeOk = filter.value === ALL || typeOf(entry) === filter.value;
      const queryOk = matchesQuery(entry, query.value);
      item.hidden = !(typeOk && queryOk);
    }
    const count = chosen().length;
    all.textContent = count === inSight().length ? "Select none" : "Select all";
    go.textContent = isSending ? "Downloading…" : `Download ${countWords(count)}`;
    go.setAttribute("aria-disabled", isSending || count === 0 ? "true" : "false");
  };
  filter.addEventListener("change", update);
  query.addEventListener("input", update);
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
    const folder = cleanSubfolder(subfolder.value);
    const paused = pausedBox.checked === true;
    const entries = wanted.map(({ entry }) => entry);
    const hasOpts = folder !== "" || paused;
    const call = hasOpts ? send(entries, { ...(folder && { subfolder: folder }), ...(paused && { paused: true }) }) : send(entries);
    const { sent = 0, error = "failed" } = (await call.catch(() => null)) ?? {};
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
