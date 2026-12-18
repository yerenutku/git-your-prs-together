const $ = (id) => document.getElementById(id);

function parseRepos(text) {
  const out = {};
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*([^:\s]+\/[^:\s]+)\s*:\s*(.+)$/);
    if (m) out[m[1]] = m[2].split(/[,\s]+/).filter(Boolean);
  }
  return out;
}

// The access token part of a GitHub's card: a link that creates one, the box, and whether GitHub accepts it.
const hostOf = (card) => GHHost.parse(card.id === "defaultSource" ? GHHost.DEFAULT : card.querySelector(".host").value);
function tokenState(card, text, kind = "") {
  card.checking = (card.checking || 0) + 1; // an older check still under way must not overwrite this
  const state = card.querySelector(".token-state");
  state.textContent = text;
  state.dataset.kind = kind;
}
// The part shows once there is a GitHub to make a token for (an empty company entry stays small).
function showTokenBlock(card) {
  const host = hostOf(card);
  card.querySelector(".token-block").hidden = !host && !card.querySelector(".token").value;
  const a = card.querySelector(".create");
  a.textContent = `Create a token on ${host?.host || "GitHub"} ↗`;
  if (host) a.href = `${host.web}/settings/tokens/new?scopes=repo,read:user&description=${encodeURIComponent("Git Your PRs Together")}`;
  else a.removeAttribute("href"); // the address comes first
}
// Asks that GitHub, and only that one, whose token this is. `unread`: how many PRs the last refresh found the saved
// token can't read (single sign-on, say), which asking who it is doesn't show.
async function checkToken(card, unread = 0) {
  const token = card.querySelector(".token").value.trim();
  const host = hostOf(card);
  if (!token) return tokenState(card, "");
  if (!host) return tokenState(card, "Type the address above first.", "warn");
  tokenState(card, "Checking…");
  const n = card.checking;
  const say = (text, kind) => card.checking === n && tokenState(card, text, kind);
  try {
    const r = await fetch(`${host.api}/user`, { headers: { Authorization: `Bearer ${token}` }, credentials: "omit", cache: "no-store" });
    if (r.status === 401) return say(`✗ ${host.host} doesn't accept this token: mistyped, expired or revoked.`, "bad");
    if (!r.ok) return say(`✗ Couldn't check it: ${host.host} answered ${r.status}.`, "bad");
    const { login } = await r.json();
    // Classic tokens list their scopes; fine-grained ones don't.
    const scopes = r.headers.get("x-oauth-scopes");
    if (scopes != null && !scopes.split(/,\s*/).includes("repo")) return say(`Signed in as ${login}, but the token lacks the repo scope: private repositories stay hidden.`, "warn");
    if (unread) return say(`Signed in as ${login}, but the token can't read ${unread === 1 ? "a PR" : `${unread} PRs`} waiting for your re-review. If the organization uses single sign-on, click Configure SSO next to the token on GitHub.`, "warn");
    say(`✓ Works: signed in as ${login}.`, "ok");
  } catch {
    say(`✗ Couldn't reach ${host.host} to check it.`, "bad");
  }
}
function addTokenBlock(card, token) {
  card.append($("tokenBlock").content.firstElementChild.cloneNode(true));
  const input = card.querySelector(".token");
  const reveal = card.querySelector(".reveal");
  input.value = token || "";
  reveal.onclick = () => {
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    reveal.textContent = show ? "Hide" : "Show";
  };
  input.oninput = () => tokenState(card, "");
  input.onchange = () => checkToken(card);
  input.onpaste = () => setTimeout(() => checkToken(card)); // once the pasted text is in the box
  showTokenBlock(card);
}
addTokenBlock($("defaultSource"));
// A row for a company GitHub: found on a visit, or added by hand. Its address is settled once (row.dataset.host) and
// then fixed, so that a half-edited one can never save as "that GitHub was removed".
function settle(row, host) {
  row.dataset.host = host;
  const input = row.querySelector(".host");
  input.value = host;
  input.readOnly = true;
}
function addRow(source) {
  const row = $("sourceRow").content.firstElementChild.cloneNode(true);
  row.querySelector(".enabled").checked = source?.enabled !== false;
  addTokenBlock(row, source?.token);
  const host = row.querySelector(".host");
  const error = row.querySelector(".error");
  if (source) settle(row, source.host);
  host.oninput = () => {
    error.textContent = "";
    showTokenBlock(row);
    tokenState(row, "");
  };
  // Only once the address is typed to the end: a half-typed one could be another company's.
  host.onchange = () => {
    if (row.dataset.host || !host.value.trim()) return;
    const parsed = GHHost.parse(host.value);
    const listed = [GHHost.DEFAULT, ...[...document.querySelectorAll(".source.extra")].map((r) => r.dataset.host)];
    if (!parsed) error.textContent = "Type an address ending in .ghe.com.";
    else if (listed.includes(parsed.host)) error.textContent = `${parsed.host} is already in the list.`;
    else {
      settle(row, parsed.host);
      showTokenBlock(row);
      checkToken(row);
    }
  };
  row.querySelector(".remove").onclick = () => {
    // A removed token can't be brought back, so that one is asked about.
    const name = row.dataset.host;
    if (name && row.querySelector(".token").value.trim() && !confirm(`Remove ${name}? Its access token is deleted from this browser.`)) return;
    row.remove();
    save();
  };
  $("sources").append(row);
  return row;
}
$("addSource").onclick = () => addRow().querySelector(".host").focus();

// The company GitHubs this page has shown. One found on a visit while the page is open gets its row too, and saving
// never drops one this page hasn't shown.
let shown = new Set();
let loaded = false; // nothing is saved before the stored settings are on screen
chrome.storage.onChanged.addListener((c) => {
  if (c.autoViewed) stored.autoViewed = c.autoViewed.newValue;
  if (!c.sources) return;
  stored.sources = c.sources.newValue;
  const typed = new Set([...document.querySelectorAll(".source.extra .host")].map((i) => GHHost.parse(i.value)?.host));
  for (const source of GHHost.sources(c.sources.newValue).slice(1)) {
    if (!shown.has(source.host) && !typed.has(source.host)) addRow(source);
  }
  shown = new Set(GHHost.sources(c.sources.newValue).map((x) => x.host));
  status();
});

async function load() {
  const s = await chrome.storage.local.get(["sources", "repoContributors", "autoViewed", "notify"]);
  stored = { sources: s.sources, autoViewed: s.autoViewed };
  const av = { enabled: true, ...(s.autoViewed || {}) };
  const n = { reReview: true, attention: true, threads: true, ready: true, ...(s.notify || {}) };
  const [dotcom, ...extra] = GHHost.sources(s.sources);
  $("defaultSource").querySelector(".token").value = dotcom.token;
  $("defaultSource").querySelector(".enabled").checked = dotcom.enabled;
  for (const e of document.querySelectorAll(".source.extra")) e.remove();
  for (const source of extra) addRow(source);
  shown = new Set(extra.map((x) => x.host));
  const found = await chrome.storage.local.get(GHHost.sources(s.sources).map((x) => `reApprove@${x.host}`));
  for (const card of document.querySelectorAll(".source")) {
    showTokenBlock(card);
    const items = found[`reApprove@${hostOf(card)?.host}`]?.items || [];
    checkToken(card, items.filter((i) => i.tokenProblem === "blocked").length);
  }
  $("repos").value = Object.entries(s.repoContributors || {}).map(([r, l]) => `${r}: ${l.join(", ")}`).join("\n");
  $("avEnabled").checked = av.enabled;
  $("nReReview").checked = n.reReview;
  $("nAttention").checked = n.attention;
  $("nThreads").checked = n.threads;
  $("nReady").checked = n.ready;
  onScreen = screenState();
  loaded = true;
  await checkAccess();
}

// The welcome only when the browser doesn't let the extension read the GitHubs that are on.
let wanted = [];
async function checkAccess() {
  const { sources } = await chrome.storage.local.get("sources");
  wanted = GHHost.sources(sources).filter((x) => x.enabled).flatMap((x) => GHHost.parse(x.host).origins);
  $("welcome").hidden = !wanted.length || (await chrome.permissions.contains({ origins: wanted }).catch(() => false));
}
// Asked from the click itself: an await before the request would lose it.
$("allow").onclick = async () => {
  await chrome.permissions.request({ origins: wanted }).catch(() => false);
  await checkAccess();
  chrome.runtime.sendMessage({ type: "refresh", force: true });
};

// The GitHubs on screen, plus any found meanwhile that this page hasn't shown.
function readSources(before) {
  const read = (card, host) => ({ host, token: card.querySelector(".token").value.trim(), enabled: card.querySelector(".enabled").checked });
  const rows = [...document.querySelectorAll(".source.extra")].filter((r) => r.dataset.host).map((r) => read(r, r.dataset.host));
  const unseen = before.filter((x) => x.host !== GHHost.DEFAULT && !shown.has(x.host) && !rows.some((r) => r.host === x.host));
  return GHHost.sources([read($("defaultSource"), GHHost.DEFAULT), ...rows, ...unseen]);
}

// Every change saves itself: ticks and boxes you leave at once, typing after a short pause (and on closing the tab).
// Only what was changed here: an old copy of this page, left alone, must never write over newer settings.
const screenState = () => JSON.stringify([...document.querySelectorAll(".source")].map((c) => [c.dataset.host || "", c.querySelector(".token").value.trim(), c.querySelector(".enabled").checked]).concat([$("repos").value], ["avEnabled", "nReReview", "nAttention", "nThreads", "nReady"].map((id) => $(id).checked)));
let onScreen = "";
let pending = 0;
let saved = 0;
// Nothing is awaited before the write: a closing tab has no second chance. What it needs from storage is kept at hand
// in `stored`.
let stored = {};
function say(text) {
  $("status").textContent = text;
  clearTimeout(saved);
  if (text === "Saved") saved = setTimeout(() => ($("status").textContent = ""), 1500);
}
function save() {
  clearTimeout(pending);
  pending = 0;
  const now = screenState();
  if (!loaded || now === onScreen) return;
  onScreen = now;
  const before = GHHost.sources(stored.sources);
  const sources = readSources(before);
  const changedSources = JSON.stringify(before) !== JSON.stringify(sources);
  stored = { sources, autoViewed: { ...(stored.autoViewed || {}), enabled: $("avEnabled").checked } };
  chrome.storage.local
    .set({
      ...stored,
      repoContributors: parseRepos($("repos").value),
      notify: { reReview: $("nReReview").checked, attention: $("nAttention").checked, threads: $("nThreads").checked, ready: $("nReady").checked },
    })
    .then(
      async () => {
        say("Saved");
        if (!changedSources) return;
        chrome.runtime.sendMessage({ type: "refresh", force: true });
        await checkAccess();
        status();
      },
      (e) => say(`Couldn't save: ${e.message}`)
    );
}
function changed(e) {
  if (!e.target.matches("input, textarea")) return;
  clearTimeout(pending);
  const typing = e.type === "input" && e.target.matches("textarea, input[type=text], input[type=password]");
  if (typing) pending = setTimeout(save, 600);
  else save();
}
document.addEventListener("input", changed);
document.addEventListener("change", changed);
addEventListener("pagehide", () => pending && save());
// Back on this tab: show what is stored now, so an old copy of the page can't save over newer settings.
document.addEventListener("visibilitychange", () => {
  const typingAnAddress = [...document.querySelectorAll(".source.extra")].some((r) => !r.dataset.host && r.querySelector(".host").value);
  if (document.visibilityState === "visible" && !pending && !typingAnAddress) load();
});

$("testNotify").onclick = async () => {
  const r = await chrome.runtime.sendMessage({ type: "testNotification" });
  $("testStatus").textContent = r === true ? "Sent. Nothing showed up? Check that your OS allows notifications from the browser." : `Failed: ${r}`;
};

// Where the data comes from and what was notified: the first thing to look at when something doesn't show up.
const agoText = (ms) => {
  const s = Math.round((Date.now() - ms) / 1000);
  return s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : new Date(ms).toLocaleString();
};
// One line per GitHub: where its data comes from, or what's wrong.
function statusText({ host, token, enabled }, s) {
  if (!enabled) return "Switched off.";
  const a = s[`authored@${host}`];
  const src = a?.source === "session" ? "GitHub's pages, with this browser's sign-in" : "the API, with the token";
  if (!a) return "No data yet.";
  if (a.unused && !token) return "Not signed in in this browser, so nothing is read from it.";
  if (a.error && !a.me) return `Last refresh failed ${agoText(a.at)}: ${a.error}`;
  const threads = s[`myThreads@${host}`]?.items?.length ?? 0;
  return (
    `Signed in as ${a.me}. Data from ${src}, refreshed ${agoText(a.at)}: ${a.items.length} open PR${a.items.length === 1 ? "" : "s"} of yours, ${threads} PRs you take part in.` +
    (a.error ? ` Last error: ${a.error}` : "")
  );
}

async function status() {
  const { sources, notifyLog: log = [] } = await chrome.storage.local.get(["sources", "notifyLog"]);
  const list = GHHost.sources(sources);
  const s = await chrome.storage.local.get(list.flatMap(({ host }) => [`authored@${host}`, `myThreads@${host}`]));
  $("dataStatus").replaceChildren(
    ...list.map((source) => {
      const p = document.createElement("p");
      const small = document.createElement("small");
      const name = document.createElement("strong");
      name.textContent = `${source.host}: `;
      small.append(name, statusText(source, s));
      p.append(small);
      return p;
    })
  );
  $("notifyLog").replaceChildren(
    ...(log.length ? log : [null]).map((n) => {
      const li = document.createElement("li");
      li.textContent = n ? `${new Date(n.at).toLocaleString()}: ${n.title}${n.context ? ` (${n.context})` : ""}` : "none yet";
      return li;
    })
  );
}
chrome.storage.onChanged.addListener((c) => Object.keys(c).some((k) => k === "notifyLog" || k.startsWith("authored@")) && status());

// Opened from an "Add a token" or "Check token" button on a GitHub page (options.html#token=<host>): go to that GitHub's token box.
async function goToToken() {
  const host = GHHost.parse(new URLSearchParams(location.hash.slice(1)).get("token"))?.host;
  const card = host === GHHost.DEFAULT ? $("defaultSource") : [...document.querySelectorAll(".source.extra")].find((r) => r.dataset.host === host);
  if (!host || !card) return;
  card.classList.add("wanted");
  card.querySelector(".token").focus({ preventScroll: true });
  card.scrollIntoView({ block: "center" });
}
load().then(goToToken);
status();

// The listing in the store this copy came from. Who goes there from here isn't asked again after a merge.
const from = GHRate.store();
if (from) {
  const a = $("rate").querySelector("a");
  a.href = from.url;
  a.textContent = `Rate this extension on ${from.name} ↗`;
  a.onclick = () => GHRate.asked();
  $("rate").hidden = false;
}
