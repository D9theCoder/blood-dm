// This file runs in the world of the page, so it uses nothing of the browser's extension API and trusts nothing there.
// It only reads: some players get their playlist from an address and with a type that say nothing about it.
(() => {
  "use strict";

  const MARK = Symbol.for("blood-dm-watcher");
  if (window[MARK]) return;
  Object.defineProperty(window, MARK, { value: true });

  const FOUND = "blood-dm-playlist";
  const WANTED = "blood-dm-playlists-wanted";
  const TYPES = new Set(["", "application/octet-stream", "binary/octet-stream", "text/plain", "text/html", "application/xml", "text/xml"]);
  const LARGEST = 4 * 1024 * 1024;
  const START = 1024;
  const MOST_READS = 4;
  const MOST_FOUND = 20;
  const MOST_SEEN = 500;
  const LIST = /^\uFEFF?\s*(?:#EXTM3U|(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<MPD[\s>])/;

  const seen = new Set();
  const found = new Set();
  const tell = (url) => document.dispatchEvent(new CustomEvent(FOUND, { detail: url }));

  /** Whether the start of this answer is worth a look. Live playlists come again and again. */
  function isOpaque(url, status, type, length) {
    if (status !== 200 || !/^https?:/i.test(url) || seen.has(url)) return false;
    if (!TYPES.has((type ?? "").split(";")[0].trim().toLowerCase()) || Number(length) > LARGEST) return false;
    if (seen.size >= MOST_SEEN) seen.clear();
    seen.add(url);
    return true;
  }

  function look(url, start) {
    if (!LIST.test(start)) return;
    if (found.size >= MOST_FOUND) found.delete(found.values().next().value);
    found.add(url);
    tell(url);
  }

  /** The page gets its own answer untouched. The copy ends after its first bytes. */
  async function readCopy(response) {
    const { url, status, headers, body, bodyUsed } = response;
    if (!body || bodyUsed || !isOpaque(url, status, headers.get("content-type"), headers.get("content-length"))) return;
    const reader = response.clone().body.getReader();
    const decoder = new TextDecoder();
    let start = "";
    for (let i = 0; i < MOST_READS && start.length < START; i++) {
      const { done, value } = await reader.read();
      if (done) break;
      start += decoder.decode(value.subarray(0, START), { stream: true });
    }
    reader.cancel().catch(() => {});
    look(url, start);
  }

  function readAnswer(request) {
    const url = request.responseURL;
    if (!isOpaque(url, request.status, request.getResponseHeader("content-type"), request.getResponseHeader("content-length"))) return;
    if (request.responseType === "" || request.responseType === "text") look(url, request.responseText.slice(0, START));
    else if (request.responseType === "arraybuffer" && request.response) {
      look(url, new TextDecoder().decode(new Uint8Array(request.response, 0, Math.min(START, request.response.byteLength))));
    }
  }

  function watchFetch() {
    window.fetch = new Proxy(window.fetch, {
      apply(target, self, given) {
        const answer = Reflect.apply(target, self, given);
        answer.then(readCopy).catch(() => {});
        return answer;
      },
    });
  }

  function watchRequests() {
    const { prototype } = XMLHttpRequest;
    const { addEventListener } = EventTarget.prototype;
    const watched = new WeakSet();
    const onLoad = ({ target }) => {
      try {
        readAnswer(target);
      } catch {
        // The page must never see a problem of this file.
      }
    };
    prototype.open = new Proxy(prototype.open, {
      apply(target, self, given) {
        const answer = Reflect.apply(target, self, given);
        if (!watched.has(self)) {
          watched.add(self);
          addEventListener.call(self, "load", onLoad);
        }
        return answer;
      },
    });
  }

  for (const watch of [watchFetch, watchRequests]) {
    try {
      watch();
    } catch {
      // A page can lock these functions. Then it stays as it is.
    }
  }
  document.addEventListener(WANTED, () => found.forEach(tell));
})();
