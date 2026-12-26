// Tells the lab what the browser reports.
const api = globalThis.browser ?? globalThis.chrome;
const tell = (what, value) => void fetch("http://127.0.0.1:LABPORT/log", { method: "POST", body: JSON.stringify({ what, ...value }) }).catch(() => {});
const short = (item) => ({ id: item.id, url: item.url?.slice(0, 160), length: item.url?.length, finalUrl: item.finalUrl?.slice(0, 160), filename: item.filename, mime: item.mime, totalBytes: item.totalBytes, fileSize: item.fileSize, state: item.state, danger: item.danger, referrer: item.referrer, by: item.byExtensionId });
api.downloads.onCreated.addListener((item) => tell("created", short(item)));
api.downloads.onChanged.addListener(({ id, ...changed }) => tell("changed", { id, changed: JSON.stringify(changed).slice(0, 300) }));
const all = { urls: ["<all_urls>"] };
const isLab = ({ url }) => /\/(f|sw|sw-pass|sw-stream|to)[/?]/.test(url);
api.webRequest.onSendHeaders.addListener((d) => isLab(d) && tell("sent", { url: d.url, method: d.method, type: d.type, tab: d.tabId, headers: d.requestHeaders?.length, request: d.requestId, initiator: d.initiator ?? d.originUrl }), all, ["requestHeaders"]);
api.webRequest.onHeadersReceived.addListener((d) => { if (isLab(d)) tell("received", { url: d.url, status: d.statusCode, type: d.type, cache: d.fromCache, headers: d.responseHeaders?.map(({ name, value }) => `${name}: ${value}`).join(" | ").slice(0, 300) }); }, all, ["responseHeaders"]);
tell("up", { agent: navigator.userAgent });
api.downloads.onErased.addListener((id) => tell("erased", { id }));
setInterval(async () => tell("list", { items: (await api.downloads.search({})).map((d) => `${d.id} ${d.state} ${d.exists} ${d.filename}`) }), 5000);
void (async () => {
  try {
    const place = await api.runtime.sendNativeMessage("com.blood_dm.host", { type: "connect", start: false });
    tell("native", { place: JSON.stringify(place).slice(0, 40) });
    const r = await fetch(`http://127.0.0.1:${place.port}/v1/ping`, { headers: { Authorization: `Bearer ${place.token}` } });
    tell("ping", { status: r.status, text: await r.text() });
  } catch (e) { tell("native", { error: String(e) }); }
})();
const own = globalThis.fetch;
