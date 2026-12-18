// Asking for a rating in the store. Browsers have no rating dialog or API for extensions, so this only links to the
// listing, where people rate signed in to the store.
// GHRate.ask(): the dialog, once per browser: after a week of use, right after something useful (content/merge.js: a merge).
// GHRate.store(): the store this copy came from, also for the link on the options page (options.js).
(() => {
  // By extension ID. A copy that isn't from one of these stores (unpacked, or a store not listed here) is never asked.
  const STORES = {
    apgdipppmaonkcadndnopffmlaifhiil: { name: "the Chrome Web Store", url: "https://chromewebstore.google.com/detail/apgdipppmaonkcadndnopffmlaifhiil/reviews" },
    // The stars are on the listing itself; its /reviews/ page only lists what others wrote.
    "git-your-prs-together@extension": { name: "Firefox Add-ons", url: "https://addons.mozilla.org/firefox/addon/git-your-prs-together/" },
  };
  const AFTER_MS = 7 * 864e5;
  const store = () => STORES[chrome.runtime.id] || null;
  const asked = () => chrome.storage.local.set({ rateAsked: Date.now() });

  const el = (tag, props, ...children) => {
    const e = Object.assign(document.createElement(tag), props);
    e.append(...children);
    return e;
  };

  function show({ name, url }) {
    const go = el("a", { className: "ghc-rate-go", href: url, target: "_blank", rel: "noreferrer" }, `Rate it on ${name}`);
    const no = el("button", { className: "ghc-rate-no", type: "button" }, "No thanks");
    const title = el("h2", { id: "ghc-rate-title" }, "Rate Git Your PRs Together?");
    const text = el("p", {}, "You've been using it for a while now. A rating helps other people find it. This is the only time you'll be asked.");
    const box = el("dialog", { id: "ghc-rate" }, el("div", { className: "ghc-rate-body" }, title, text, el("div", { className: "ghc-rate-actions" }, go, no)));
    box.setAttribute("aria-labelledby", title.id);
    go.onclick = no.onclick = () => box.close();
    box.onclick = (e) => e.target === box && box.close(); // beside it: the backdrop counts as the dialog itself
    box.onclose = () => box.remove(); // Esc too
    document.documentElement.append(box);
    box.showModal();
  }

  async function ask() {
    const from = GHC.alive() && store();
    if (!from) return;
    const { usedSince, rateAsked } = await chrome.storage.local.get(["usedSince", "rateAsked"]);
    if (rateAsked || !usedSince || Date.now() - usedSince < AFTER_MS) return;
    await asked(); // before showing it, so no other tab asks too
    show(from);
  }

  self.GHRate = { ask, asked, store };
})();
