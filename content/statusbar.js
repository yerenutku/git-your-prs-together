// Bouncing "re-review" bar, shown on every page of the host.
(() => {
  const bar = document.createElement("div");
  bar.id = "ghc-bar";
  bar.hidden = true;
  document.documentElement.appendChild(bar);

  const dismissedKey = "ghcDismissed";
  const dismissed = () => JSON.parse(sessionStorage.getItem(dismissedKey) || "[]");

  function render(state) {
    if (state?.unused) state = null; // not signed in to a GitHub that isn't used: nothing to report
    const items = (state?.items || []).filter((i) => !dismissed().includes(i.key));
    bar.hidden = items.length === 0 && !state?.error;
    bar.classList.toggle("ghc-error", !!state?.error);
    bar.replaceChildren();
    if (state?.error) {
      bar.textContent = `Git Your PRs Together: ${state.error}`;
      if (/token/i.test(state.error)) bar.append(GHC.tokenButton("Add a token"));
      return;
    }
    if (!items.length) return;

    const label = document.createElement("strong");
    label.textContent = `Re-review (${items.length})`;
    bar.append(label);

    for (const i of items) {
      const a = document.createElement("a");
      a.href = GHC.safeUrl(i.url);
      a.textContent = `${i.repo}#${i.number} ${i.title}`;
      a.title = `by ${i.author}`;
      const x = document.createElement("button");
      x.textContent = "×";
      x.title = "Dismiss until next push";
      x.onclick = () => {
        sessionStorage.setItem(dismissedKey, JSON.stringify([...dismissed(), i.key]));
        GHC.store.get("reReview").then((s) => render(s.reReview));
      };
      const chip = document.createElement("span");
      chip.className = "ghc-chip";
      chip.append(a, x);
      bar.append(chip);
    }
  }

  chrome.storage.onChanged.addListener((all) => {
    const c = GHC.store.changes(all);
    if (c.reReview) render(c.reReview.newValue);
  });
  // Fresh data on every page load. While the bar shows an error (signed out, SSO expired), skip the 30 s throttle:
  // this page load may be the one right after signing in.
  GHC.store.get("reReview").then((s) => {
    render(s.reReview);
    chrome.runtime.sendMessage({ type: "refresh", force: !!s.reReview?.error && !s.reReview.unused });
  });
})();
