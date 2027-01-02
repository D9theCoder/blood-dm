import { closeOpenPick, element, makePick } from "./pick.js";
import { filesOf, showMany } from "./many.js";
import { approxBytes, kindWords, reasonWords, sizeWords } from "./words.js";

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
  if (entry.url && typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    const copy = element(document, "button", "copy-url", "Copy");
    copy.type = "button";
    copy.title = "Copy link";
    copy.setAttribute("aria-label", `Copy link for ${entry.name}`);
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(entry.url);
        copy.textContent = "Copied";
        setTimeout(() => (copy.textContent = "Copy"), 1500);
      } catch {
        // Clipboard permission denied.
      }
    });
    item.append(copy);
  }
  return item;
}

const PICKER_BANNER = "ffmpeg is not installed. Video and sound download as two files.";
const INCLUDED_IN_VIDEO = "Included in video";

/**
 * The picker of one film: Video, Sound, optional Subtitles dropdowns, a merge switch, the ffmpeg banner when ffmpeg is missing,
 * and Download (with combined estimated size). Returns the nodes for the list. `open` makes the buttons that open the app.
 */
function pickerRows(document, entry, picker, actions, say, open) {
  const { videos, sounds, subtitles = [], canMerge, preferred = null } = picker;
  const hasVideos = videos.length > 0;
  const hasSounds = sounds.length > 0;
  const hasSubs = subtitles.length > 0;
  let videoId = preferred && hasVideos ? preferred.video : hasVideos ? videos[0].id : "";
  let remembered = preferred && hasSounds ? preferred.sound : hasSounds ? sounds[0].id : "";
  let subId = "";
  let mergeShown = false;

  const mergeLabel = element(document, "label", "merge");
  const mergeBox = element(document, "input", "");
  mergeBox.type = "checkbox";
  mergeBox.setAttribute("role", "switch");
  mergeBox.checked = false;
  mergeLabel.append(mergeBox, element(document, "span", "merge-text", "Merge into one file"));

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
    return { video: picture, sound: voice, ...(subId && { subtitle: subId }), merge: shownMerge() && mergeBox.checked === true };
  };
  const totalBytes = () => {
    const v = videos.find((one) => one.id === videoId);
    const s = !isMuxed() ? sounds.find((one) => one.id === remembered) : null;
    const vb = v ? approxBytes(v.text ?? v.label) : 0;
    const sb = s ? approxBytes(s.label) : 0;
    return vb + sb;
  };

  let phase = "idle";
  const sizeNote = element(document, "p", "picker-size");
  sizeNote.hidden = true;
  const button = element(document, "button", "download picker-download", "Download");
  button.type = "button";
  const tell = (text) => {
    button.textContent = text || "Download";
    button.setAttribute("aria-label", `${text || "Download"} ${entry.name}`);
  };
  tell("");

  const update = () => {
    videoPick.field.hidden = !hasVideos;
    soundPick.field.hidden = !hasSounds;
    videoPick.setValue(videoId);
    if (hasSounds) {
      const muxed = isMuxed();
      soundPick.setDisabled(muxed, INCLUDED_IN_VIDEO);
      if (!muxed) soundPick.setValue(remembered);
    }
    if (subPick) subPick.setValue(subId);
    const visible = shownMerge();
    if (visible !== mergeShown) {
      mergeShown = visible;
      mergeBox.checked = visible && canMerge;
    }
    mergeLabel.hidden = !visible;
    mergeBox.disabled = !canMerge;
    if (!canMerge || !visible) mergeBox.checked = false;
    const total = visible ? totalBytes() : 0;
    sizeNote.textContent = total > 0 ? `Total size: ~${sizeWords(total)}` : "";
    sizeNote.hidden = total <= 0;
    button.setAttribute("aria-disabled", phase !== "idle" || !pickNow() ? "true" : "false");
  };
  const changed = () => {
    if (phase === "done") {
      phase = "idle";
      tell("");
    }
    update();
  };
  const videoPick = makePick(document, "Video", videos, (id) => {
    videoId = id;
    changed();
  });
  const soundPick = makePick(document, "Sound", sounds, (id) => {
    remembered = id;
    changed();
  });
  const subPick = hasSubs
    ? makePick(document, "Subtitles", subtitles, (id) => {
        subId = id;
        changed();
      })
    : null;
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
  const install = open("install picker-install", "Install ffmpeg in blood-dm");
  const showNotice = !canMerge && hasSounds && videos.some((one) => one.sound !== true);
  notice.hidden = !showNotice;
  install.hidden = !showNotice;
  update();
  return [videoPick.field, soundPick.field, ...(subPick ? [subPick.field] : []), mergeLabel, sizeNote, notice, install, button];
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
  const openList = (url) => {
    const made = button("choose", "Open playlist in blood-dm…");
    once(made, () => actions.openPlaylist?.(url) ?? actions.choose({ ...entry, url }), {
      tell: say,
      fail: (words) => say(words, true),
      during: "Opening playlist…",
      after: "Sent to blood-dm",
    });
    return made;
  };

  const show = ({ name: title, qualities, files = [], needsTool, error, picker = null, playlistUrl = "" }) => {
    const options = picker ? picker.videos.length + picker.sounds.length : qualities.length;
    if (files.length > 0 && options === 0) {
      onFiles(entry, files, needsTool);
      return;
    }
    if (title) name.textContent = name.title = title;
    if (error) say(error, true);
    else say(options > 0 ? "" : needsTool ? `This video needs ${needsTool}, free software.` : EMPTY);
    closeOpenPick();
    if (picker && options > 0) {
      list.className = "qualities picker";
      const tail = [open("choose", "Choose folder in blood-dm…")];
      if (playlistUrl) tail.unshift(openList(playlistUrl));
      list.replaceChildren(...pickerRows(document, entry, picker, actions, say, open), ...tail);
    } else {
      list.className = "qualities";
      const rows = qualities.map(({ format, label, words }) => {
        const made = button("quality", "");
        const state = element(document, "span", "state");
        made.append(element(document, "span", "label", label), element(document, "span", "size", words && `· ${words}`), state);
        const tell = (text) => (state.textContent = text);
        once(made, () => actions.download(entry, { format }), { tell, fail: (words) => say(words, true), during: "Downloading…", after: "Started" });
        return made;
      });
      if (needsTool) rows.push(open("install", rows.length > 0 ? `Install ${needsTool} for more qualities` : `Install ${needsTool} in blood-dm`));
      if (playlistUrl) rows.push(openList(playlistUrl));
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
export function showEntries(document, parts, entries, actions, isClick = false, offer = null) {
  const { title, list, more, empty, several } = parts;
  const main = entries.filter((entry) => !entry.extra);
  const late = new Set(main.filter(({ kind }) => kind === "file").slice(MOST_FILES));
  const shown = main.filter((entry) => !late.has(entry));
  const waiting = [...late, ...entries.filter((entry) => entry.extra)];
  const showFiles = (page, files, needsTool) => {
    const others = entries.filter((entry) => entry !== page && !files.some(({ url }) => url === entry.url));
    showEntries(document, parts, [...others, ...files], actions, false, needsTool ? { page, needsTool } : null);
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
  closeOpenPick();
  list.replaceChildren(...shown.map(row), ...last);
  const files = filesOf(entries);
  several.hidden = files.length < 2;
  several.onclick = () => {
    closeOpenPick();
    several.hidden = more.hidden = true;
    showMany(document, list, files, actions.downloadMany, () => showEntries(document, parts, entries, actions, false, offer));
  };
  more.onclick = () => {
    const rows = waiting.map(row);
    list.append(...rows);
    more.hidden = true;
    rows[0].querySelector("button").focus();
  };
}
