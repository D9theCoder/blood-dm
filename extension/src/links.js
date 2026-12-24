import { fileName, isWeb, parse, sameFile, wholeAddress } from "./rules.js";

const ATTRIBUTE = /\s(?:href|src|data-[\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;
const NAMED = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" };

function character(code) {
  return code <= 0x10ffff ? String.fromCodePoint(code) : "";
}

function decodeEntities(text) {
  return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(amp|quot|apos|lt|gt));/gi, (_, hex, decimal, name) =>
    name ? NAMED[name.toLowerCase()] : character(hex ? parseInt(hex, 16) : Number(decimal)),
  );
}

/** Every text between two quotes. JSON inside a JSON string has several backslashes before each sign. */
function quoted(text) {
  return text
    .split('"')
    .map((part) =>
      part
        .replace(/\\{1,16}u([0-9a-f]{4})/gi, (_, hex) => character(parseInt(hex, 16)))
        .replace(/\\{1,16}\//g, "/")
        .replace(/\\{1,16}$/, ""),
    );
}

/** The addresses in a page that lead to the same file as `expired`, in the order of the page. */
export function linksToFile(text, page, expired) {
  const groups = [];
  let hasMarkup = false;
  for (const [, double, single, bare] of text.matchAll(ATTRIBUTE)) {
    hasMarkup = true;
    const value = decodeEntities(double ?? single ?? bare);
    groups.push(value.includes('"') ? quoted(value) : value);
  }
  for (const part of text.split(/<script\b/i).slice(1)) {
    hasMarkup = true;
    groups.push(quoted(part.split(/<\/script/i, 1)[0]));
  }
  if (!hasMarkup) groups.push(quoted(text));

  // A page has very many texts. Only those with the longest plain part of the name are worth a closer look.
  const [plainPart = ""] = (fileName(expired).match(/[\w-]+/g) ?? []).sort((a, b) => b.length - a.length);
  const links = new Set();
  for (const value of groups.flat()) {
    if (value.length >= 16_384 || !value.includes(plainPart)) continue;
    const url = parse(value.trim(), page)?.href;
    if (url && isWeb(url) && parse(url).hostname !== "127.0.0.1" && sameFile(url, expired)) links.add(wholeAddress(url));
  }
  links.delete(wholeAddress(expired));
  return [...links];
}
