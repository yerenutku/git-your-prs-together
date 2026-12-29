// Service worker: gets the PR data (GitHub's own page data with the browser's sign-in, else the API with the token),
// stores it for the content scripts, and shows the desktop notifications.
// Each GitHub in the list (host.js: github.com plus the tenants you've visited) is read, stored and notified on its own.
// GHHost (which GitHubs), GHCState (shared with the sidebar), refreshFromSession. Firefox has no service worker here:
// it loads these files as a background page, listed in its manifest (scripts/package.mjs).
if (typeof importScripts === "function") importScripts("host.js", "content/prstate.js", "session-source.js");

const DEFAULTS = {
  sources: [], // [{ host, token, enabled }], added on a first visit or on the options page; github.com is there even when this is empty (GHHost)
  repoContributors: {}, // { "owner/repo": ["login", ...] } manual override
  autoViewed: { enabled: true },
  notify: { reReview: true, attention: true, threads: true, ready: true },
};
const IS_FIREFOX = chrome.runtime.getURL("").startsWith("moz-extension:");

// What is kept per GitHub, under "<key>@<host>" (the contributor caches "contribWeb:<repo>" too).
const PER_HOST_KEYS = ["authored", "myThreads", "reRequested", "reApprove", "reReview", "tabCounts", "watchedQueries", "threadSeen", "followCache", "compareCache", "notifyState", "rrShown", "auPulsed", "autoViewedSkip", "mergeMethods"];

// Up to 0.8 there was one GitHub (apiBase) with one token, and its data under the plain keys. Move all of it under that
// GitHub, so nothing notified before is notified again. The token only ever goes to the GitHub it was entered for.
async function migrate() {
  const all = await chrome.storage.local.get(null);
  // No apiBase, but a token or data under the plain keys: github.com, which was the default without picking it.
  const host = GHHost.parse(all.apiBase)?.host || (all.token || all.authored || all.myThreads || all.notifyState ? GHHost.DEFAULT : null);
  if (!host) return;
  const store = GHHost.store(host);
  const keys = Object.keys(all).filter((k) => PER_HOST_KEYS.includes(k) || (k.startsWith("contribWeb:") && !k.includes("@")));
  await chrome.storage.local.set({
    sources: GHHost.sources([...(all.sources || []), { host, token: all.token }]), // added to the list, never replacing it
    ...Object.fromEntries(keys.map((k) => [store.key(k), all[k]])),
    ...(all.authored?.me || all.myThreads?.me ? { [store.key("everWorked")]: true } : {}),
  });
  await chrome.storage.local.remove([...keys, "apiBase", "token"]);
}
const migrated = migrate().catch((e) => console.warn("[companion] moving the stored data failed", e));

async function getSettings() {
  await migrated;
  const s = await chrome.storage.local.get(Object.keys(DEFAULTS));
  return {
    ...DEFAULTS,
    ...s,
    autoViewed: { ...DEFAULTS.autoViewed, ...(s.autoViewed || {}) },
    notify: { ...DEFAULTS.notify, ...(s.notify || {}) },
  };
}

// The settings once per GitHub that is switched on: what everything below works with.
async function getSources() {
  const settings = await getSettings();
  const list = GHHost.sources(settings.sources).filter((s) => s.enabled);
  return list.map(({ host, token }) => {
    const { web, api } = GHHost.parse(host);
    return { ...settings, host, token, web, apiBase: api, store: GHHost.store(host), multi: list.length > 1 };
  });
}

async function api(path, settings) {
  const res = await fetch(`${settings.apiBase}${path}`, {
    headers: {
      Authorization: `Bearer ${settings.token}`,
      Accept: "application/vnd.github+json",
    },
  });
  if (!res.ok) {
    let detail = "";
    try {
      const body = await res.json();
      detail = [body.message, ...(body.errors || []).map((e) => e.message)].filter(Boolean).join("; ");
    } catch {}
    throw Object.assign(new Error(`${res.status} ${detail || path}`), { status: res.status });
  }
  return res.json();
}

// Whether GitHub turned the token down, rather than something passing: "refused" (expired, revoked, mistyped) or
// "blocked" (it works, but may not read this: scope, single sign-on, organization policy). Else null.
function tokenProblem(e) {
  if (e?.status === 401) return "refused";
  return e?.status === 403 && !/rate limit/i.test(e.message) ? "blocked" : null;
}

// Stored with a failed refresh through the API: when the token is why, say so, with a button to check it.
const apiFailure = (e) =>
  tokenProblem(e)
    ? { error: `couldn't read GitHub's page data, and your token didn't work either (${e.message})`, tokenAction: "check" }
    : { error: String(e), tokenAction: undefined };

async function apiAll(path, settings) {
  const out = [];
  for (let page = 1; page <= 10; page++) {
    const sep = path.includes("?") ? "&" : "?";
    const items = await api(`${path}${sep}per_page=100&page=${page}`, settings);
    out.push(...items);
    if (items.length < 100) break;
  }
  return out;
}

// PRs I reviewed whose head commit moved after my last review.
async function computeReReview(settings) {
  const me = (await api("/user", settings)).login;
  const q = encodeURIComponent(`is:pr is:open reviewed-by:${me} -author:${me} archived:false`);
  const found = await api(`/search/issues?q=${q}&per_page=50`, settings);

  const items = [];
  await Promise.all(
    found.items.map(async (issue) => {
      const repo = issue.repository_url.split("/repos/")[1];
      const base = `/repos/${repo}/pulls/${issue.number}`;
      try {
        const [pr, reviews] = await Promise.all([api(base, settings), apiAll(`${base}/reviews`, settings)]);
        const mine = reviews.filter((r) => r.user?.login === me && r.state !== "PENDING");
        if (!mine.length) return;
        const last = mine[mine.length - 1];
        if (last.commit_id !== pr.head.sha) {
          items.push({
            repo,
            number: issue.number,
            title: issue.title,
            author: issue.user.login,
            url: issue.html_url,
            key: `${repo}#${issue.number}@${pr.head.sha}`,
          });
        }
      } catch (e) {
        console.warn("[companion] PR check failed", issue.html_url, e);
      }
    })
  );
  items.sort((a, b) => a.repo.localeCompare(b.repo) || a.number - b.number);
  return { items };
}

// ---- /pulls dashboard: review-request count + "My threads" ----

const meCache = new Map(); // GitHub + token -> my login there
async function getMe(settings) {
  const id = `${settings.apiBase} ${settings.token}`;
  if (!meCache.has(id)) meCache.set(id, (await api("/user", settings)).login);
  return meCache.get(id);
}

async function graphqlFull(query, variables, settings) {
  const res = await fetch(`${settings.apiBase}/graphql`, {
    method: "POST",
    headers: { Authorization: `Bearer ${settings.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) {
    const detail = await res.json().then((b) => b.message, () => null);
    throw Object.assign(new Error(`${res.status} ${detail || "graphql"}`), { status: res.status });
  }
  const json = await res.json();
  if (json.errors?.length) console.warn("[companion] graphql errors", json.errors);
  if (json.errors?.length && !json.data) throw new Error(json.errors[0].message);
  return { data: json.data, errors: json.errors || [] };
}

async function graphql(query, variables, settings) {
  return (await graphqlFull(query, variables, settings)).data;
}

const DASHBOARD_QUERY = `
query($c: String!, $r: String!) {
  c: search(type: ISSUE, query: $c, first: 30) { nodes { ...PR } }
  r: search(type: ISSUE, query: $r, first: 30) { nodes { ...PR } }
}
fragment PR on PullRequest {
  number title url state isDraft updatedAt
  author { login }
  repository { nameWithOwner }
  comments(last: 30) { nodes { author { login __typename } body createdAt url } }
  reviewThreads(first: 60) {
    nodes {
      isResolved isOutdated path
      head: comments(first: 1) { nodes { author { login __typename } body bodyText createdAt url } }
      tail: comments(last: 20) { nodes { author { login __typename } body createdAt url } }
    }
  }
}`;

const isHuman = (c) => c.author && c.author.__typename !== "Bot";

// Split a comment list into "my last comment" and "what others wrote after it".
function afterMine(comments, me) {
  let myLastAt = null;
  for (const c of comments) if (c.author?.login === me && (!myLastAt || c.createdAt > myLastAt)) myLastAt = c.createdAt;
  if (!myLastAt) return null;
  const replies = comments
    .filter((c) => isHuman(c) && c.author.login !== me && c.createdAt > myLastAt)
    .map((c) => ({ at: c.createdAt, url: c.url, author: c.author.login }));
  return { myLastAt, replies };
}

// The conversation is one list for everyone, so a comment after mine isn't a reply to me by itself (unlike in a review
// thread). It is when it quotes something I wrote (GitHub's "Quote reply") or @mentions me. Bodies are markdown.
// Says how a comment is meant for me: "quote", "mention" (without a quote of mine) or null.
const plainLine = (l) => l.replace(/[*_`~#]/g, "").replace(/^\s*(?:[-+]|\d+\.)\s+/, "").replace(/\s+/g, " ").trim();
function addressedTo(me, myBodies) {
  const mention = new RegExp(`(^|[^\\w@/-])@${me.replace(/[^\w]/g, "\\$&")}(?![\\w/-])`, "i");
  const isQuote = (l) => /^\s{0,3}>/.test(l);
  // What I quoted from others isn't mine.
  const myLines = myBodies.flatMap((b) => b.split(/\r?\n/)).filter((l) => !isQuote(l)).map(plainLine).filter(Boolean);
  // Part of a line counts too (a selected phrase), unless it's so short that it could be anyone's.
  const iWrote = (q) => myLines.some((l) => l === q || (q.length >= 12 && l.includes(q)));
  return (body) => {
    const lines = body.split(/\r?\n/);
    const own = lines.filter((l) => !isQuote(l)).join("\n").replace(/```[\s\S]*?(?:```|$)/g, "").replace(/`[^`\n]*`/g, "");
    // Only the first level: ">> " is what the quoted person had quoted.
    const quotesMe = lines.some((l) => {
      const q = plainLine(l.match(/^\s{0,3}>(?!\s*>)(.*)$/)?.[1] || "");
      return !!q && iWrote(q);
    });
    return quotesMe ? "quote" : mention.test(own) ? "mention" : null;
  };
}

function summarizePr(pr, me) {
  const convo = afterMine(pr.comments.nodes, me);
  if (convo) {
    const all = [...pr.comments.nodes, ...pr.reviewThreads.nodes.flatMap((t) => [...t.head.nodes, ...t.tail.nodes])];
    const toMe = addressedTo(me, all.filter((c) => c.author?.login === me).map((c) => c.body || ""));
    const bodies = new Map(pr.comments.nodes.map((c) => [c.url, c.body || ""]));
    const after = convo.replies.map((r) => ({ ...r, how: toMe(bodies.get(r.url)) }));
    convo.replies = after.filter((r) => r.how);
    convo.others = after.filter((r) => !r.how); // shown in My threads, not notified
  }
  const threads = [];
  for (const t of pr.reviewThreads.nodes) {
    const seen = new Map();
    for (const c of [...t.head.nodes, ...t.tail.nodes]) seen.set(c.url, c);
    const mine = afterMine([...seen.values()], me);
    if (!mine) continue;
    const first = t.head.nodes[0];
    threads.push({
      path: t.path,
      resolved: t.isResolved,
      outdated: t.isOutdated,
      snippet: (first?.bodyText || "").replace(/\s+/g, " ").slice(0, 140),
      startedBy: first?.author?.login || null,
      url: first?.url || pr.url,
      ...mine,
    });
  }
  if (!convo && !threads.length) return null;
  const repo = pr.repository.nameWithOwner;
  return {
    key: `${repo}#${pr.number}`,
    repo,
    number: pr.number,
    title: pr.title,
    url: pr.url,
    state: pr.state, // OPEN | MERGED | CLOSED
    isDraft: pr.isDraft,
    author: pr.author?.login || "ghost",
    updatedAt: pr.updatedAt,
    convo,
    threads,
  };
}

async function refreshDashboard(settings) {
  try {
    const me = await getMe(settings);
    const since = new Date(Date.now() - 21 * 864e5).toISOString().slice(0, 10);
    const data = await graphql(
      DASHBOARD_QUERY,
      {
        c: `is:pr archived:false commenter:${me} updated:>=${since} sort:updated-desc`,
        r: `is:pr archived:false reviewed-by:${me} updated:>=${since} sort:updated-desc`,
      },
      settings
    );
    const byKey = new Map();
    for (const pr of [...(data.c?.nodes || []), ...(data.r?.nodes || [])]) {
      if (!pr?.repository) continue;
      const s = summarizePr(pr, me);
      if (s) byKey.set(s.key, s);
    }
    const items = [...byKey.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    await settings.store.set({
      myThreads: { me, items, at: Date.now() },
    });
  } catch (e) {
    console.warn("[companion] dashboard refresh failed", e);
    const prev = (await settings.store.get("myThreads")).myThreads;
    await settings.store.set({ myThreads: { ...(prev || { items: [] }), ...apiFailure(e), at: Date.now() } });
  }
}

// ---- "Re-review" tab: open PRs whose approval from me was dismissed (usually by a new push) ----

const DISMISSED_QUERY = `
query($q: String!, $me: String!) {
  search(type: ISSUE, query: $q, first: 50) {
    nodes {
      ... on PullRequest {
        id number title url isDraft updatedAt headRefOid
        author { login }
        repository { nameWithOwner }
        reviews(author: $me, states: [APPROVED, CHANGES_REQUESTED, DISMISSED], last: 1) {
          nodes { id state submittedAt commit { oid } }
        }
        timelineItems(itemTypes: [REVIEW_DISMISSED_EVENT], last: 20) {
          nodes { ... on ReviewDismissedEvent { createdAt previousReviewState actor { login } review { id } } }
        }
      }
    }
  }
}`;

// Files that differ between the commit I approved and the PR's head. Cached per commit pair: it can't change.
// After a rebase / merge of the base branch the compare also holds the base's changes, so then we only count
// files that are part of the PR (and flag the number as approximate).
async function filesSinceApproval(item, settings, cache) {
  if (!item.approvedSha || !item.headSha) return null;
  const id = `${item.repo}@${item.approvedSha}..${item.headSha}`;
  if (cache[id]) return cache[id].v;
  try {
    const cmp = await api(`/repos/${item.repo}/compare/${item.approvedSha}...${item.headSha}`, settings);
    let paths = (cmp.files || []).map((f) => f.filename);
    const clean = cmp.status === "ahead" || cmp.status === "identical";
    if (!clean) {
      const inPr = new Set((await apiAll(`/repos/${item.repo}/pulls/${item.number}/files`, settings)).map((f) => f.filename));
      paths = paths.filter((p) => inPr.has(p));
    }
    const v = { files: paths.length, paths: paths.slice(0, 30), commits: cmp.ahead_by, approx: !clean };
    cache[id] = { v, at: Date.now() };
    return v;
  } catch (e) {
    console.warn("[companion] compare failed", id, e); // e.g. the approved commit is gone after a force-push
    return null;
  }
}

// The PRs whose approval from me was dismissed, as the API knows them: which commit I approved, and so which files
// changed since.
async function dismissedApprovals(settings) {
  const me = await getMe(settings);
  const data = await graphql(
    DISMISSED_QUERY,
    { q: `is:pr is:open reviewed-by:${me} -author:${me} archived:false sort:updated-desc`, me },
    settings
  );
  const items = [];
  for (const pr of data.search?.nodes || []) {
    if (!pr?.repository) continue;
    // My latest verdict (comments don't count). Re-approving or requesting changes takes the PR off the list.
    const last = pr.reviews.nodes[0];
    if (last?.state !== "DISMISSED") continue;
    const ev = pr.timelineItems.nodes.filter((e) => e?.review?.id === last.id).pop();
    if (ev && ev.previousReviewState !== "APPROVED") continue; // a dismissed "changes requested" isn't a lost approval
    const repo = pr.repository.nameWithOwner;
    items.push({
      key: `${repo}#${pr.number}`,
      repo,
      number: pr.number,
      title: pr.title,
      url: pr.url,
      isDraft: pr.isDraft,
      author: pr.author?.login || "ghost",
      updatedAt: pr.updatedAt,
      approvedAt: last.submittedAt,
      approvedSha: last.commit?.oid || null,
      headSha: pr.headRefOid,
      reviewId: last.id,
      dismissedAt: ev?.createdAt || null,
      dismissedBy: ev?.actor?.login || null,
    });
  }
  items.sort((a, b) => (b.dismissedAt || b.updatedAt).localeCompare(a.dismissedAt || a.updatedAt));
  const { compareCache = {} } = await settings.store.get("compareCache");
  for (const k of Object.keys(compareCache)) if (compareCache[k].at < Date.now() - 30 * 864e5) delete compareCache[k];
  await Promise.all(items.map((i) => filesSinceApproval(i, settings, compareCache).then((f) => (i.since = f))));
  await settings.store.set({ compareCache });
  return { me, items };
}

async function refreshReApprove(settings) {
  try {
    const { me, items } = await dismissedApprovals(settings);
    await settings.store.set({ reApprove: { me, items, at: Date.now() } });
  } catch (e) {
    console.warn("[companion] re-approve refresh failed", e);
    const prev = (await settings.store.get("reApprove")).reApprove;
    await settings.store.set({ reApprove: { ...(prev || { items: [] }), ...apiFailure(e), at: Date.now() } });
  }
}

// GitHub's pages don't say which files changed since my approval. With a token the API does: added to what they gave.
// Where the token is why they are missing, the item says so (tokenProblem), and the panel asks to check the token.
async function addFilesChanged(settings, items) {
  if (!settings.token || !items.length) return;
  let known = new Map();
  try {
    known = new Map((await dismissedApprovals(settings)).items.map((i) => [i.key.toLowerCase(), i]));
  } catch (e) {
    console.warn("[companion] files changed since approval: the API didn't say", settings.host, e);
    if (tokenProblem(e) === "refused") return void items.forEach((item) => (item.tokenProblem = "refused"));
  }
  await Promise.all(
    items.map(async (item) => {
      const found = known.get(item.key.toLowerCase());
      if (found) return Object.assign(item, { approvedSha: found.approvedSha, since: found.since });
      // The search leaves out what the token may not see, without saying so: ask for the PR itself. Only a refusal
      // counts: a PR the search merely hasn't caught up on is read fine.
      try {
        await api(`/repos/${item.repo}/pulls/${item.number}`, settings);
      } catch (e) {
        const problem = e.status === 404 ? "blocked" : tokenProblem(e); // a private repo it can't see is a 404
        if (problem) item.tokenProblem = problem;
      }
    })
  );
}

// Counts for tab badges: the content script hands us the exact search query behind the tab
// (e.g. "is:pr is:open review-requested:@me repo:o/r"), we keep it fresh while it's being looked at.
const WATCH_TTL = 24 * 60 * 60 * 1000;
let countsChain = Promise.resolve();
// With a host and a query: that GitHub's count for it, now. Without: every watched query on every GitHub.
function refreshCounts(host, onlyQ) {
  countsChain = countsChain.then(async () => {
    for (const settings of await getSources()) {
      if (!settings.token || (host && settings.host !== host)) continue;
      await countFor(settings, onlyQ).catch((e) => console.warn("[companion] counts failed", settings.host, e));
    }
  }).catch((e) => console.warn("[companion] counts failed", e));
  return countsChain;
}

async function countFor(settings, onlyQ) {
  const me = await getMe(settings);
  const { watchedQueries = {}, tabCounts = {} } = await settings.store.get(["watchedQueries", "tabCounts"]);
  if (onlyQ) watchedQueries[onlyQ] = Date.now();
  for (const q of Object.keys(watchedQueries)) {
    if (Date.now() - watchedQueries[q] > WATCH_TTL) {
      delete watchedQueries[q];
      delete tabCounts[q];
    }
  }
  for (const q of onlyQ ? [onlyQ] : Object.keys(watchedQueries)) {
    const query = q.replace(/@me\b/g, me);
    try {
      const r = await api(`/search/issues?q=${encodeURIComponent(query)}&per_page=1`, settings);
      tabCounts[q] = { count: r.total_count, at: Date.now() };
      console.log("[companion] count", JSON.stringify(query), "=", r.total_count);
    } catch (e) {
      console.warn("[companion] count failed", query, e);
      let error = String(e.message || e);
      if (error.startsWith("422")) error += " (GitHub refuses a search when the token can't see a repo or user in it: check the token has access to this repo and is SSO-authorized for the org)";
      tabCounts[q] = { count: undefined, error, at: Date.now() };
    }
  }
  await settings.store.set({ watchedQueries, tabCounts });
}

// ---- "Authored by me": my open PRs with a state each, plus PRs where my review was re-requested ----

const AUTHORED_QUERY = `
query($a: String!, $rr: String!) {
  a: search(type: ISSUE, query: $a, first: 50) {
    issueCount
    nodes {
      ... on PullRequest {
        number title url state isDraft updatedAt headRefOid mergeable mergeStateStatus reviewDecision
        repository { nameWithOwner }
        commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
        reviewRequests(first: 1) { totalCount }
        latestOpinionatedReviews(first: 20) { nodes { state author { login } } }
        reviews(last: 40) { nodes { id state submittedAt bodyText url author { login __typename } } }
        comments(last: 30) { nodes { createdAt url author { login __typename } } }
        reviewThreads(first: 80) {
          nodes { isResolved comments(last: 20) { nodes { createdAt url author { login __typename } } } }
        }
      }
    }
  }
  rr: search(type: ISSUE, query: $rr, first: 30) {
    nodes {
      ... on PullRequest {
        number title url
        author { login }
        repository { nameWithOwner }
        timelineItems(itemTypes: [REVIEW_REQUESTED_EVENT], last: 10) {
          nodes { ... on ReviewRequestedEvent { createdAt actor { login } requestedReviewer { ... on User { login } } } }
        }
      }
    }
  }
}`;

// Everything the state needs, flattened. "activity" = comments and reviews by others; "answered" when I wrote
// after it in the same place (same thread / the conversation), or the thread was resolved.
function summarizeAuthored(pr, me) {
  const repo = pr.repository.nameWithOwner;
  const mine = (c) => c.author?.login === me;
  const activity = [];

  // Conversation tab: bots (CI, coverage, Sonar…) post there on every push, so only people count.
  const convo = pr.comments.nodes.filter((c) => c?.author);
  const myLastConvo = convo.filter(mine).reduce((m, c) => (c.createdAt > m ? c.createdAt : m), "");
  for (const c of convo) {
    if (mine(c) || !isHuman(c)) continue;
    activity.push({ kind: "comment", at: c.createdAt, url: c.url, author: c.author.login, answered: myLastConvo > c.createdAt });
  }

  // Review threads: bots count here (e.g. Copilot code review), they're real review comments.
  let unanswered = 0;
  let openThreads = 0;
  let myLastAny = myLastConvo;
  for (const t of pr.reviewThreads.nodes) {
    const cs = t.comments.nodes.filter((c) => c?.author);
    const myLast = cs.filter(mine).reduce((m, c) => (c.createdAt > m ? c.createdAt : m), "");
    if (myLast > myLastAny) myLastAny = myLast;
    for (const c of cs) {
      if (mine(c)) continue;
      activity.push({ kind: "thread", at: c.createdAt, url: c.url, author: c.author.login, answered: t.isResolved || myLast > c.createdAt });
    }
    if (!t.isResolved) {
      openThreads++;
      const last = cs[cs.length - 1];
      if (last && !mine(last)) unanswered++;
    }
  }

  // Review submissions by others. A review with a body is a comment; a bare approval isn't "new comments",
  // but it is still reported for notifications ("someone reviewed it").
  const reviews = [];
  for (const r of pr.reviews.nodes) {
    if (!r?.author || mine(r) || r.state === "PENDING" || !r.submittedAt) continue;
    reviews.push({ id: r.id, state: r.state, at: r.submittedAt, url: r.url, author: r.author.login });
    if (r.bodyText?.trim() || r.state === "CHANGES_REQUESTED") {
      activity.push({ kind: "review", state: r.state, at: r.submittedAt, url: r.url, author: r.author.login, answered: myLastAny > r.submittedAt });
    }
  }

  const verdicts = pr.latestOpinionatedReviews?.nodes || [];
  const changesRequested = pr.reviewDecision === "CHANGES_REQUESTED" || verdicts.some((v) => v.state === "CHANGES_REQUESTED");
  const approved =
    pr.reviewDecision === "APPROVED" || (pr.reviewDecision == null && verdicts.some((v) => v.state === "APPROVED") && !changesRequested);
  activity.sort((a, b) => a.at.localeCompare(b.at));

  return {
    key: `${repo}#${pr.number}`,
    repo,
    number: pr.number,
    title: pr.title,
    url: pr.url,
    isDraft: pr.isDraft,
    updatedAt: pr.updatedAt,
    headSha: pr.headRefOid,
    mergeable: pr.mergeable, // MERGEABLE | CONFLICTING | UNKNOWN
    // GitHub's own merge box verdict: CLEAN = "Ready to merge, all requirements are met".
    mergeState: pr.mergeStateStatus, // CLEAN | HAS_HOOKS | BLOCKED | BEHIND | DIRTY | UNSTABLE | DRAFT | UNKNOWN
    checks: pr.commits.nodes[0]?.commit?.statusCheckRollup?.state || null, // SUCCESS | FAILURE | ERROR | PENDING | EXPECTED | null
    reviewDecision: pr.reviewDecision,
    approved,
    changesRequested,
    pendingReviewers: pr.reviewRequests.totalCount,
    reviewCount: reviews.length,
    openThreads,
    unanswered,
    activity,
    reviews,
  };
}

async function refreshAuthored(settings) {
  try {
    const me = await getMe(settings);
    const { data, errors } = await graphqlFull(
      AUTHORED_QUERY,
      {
        a: `is:pr is:open author:${me} archived:false sort:updated-desc`,
        // I reviewed it before and I'm a requested reviewer (again): a re-review request.
        rr: `is:pr is:open user-review-requested:${me} reviewed-by:${me} archived:false sort:updated-desc`,
      },
      settings
    );
    // The search lags behind a merge by minutes: a PR it still lists as open can be merged or closed already.
    const nodes = (data.a?.nodes || []).filter((pr) => pr?.repository);
    const isClosed = (pr) => pr.state && pr.state !== "OPEN";
    const closed = nodes.filter(isClosed).map((pr) => `${pr.repository.nameWithOwner}#${pr.number}`);
    const items = nodes.filter((pr) => !isClosed(pr)).map((pr) => summarizeAuthored(pr, me));
    // A field the token can't read makes GitHub null the whole PR: say so instead of quietly showing fewer PRs.
    const hidden = (data.a?.issueCount ?? nodes.length) - nodes.length;
    const error =
      !data.a || hidden > 0
        ? `GitHub returned ${data.a ? `${hidden} of your open PRs` : "no PRs"} without data` +
          (errors.length ? `: ${[...new Set(errors.map((e) => e.message))].join("; ")}` : "") +
          " (check the token's permissions in the extension options)"
        : undefined;
    const tokenAction = error ? "check" : undefined;
    const reRequested = [];
    for (const pr of data.rr?.nodes || []) {
      if (!pr?.repository) continue;
      const ev = pr.timelineItems.nodes.filter((e) => e?.requestedReviewer?.login === me).pop();
      const repo = pr.repository.nameWithOwner;
      reRequested.push({
        key: `${repo}#${pr.number}`,
        repo,
        number: pr.number,
        title: pr.title,
        url: pr.url,
        author: pr.author?.login || "ghost",
        requestedAt: ev?.createdAt || null,
        requestedBy: ev?.actor?.login || null,
      });
    }
    await settings.store.set({
      authored: { me, items, total: (data.a?.issueCount ?? nodes.length) - closed.length, closed, error, tokenAction, at: Date.now() },
      reRequested: { me, items: reRequested, at: Date.now() },
      everWorked: true,
    });
  } catch (e) {
    console.warn("[companion] authored refresh failed", e);
    const prev = (await settings.store.get("authored")).authored;
    await settings.store.set({ authored: { ...(prev || { items: [] }), ...apiFailure(e), at: Date.now() } });
  }
}

// ---- Desktop notifications ----
// Works off the data the refreshes above store. Every event has a key; a key notifies once. The first run, and any
// type that is switched off, only records keys, so turning a type on (or installing) doesn't replay old events.

const NOTIFY_KEEP_MS = 45 * 864e5;
const NOTIFY_MAX = 5; // per poll; more than that becomes one summary
// Every kind of event (key prefix). A kind this install hasn't polled for before (new in an update) is recorded
// silently on its first poll, like a first run, so updating doesn't replay what was already true.
const NOTIFY_KINDS = ["rr", "dis", "rev", "c", "ci", "ready"];
// …except what happened in the last minutes: that is new to the user, not history (e.g. a comment that arrived just
// before the extension was installed or updated).
const FIRST_RUN_GRACE_MS = 15 * 60_000;
let notifyChain = Promise.resolve();

function collectEvents(s, seenOf) {
  const out = []; // { type, key, title, message, context, url }
  const ctx = (i) => `${i.repo}#${i.number}`;
  // macOS shows the browser's attribution (the extension's name), the title and the body, but not the context line:
  // short titles that fit on one line, and the PR's repo and number in the body.
  const body = (i, extra = "") => `${i.title}${extra}\n${i.repo.split("/")[1]}#${i.number}`;

  // 1. Re-review requested.
  for (const i of s.reRequested?.items || []) {
    out.push({
      type: "reReview",
      at: i.requestedAt,
      key: `rr:${i.key}@${i.requestedAt || "?"}`,
      title: `${i.requestedBy || i.author} asks for your re-review`,
      message: body(i),
      context: ctx(i),
      url: `${i.url}/files`,
    });
  }

  // 2. My PRs: someone reviewed / commented, or the checks on the current head passed.
  for (const i of s.authored?.items || []) {
    const seenAt = seenOf(i.key);
    const verb = { APPROVED: "approved", CHANGES_REQUESTED: "requested changes on", COMMENTED: "reviewed", DISMISSED: "reviewed" };
    for (const r of i.reviews || []) {
      if (Date.parse(r.at) <= seenAt) continue;
      out.push({ type: "attention", at: r.at, key: `rev:${r.id}`, title: `${r.author} ${verb[r.state] || "reviewed"} your PR`, message: body(i), context: ctx(i), url: r.url || i.url });
    }
    for (const a of GHCState.freshActivity(i, seenAt)) {
      if (a.kind === "review") continue; // covered by the review itself
      out.push({ type: "attention", at: a.at, key: `c:${a.url}`, title: `${a.author} commented on your PR`, message: body(i), context: ctx(i), url: a.url });
    }
    if (i.checks === "SUCCESS" && i.headSha) {
      out.push({ type: "attention", key: `ci:${i.key}@${i.headSha}`, title: "Checks passed on your PR", message: body(i), context: ctx(i), url: i.url });
    }
    // GitHub (or, without its merge verdict, "approved + checks passed") says it can be merged. Once per head commit.
    if (GHCState.isReady(i)) {
      out.push({ type: "ready", key: `ready:${i.key}@${i.headSha || i.checksText || "?"}`, title: "Your PR is ready to merge", message: body(i), context: ctx(i), url: i.url, rank: 0 });
    }
  }

  // 1b. My approval was dismissed (usually by a new push): look again.
  for (const i of s.reApprove?.items || []) {
    out.push({
      type: "reReview",
      key: `dis:${i.key}@${i.reviewId || i.dismissedAt || i.headSha || "?"}`,
      title: "Your approval was dismissed",
      message: body(i, i.since ? ` (${i.since.approx ? "~" : ""}${i.since.files} file${i.since.files === 1 ? "" : "s"} changed since)` : ""),
      context: ctx(i),
      url: i.approvedSha && i.headSha ? `${i.url}/files/${i.approvedSha}..${i.headSha}` : `${i.url}/files`,
    });
  }

  // 3. New replies to me, on PRs I commented on or reviewed: in a review thread I'm part of, or in the conversation
  // when it mentions or quotes me. Other comments there (convo.others) aren't for me.
  for (const i of s.myThreads?.items || []) {
    const seenAt = seenOf(i.key);
    const replies = [...(i.convo?.replies || []), ...i.threads.flatMap((t) => t.replies)];
    for (const r of replies) {
      if (Date.parse(r.at) <= seenAt) continue;
      out.push({ type: "threads", at: r.at, key: `c:${r.url}`, title: `${r.author} ${r.how === "mention" ? "mentioned" : "replied to"} you`, message: body(i), context: ctx(i), url: r.url });
    }
  }
  return out;
}

async function showNotification(n) {
  const id = `ghc|${Date.now()}|${Math.random().toString(36).slice(2, 8)}`;
  // What was sent, for the options page ("did it try?" when nothing showed up on screen).
  const { notifyLog = [] } = await chrome.storage.local.get("notifyLog");
  await chrome.storage.local.set({ notifyLog: [{ at: Date.now(), title: n.title, context: n.context || "" }, ...notifyLog].slice(0, 10) });
  const { notifUrls = {} } = await chrome.storage.session.get("notifUrls");
  notifUrls[id] = n.url;
  await chrome.storage.session.set({ notifUrls });
  await chrome.notifications.create(id, {
    type: "basic",
    iconUrl: "icons/icon128.png",
    title: n.title,
    message: n.message || "",
    // Firefox has neither (the body already ends with the PR's repo#number).
    ...(IS_FIREFOX ? {} : { contextMessage: n.context || "", priority: 1 }),
  });
}

// One GitHub's news. Each has its own record of what was notified, so a newly added one starts quietly.
function notifyChanges(source) {
  notifyChain = notifyChain.then(async () => {
    const { notify } = await getSettings();
    const s = await source.store.get(["authored", "reRequested", "reApprove", "myThreads", "threadSeen", "notifyState"]);
    if (!s.authored?.me && !s.myThreads?.me) return; // nothing fetched yet (a failed refresh stores no "me")
    const seen = s.threadSeen || {};
    const state = s.notifyState || { init: false, sent: {} };
    const first = !state.init;
    const kinds = new Set(state.kinds || ["rr", "rev", "c", "ci"]); // what versions before 0.4 polled for
    const now = Date.now();
    const toShow = [];
    const recent = (e) => !!e.at && now - Date.parse(e.at) < FIRST_RUN_GRACE_MS;
    for (const e of collectEvents(s, (k) => seen[k] || 0)) {
      if (state.sent[e.key]) continue;
      state.sent[e.key] = now; // one key, one notification, whichever type gets it first
      const known = !first && kinds.has(e.key.split(":")[0]);
      if ((known || recent(e)) && notify[e.type]) toShow.push(e);
    }
    for (const k of Object.keys(state.sent)) if (now - state.sent[k] > NOTIFY_KEEP_MS) delete state.sent[k];
    state.init = true;
    state.kinds = NOTIFY_KINDS;
    await source.store.set({ notifyState: state });

    // One notification per PR: a review with three inline comments is one event for the user.
    const byPr = new Map();
    for (const e of toShow) byPr.set(e.context, [...(byPr.get(e.context) || []), e]);
    // The most important event of a PR is its headline ("ready to merge" beats "checks passed").
    const groups = [...byPr.values()].map((es) => es.sort((a, b) => (a.rank ?? 1) - (b.rank ?? 1))).map((es) =>
      es.length === 1 ? es[0] : { ...es[0], message: `${es[0].message}\n+${es.length - 1} more update${es.length === 2 ? "" : "s"}` }
    );
    if (groups.length > NOTIFY_MAX) {
      await showNotification({
        title: `${groups.length} PRs with updates`, // the browser already shows the extension's name
        message: [...new Set(groups.map((e) => e.title))].slice(0, 4).join("\n"),
        context: source.multi ? source.host : "",
        url: `${source.web}/pulls`,
      });
    } else {
      for (const e of groups) await showNotification(e);
    }
    if (toShow.length) console.log("[companion] notified", toShow.map((e) => e.key));
  }).catch((e) => console.warn("[companion] notify failed", e));
  return notifyChain;
}

chrome.notifications.onClicked.addListener(async (id) => {
  const { notifUrls = {} } = await chrome.storage.session.get("notifUrls");
  const url = notifUrls[id];
  chrome.notifications.clear(id);
  // Only ever open a page on one of the GitHubs (the URL comes from stored data).
  try {
    if (url && (await getSources()).some((s) => new URL(url).origin === s.web)) chrome.tabs.create({ url });
  } catch {}
  delete notifUrls[id];
  await chrome.storage.session.set({ notifUrls });
});

// When I open a PR, its replies count as read.
async function markSeen(host, key) {
  const store = GHHost.store(host);
  const { threadSeen = {} } = await store.get("threadSeen");
  const cutoff = Date.now() - 60 * 864e5;
  for (const k of Object.keys(threadSeen)) if (threadSeen[k] < cutoff) delete threadSeen[k];
  threadSeen[key] = Date.now();
  await store.set({ threadSeen });
}

// Where the data comes from: GitHub's own page data with the browser's sign-in (sees everything the browser sees),
// else the API with the token. Every GitHub on its own, so one that is slow or signed out doesn't hold up the others.
// Page loads ask for a refresh too: at most one every 30 s unless forced.
let lastRefresh = 0;
async function refresh(force) {
  if (!force && Date.now() - lastRefresh < 30_000) return;
  lastRefresh = Date.now();
  if (force) refreshCounts();
  const sources = await getSources();
  const done = await Promise.allSettled(sources.map(refreshSource));
  done.forEach((r, k) => r.status === "rejected" && console.warn("[companion] refresh failed", sources[k].host, r.reason));
}

async function refreshSource(settings) {
  const { store } = settings;
  try {
    await refreshFromSession(settings);
    await store.set({ everWorked: true });
    return notifyChanges(settings);
  } catch (e) {
    console.warn("[companion] session data failed", settings.host, e);
    if (!settings.token) return storeFailure(settings, e);
  }
  // The data notifications read: wait for it, then compare with what was already notified.
  const feeds = Promise.allSettled([refreshDashboard(settings), refreshAuthored(settings), refreshReApprove(settings)]).then(() => notifyChanges(settings));
  try {
    const result = await computeReReview(settings);
    console.log("[companion] re-review result", settings.host, result);
    await store.set({ reReview: { ...result, at: Date.now() } });
  } catch (e) {
    console.warn("[companion] refresh failed", settings.host, e);
    await store.set({ reReview: { items: [], ...apiFailure(e), at: Date.now() } });
  }
  await feeds;
}

// Nothing else to fall back on: say why on every surface (the bar, the tabs) instead of showing nothing.
async function storeFailure(settings, e) {
  const signedOut = e instanceof SignedOut;
  // Without the search query in a failed path: it fills the bar and says nothing (the console has all of it).
  const error = signedOut ? `${e.message} (or add a token in the options)` : `couldn't read GitHub's page data (${e.message.replace(/\?\S*/, "")}). A token works as a backup`;
  const prev = await settings.store.get(["authored", "myThreads", "reApprove", "reReview", "everWorked"]);
  // github.com is always in the list. Someone who works on another GitHub only isn't signed in there, and that is
  // no problem to report: no red bar on github.com. (An expired single sign-on is one.)
  const unused = signedOut && settings.multi && settings.host === GHHost.DEFAULT && !prev.everWorked && !/single sign-on/.test(e.message);
  const failed = {};
  for (const k of ["authored", "myThreads", "reApprove", "reReview"]) failed[k] = { items: [], ...prev[k], me: undefined, error, tokenAction: "add", unused, at: Date.now() };
  await settings.store.set(failed);
}

// A GitHub you are signed in to joins the list the first time you visit it (content/common.js says so), so nobody has to
// type its address. One already listed is left as it is, switched off included.
let visitedChain = Promise.resolve(); // two tabs at once must not overwrite each other's addition
function addVisited(host) {
  visitedChain = visitedChain.then(async () => {
    await migrated;
    const list = GHHost.sources((await chrome.storage.local.get("sources")).sources);
    if (list.some((s) => s.host === host)) return;
    await chrome.storage.local.set({ sources: [...list, { host, token: "", enabled: true }] });
    refresh(true);
  }).catch((e) => console.warn("[companion] adding the GitHub failed", host, e));
  return visitedChain;
}

// The scripts for GitHub's pages run on github.com and every *.ghe.com except those switched off, so they're registered
// here rather than in the manifest, and again whenever that changes. `again`: also when it's the same (the scripts may
// not be).
const PAGE_SCRIPTS = {
  id: "pages",
  js: ["host.js", "content/common.js", "content/brand.js", "content/assignee.js", "content/reviewers.js", "content/autoviewed.js", "content/statusbar.js", "content/prstate.js", "content/rate.js", "content/merge.js", "content/pulls.js"],
  css: ["content/statusbar.css", "content/autoviewed.css", "content/pulls.css", "content/reviewers.css", "content/brand.css", "content/rate.css"],
  runAt: "document_idle",
};
let pageScriptsChain = Promise.resolve();
function syncPageScripts(again) {
  pageScriptsChain = pageScriptsChain.then(async () => {
    const off = GHHost.sources((await getSettings()).sources).filter((s) => !s.enabled).map((s) => `https://${s.host}/*`);
    const wanted = { matches: ["https://github.com/*", "https://*.ghe.com/*"], excludeMatches: off };
    const list = (s) => JSON.stringify([s.matches, s.excludeMatches || []].map((m) => [...m].sort()));
    const [current] = await chrome.scripting.getRegisteredContentScripts({ ids: [PAGE_SCRIPTS.id] });
    if (current && !again && list(current) === list(wanted)) return;
    if (current) await chrome.scripting.unregisterContentScripts({ ids: [PAGE_SCRIPTS.id] });
    await chrome.scripting.registerContentScripts([{ ...PAGE_SCRIPTS, ...wanted }]);
  }).catch((e) => console.warn("[companion] registering the page scripts failed", e));
  return pageScriptsChain;
}

// A GitHub taken off the list: forget what was read from it.
async function forgetRemoved(before, after) {
  const kept = new Set(GHHost.sources(after).map((s) => s.host));
  const gone = GHHost.sources(before).filter((s) => !kept.has(s.host)).map((s) => `@${s.host}`);
  if (!gone.length) return;
  const all = await chrome.storage.local.get(null);
  await chrome.storage.local.remove(Object.keys(all).filter((k) => gone.some((suffix) => k.endsWith(suffix))));
}
// Switched off: keep its data, but forget what was notified, so that switching it on again is like a first run (what
// happened meanwhile is recorded quietly, not replayed).
async function restartNotifications(before, after) {
  const was = new Set(GHHost.sources(before).filter((s) => s.enabled).map((s) => s.host));
  const off = GHHost.sources(after).filter((s) => !s.enabled && was.has(s.host));
  if (off.length) notifyChain = notifyChain.then(() => chrome.storage.local.remove(off.map((s) => GHHost.store(s.host).key("notifyState")))).catch(() => {});
}
chrome.storage.onChanged.addListener((c, area) => {
  if (area !== "local" || !c.sources) return;
  syncPageScripts();
  forgetRemoved(c.sources.oldValue, c.sources.newValue);
  restartNotifications(c.sources.oldValue, c.sources.newValue);
});

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  chrome.alarms.create("poll", { periodInMinutes: 1 });
  // When the week before asking for a rating starts (content/rate.js). Updated from before 0.9.12: now.
  const { usedSince } = await chrome.storage.local.get("usedSince");
  if (!usedSince) await chrome.storage.local.set({ usedSince: Date.now() });
  await syncPageScripts(true);
  refresh(true);
  // github.com works straight away. Only when the browser doesn't let it read one of the GitHubs (Firefox can ask
  // first) does the options page open, so one click on Save grants it.
  const origins = (await getSources()).flatMap((s) => GHHost.parse(s.host).origins);
  if (!(await chrome.permissions.contains({ origins }).catch(() => false))) chrome.runtime.openOptionsPage();
});
chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create("poll", { periodInMinutes: 1 });
  syncPageScripts(); // Firefox may not keep registered scripts across restarts
});
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name !== "poll") return;
  refresh(true);
  reloadIfNewOnDisk();
});

// Loaded unpacked from a folder (development): when the folder holds a new version (every change bumps it), reload,
// so the browser runs the code on disk without a click on the extensions page (npm run deploy:local).
async function reloadIfNewOnDisk() {
  try {
    if ((await chrome.management?.getSelf?.())?.installType !== "development") return;
    const disk = await (await fetch(chrome.runtime.getURL("manifest.json"), { cache: "no-store" })).json();
    if (disk.version && disk.version !== chrome.runtime.getManifest().version) chrome.runtime.reload();
  } catch {}
}

chrome.runtime.onMessage.addListener((msg, sender, send) => {
  if (sender.id !== chrome.runtime.id) return; // only this extension's own pages and content scripts
  if (msg.type === "refresh") {
    refresh(msg.force).then(() => send(true));
    return true;
  }
  // From a page script: about the GitHub that page is on.
  const host = GHHost.parse(sender.url)?.host;
  if (msg.type === "visited" && host && new URL(sender.url).origin === GHHost.parse(host).web) {
    addVisited(host).then(() => send(true));
    return true;
  }
  // "Add a token" or "Check token" on a GitHub page: the options, at that GitHub's token box.
  if (msg.type === "openOptions" && host) {
    chrome.tabs.create({ url: `${chrome.runtime.getURL("options.html")}#token=${host}` }).then(() => send(true));
    return true;
  }
  // The gear in the header's name pill: the options page. runtime.openOptionsPage opens it in a tab, or brings back
  // the one already open, in Chrome, Edge and Firefox (options_ui.open_in_tab); a browser that refuses it
  // (some Chromium forks) gets a new tab instead.
  if (msg.type === "openSettings") {
    Promise.resolve()
      .then(() => chrome.runtime.openOptionsPage())
      .catch(() => chrome.tabs.create({ url: chrome.runtime.getURL("options.html") }))
      .then(() => send(true), () => send(false));
    return true;
  }
  // The count through the API, for when a page can't count it itself. Only possible with a token: say so if not.
  if (msg.type === "watchCount" && host) {
    getSources().then(async (sources) => {
      const noToken = !sources.find((s) => s.host === host)?.token;
      if (!noToken) await refreshCounts(host, msg.q);
      send({ noToken });
    });
    return true;
  }
  if (msg.type === "prSeen" && host) {
    markSeen(host, msg.key).then(() => send(true));
    return true;
  }
  if (msg.type === "testNotification") {
    showNotification({ title: "Git Your PRs Together", message: "Notifications work.", context: "Test", url: msg.url || "" })
      .then(() => send(true))
      .catch((e) => send(String(e)));
    return true;
  }
});
