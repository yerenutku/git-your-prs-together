// `npm run stage`, but in Zen (or another Firefox-based browser): the real github.com with the extension showing the
// made-up PRs of e2e/stage-world.mjs, to look at and click through by hand.
//
// Playwright can't drive Zen, so this builds a staging copy of the Firefox build (e2e/out/stage-ext) with one extra
// background script that sends the background's GitHub requests to the fake GitHub on this machine. The extension's
// own code is unchanged. It runs with web-ext in a profile of its own, so your everyday Zen, the extension installed
// there and its data aren't touched. Sign in to github.com in that window once; the sign-in stays in the profile.
//
//   npm run stage:zen                    # close the window (or Ctrl+C here) to quit
//   npm run stage:zen -- --no-token      # as without a token: no "files changed since my approval", and the hint
//   FIREFOX=/path/to/firefox npm run stage:zen
//   npm run stage:zen -- --check         # no Zen: the same staging copy, built for Chromium, run headless in the
//                                        # `npm run stage` profile (signed in) and screenshotted to e2e/out/stage/
//
// Not staged here: the count on GitHub's "Review requests" tab (your real one). The Merge box and Merge buttons talk
// to the real github.com; never confirm a merge.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { EXT, OUT } from "./config.mjs";
import { serve } from "./fake-github.mjs";
import stageWorld from "./stage-world.mjs";

const check = process.argv.includes("--check");
const noToken = process.argv.includes("--no-token");
const browser = process.env.FIREFOX || "/Applications/Zen.app/Contents/MacOS/zen";
// --check has its own folder: web-ext reloads Zen's staging copy when its folder changes.
const BUILD = path.join(OUT, check ? "stage-ext-check" : "stage-ext");
if (!check && !fs.existsSync(browser)) {
  console.error(`No browser at ${browser}. Set FIREFOX to a Firefox-based browser's binary.`);
  process.exit(1);
}

// The fake GitHub, and next to it the one question the staging copy asks first: "I'm signed in as <me>".
let stage = null;
let stagedFor = null;
const RUN = Date.now();
const fake = await serve(() => stage.world);
const control = http.createServer((req, res) => {
  const me = new URL(req.url, "http://127.0.0.1").searchParams.get("me");
  if (!me) return res.writeHead(400).end();
  if (me !== stagedFor) {
    stage = stageWorld(me); // once: its times stay put when the background restarts and asks again
    stagedFor = me;
    console.log(`Signed in as ${me}. Staging the PRs from e2e/stage-world.mjs.`);
  }
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ since: stage.since, seen: stage.seen }));
});
await new Promise((ok) => control.listen(0, "127.0.0.1", ok));

// Runs in the staging copy's background, after background.js.
function staging(fakePort, controlPort, run, noToken) {
  const realFetch = self.fetch.bind(self);
  const hosts = ["https://github.com", "https://api.github.com"];
  let since = {};
  const ready = (async () => {
    let me = null;
    while (!me) {
      try {
        const html = await (await realFetch("https://github.com/pulls/authored", { credentials: "include" })).text();
        me = html.match(/<meta name="user-login" content="([^"]+)"/)?.[1];
      } catch {}
      if (!me) await new Promise((r) => setTimeout(r, 3000)); // not signed in yet
    }
    const stage = await (await realFetch(`http://127.0.0.1:${controlPort}/?me=${encodeURIComponent(me)}`)).json();
    since = stage.since;
    // A clean slate once per run, not each time the browser restarts the background: what you read or dismiss stays.
    if ((await chrome.storage.local.get("stagingRun")).stagingRun === run) return;
    await chrome.storage.local.clear(); // this profile's staging copy only
    await GHHost.store("github.com").set({ threadSeen: Object.fromEntries(stage.seen.map((k) => [k, Date.now()])) });
    await chrome.storage.local.set({ stagingRun: run });
    await syncPageScripts(true); // register the page scripts afresh: a browser may not call this again for a copy it has seen before
  })();
  // The fake GitHub lives at acme.ghe.com: ask it there, and give its answer back with github.com addresses.
  const toFake = (u) => u.replace("https://api.github.com", "https://api.acme.ghe.com").replace("https://github.com", "https://acme.ghe.com");
  const fromFake = (t) => t.replaceAll("https://api.acme.ghe.com", "https://api.github.com").replaceAll("https://acme.ghe.com", "https://github.com");
  self.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url;
    if (!hosts.some((h) => url.startsWith(h + "/"))) return realFetch(input, init);
    await ready;
    const res = await realFetch(`http://127.0.0.1:${fakePort}/${encodeURIComponent(toFake(url))}`, { ...init, credentials: "omit" });
    const out = new Response(fromFake(await res.text()), { status: res.status, statusText: res.statusText, headers: res.headers });
    return Object.defineProperties(out, { url: { value: res.url }, redirected: { value: res.redirected } }); // signed-out checks read these
  };
  const quiet = async (id) => id; // no desktop notifications about made-up PRs
  try {
    chrome.notifications.create = quiet;
  } catch {}
  if (chrome.notifications.create !== quiet) Object.defineProperty(chrome.notifications, "create", { value: quiet });
  // "N files changed since my approval" needs a token. Unless --no-token, look like there is one: filled in here after
  // every refresh, without the "Add a token" hint.
  const fromSession = refreshFromSession;
  if (!noToken) self.refreshFromSession = async (...a) => {
    const r = await fromSession(...a);
    const store = GHHost.store("github.com");
    const { reApprove } = await store.get("reApprove");
    for (const i of reApprove?.items || []) if (since[i.key]) i.since = since[i.key];
    if (reApprove) reApprove.needsToken = false;
    await store.set({ reApprove });
    return r;
  };
  ready.then(() => refresh(true));
}

// The staging copy: the packaged build plus that script.
execFileSync("node", ["scripts/package.mjs"], { cwd: EXT, stdio: "inherit" });
fs.rmSync(BUILD, { recursive: true, force: true });
fs.cpSync(path.join(EXT, "dist", check ? "chrome" : "firefox"), BUILD, { recursive: true });
fs.writeFileSync(path.join(BUILD, "stage.js"), `(${staging})(${fake.port}, ${control.address().port}, ${RUN}, ${noToken});\n`);
const manifest = JSON.parse(fs.readFileSync(path.join(BUILD, "manifest.json"), "utf8"));
manifest.name = manifest.short_name = "PRs Together (staging)";
manifest.host_permissions = [...manifest.host_permissions, "http://127.0.0.1/*"];
manifest.content_security_policy = { extension_pages: "script-src 'self'; object-src 'self'" }; // no https upgrade of 127.0.0.1
if (check) {
  fs.writeFileSync(path.join(BUILD, "stage-sw.js"), 'importScripts("background.js", "stage.js");\n');
  manifest.background = { service_worker: "stage-sw.js" };
} else {
  manifest.background.scripts.push("stage.js");
  manifest.browser_specific_settings.gecko.id = "git-your-prs-together-stage@extension";
}
fs.writeFileSync(path.join(BUILD, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

const close = () => {
  fake.close();
  control.close();
};

if (check) {
  const { chromium } = await import("playwright");
  const profile = process.env.GHC_STAGE_PROFILE || path.join(os.homedir(), ".git-your-prs-together-e2e", "stage-profile");
  fs.rmSync(path.join(profile, "Default", "Service Worker"), { recursive: true, force: true });
  const ctx = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    viewport: { width: 1440, height: 900 },
    ignoreDefaultArgs: ["--use-mock-keychain", "--password-store=basic"],
    args: [`--disable-extensions-except=${BUILD}`, `--load-extension=${BUILD}`],
  });
  try {
    const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent("serviceworker", { timeout: 15000 }));
    const page = ctx.pages()[0] || (await ctx.newPage());
    let staged = 0;
    for (let i = 0; i < 30 && !staged; i++) {
      await page.waitForTimeout(1000);
      // this run's data, not what the profile kept from the one before
      staged = await sw.evaluate(async (run) => ((await chrome.storage.local.get("stagingRun")).stagingRun === run ? (await GHHost.store("github.com").get("authored")).authored?.items?.length || 0 : 0), RUN);
    }
    if (!staged) throw new Error("The staging copy got no made-up PRs (signed in to github.com in the stage profile?).");
    // Restart the background, as the browser does when it's idle: what was stored since the start must survive.
    await sw.evaluate(() => chrome.storage.local.set({ stagingKept: true }));
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("ServiceWorker.enable");
    await cdp.send("ServiceWorker.stopAllWorkers");
    await page.goto("https://github.com/pulls/authored"); // its page scripts wake the background again
    await page.waitForTimeout(6000);
    const options = await ctx.newPage();
    await options.goto(`chrome-extension://${new URL(sw.url()).host}/options.html`);
    const kept = await options.evaluate(async () => (await chrome.storage.local.get("stagingKept")).stagingKept === true);
    await options.close();
    if (!kept) throw new Error("A background restart wiped the staging data.");
    console.log("Staging data survived a background restart.");
    await page.click("[data-ghc-threads='reapprove']"); // the Re-review panel
    await page.waitForSelector("#ghc-threads-panel .ghc-tp-row", { timeout: 5000 });
    const shot = path.join(OUT, "stage", noToken ? "zen-check-no-token.png" : "zen-check.png");
    await page.screenshot({ path: shot });
    console.log(`${staged} made-up PRs of mine staged. Screenshot: ${path.relative(EXT, shot)}`);
  } finally {
    await ctx.close();
    close();
  }
} else {
  const args = ["--yes", "web-ext@10.8.0", "run", "--source-dir", BUILD, "--firefox", browser, "--firefox-profile", path.join(os.homedir(), ".git-your-prs-together-zen-stage"), "--keep-profile-changes", "--profile-create-if-missing", "--start-url", "https://github.com/pulls/authored"];
  console.log("\nOpening Zen with its own staging profile. Sign in to github.com there if it asks.\n");
  spawn("npx", args, { cwd: EXT, stdio: "inherit" }).on("exit", (code) => {
    close();
    process.exit(code ?? 0);
  });
}
