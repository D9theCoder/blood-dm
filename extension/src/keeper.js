// This file runs in the world of the page, so it uses nothing of the browser's extension API and trusts nothing there.
// A page that makes a file itself gives it an address for the click, and mostly takes the address away again at once. This
// keeps the file for a moment, so that `made.js` can still read it for the app.
(() => {
  "use strict";

  const MARK = Symbol.for("blood-dm-keeper");
  if (window[MARK]) return;
  Object.defineProperty(window, MARK, { value: true });

  // `made.js` has the same words.
  const WANTED = "blood-dm-file-wanted";
  const FOUND = "blood-dm-file";
  const KEEP = 20_000;
  // Some pages make a new picture many times each second.
  const MOST_KEPT = 20;

  // The page can change all of these later.
  const { createObjectURL, revokeObjectURL } = URL;
  const { apply } = Reflect;
  const { toString } = Object.prototype;
  const { dispatchEvent } = EventTarget.prototype;
  const later = window.setTimeout;
  const Told = CustomEvent;
  /** By address: what the page made and has not taken away. */
  const made = new Map();
  /** The same, for a moment after the page took it away. */
  const gone = new Map();

  // A frame has a `Blob` of its own, and a page can also give an address to a stream of a video.
  const isFile = (thing) => /^\[object (Blob|File)\]$/.test(apply(toString, thing, []));

  URL.createObjectURL = new Proxy(createObjectURL, {
    apply(target, self, given) {
      const address = apply(target, self, given);
      if (isFile(given[0])) made.set(address, given[0]);
      return address;
    },
  });
  URL.revokeObjectURL = new Proxy(revokeObjectURL, {
    apply(target, self, given) {
      const address = String(given[0]);
      const file = made.get(address);
      if (file) {
        made.delete(address);
        gone.set(address, file);
        if (gone.size > MOST_KEPT) gone.delete(gone.keys().next().value);
        later(() => gone.delete(address), KEEP);
      }
      return apply(target, self, given);
    },
  });

  document.addEventListener(WANTED, ({ detail }) => {
    const file = gone.get(detail);
    if (!file) return;
    const address = apply(createObjectURL, URL, [file]);
    later(() => apply(revokeObjectURL, URL, [address]), KEEP);
    apply(dispatchEvent, document, [new Told(FOUND, { detail: address })]);
  });
})();
