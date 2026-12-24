const api = globalThis.browser ?? globalThis.chrome;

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
  userAgent: navigator.userAgent,
  fetch: (...request) => fetch(...request),
  now: () => Date.now(),
  wait: (time) => new Promise((resolve) => setTimeout(resolve, time)),
};
