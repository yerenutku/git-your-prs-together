// Bouncing "re-review" bar, shown on every page of the host.
(() => {
  const bar = document.createElement("div");
  bar.id = "ghc-bar";
  bar.hidden = true;
  document.documentElement.appendChild(bar);

  let reReview = null; // { items, error, unused }
  // × clicked: { "owner/repo#12@<head sha>": when }. Stored, so it holds in every tab and after a restart; a push
  // changes the sha, so the PR comes back. Only the latest ones are kept.
  let dismissed = {};
  const DISMISSED_MAX = 300;

  async function dismiss(key) {
    if (!GHC.alive()) return;
    const { barDismissed = {} } = await GHC.store.get("barDismissed");
    barDismissed[key] = Date.now();
    const latest = Object.entries(barDismissed).sort((a, b) => b[1] - a[1]).slice(0, DISMISSED_MAX);
    await GHC.store.set({ barDismissed: Object.fromEntries(latest) });
  }

  function render() {
    const state = reReview?.unused ? null : reReview; // not signed in to a GitHub that isn't used: nothing to report
    const items = (state?.items || []).filter((i) => !dismissed[i.key]);
    bar.hidden = items.length === 0 && !state?.error;
    bar.classList.toggle("ghc-error", !!state?.error);
    bar.replaceChildren();
    if (state?.error) {
      bar.textContent = `Git Your PRs Together: ${state.error}`;
      const button = GHC.tokenAction(state);
      if (button) bar.append(button);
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
      x.onclick = () => dismiss(i.key); // the storage change redraws the bar, here and in other tabs
      const chip = document.createElement("span");
      chip.className = "ghc-chip";
      chip.append(a, x);
      bar.append(chip);
    }
  }

  chrome.storage.onChanged.addListener((all) => {
    const c = GHC.store.changes(all);
    if (c.reReview) reReview = c.reReview.newValue;
    if (c.barDismissed) dismissed = c.barDismissed.newValue || {};
    if (c.reReview || c.barDismissed) render();
  });
  // Fresh data on every page load. While the bar shows an error (signed out, SSO expired), skip the 30 s throttle:
  // this page load may be the one right after signing in.
  GHC.store.get(["reReview", "barDismissed"]).then((s) => {
    reReview = s.reReview;
    dismissed = s.barDismissed || {};
    render();
    chrome.runtime.sendMessage({ type: "refresh", force: !!s.reReview?.error && !s.reReview.unused });
  });
})();
