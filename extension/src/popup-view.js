import { kindWords, reasonWords } from "./words.js";

function element(document, name, className, text) {
  const made = document.createElement(name);
  made.className = className;
  if (text) made.textContent = text;
  return made;
}

/** The page itself, when no video is known on it. */
export const PAGE = "this-page";
const EMPTY = "No downloadable files or media found yet.";
const MOST_FILES = 20;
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
  if (entry.badge) item.append(element(document, "span", "badge", entry.badge));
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

const PICKER_BANNER = "ffmpeg is not installed. Video and sound download as two files.";
const INCLUDED_IN_VIDEO = "Included in video";

/**
 * The picker of one film: a Video and a Sound dropdown, a merge checkbox, the ffmpeg banner when ffmpeg is missing,
 * and Download. Returns the nodes for the list. `open` makes the buttons that open the app.
 */
function pickerRows(document, entry, picker, actions, say, open) {
  const { videos, sounds, canMerge } = picker;
  const hasVideos = videos.length > 0;
  const hasSounds = sounds.length > 0;
  const makeSelect = (aria, list) => {
    const select = element(document, "select", "");
    select.setAttribute("aria-label", aria);
    const none = element(document, "option", "", "None");
    none.value = "";
    const all = [none];
    for (const { id, label } of list) {
      const one = element(document, "option", "", label);
      one.value = id;
      all.push(one);
    }
    select.replaceChildren(...all);
    return { select, all };
  };
  const makeField = (text, select) => {
    const label = element(document, "label", "pick");
    label.append(element(document, "span", "pick-name", text), select);
    return label;
  };

  const video = makeSelect("Video", videos);
  const videoField = makeField("Video", video.select);
  let videoId = hasVideos ? videos[0].id : "";
  const sound = makeSelect("Sound", sounds);
  const tied = element(document, "option", "", INCLUDED_IN_VIDEO);
  tied.value = "";
  const soundField = makeField("Sound", sound.select);
  let remembered = hasSounds ? sounds[0].id : "";

  const mergeLabel = element(document, "label", "merge");
  const mergeBox = element(document, "input", "");
  mergeBox.type = "checkbox";
  mergeBox.checked = false;
  mergeLabel.append(mergeBox, element(document, "span", "merge-text", "Merge into one file"));
  let mergeShown = false;
  let tiedShown = false;

  const isMuxed = () => {
    const chosen = videos.find((one) => one.id === videoId);
    return hasSounds && Boolean(chosen) && chosen.sound === true;
  };
  const shownMerge = () => {
    const chosen = videos.find((one) => one.id === videoId);
    return hasVideos && hasSounds && Boolean(chosen) && chosen.sound !== true && remembered !== "";
  };
  const pickNow = () => {
    const picture = hasVideos ? videoId : "";
    const voice = !hasSounds || isMuxed() ? "" : remembered;
    if (!picture && !voice) return null;
    return { video: picture, sound: voice, merge: shownMerge() && mergeBox.checked === true };
  };

  let phase = "idle";
  const button = element(document, "button", "download picker-download", "Download");
  button.type = "button";
  const tell = (text) => {
    button.textContent = text || "Download";
    button.setAttribute("aria-label", `${text || "Download"} ${entry.name}`);
  };
  tell("");

  const update = () => {
    videoField.hidden = !hasVideos;
    soundField.hidden = !hasSounds;
    video.select.value = videoId;
    if (hasSounds) {
      const muxed = isMuxed();
      if (muxed !== tiedShown) {
        tiedShown = muxed;
        sound.select.replaceChildren(...(muxed ? [tied] : []), ...sound.all);
      }
      sound.select.value = muxed ? "" : remembered;
      sound.select.disabled = muxed;
    }
    const visible = shownMerge();
    if (visible !== mergeShown) {
      mergeShown = visible;
      mergeBox.checked = visible && canMerge;
    }
    mergeLabel.hidden = !visible;
    mergeBox.disabled = !canMerge;
    if (!canMerge) mergeBox.checked = false;
    if (!visible) mergeBox.checked = false;
    button.setAttribute("aria-disabled", phase !== "idle" || !pickNow() ? "true" : "false");
  };
  const changed = () => {
    if (phase === "done") {
      phase = "idle";
      tell("");
    }
    update();
  };
  video.select.addEventListener("change", () => {
    videoId = hasVideos ? video.select.value : "";
    changed();
  });
  sound.select.addEventListener("change", () => {
    if (hasSounds && sound.select.disabled !== true) remembered = sound.select.value;
    changed();
  });
  mergeBox.addEventListener("change", changed);
  button.addEventListener("click", async () => {
    const pick = phase === "idle" ? pickNow() : null;
    if (!pick) return;
    phase = "sending";
    say("");
    tell("Downloading…");
    update();
    const answer = await actions.download(entry, pick).catch(() => null);
    if (!answer || answer.error) {
      phase = "idle";
      tell("");
      say(reasonWords(answer?.error), true);
    } else {
      phase = "done";
      tell("Started");
    }
    update();
  });

  const notice = element(document, "p", "notice", PICKER_BANNER);
  const install = open("install", "Install ffmpeg in blood-dm");
  const showNotice = !canMerge && hasSounds && videos.some((one) => one.sound !== true);
  notice.hidden = !showNotice;
  install.hidden = !showNotice;
  update();
  return [videoField, soundField, mergeLabel, notice, install, button];
}

/** A page or a playlist with its qualities. With `now` they are looked for at once, else after a click. */
function listedRow(document, entry, actions, now, isClick, onFiles) {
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

  const show = ({ name: title, qualities, files = [], needsTool, error, picker = null }) => {
    const options = picker ? picker.videos.length + picker.sounds.length : qualities.length;
    if (files.length > 0 && options === 0) {
      onFiles(entry, files, needsTool);
      return;
    }
    if (title) name.textContent = name.title = title;
    if (error) say(error, true);
    else say(options > 0 ? "" : needsTool ? `This video needs ${needsTool}, free software.` : EMPTY);
    if (picker && options > 0) {
      list.replaceChildren(...pickerRows(document, entry, picker, actions, say, open), open("choose", "Choose folder in blood-dm…"));
    } else {
      const rows = qualities.map(({ format, label, words }) => {
        const made = button("quality", "");
        const state = element(document, "span", "state");
        made.append(element(document, "span", "label", label), element(document, "span", "size", words && `· ${words}`), state);
        const tell = (text) => (state.textContent = text);
        once(made, () => actions.download(entry, { format }), { tell, fail: (words) => say(words, true), during: "Downloading…", after: "Started" });
        return made;
      });
      if (needsTool) rows.push(open("install", rows.length > 0 ? `Install ${needsTool} for more qualities` : `Install ${needsTool} in blood-dm`));
      rows.push(open("choose", qualities.length > 0 ? "Choose folder in blood-dm…" : "Open in blood-dm"));
      list.replaceChildren(...rows);
    }
    look.hidden = !error && (options > 0 || needsTool !== "");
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

/** Videos need a program that is not there yet, but the files above do not. */
function offerRow(document, page, needsTool, { choose }) {
  const item = element(document, "li", "row");
  const { texts, reason, say } = textsOf(document, page);
  const text = `Install ${needsTool} for videos on this page`;
  const button = Object.assign(element(document, "button", "choose", text), { type: "button" });
  const tell = (words) => (button.textContent = words || text);
  once(button, () => choose(page), { tell, fail: (words) => say(words, true), during: "Opening blood-dm…", after: "Sent to blood-dm" });
  texts.append(button, reason);
  item.append(texts);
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

function titleWords(count) {
  if (count === 0) return "Files on this page";
  return count === 1 ? "Found 1 file on this page" : `Found ${count} files on this page`;
}

/**
 * Shows what was found in `list`. The first video gets its qualities at once. The parts of a playlist and a long rest of
 * files wait behind the button `more`. `offer` is a page with files whose videos need another program.
 */
export function showEntries(document, { title, list, more, empty }, entries, actions, isClick = false, offer = null) {
  const main = entries.filter((entry) => !entry.extra);
  const late = new Set(main.filter(({ kind }) => kind === "file").slice(MOST_FILES));
  const shown = main.filter((entry) => !late.has(entry));
  const waiting = [...late, ...entries.filter((entry) => entry.extra)];
  const showFiles = (page, files, needsTool) => {
    const others = entries.filter((entry) => entry !== page && !files.some(({ url }) => url === entry.url));
    showEntries(document, { title, list, more, empty }, [...others, ...files], actions, false, needsTool ? { page, needsTool } : null);
  };
  const row = (entry) =>
    LISTED.includes(entry.kind) ? listedRow(document, entry, actions, entry === shown[0], isClick, showFiles) : fileRow(document, entry, actions);
  title.textContent = titleWords(main.filter(({ kind }) => kind !== PAGE).length);
  empty.textContent = EMPTY;
  empty.hidden = entries.length > 0;
  list.hidden = entries.length === 0;
  more.hidden = waiting.length === 0;
  more.textContent = `Show ${waiting.length} more`;
  const last = offer ? [offerRow(document, offer.page, offer.needsTool, actions)] : [];
  list.replaceChildren(...shown.map(row), ...last);
  more.onclick = () => {
    const rows = waiting.map(row);
    list.append(...rows);
    more.hidden = true;
    rows[0].querySelector("button").focus();
  };
}
