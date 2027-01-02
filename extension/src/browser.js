const api = globalThis.browser ?? globalThis.chrome;

/** The answer, or an error when it takes longer than `time`. */
function within(answer, time) {
  let timer;
  const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error("too late")), time)));
  return Promise.race([answer, late]).finally(() => clearTimeout(timer));
}

/** Everything that the modules use of the browser, so that tests can give them another one. */
export const browser = {
  storage: api.storage,
  tabs: api.tabs,
  downloads: api.downloads,
  alarms: api.alarms,
  action: api.action,
  runtime: api.runtime,
  permissions: api.permissions,
  cookies: api.cookies,
  webRequest: api.webRequest,
  scripting: api.scripting,
  contextMenus: api.contextMenus,
  commands: api.commands,
  userAgent: navigator.userAgent,
  fetch: (...request) => fetch(...request),
  now: () => Date.now(),
  wait: (time) => new Promise((resolve) => setTimeout(resolve, time)),
  within,
};
