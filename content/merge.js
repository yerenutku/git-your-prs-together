// A "Merge" button for my PRs that GitHub says are ready to merge (used by content/pulls.js on the PR dashboard).
// It merges the way GitHub's own merge box does, with this browser's sign-in (no token):
//   GET  <pr>/page_data/merge_box?merge_method=<M>  the allowed methods, the default one, GitHub's commit title/message
//   POST <pr>/page_data/merge                        { mergeMethod, commitTitle, commitMessage, bypassBranchProtections, authorEmail? }
// as JSON, with the page's X-Fetch-Nonce. Nothing is sent until the person confirms in the box, and right before
// sending, the merge box is read again: if it isn't ready any more or new commits came in, nothing is merged.
(() => {
  const METHODS = {
    MERGE: { label: "Create a merge commit", confirm: "Confirm merge" },
    SQUASH: { label: "Squash and merge", confirm: "Confirm squash and merge" },
    REBASE: { label: "Rebase and merge", confirm: "Confirm rebase and merge" },
  };
  // Octicon git-merge-16 (MIT).
  const MERGE_ICON = "M5.45 5.154A4.25 4.25 0 0 0 9.25 7.5h1.378a2.251 2.251 0 1 1 0 1.5H9.25A5.734 5.734 0 0 1 5 7.123v3.505a2.25 2.25 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.95-.218ZM4.25 13.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm8.5-4.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5ZM5 3.25a.75.75 0 1 0-1.5 0 .75.75 0 0 0 1.5 0Z";
  const READY = new Set(["CLEAN", "HAS_HOOKS"]);
  const JSON_HEADERS = { Accept: "application/json", "GitHub-Verified-Fetch": "true", "X-Requested-With": "XMLHttpRequest" };

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const prPath = (url) => new URL(url, location.href).pathname.replace(/\/$/, "");
  const meta = (name) => document.querySelector(`meta[name="${name}"]`)?.content || "";

  async function mergeBox(item, method) {
    const r = await GHC.fetch(`${prPath(item.url)}/page_data/merge_box?merge_method=${method}&bypass_requirements=false`, { headers: JSON_HEADERS, credentials: "same-origin" });
    if (!r.ok || !r.headers.get("content-type")?.includes("json")) throw new Error(`couldn't read GitHub's merge box (${r.status})`);
    return r.json();
  }
  // The methods GitHub lets me use to merge right now (not through a merge queue), default first.
  function directMethods(box) {
    const direct = (box.pullRequest?.viewerMergeActions || []).find((a) => a.name === "DIRECT_MERGE");
    if (direct?.allowableStatus !== "ALLOWED") return [];
    return (direct.mergeMethods || []).filter((m) => m.allowableStatus === "ALLOWED" && METHODS[m.name]).sort((a, b) => b.isDefault - a.isDefault);
  }
  const queued = (box) => (box.pullRequest?.viewerMergeActions || []).some((a) => a.name === "MERGE_QUEUE" && a.allowableStatus === "ALLOWED");

  async function post(item, body) {
    const r = await GHC.fetch(`${prPath(item.url)}/page_data/merge`, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        ...JSON_HEADERS,
        "Content-Type": "application/json",
        "GitHub-Is-React": "true",
        "X-Fetch-Nonce": meta("fetch-nonce"),
        ...(meta("release") ? { "X-GitHub-Client-Version": meta("release") } : {}),
      },
      body: JSON.stringify(body),
    });
    let j = null;
    try {
      j = await r.json();
    } catch {}
    if (!r.ok) {
      const rules = (j?.metadata?.ruleErrors || []).map((e) => e?.message || e).filter((m) => typeof m === "string");
      throw new Error([j?.error || `GitHub said ${r.status}`, ...rules].join(": "));
    }
    return j;
  }

  // ---------- the confirm box ----------

  let pop = null;
  function close() {
    pop?.remove();
    pop = null;
    document.removeEventListener("mousedown", outside, true);
    document.removeEventListener("keydown", esc, true);
  }
  const outside = (e) => GHC.alive() && pop && !pop.contains(e.target) && !pop.__anchor?.contains(e.target) && close();
  const esc = (e) => GHC.alive() && e.key === "Escape" && close();

  function place(anchor) {
    const r = anchor.getBoundingClientRect();
    const w = Math.min(380, innerWidth - 32);
    pop.style.width = `${w}px`;
    pop.style.left = `${Math.round(Math.max(16, Math.min(r.left, innerWidth - w - 16)) + scrollX)}px`;
    pop.style.top = `${Math.round(r.bottom + 6 + scrollY)}px`;
  }

  async function open(anchor, item, onMerged) {
    const wasFor = pop?.__key;
    close();
    if (wasFor === item.key) return; // second click on the same button: just close
    pop = el("div", "ghc-merge-pop");
    pop.id = "ghc-merge-pop";
    pop.__key = item.key;
    pop.__anchor = anchor;
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", `Merge ${item.repo}#${item.number}`);
    const head = el("div", "ghc-merge-head");
    head.append(el("strong", null, `Merge #${item.number}`), el("span", "ghc-merge-repo", item.repo));
    const bodyEl = el("div", "ghc-merge-body", "Asking GitHub…");
    pop.append(head, bodyEl);
    document.documentElement.appendChild(pop);
    place(anchor);
    setTimeout(() => {
      document.addEventListener("mousedown", outside, true);
      document.addEventListener("keydown", esc, true);
    });
    const mine = pop;
    const link = (text) => {
      const a = el("a", "ghc-merge-link", text);
      a.href = GHC.safeUrl(item.url);
      return a;
    };

    let box;
    try {
      box = await mergeBox(item, "MERGE");
    } catch (e) {
      if (pop !== mine) return;
      bodyEl.replaceChildren(el("p", "ghc-merge-error", String(e.message || e)), link("Open the PR"));
      return;
    }
    if (pop !== mine) return;
    const pr = box.pullRequest || {};
    const methods = directMethods(box);
    if (!READY.has(pr.mergeStateStatus) || !methods.length) {
      const why = pr.state && pr.state !== "OPEN"
        ? `This PR is ${pr.state.toLowerCase()} already.`
        : !READY.has(pr.mergeStateStatus)
          ? "GitHub says it isn't ready to merge any more."
          : queued(box)
            ? "This branch merges through a merge queue: add it to the queue on the PR page."
            : "GitHub doesn't let you merge this PR directly.";
      bodyEl.replaceChildren(el("p", "ghc-merge-error", why), link("Open the PR"));
      return;
    }

    const { mergeMethods = {} } = await GHC.store.get("mergeMethods");
    const remembered = methods.find((m) => m.name === mergeMethods[item.repo]);
    const select = el("select", "ghc-merge-method");
    select.setAttribute("aria-label", "Merge method");
    for (const m of methods) {
      const o = el("option", null, METHODS[m.name].label);
      o.value = m.name;
      select.append(o);
    }
    select.value = (remembered || methods[0]).name;
    const titleLabel = el("label", "ghc-merge-label", "Commit title");
    const title = el("input", "ghc-merge-title");
    title.type = "text";
    titleLabel.append(title);
    const into = el("p", "ghc-merge-into");
    const status = el("p", "ghc-merge-status");
    const confirm = el("button", "ghc-merge-confirm");
    confirm.type = "button";
    const cancel = el("button", "ghc-merge-cancel", "Cancel");
    cancel.type = "button";
    cancel.onclick = close;
    const actions = el("div", "ghc-merge-actions");
    actions.append(confirm, cancel);
    bodyEl.replaceChildren(into, select, titleLabel, status, actions);

    // GitHub's commit title and message depend on the method: read them for the chosen one.
    let current = null; // { method, box }
    async function load() {
      const method = select.value;
      confirm.textContent = METHODS[method].confirm;
      confirm.disabled = true;
      titleLabel.hidden = method === "REBASE";
      status.textContent = "";
      try {
        const b = method === "MERGE" ? box : await mergeBox(item, method);
        if (pop !== mine || select.value !== method) return;
        current = { method, box: b };
        title.value = b.mergeRequirements?.commitMessageHeadline || "";
        const n = b.pullRequest?.numberOfCommits;
        into.textContent = `${n ? `${n} commit${n === 1 ? "" : "s"} ` : ""}into ${b.pullRequest?.baseRefName || "the base branch"}`;
        confirm.disabled = false;
      } catch (e) {
        if (pop === mine) status.textContent = String(e.message || e);
      }
    }
    select.onchange = () => load();
    await load();
    if (pop === mine) confirm.focus();

    confirm.onclick = async () => {
      if (!current || confirm.disabled) return;
      const { method, box: b } = current;
      confirm.disabled = select.disabled = title.disabled = cancel.disabled = true;
      status.className = "ghc-merge-status";
      status.textContent = "Checking…";
      try {
        // Right before merging: still ready, and still the commits I saw (a push meanwhile means: look first).
        const now = await mergeBox(item, method);
        const seenHead = b.pullRequest?.headRefOid;
        if (seenHead && now.pullRequest?.headRefOid !== seenHead) throw new Error("New commits were pushed meanwhile. Nothing was merged: look at them first.");
        if (!READY.has(now.pullRequest?.mergeStateStatus)) throw new Error("GitHub says it isn't ready to merge any more. Nothing was merged.");
        status.textContent = "Merging…";
        const req = now.mergeRequirements || {};
        const body = {
          bypassBranchProtections: false,
          commitMessage: method === "REBASE" ? "" : req.commitMessageBody || "",
          commitTitle: method === "REBASE" ? "" : title.value.trim() || req.commitMessageHeadline || "",
          mergeMethod: method,
        };
        if ((req.possibleCommitAuthorEmails || []).length && method !== "REBASE") body.authorEmail = req.defaultCommitAuthorEmail || "";
        await post(item, body);
        GHC.store.set({ mergeMethods: { ...mergeMethods, [item.repo]: method } });
        if (pop !== mine) return;
        status.className = "ghc-merge-status ghc-merge-done";
        status.textContent = "Merged.";
        actions.replaceChildren(link("Open the PR"));
        onMerged?.();
        chrome.runtime.sendMessage({ type: "refresh", force: true });
        setTimeout(() => {
          if (pop === mine) close();
          if (!pop) GHRate.ask(); // not over the next merge, if that box is already open
        }, 2500);
      } catch (e) {
        if (pop !== mine) return;
        status.className = "ghc-merge-status ghc-merge-error";
        status.textContent = String(e.message || e);
        select.disabled = title.disabled = cancel.disabled = false;
        confirm.disabled = false;
      }
    };
  }

  // The small "Merge" button. Clicks on it never reach the row it sits in (GitHub's rows open the PR).
  function button(item, onMerged) {
    // GitHub's regular (grey, outlined) button with the merge icon, so it doesn't look like the green "Ready to merge" label.
    const b = el("button", "ghc-merge-btn");
    b.type = "button";
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", MERGE_ICON);
    svg.append(path);
    const label = el("span", null, "Merge");
    b.append(svg, label);
    b.dataset.key = item.key;
    b.title = `Merge ${item.repo}#${item.number} (you confirm first)`;
    const stop = (e) => {
      e.preventDefault();
      e.stopPropagation();
    };
    b.addEventListener("mousedown", (e) => e.stopPropagation());
    b.addEventListener("click", (e) => {
      stop(e);
      if (!GHC.alive()) return;
      open(b, item, () => {
        b.disabled = true;
        label.textContent = "Merged";
        b.classList.add("ghc-merge-merged");
        onMerged?.();
      });
    });
    return b;
  }

  self.GHCMerge = { button, close };
})();
