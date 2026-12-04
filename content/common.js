// Shared helpers for all content scripts (same isolated world).
console.log('[companion] loaded on', location.href);
window.GHC = {
  // What is stored about the GitHub this page is on (host.js).
  store: GHHost.store(location.hostname),
  repo() {
    const m = location.pathname.match(/^\/([^/]+)\/([^/]+)/);
    return m ? `${m[1]}/${m[2]}` : null;
  },
  isPullFiles() {
    return /^\/[^/]+\/[^/]+\/pull\/\d+\/(files|changes)/.test(location.pathname);
  },
  // False once the extension has been reloaded or removed: this copy of the script is orphaned and every chrome.*
  // call throws "Extension context invalidated". The new version injects fresh scripts on the next page load.
  alive() {
    try {
      return !!chrome.runtime?.id;
    } catch {
      return false;
    }
  },
  // Only links to this GitHub host: URLs come from stored data, never trust them blindly (e.g. a "javascript:" URL).
  safeUrl(u) {
    try {
      const url = new URL(u, location.href);
      return url.origin === location.origin ? url.href : "#";
    } catch {
      return "#";
    }
  },
  // A request to this GitHub as the page itself makes it (with its cookies). Firefox runs a content script's own fetch
  // as the extension; its content.fetch is the page's.
  fetch(url, init) {
    const href = new URL(url, location.href).href;
    return typeof content !== "undefined" && typeof content?.fetch === "function" ? content.fetch(href, init) : fetch(href, init);
  },
  // A button to this GitHub's token box on the options page, for what only works with a token.
  tokenButton(label) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ghc-token";
    b.textContent = label;
    b.onclick = () => GHC.alive() && chrome.runtime.sendMessage({ type: "openOptions" });
    return b;
  },
  // The line for what is missing because of the token, with the button: a quiet hint where none is set (nothing is
  // wrong, a token is optional), a warning where the one that is set doesn't work. Every token-only feature uses this.
  tokenNote(text, broken) {
    const p = document.createElement("p");
    p.className = broken ? "ghc-token-note ghc-token-warn" : "ghc-token-note";
    p.append(`${text} `, GHC.tokenButton(broken ? "Check token" : "Add a token"));
    return p;
  },
  // The button for a stored error that a token would help with (background.js says which: "add" or "check").
  tokenAction: (state) => (state?.tokenAction ? GHC.tokenButton(state.tokenAction === "check" ? "Check token" : "Add a token") : null),
  debounce(fn, ms) {
    let t;
    return (...a) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...a), ms);
    };
  },
  // True when the list may be cut off: it came from the home page's box, which holds 14 at most.
  capped: (list) => list.length >= 14 && list.every((c) => c.commits == null && c.avatar),
  // The repo's contributors, most commits first, as [{ login, commits, avatar }]: the manual list from the options if
  // there is one, else GitHub's contributors graph, else the "Contributors" box of the repo's home page (all read with
  // this browser's sign-in, no token). Used by the reviewers and assignees pickers.
  // GitHub has no graph for private repos on a Free plan (403 "Repository plan does not support insights"): the box
  // still works there, but holds only the top 14 and no commit counts (see capped()).
  // The avatar links in that graph carry a signed token that expires, so the list is cached for minutes, not a day
  // (a day-old list showed names without pictures). If GitHub can't be reached, the last list is better than none.
  contributors: (() => {
    const TTL = 10 * 60e3;
    const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
    const loading = new Map(); // repo -> { at, p: Promise<list> }
    async function box(repo) {
      const url = `/${repo}/contributors_list?current_repository=${encodeURIComponent(repo.split("/")[1])}&items_to_show=14`;
      const r = await GHC.fetch(url, { headers: { Accept: "text/html", "X-Requested-With": "XMLHttpRequest" }, credentials: "same-origin" });
      if (!r.ok) return [];
      const doc = new DOMParser().parseFromString(await r.text(), "text/html");
      return [...doc.querySelectorAll("li img[alt^='@']")].map((img) => ({ login: img.alt.slice(1), commits: null, avatar: img.getAttribute("src") }));
    }
    async function load(repo) {
      const key = `contribWeb:${repo}`;
      const { repoContributors } = await chrome.storage.local.get("repoContributors");
      const s = await GHC.store.get(key);
      const manual = repoContributors?.[repo];
      if (manual?.length) return manual.map((login) => ({ login, commits: null, avatar: null }));
      if (s[key] && Date.now() - s[key].at < TTL) return s[key].list;
      let error = "GitHub is still computing them, try again in a moment";
      for (let attempt = 0; attempt < 4; attempt++) {
        const r = await GHC.fetch(`/${repo}/graphs/contributors-data`, { headers: { Accept: "application/json" }, credentials: "same-origin" }).catch((e) => ({ fetchError: e }));
        if (r.fetchError) {
          error = String(r.fetchError.message || r.fetchError);
          break;
        }
        if (r.status === 202) {
          await wait(1500); // GitHub is still computing the stats
          continue;
        }
        if (!r.ok) {
          error = String(r.status);
          break;
        }
        const list = (await r.json())
          .filter((c) => c?.author?.login)
          .map((c) => ({ login: c.author.login, commits: c.total, avatar: c.author.avatar }))
          .sort((a, b) => b.commits - a.commits);
        await GHC.store.set({ [key]: { at: Date.now(), list } });
        return list;
      }
      const top = await box(repo).catch(() => []);
      if (top.length) {
        await GHC.store.set({ [key]: { at: Date.now(), list: top } });
        return top;
      }
      if (s[key]) return s[key].list;
      throw new Error(`contributors: ${error}`);
    }
    return (repo) => {
      const hit = loading.get(repo);
      if (hit && Date.now() - hit.at < TTL) return hit.p;
      const p = load(repo).catch((e) => {
        if (loading.get(repo)?.p === p) loading.delete(repo);
        throw e;
      });
      loading.set(repo, { at: Date.now(), p });
      return p;
    };
  })(),
};

// Signed in here: this GitHub joins the list (background.js), so nobody has to type its address.
if (document.querySelector('meta[name="user-login"]')?.content) chrome.runtime.sendMessage({ type: "visited" });
