// A real update from a released version, in one browser profile: set that version up the way a person did (its options
// page), let it read and notify, then put this folder's files in its place and start the browser again. The configured
// GitHub, its token, the settings, the data and what was already notified must all still be there.
//
//   npm run e2e:upgrade            # from v0.8.7
//   FROM=v0.8.5 npm run e2e:upgrade
//   FROM_DIR=/path/to/an/unpacked/release npm run e2e:upgrade   # e.g. a store copy that has no tag
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { copyExtension, EXT, EXT_ID, OUT } from "./config.mjs";
import { API, DOTCOM, DOTCOM_API, NO_NETWORK, WEB as ACME, fulfill, serve } from "./fake-github.mjs";

const FROM = process.env.FROM || "v0.8.7";
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
let failed = 0;
let total = 0;
function check(what, ok, detail) {
  total++;
  if (!ok) failed++;
  console.log(`${ok ? "  ✓" : "  ✗"} ${what}${ok ? "" : `\n      ${JSON.stringify(detail)}`}`);
}
fs.mkdirSync(OUT, { recursive: true });

// What someone had set up in the old version. `host` is typed on its options page.
const list = (s) => JSON.stringify((s || []).map(({ host, token, enabled }) => [host, token, enabled]));
const people = [
  { name: "a company GitHub with a token", host: "acme.ghe.com", token: "acme-token" },
  { name: "a company GitHub without a token", host: "acme.ghe.com", token: "" },
  { name: "github.com with a token", host: "github.com", token: "dotcom-token" },
];
const FROM_DIR = process.env.FROM_DIR;
// Old versions open their options page by themselves on install, which can interrupt our own navigation to it: again.
async function openOptions(page) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await page.goto(`chrome-extension://${EXT_ID}/options.html`);
    } catch (e) {
      if (attempt === 5 || !/interrupted by another navigation/.test(e.message)) throw e;
      await page.waitForTimeout(500);
    }
  }
}
const oldBackground = FROM_DIR ? fs.readFileSync(path.join(FROM_DIR, "background.js"), "utf8") : execFileSync("git", ["-C", EXT, "show", `${FROM}:background.js`], { encoding: "utf8", maxBuffer: 1e8 });
// Later 0.8 versions read github.com without anything saved.
if (oldBackground.includes('apiBase: "https://api.github.com"')) people.push({ name: "github.com by default, options never opened", host: "github.com", token: "", untouched: true });

for (const who of people) {
  console.log(`\n${FROM_DIR ? path.basename(FROM_DIR) : FROM} → this version: ${who.name}`);
  const company = who.host !== "github.com";
  const mine = [{ repo: "acme/app", number: 11, title: "Login", headSha: "aaa1", checks: "PENDING", mergeState: "BLOCKED", comments: [], threads: [], reviews: [] }];
  const signedIn = { me: "me", mine, theirs: [], reRequested: [], dismissed: [] };
  const world = company ? signedIn : { me: "me", mine: [], theirs: [], reRequested: [], dismissed: [], dotcom: signedIn };
  const server = await serve(() => world);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ghc-upgrade-"));
  const ext = path.join(root, "extension"); // the same folder (and manifest key) both times: the same extension
  const profile = path.join(root, "profile");
  fs.mkdirSync(ext);
  if (FROM_DIR) {
    fs.cpSync(FROM_DIR, ext, { recursive: true, filter: (f) => !path.basename(f).startsWith("_") }); // not the store's _metadata
    const manifest = JSON.parse(fs.readFileSync(path.join(ext, "manifest.json"), "utf8"));
    manifest.key = JSON.parse(fs.readFileSync(path.join(EXT, "manifest.json"), "utf8")).key; // so both are the same extension here
    delete manifest.update_url;
    fs.writeFileSync(path.join(ext, "manifest.json"), JSON.stringify(manifest));
  } else execFileSync("sh", ["-c", `git -C "${EXT}" archive ${FROM} | tar -x -C "${ext}"`]);

  const start = async () => {
    const ctx = await chromium.launchPersistentContext(profile, {
      channel: "chromium",
      headless: process.env.HEADED !== "1",
      args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, NO_NETWORK],
    });
    await ctx.route(/^https:\/\/(github\.com|acme\.ghe\.com)\//, (route) => fulfill(route, world));
    const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent("serviceworker", { timeout: 15000 }));
    await sw.evaluate(
      async ({ port, hosts }) => {
        const realFetch = self.fetch.bind(self);
        self.fetch = (input, init = {}) => {
          const url = typeof input === "string" ? input : input.url;
          if (hosts.some((h) => url.startsWith(h + "/"))) return realFetch(`http://127.0.0.1:${port}/${encodeURIComponent(url)}`, { ...init, credentials: "omit" });
          return Promise.reject(new Error(`unexpected request in the test: ${url}`));
        };
        self.__notes = [];
        const record = async (id, opts) => (self.__notes.push(opts.title), id);
        try {
          chrome.notifications.create = record;
        } catch {}
        if (chrome.notifications.create !== record) Object.defineProperty(chrome.notifications, "create", { value: record });
        await chrome.alarms.clearAll();
      },
      { port: server.port, hosts: [ACME, API, DOTCOM, DOTCOM_API] }
    );
    const poll = () => sw.evaluate(async () => ((self.__notes = []), await refresh(true), self.__notes));
    const stored = () => sw.evaluate(() => chrome.storage.local.get(null));
    return { ctx, sw, poll, stored };
  };

  let b;
  try {
    // ---- the old version, set up by hand ----
    b = await start();
    let page = await b.ctx.newPage();
    if (!who.untouched) {
      await openOptions(page);
      await page.waitForTimeout(500);
      await page.fill("#host", who.host);
      await page.fill("#token", who.token);
      await page.fill("#repos", "acme/app: alice, bob");
      await page.uncheck("#nThreads");
      await page.uncheck("#avEnabled");
      await page.click("#save");
      await page.waitForSelector("#status:text('Saved')");
    }
    await b.poll();
    mine[0].comments.push({ author: "alice", at: ago(30) });
    await b.poll(); // notified once, and recorded
    await b.sw.evaluate(() => chrome.storage.local.set({ threadSeen: { "acme/app#11": 123 }, threadsOpenOnly: false }));
    const before = await b.stored();
    check("the old version is set up and has read my PR", before.apiBase === (who.untouched ? undefined : `https://api.${who.host}`) && (before.token || "") === who.token && before.authored?.items?.length === 1 && !!before.notifyState, { apiBase: before.apiBase, authored: before.authored });
    await b.ctx.close();

    // ---- the update: this folder's files, same place, browser started again ----
    fs.rmSync(ext, { recursive: true });
    fs.mkdirSync(ext);
    copyExtension(ext);
    fs.rmSync(path.join(profile, "Default", "Service Worker"), { recursive: true, force: true });
    b = await start();
    const version = await b.sw.evaluate(() => chrome.runtime.getManifest().version);
    await b.sw.evaluate(() => migrated);
    const after = await b.stored();
    const key = (k) => `${k}@${who.host}`;
    const expected = company
      ? [{ host: "github.com", token: "", enabled: true }, { host: who.host, token: who.token, enabled: true }]
      : [{ host: "github.com", token: who.token, enabled: true }];
    check(`it runs ${version} now`, version === JSON.parse(fs.readFileSync(path.join(EXT, "manifest.json"))).version, version);
    check("the GitHub and its token are still configured", list(after.sources) === list(expected), after.sources);
    check(
      "my settings are unchanged",
      JSON.stringify([after.notify, after.autoViewed, after.repoContributors, after.threadsOpenOnly]) === JSON.stringify([before.notify, before.autoViewed, before.repoContributors, before.threadsOpenOnly]),
      { notify: after.notify, autoViewed: after.autoViewed, repoContributors: after.repoContributors }
    );
    check("the data and what I had read moved under that GitHub", after[key("authored")]?.items?.length === 1 && after[key("threadSeen")]?.["acme/app#11"] === 123 && !!after[key("notifyState")] && !("authored" in after) && !("apiBase" in after), Object.keys(after));
    const again = await b.poll();
    check("nothing is notified a second time", again.length === 0, again);
    const { usedSince, rateAsked } = await b.stored();
    check("the week before asking for a rating starts now", Date.now() - usedSince < 60_000 && !rateAsked, { usedSince, rateAsked });
    const registered = await b.sw.evaluate(async () => (await syncPageScripts(), (await chrome.scripting.getRegisteredContentScripts()).map((s) => [[...s.matches].sort(), s.excludeMatches || []])));
    check("the extension runs on github.com and any *.ghe.com, none kept out", JSON.stringify(registered) === JSON.stringify([[["https://*.ghe.com/*", "https://github.com/*"], []]]), registered);
    page = await b.ctx.newPage();
    await page.goto(`https://${who.host}/pulls/authored`);
    const drawn = await page.waitForSelector(".ghc-au-row", { state: "attached", timeout: 8000 }).then(() => true, () => false);
    check("…and shows my PR there", drawn, null);
    await page.goto(`chrome-extension://${EXT_ID}/options.html`);
    await page.waitForTimeout(500);
    const shown = company
      ? { host: await page.inputValue(".source.extra .host"), token: await page.inputValue(".source.extra .token") }
      : { host: "github.com", token: await page.inputValue("#defaultSource .token") };
    check("the options page shows it", shown.host === who.host && shown.token === who.token, shown.host);
    // a change saves the whole page, which must not lose anything either
    await page.click("#nReady");
    await page.click("#nReady");
    await page.waitForSelector("#status:text('Saved')");
    await page.waitForTimeout(500);
    const saved = await b.stored();
    check("saving the options keeps it", list(saved.sources) === list(expected) && !!saved[key("authored")], saved.sources);
  } finally {
    await b?.ctx.close();
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}
console.log(`\n${total - failed}/${total} checks passed.`);
process.exit(failed ? 1 : 0);
