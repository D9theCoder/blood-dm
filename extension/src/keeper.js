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
  const KEEP = 15_000;
  // Some pages make a new picture many times each second.
  const MOST_KEPT = 20;
  const MOST_MADE = 64;
  const MOST_BYTES = 128 * 1024 * 1024;

  // The page can change all of these later.
  const { createObjectURL, revokeObjectURL } = URL;
  const { apply } = Reflect;
  const { toString } = Object.prototype;
  const { dispatchEvent } = EventTarget.prototype;
  const later = window.setTimeout;
  const Told = CustomEvent;
  /** By address: what the page made and has not taken away. */
  const made = new Map();
  let madeBytes = 0;
  /** The same, for a moment after the page took it away. */
  const gone = new Map();
  let goneBytes = 0;

  // A frame has a `Blob` of its own, and a page can also give an address to a stream of a video.
  const isFile = (thing) => /^\[object (Blob|File)\]$/.test(apply(toString, thing, []));
  const sizeOf = (file) => (Number.isFinite(file.size) && file.size > 0 ? file.size : 0);

  const dropMade = (address) => {
    const old = made.get(address);
    if (!old) return null;
    made.delete(address);
    madeBytes = Math.max(0, madeBytes - sizeOf(old));
    return old;
  };
  const dropGone = (address) => {
    const old = gone.get(address);
    if (!old) return;
    gone.delete(address);
    goneBytes = Math.max(0, goneBytes - sizeOf(old));
  };

  URL.createObjectURL = new Proxy(createObjectURL, {
    apply(target, self, given) {
      const address = apply(target, self, given);
      if (isFile(given[0])) {
        const size = sizeOf(given[0]);
        dropMade(address);
        // One that is too large alone stays out. The browser saves it, and the app takes it from the disk.
        if (size > MOST_BYTES) return address;
        while (made.size > 0 && (made.size >= MOST_MADE || madeBytes + size > MOST_BYTES)) {
          dropMade(made.keys().next().value);
        }
        made.set(address, given[0]);
        madeBytes += size;
      }
      return address;
    },
  });
  URL.revokeObjectURL = new Proxy(revokeObjectURL, {
    apply(target, self, given) {
      const address = String(given[0]);
      const file = dropMade(address);
      if (file) {
        const size = sizeOf(file);
        dropGone(address);
        while (gone.size > 0 && (gone.size >= MOST_KEPT || goneBytes + size > MOST_BYTES)) {
          dropGone(gone.keys().next().value);
        }
        gone.set(address, file);
        goneBytes += size;
        later(() => dropGone(address), KEEP);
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
