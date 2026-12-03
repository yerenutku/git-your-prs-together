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
// Asks that GitHub, and only that one, whose token this is.
async function checkToken(card) {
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
// The Save bar says when there is something to save.
const dirty = () => ($("status").textContent = "Unsaved changes");
for (const type of ["input", "change"]) document.addEventListener(type, dirty);

// A row for a company GitHub: found on a visit, or added by hand.
function addRow(source) {
  const row = $("sourceRow").content.firstElementChild.cloneNode(true);
  row.querySelector(".host").value = source?.host || "";
  row.querySelector(".enabled").checked = source?.enabled !== false;
  addTokenBlock(row, source?.token);
  const host = row.querySelector(".host");
  host.oninput = () => {
    showTokenBlock(row);
    tokenState(row, "");
  };
  // Only once the address is typed to the end: a half-typed one could be another company's.
  host.onchange = () => checkToken(row);
  row.querySelector(".remove").onclick = () => {
    row.remove(); // takes effect on Save, like the rest
    dirty();
  };
  $("sources").append(row);
  return row;
}
$("addSource").onclick = () => addRow().querySelector(".host").focus();

// The company GitHubs this page has shown. One found on a visit while the page is open gets its row too, else Save
// would write the list without it.
let shown = new Set();
chrome.storage.onChanged.addListener((c) => {
  if (!c.sources) return;
  const typed = new Set([...document.querySelectorAll(".source.extra .host")].map((i) => GHHost.parse(i.value)?.host));
  for (const source of GHHost.sources(c.sources.newValue).slice(1)) {
    if (!shown.has(source.host) && !typed.has(source.host)) addRow(source);
  }
  shown = new Set(GHHost.sources(c.sources.newValue).map((x) => x.host));
  status();
});

async function load() {
  const s = await chrome.storage.local.get(["sources", "repoContributors", "autoViewed", "notify"]);
  const av = { enabled: true, ...(s.autoViewed || {}) };
  const n = { reReview: true, attention: true, threads: true, ready: true, ...(s.notify || {}) };
  const [dotcom, ...extra] = GHHost.sources(s.sources);
  // The welcome only when the browser doesn't let the extension read these GitHubs yet (Save asks for it).
  const origins = [dotcom, ...extra].filter((x) => x.enabled).flatMap((x) => GHHost.parse(x.host).origins);
  $("welcome").hidden = await chrome.permissions.contains({ origins }).catch(() => false);
  $("defaultSource").querySelector(".token").value = dotcom.token;
  $("defaultSource").querySelector(".enabled").checked = dotcom.enabled;
  for (const e of document.querySelectorAll(".source.extra")) e.remove();
  for (const source of extra) addRow(source);
  shown = new Set(extra.map((x) => x.host));
  for (const card of document.querySelectorAll(".source")) {
    showTokenBlock(card);
    checkToken(card);
  }
  $("repos").value = Object.entries(s.repoContributors || {}).map(([r, l]) => `${r}: ${l.join(", ")}`).join("\n");
  $("avEnabled").checked = av.enabled;
  $("nReReview").checked = n.reReview;
  $("nAttention").checked = n.attention;
  $("nThreads").checked = n.threads;
  $("nReady").checked = n.ready;
}

// The GitHubs as typed: { sources, origins }, or null when a row needs fixing (its message says what).
function readSources() {
  const on = (row) => row.querySelector(".enabled").checked;
  const dotcom = $("defaultSource");
  const sources = [{ host: GHHost.DEFAULT, token: dotcom.querySelector(".token").value.trim(), enabled: on(dotcom) }];
  const origins = on(dotcom) ? [...GHHost.parse(GHHost.DEFAULT).origins] : [];
  let ok = true;
  for (const row of document.querySelectorAll(".source.extra")) {
    const typed = row.querySelector(".host").value.trim();
    const token = row.querySelector(".token").value.trim();
    const error = row.querySelector(".error");
    error.textContent = "";
    if (!typed && !token) continue; // left empty
    const host = GHHost.parse(typed);
    if (!host) error.textContent = "Type an address ending in .ghe.com.";
    else if (sources.some((s) => s.host === host.host)) error.textContent = `${host.host} is already in the list.`;
    if (error.textContent) {
      ok = false;
      continue;
    }
    row.querySelector(".host").value = host.host;
    sources.push({ host: host.host, token, enabled: on(row) });
    if (on(row)) origins.push(...host.origins);
  }
  return ok ? { sources, origins } : null;
}

$("save").onclick = async () => {
  const typed = readSources();
  $("status").textContent = typed ? "" : "Not saved: check the addresses above.";
  $("hostError").textContent = "";
  if (!typed) return;
  // The browser must let the extension read those GitHubs (in Firefox it can be switched off per site). Asked first:
  // the request needs this click, and an await before it would lose that.
  const allowed = await chrome.permissions.request({ origins: typed.origins }).catch(() => false);
  if (!allowed) $("hostError").textContent = "The browser doesn't let the extension read all of these: allow them in the extension's site access settings.";
  const before = GHHost.sources((await chrome.storage.local.get("sources")).sources);
  await chrome.storage.local.set({
    sources: typed.sources,
    repoContributors: parseRepos($("repos").value),
    autoViewed: { ...((await chrome.storage.local.get("autoViewed")).autoViewed || {}), enabled: $("avEnabled").checked },
    notify: { reReview: $("nReReview").checked, attention: $("nAttention").checked, threads: $("nThreads").checked, ready: $("nReady").checked },
  });
  $("welcome").hidden = true;
  chrome.runtime.sendMessage({ type: "refresh", force: JSON.stringify(before) !== JSON.stringify(typed.sources) });
  status();
  $("status").textContent = "Saved";
  setTimeout(() => $("status").textContent === "Saved" && ($("status").textContent = ""), 1500);
};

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

load();
status();
