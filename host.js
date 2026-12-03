// The GitHubs the extension works with ("sources"): github.com, always there, plus the GitHub Enterprise Cloud tenants
// on <name>.ghe.com you've visited signed in (or added on the options page), each with its own optional token. Those are the hosts in manifest.json's
// host_permissions. GitHub Enterprise Server (self-hosted, its own domain) isn't supported yet.
// Everything read from a GitHub, and what you've seen of it, is stored under its host ("authored@github.com").
// Shared by background.js (importScripts, or the background page's script list in Firefox), the page scripts and the
// options page.
self.GHHost = {
  DEFAULT: "github.com",
  // "github.com", "https://acme.ghe.com/pulls", "api.acme.ghe.com" → { host, web, api, origins }. Anything else → null.
  parse(input) {
    let h = String(input || "").trim().toLowerCase();
    if (!h) return null;
    try {
      h = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(h) ? h : `https://${h}`).hostname;
    } catch {
      return null;
    }
    h = h.replace(/^(api|www)\./, "");
    if (h !== "github.com" && !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?\.ghe\.com$/.test(h)) return null;
    const web = `https://${h}`;
    const api = `https://api.${h}`;
    return { host: h, web, api, origins: [`${web}/*`, `${api}/*`] };
  },
  // The stored list, cleaned up: [{ host, token, enabled }], github.com first, no duplicates, nothing unknown. One
  // switched off stays in the list (with its token and data) but isn't read, notified or drawn on.
  sources(list) {
    const out = new Map([[this.DEFAULT, { host: this.DEFAULT, token: "", enabled: true }]]);
    for (const s of list || []) {
      const h = this.parse(s?.host);
      if (h) out.set(h.host, { host: h.host, token: String(s.token || ""), enabled: s.enabled !== false });
    }
    return [...out.values()];
  },
  // One GitHub's part of chrome.storage.local, under the plain key names.
  store(host) {
    const suffix = `@${host}`;
    const full = (k) => k + suffix;
    return {
      key: full,
      async get(keys) {
        const list = [].concat(keys);
        const s = await chrome.storage.local.get(list.map(full));
        return Object.fromEntries(list.filter((k) => full(k) in s).map((k) => [k, s[full(k)]]));
      },
      set: (values) => chrome.storage.local.set(Object.fromEntries(Object.entries(values).map(([k, v]) => [full(k), v]))),
      // The part of a storage.onChanged event that is about this GitHub.
      changes: (c) => Object.fromEntries(Object.entries(c).filter(([k]) => k.endsWith(suffix)).map(([k, v]) => [k.slice(0, -suffix.length), v])),
    };
  },
};
