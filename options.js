const $ = (id) => document.getElementById(id);

function parseRepos(text) {
  const out = {};
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*([^:\s]+\/[^:\s]+)\s*:\s*(.+)$/);
    if (m) out[m[1]] = m[2].split(/[,\s]+/).filter(Boolean);
  }
  return out;
}

// A row for an added GitHub.
function addRow(source) {
  const row = $("sourceRow").content.firstElementChild.cloneNode(true);
  row.querySelector(".host").value = source?.host || "";
  row.querySelector(".token").value = source?.token || "";
  row.querySelector(".remove").onclick = () => row.remove(); // takes effect on Save, like the rest
  $("sources").append(row);
  return row;
}
$("addSource").onclick = () => addRow().querySelector(".host").focus();

async function load() {
  const s = await chrome.storage.local.get(["sources", "repoContributors", "autoViewed", "notify"]);
  const av = { enabled: true, ...(s.autoViewed || {}) };
  const n = { reReview: true, attention: true, threads: true, ready: true, ...(s.notify || {}) };
  const [dotcom, ...extra] = GHHost.sources(s.sources);
  // The welcome only when the browser doesn't let the extension read these GitHubs yet (Save asks for it).
  const origins = [dotcom, ...extra].flatMap((x) => GHHost.parse(x.host).origins);
  $("welcome").hidden = await chrome.permissions.contains({ origins }).catch(() => false);
  $("defaultSource").querySelector(".token").value = dotcom.token;
  for (const e of document.querySelectorAll(".source.extra")) e.remove();
  for (const source of extra) addRow(source);
  $("repos").value = Object.entries(s.repoContributors || {}).map(([r, l]) => `${r}: ${l.join(", ")}`).join("\n");
  $("avEnabled").checked = av.enabled;
  $("nReReview").checked = n.reReview;
  $("nAttention").checked = n.attention;
  $("nThreads").checked = n.threads;
  $("nReady").checked = n.ready;
}

// The GitHubs as typed: { sources, origins }, or null when a row needs fixing (its message says what).
function readSources() {
  const sources = [{ host: GHHost.DEFAULT, token: $("defaultSource").querySelector(".token").value.trim() }];
  const origins = [...GHHost.parse(GHHost.DEFAULT).origins];
  let ok = true;
  for (const row of document.querySelectorAll(".source.extra")) {
    const typed = row.querySelector(".host").value.trim();
    const token = row.querySelector(".token").value.trim();
    const error = row.querySelector(".error");
    error.textContent = "";
    if (!typed && !token) {
      row.remove(); // added and left empty
      continue;
    }
    const host = GHHost.parse(typed);
    if (!host) error.textContent = "Type an address ending in .ghe.com.";
    else if (sources.some((s) => s.host === host.host)) error.textContent = `${host.host} is already in the list.`;
    if (error.textContent) {
      ok = false;
      continue;
    }
    row.querySelector(".host").value = host.host;
    sources.push({ host: host.host, token });
    origins.push(...host.origins);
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
  setTimeout(() => ($("status").textContent = ""), 1500);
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
function statusText({ host, token }, s) {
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
