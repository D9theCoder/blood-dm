/** A small node with a class and optional text. */
export function element(document, name, className, text) {
  const made = document.createElement(name);
  made.className = className;
  if (text) made.textContent = text;
  return made;
}

let pickerCount = 0;
/** The dropdown of the popup that is open now. Only one list is open at a time. */
let openPick = null;

function within(root, node) {
  for (let at = node; at; at = at.parentNode) if (at === root) return true;
  return false;
}

/** Closes the dropdown of the popup that is open, if any. Call it before the list is built anew. */
export function closeOpenPick() {
  openPick?.close();
}

/**
 * One custom dropdown of the picker. `items` carry `id`, `label` (or `text` plus a muted `tag`) and a `group`;
 * `None` is always first and each group starts with a divider. `onPick` runs when somebody chooses another item.
 */
export function makePick(document, label, items, onPick) {
  const base = `pick-${++pickerCount}`;
  let value = "";
  let blocked = false;
  let blockedWords = "";
  let opened = false;
  let active = -1;
  let outside = null;

  const field = element(document, "div", "pick");
  field.append(element(document, "span", "pick-name", label));
  const trigger = element(document, "button", "pick-trigger");
  trigger.type = "button";
  trigger.setAttribute("role", "combobox");
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", `${base}-list`);
  const valueText = element(document, "span", "pick-text", "None");
  const valueTag = element(document, "span", "pick-tag");
  const valueBox = element(document, "span", "pick-value");
  valueBox.append(valueText, valueTag);
  trigger.append(valueBox);

  const listEl = element(document, "div", "pick-list");
  listEl.id = `${base}-list`;
  listEl.setAttribute("role", "listbox");
  listEl.setAttribute("aria-label", `${label} choices`);
  listEl.hidden = true;

  const entries = [];
  const makeOption = (item) => {
    const id = typeof item.id === "string" ? item.id : "";
    const text = typeof item.text === "string" ? item.text : typeof item.label === "string" ? item.label : "";
    const tag = typeof item.tag === "string" ? item.tag : "";
    const el = element(document, "div", "pick-option");
    el.id = `${base}-option-${entries.length}`;
    el.setAttribute("role", "option");
    el.setAttribute("aria-selected", "false");
    el.setAttribute("data-active", "false");
    el.append(element(document, "span", "pick-text", text));
    if (tag) el.append(element(document, "span", "pick-tag", tag));
    const entry = { id, text, tag, el };
    entries.push(entry);
    el.addEventListener("click", () => {
      if (!blocked) pickOption(entry.id);
    });
    return el;
  };

  listEl.append(makeOption({ id: "", text: "None", tag: "" }));
  const groups = [];
  for (const item of items) {
    const name = typeof item.group === "string" ? item.group : "";
    let last = groups.at(-1);
    if (!last || last.name !== name) {
      last = { name, items: [] };
      groups.push(last);
    }
    last.items.push(item);
  }
  for (const group of groups) {
    const box = element(document, "div", "pick-group");
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", group.name || label);
    box.append(...group.items.map(makeOption));
    listEl.append(box);
  }

  const selected = () => entries.find((one) => one.id === value) ?? entries[0];
  const render = () => {
    const current = selected();
    const text = blocked ? blockedWords : current.text;
    const tag = blocked ? "" : current.tag;
    valueText.textContent = text;
    valueTag.textContent = tag;
    valueTag.hidden = !tag;
    const whole = tag ? `${text} · ${tag}` : text;
    trigger.title = whole;
    trigger.setAttribute("aria-label", `${label}: ${whole}`);
    // Only `aria-disabled` is set: the field stays in the tab order so "Included in video" can be heard.
    trigger.setAttribute("aria-disabled", blocked ? "true" : "false");
    trigger.setAttribute("aria-expanded", opened ? "true" : "false");
  };
  const setValue = (next) => {
    const text = typeof next === "string" ? next : "";
    value = entries.some((one) => one.id === text) ? text : "";
    for (const one of entries) one.el.setAttribute("aria-selected", one.id === value ? "true" : "false");
    render();
    return value;
  };
  const moveTo = (index) => {
    const count = entries.length;
    active = ((index % count) + count) % count;
    for (let i = 0; i < count; i++) entries[i].el.setAttribute("data-active", i === active ? "true" : "false");
    trigger.setAttribute("aria-activedescendant", entries[active].el.id);
    entries[active].el.scrollIntoView?.({ block: "nearest" });
  };
  const close = () => {
    if (!opened) return;
    opened = false;
    active = -1;
    listEl.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    trigger.removeAttribute("aria-activedescendant");
    for (const one of entries) one.el.setAttribute("data-active", "false");
    if (outside) {
      document.removeEventListener?.("pointerdown", outside, true);
      outside = null;
    }
    if (openPick === api) openPick = null;
  };
  const pickOption = (id) => {
    close();
    trigger.focus();
    if (id === value) return;
    setValue(id);
    onPick(value);
  };
  const open = () => {
    if (blocked || opened) return;
    if (openPick && openPick !== api) openPick.close();
    opened = true;
    listEl.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    openPick = api;
    const at = entries.findIndex((one) => one.id === value);
    moveTo(at < 0 ? 0 : at);
    if (typeof document.addEventListener === "function") {
      outside = (event) => {
        if (!within(field, event.target)) close();
      };
      document.addEventListener("pointerdown", outside, true);
    }
  };
  const setDisabled = (off, words = "") => {
    blocked = off === true;
    blockedWords = blocked ? words : "";
    if (blocked) close();
    render();
  };

  trigger.addEventListener("click", () => {
    if (blocked) return;
    if (opened) close();
    else open();
  });
  trigger.addEventListener("keydown", (event) => {
    if (blocked) return;
    const key = event.key;
    if (key === "ArrowDown" || key === "ArrowUp") {
      event.preventDefault?.();
      if (!opened) open();
      else moveTo(active + (key === "ArrowDown" ? 1 : -1));
    } else if (key === "Enter" || key === " ") {
      event.preventDefault?.();
      if (opened) pickOption(entries[active < 0 ? 0 : active].id);
      else open();
    } else if (key === "Home" || key === "End") {
      if (!opened) return;
      event.preventDefault?.();
      moveTo(key === "Home" ? 0 : entries.length - 1);
    } else if (key === "Escape") {
      if (!opened) return;
      event.preventDefault?.();
      event.stopPropagation?.();
      close();
    } else if (key === "Tab") {
      close();
    }
  });
  listEl.addEventListener("mousedown", (event) => event.preventDefault?.());

  field.append(trigger, listEl);
  const api = { field, open, close, setValue, setDisabled };
  setValue("");
  return api;
}
