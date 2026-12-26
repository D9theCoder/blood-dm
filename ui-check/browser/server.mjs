// The test site and the stand-in for the app. For the temporary check only.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";

export const text = (name) => `; ${name}\n` + Array.from({ length: 60 }, (_, i) => `key${i} = value ${i * 7} of ${name}\n`).join("");
export const page = (name) => `<!doctype html><html><title>${name}</title><body>${text(name)}</body></html>`;

/** Every case: how it starts, the name and the bytes that must arrive, and who may have it at the end. */
export const CASES = [];
const add = (id, more) => CASES.push({ id, want: "app", ...more });
const link = (id, name, query = "", more = {}) => add(id, { name, html: `<a id="${id}" href="/f/${encodeURIComponent(name)}?${query}" ${more.attribute ?? "download"}>${id}</a>`, body: text(name), ...more });

const PLAIN = "ct=text/plain";
for (const name of ["a.ini", "a.cfg", "a.conf", "a.toml", "a.yaml", "a.json", "a.xml", "a.py", "a.rs", "a.c", "a.h", "a.sh", "a.bat", "a.ts", "a.md", "a.properties", "app.config", "Makefile", "a.unknown7", "a.reg", "a.sql", "a.ipynb", ".gitignore", ".eslintrc.yml", "LICENSE"])
  link(`dl-${name.replace(/\W/g, "_")}`, name, PLAIN);
link("bin-ini", "b.ini", "ct=application/octet-stream", { attribute: "" });
link("att-ini", "c.ini", `${PLAIN}&att=1`, { attribute: "" });
link("att-py", "c.py", "ct=text/x-python&att=1", { attribute: "" });
link("type-py", "d.py", "ct=text/x-python", { attribute: "", want: "page" });
link("type-sh", "d.sh", "ct=application/x-sh", { attribute: "" });
link("type-toml", "d.toml", "ct=application/toml", { attribute: "" });
link("type-yaml", "d.yaml", "ct=application/yaml", { attribute: "" });
link("json-ipynb", "j.ipynb", "ct=application/json");
link("xml-csproj", "j.csproj", "ct=text/xml");
link("js-ts", "j.mts", "ct=text/javascript");
link("no-type", "e.ini", "ct=");
link("gzip-ini", "gz.ini", `${PLAIN}&enc=gzip`);
link("br-ini", "br.ini", `${PLAIN}&enc=br`);
link("gzip-att", "gz2.ini", `${PLAIN}&enc=gzip&att=1`, { attribute: "" });
link("gzip-always", "gz3.ini", `${PLAIN}&enc=gzip&always=1`);
link("chunked", "ch.ini", `${PLAIN}&chunked=1`);
link("differs", "live.csv", `${PLAIN}&grows=1&att=1`, { attribute: "", grows: true });
link("named", "stored-7f3", PLAIN, { attribute: 'download="named.ini"', name: "named.ini", body: text("stored-7f3") });
link("script", "get.php", "ct=text/csv", { attribute: "download", name: "any" });
link("tiny", "t.ini", `${PLAIN}&att=1&tiny=1`, { attribute: "", body: "a" });
link("empty", "empty.ini", `${PLAIN}&empty=1`, { body: "" });
link("html-dl", "page.html", "ct=text/html&page=1", { body: page("page.html") });
link("html-att", "page2.html", "ct=text/html&page=1&att=1", { attribute: "", body: page("page2.html") });
link("html-named-ini", "h.ini", "ct=text/html");
link("html-named-py", "h.py", "ct=text/html");
link("crx", "x.crx", "ct=application/octet-stream");
link("blank", "bl.ini", `${PLAIN}&att=1`, { attribute: 'target="_blank"' });
link("cookie", "ck.ini", `${PLAIN}&att=1&cookie=1`, { attribute: "" });
link("once", "once.csv", `${PLAIN}&att=1&once=1`, { attribute: "" });
link("redirect", "re.ini", `${PLAIN}&att=1&redirect=1`, { attribute: "" });
link("fragment", "fr.ini", `${PLAIN}&att=1#part`, { attribute: "" });
link("login", "lo.csv", `${PLAIN}&att=1&apponly=page`, { attribute: "" });
add("post", { name: "po.csv", body: text("po.csv"), html: `<form method="post" action="/f/po.csv?${PLAIN}&att=1"><button id="post">post</button></form>` });
add("post-then-get", { name: "pg.ini", body: text("pg.ini"), html: `<form method="post" action="/to?u=${encodeURIComponent(`/f/pg.ini?${PLAIN}&att=1`)}"><button id="post-then-get">post-then-get</button></form>` });
add("post-then-same", { name: "ps.ini", body: text("ps.ini"), html: `<form method="post" action="/f/ps.ini?${PLAIN}&att=1&prg=1"><button id="post-then-same">post-then-same</button></form>` });
add("get-form", { name: "gf.ini", body: text("gf.ini"), html: `<form action="/f/gf.ini"><input type=hidden name=ct value=text/plain><input type=hidden name=att value=1><button id="get-form">get-form</button></form>` });
const script = (id, name, code, more = {}) => add(id, { name, body: text(name), html: `<button id="${id}" data-text="${Buffer.from(text(name)).toString("base64")}" onclick="${code.replaceAll('"', "&quot;")}">${id}</button>`, ...more });
const BLOB = "const t=atob(this.dataset.text);const b=new Blob([t],{type:'text/plain'});const u=window.URL.createObjectURL(b);const a=document.createElement('a');a.href=u;";
script("blob", "blob.ini", `${BLOB}a.download='blob.ini';a.click();`);
script("blob-revoked", "blobr.ini", `${BLOB}a.download='blobr.ini';document.body.append(a);a.click();a.remove();window.URL.revokeObjectURL(u);`);
script("blob-saver", "blobs.ini", `${BLOB}a.download='blobs.ini';a.dispatchEvent(new MouseEvent('click'));setTimeout(()=>window.URL.revokeObjectURL(u),10);`);
script("blob-binary", "blobb.dat", "const t=atob(this.dataset.text);const u=window.URL.createObjectURL(new Blob([t]));const a=document.createElement('a');a.href=u;a.download='blobb.dat';a.click();window.URL.revokeObjectURL(u);");
script("blob-html", "blobh.html", `const t=atob(this.dataset.text);const u=window.URL.createObjectURL(new Blob([t],{type:'text/html'}));const a=document.createElement('a');a.href=u;a.download='blobh.html';a.click();window.URL.revokeObjectURL(u);`);
script("blob-big", "big.bin", "const p=new Uint8Array(1048576);for(let i=0;i<p.length;i++)p[i]=i*31;const u=window.URL.createObjectURL(new Blob(Array(40).fill(p)));const a=document.createElement('a');a.href=u;a.download='big.bin';a.click();window.URL.revokeObjectURL(u);", { big: true });
script("blob-worker", "worker.ini", "const w=new Worker('/worker.js');w.onmessage=(e)=>{const a=document.createElement('a');a.href=e.data;a.download='worker.ini';a.click();};w.postMessage(atob(this.dataset.text));");
script("data", "data.ini", "const a=document.createElement('a');a.href='data:text/plain;base64,'+this.dataset.text;a.download='data.ini';a.click();");
script("data-text", "datat.ini", "const a=document.createElement('a');a.href='data:text/plain;charset=utf-8,'+encodeURIComponent(atob(this.dataset.text));a.download='datat.ini';a.click();");
script("data-big", "datab.ini", "const a=document.createElement('a');a.href='data:application/octet-stream;base64,'+btoa('abcdefghij'.repeat(60000));a.download='datab.ini';a.click();", { body: "abcdefghij".repeat(60000) });
script("sw", "sw.ini", "const a=document.createElement('a');a.href='/sw/sw.ini';a.download='sw.ini';a.click();", { chromium: "nothing" });
script("sw-pass", "swp.csv", `const a=document.createElement('a');a.href='/sw-pass/f/swp.csv?${PLAIN}&att=1';a.click();`);
script("sw-same", "swsame.ini", `location.href='/f/swsame.ini?${PLAIN}&att=1&through=1'`);
script("sw-stream", "sws.csv", "navigator.serviceWorker.controller.postMessage(atob(this.dataset.text));setTimeout(()=>{const f=document.createElement('iframe');f.hidden=true;f.src='/sw-stream/sws.csv';document.body.append(f)},300)");
add("post-big", { name: "pobig.bin", big: true, html: `<form method="post" action="/f/pobig.bin?ct=application/octet-stream&att=1&big=1"><button id="post-big">post-big</button></form>` });
link("save-page", "shown.html", "ct=text/html&page=1", { attribute: 'target="_blank"', want: "page" });
script("location", "loc.ini", `location.href='/f/loc.ini?${PLAIN}&att=1'`);
script("open", "op.ini", `window.open('/f/op.ini?${PLAIN}&att=1')`);
script("iframe", "if.ini", `const f=document.createElement('iframe');f.hidden=true;f.src='/f/if.ini?${PLAIN}&att=1';document.body.append(f)`);
script("other-site", "ot.ini", `location.href='http://other.localhost:'+location.port+'/f/ot.ini?${PLAIN}&att=1'`);
script("fetched-first", "ff.ini", `fetch('/f/ff.ini?${PLAIN}&cache=1').then(r=>r.text()).then(()=>{const a=document.createElement('a');a.href='/f/ff.ini?${PLAIN}&cache=1';a.download='ff.ini';a.click();})`);
add("frame-blob", { name: "fblob.ini", body: text("fblob.ini"), frame: "/frame", html: `<iframe id="frame-host" src="/frame" width=300 height=40></iframe>` });
add("sandbox-blob", { name: "sblob.ini", body: text("sblob.ini"), want: "any", html: `<iframe id="sandbox-host" sandbox="allow-scripts allow-downloads" src="/frame?sandbox" width=300 height=40></iframe>` });
add("shown", { name: "shown.ini", body: text("shown.ini"), want: "page", html: `<a id="shown" target="_blank" href="/f/shown.ini?${PLAIN}">shown</a>` });

export const bodyOf = (one) => (one.big ? Buffer.concat(Array(40).fill(Buffer.from(Uint8Array.from({ length: 1048576 }, (_, i) => i * 31)))) : Buffer.from(one.body));

const used = new Map();
export function site(log) {
  const answer = (request, response) => {
    const url = new URL(request.url, `http://${request.headers.host}`);
    const q = url.searchParams;
    const isApp = !/Chrome|Firefox/.test(request.headers["user-agent"] ?? "") || request.headers["x-lab-app"] !== undefined || request.headers["accept-encoding"] === "identity" || request.headers["sec-fetch-mode"] === undefined;
    if (/^\/(f|sw)/.test(url.pathname)) log("site", { method: request.method, url: request.url, isApp, ae: request.headers["accept-encoding"], cookie: request.headers.cookie, range: request.headers.range });
    const send = (status, headers, body) => (response.writeHead(status, headers), response.end(body));
    if (url.pathname === "/") return send(200, { "Content-Type": "text/html", "Set-Cookie": "session=yes; Path=/" }, `<!doctype html><title>Lab</title><body>${CASES.map(({ html }) => `<div>${html}</div>`).join("\n")}<script>navigator.serviceWorker.register('/sw.js')</script>`);
    if (url.pathname === "/frame") {
      const name = q.has("sandbox") ? "sblob.ini" : "fblob.ini";
      return send(200, { "Content-Type": "text/html" }, `<!doctype html><body style="margin:0"><button id="in-frame" data-text="${Buffer.from(text(name)).toString("base64")}" style="width:200px;height:30px" onclick="${BLOB}a.download='${name}';a.click();window.URL.revokeObjectURL(u);">in-frame</button>`);
    }
    if (url.pathname === "/worker.js") return send(200, { "Content-Type": "text/javascript" }, "onmessage=(e)=>postMessage(URL.createObjectURL(new Blob([e.data],{type:'text/plain'})))");
    if (url.pathname === "/sw.js") return send(200, { "Content-Type": "text/javascript" }, `let text='';oninstall=()=>skipWaiting();onactivate=(e)=>e.waitUntil(clients.claim());onmessage=(e)=>{text=e.data};onfetch=(e)=>{const u=new URL(e.request.url);if(u.pathname.startsWith('/sw-pass/'))return e.respondWith(fetch(e.request.url.replace('/sw-pass','')));if(u.search.includes('through=1'))return e.respondWith(fetch(e.request));if(u.pathname==='/sw/sw.ini')return e.respondWith(new Response(atob('${Buffer.from(text("sw.ini")).toString("base64")}'),{headers:{'Content-Type':'text/plain','Content-Disposition':'attachment; filename=sw.ini'}}));if(u.pathname==='/sw-stream/sws.ini')return e.respondWith(new Response(text,{headers:{'Content-Type':'text/plain','Content-Disposition':'attachment; filename=sws.ini'}}));}`);
    if (url.pathname === "/to") return send(303, { Location: q.get("u") });
    if (!url.pathname.startsWith("/f/")) return send(404, { "Content-Type": "text/html" }, "<html>nothing here</html>");
    const name = decodeURIComponent(url.pathname.slice(3));
    if (q.has("prg") && request.method === "POST") return send(303, { Location: request.url });
    if (q.has("redirect")) return send(302, { Location: `/f/${name}?ct=text/plain&att=1&sig=9` });
    if (q.has("cookie") && !/session=yes/.test(request.headers.cookie ?? "")) return send(403, { "Content-Type": "text/html" }, "<html>log in</html>");
    if (q.has("apponly") && isApp) return send(200, { "Content-Type": "text/html" }, "<!doctype html><html>log in</html>");
    if (q.has("once")) {
      if (used.has(name)) return send(410, { "Content-Type": "text/html" }, "<html>gone</html>");
      used.set(name, true);
    }
    let body = q.has("tiny") ? "a" : q.has("empty") ? "" : q.has("page") ? page(name) : text(name);
    if (q.has("big")) body = bodyOf({ big: true });
    if (q.has("grows")) { used.set(name, (used.get(name) ?? 0) + 1); body += "x".repeat(used.get(name)); }
    const headers = { ETag: `"${crypto.createHash("sha1").update(body).digest("hex").slice(0, 10)}"` };
    if (q.get("ct")) headers["Content-Type"] = `${q.get("ct")}${q.get("ct").startsWith("text/") ? "; charset=utf-8" : ""}`;
    if (q.has("att")) headers["Content-Disposition"] = `attachment; filename="${name}"`;
    if (q.has("cache")) headers["Cache-Control"] = "max-age=600"; else headers["Cache-Control"] = "no-store";
    const enc = q.get("enc");
    if (enc && (q.has("always") || (request.headers["accept-encoding"] ?? "").includes(enc))) {
      headers["Content-Encoding"] = enc;
      body = enc === "gzip" ? zlib.gzipSync(body) : zlib.brotliCompressSync(Buffer.from(body));
    }
    if (q.has("chunked")) { response.writeHead(200, headers); response.write(body.slice(0, 100)); return setTimeout(() => response.end(body.slice(100)), 200); }
    send(200, { ...headers, "Content-Length": Buffer.byteLength(body) }, body);
  };
  return http.createServer(answer);
}

/** Does with an offer what the app does: it looks at the link, compares the sizes and saves the file. */
export function standIn(folder, log) {
  const handoffs = new Map();
  let next = 0;
  const load = async (offer, address, headers) => {
    const asked = await fetch(address, { headers: { ...Object.fromEntries(headers.map(({ name, value }) => [name, value])), "X-Lab-App": "1" } });
    const type = asked.headers.get("content-type") ?? "";
    const isPage = /^text\/html/.test(type) && !/^attachment/i.test(asked.headers.get("content-disposition") ?? "");
    const body = Buffer.from(await asked.arrayBuffer());
    const size = asked.headers.get("content-encoding") ? null : Number(asked.headers.get("content-length") ?? NaN);
    // The app looks into a text that the server calls a page.
    if (asked.status !== 200 || (isPage && !/\.html?$/.test(offer.file_name ?? "") && /^\s*<(!doctype|html)/i.test(body.toString()))) return null;
    if (offer.size_bytes !== null && Number.isFinite(size) && size !== null && size !== offer.size_bytes) return null;
    return body;
  };
  const server = http.createServer(async (request, response) => {
    const parts = [];
    for await (const part of request) parts.push(part);
    const body = Buffer.concat(parts);
    const answer = (code, value) => (response.writeHead(code, { "Content-Type": "application/json" }), response.end(value === undefined ? "" : JSON.stringify(value)));
    const [, , what, id, more] = new URL(request.url, "http://x").pathname.split("/");
    if (request.url === "/log") return log("extension", JSON.parse(body)), answer(204);
    if (what === "ping") return answer(200, { app: "blood-dm" });
    if (what === "refreshes") return answer(200, []);
    if (what !== "handoffs") return answer(404);
    if (request.method === "POST") {
      const offer = JSON.parse(body);
      log("offer", { url: offer.url.slice(0, 200), final_url: offer.final_url, name: offer.file_name, mime: offer.mime, size: offer.size_bytes, content: offer.content_bytes });
      if (offer.content_bytes === undefined && !/^https?:/.test(offer.url)) return answer(400);
      const one = { state: "waiting", offer };
      handoffs.set(++next, one);
      const save = (bytes) => {
        one.state = bytes ? "taken" : "refused";
        if (bytes) fs.writeFileSync(path.join(folder, offer.file_name ?? decodeURIComponent(new URL(offer.url).pathname.split("/").pop())), bytes);
        log("decided", { name: offer.file_name, state: one.state });
      };
      if (offer.content_bytes !== undefined) { one.bytes = []; one.left = offer.content_bytes; one.save = save; if (one.left === 0) save(Buffer.alloc(0)); } else {
        (async () => save((await load(offer, offer.url, offer.headers).catch(() => null)) ?? (offer.final_url ? await load(offer, offer.final_url, offer.final_headers).catch(() => null) : null)))();
      }
      return answer(201, { id: next });
    }
    const one = handoffs.get(Number(id));
    if (!one) return answer(404);
    if (request.method === "PUT") {
      one.bytes.push(body);
      one.left -= body.length;
      if (one.left === 0) one.save(Buffer.concat(one.bytes));
      return answer(204);
    }
    if (request.method === "DELETE") return log("dropped", { name: one.offer.file_name }), handoffs.delete(Number(id)), answer(204);
    return answer(200, { state: one.state });
  });
  return server;
}
