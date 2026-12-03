// Staging for screenshots (marketing, docs): the real github.com in a browser window, with the extension showing
// made-up PRs in every state (e2e/stage-world.mjs) instead of your own.
//
// Nothing in the extension changes for this. It runs as it always does, in a browser profile of its own; only the
// background's requests to GitHub are answered by the fake GitHub (e2e/fake-github.mjs) with the staged PRs. The pages
// you see are github.com's own, with your sign-in. Your installed extension and its data aren't touched.
//
//   npm run stage                       # a window on github.com/pulls/authored; Enter in the terminal = screenshot
//   npm run stage -- /pulls /owner/repo/pulls   # other pages
//   npm run stage -- --theme dark       # light or dark (GitHub's theme must follow the system)
//   npm run stage -- --auto             # no window: screenshot each page, then quit (needs a sign-in from before)
//   npm run stage -- --auto --panel     # …with the My threads panel open (--panel=reapprove: Re-review)
//
// The first run asks you to sign in to github.com in the window; the sign-in stays in the profile.
// Screenshots (2x): e2e/out/stage/. Careful: the Merge box is GitHub's real one; never confirm a merge on a real PR.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { chromium } from "playwright";
import { EXT, OUT, useHost } from "./config.mjs";
import { serve } from "./fake-github.mjs";
import stageWorld from "./stage-world.mjs";

const WEB = "https://github.com";
const API = "https://api.github.com";
const PROFILE = process.env.GHC_STAGE_PROFILE || path.join(os.homedir(), ".git-your-prs-together-e2e", "stage-profile");
const SHOTS = path.join(OUT, "stage");

const args = process.argv.slice(2);
const auto = args.includes("--auto");
const panelArg = args.find((a) => a.startsWith("--panel")); // --panel (My threads) or --panel=reapprove (Re-review)
const panel = panelArg ? panelArg.split("=")[1] || "threads" : null;
const theme = args.includes("--theme") ? args[args.indexOf("--theme") + 1] : null;
const paths = args.filter((a, i) => a.startsWith("/") && args[i - 1] !== "--theme");
const urls = (paths.length ? paths : ["/pulls/authored"]).map((p) => WEB + p);

if (fs.existsSync(path.join(PROFILE, "SingletonLock"))) {
  console.error("The staging window is still open (another npm run stage?). Close it, then run this again.");
  process.exit(2);
}
fs.mkdirSync(SHOTS, { recursive: true });
fs.rmSync(path.join(PROFILE, "Default", "Service Worker"), { recursive: true, force: true }); // run the code on disk

const ctx = await chromium.launchPersistentContext(PROFILE, {
  channel: "chromium",
  headless: auto,
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 2,
  ...(theme ? { colorScheme: theme } : {}),
  ignoreDefaultArgs: ["--use-mock-keychain", "--password-store=basic"], // keep the sign-in readable between runs
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
let server = null;
let guard = null;
try {
  const firstSw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent("serviceworker", { timeout: 15000 }));
  const extId = new URL(firstSw.url()).host;

  // Who's signed in to github.com in this profile (asked in the window on the first run).
  const page = ctx.pages()[0] || (await ctx.newPage());
  const login = async () => {
    await page.goto(`${WEB}/pulls/authored`, { waitUntil: "domcontentloaded" }).catch(() => {});
    return page.locator('meta[name="user-login"]').getAttribute("content", { timeout: 5000 }).catch(() => null);
  };
  let me = await login();
  if (!me && auto) throw new Error("Not signed in to github.com in the staging profile. Run npm run stage once (with a window) and sign in.");
  if (!me) {
    console.log("Sign in to github.com in the window. Waiting…");
    await page.goto(`${WEB}/login?return_to=%2Fpulls%2Fauthored`);
    // Checked from here, not in the page: GitHub's sign-in pages don't allow evaluated scripts (CSP).
    const signedIn = async () => {
      for (const p of ctx.pages()) {
        if (!p.url().startsWith(WEB) || /^\/(login|session|sessions)\b/.test(new URL(p.url()).pathname)) continue;
        if (await p.locator('meta[name="user-login"]').getAttribute("content", { timeout: 1000 }).catch(() => null)) return true;
      }
      return false;
    };
    for (let i = 0; !(await signedIn()); i++) {
      if (i > 900) throw new Error("No sign-in after 15 minutes.");
      await new Promise((r) => setTimeout(r, 1000));
    }
    me = await login();
  }
  console.log(`Signed in as ${me}. Staging the PRs from e2e/stage-world.mjs.`);

  const stage = stageWorld(me);
  server = await serve(() => stage.world);

  // In the worker: GitHub requests go to the fake, notifications aren't shown, and the given "files since approval"
  // are filled in after every refresh (GitHub's page data doesn't have them). Done again if the worker restarts.
  const patch = (sw) =>
    sw.evaluate(
      async ({ port, hosts, since }) => {
        if (self.__staged) return false;
        self.__staged = true;
        const realFetch = self.fetch.bind(self);
        // The fake GitHub lives at acme.ghe.com: ask it there, and give its answer back with github.com addresses.
        const toFake = (u) => u.replace("https://api.github.com", "https://api.acme.ghe.com").replace("https://github.com", "https://acme.ghe.com");
        const fromFake = (t) => t.replaceAll("https://api.acme.ghe.com", "https://api.github.com").replaceAll("https://acme.ghe.com", "https://github.com");
        self.fetch = async (input, init = {}) => {
          const url = typeof input === "string" ? input : input.url;
          if (!hosts.some((h) => url.startsWith(h + "/"))) return realFetch(input, init);
          const res = await realFetch(`http://127.0.0.1:${port}/${encodeURIComponent(toFake(url))}`, { ...init, credentials: "omit" });
          const body = fromFake(await res.text());
          const out = new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
          return Object.defineProperties(out, { url: { value: res.url }, redirected: { value: res.redirected } }); // signed-out checks read these
        };
        const quiet = async (id) => id;
        try {
          chrome.notifications.create = quiet;
        } catch {}
        if (chrome.notifications.create !== quiet) Object.defineProperty(chrome.notifications, "create", { value: quiet });
        const fromSession = refreshFromSession;
        self.refreshFromSession = async (...a) => {
          const r = await fromSession(...a);
          const store = GHHost.store("github.com");
          const { reApprove } = await store.get("reApprove");
          for (const i of reApprove?.items || []) if (since[i.key]) i.since = since[i.key];
          await store.set({ reApprove });
          return r;
        };
        return true;
      },
      { port: server.port, hosts: [WEB, API], since: stage.since }
    );
  const restage = async (sw) => {
    if (await patch(sw).catch(() => false)) await sw.evaluate(() => refresh(true)).catch(() => {});
  };

  // A clean slate in this profile (only this profile's copy of the extension), then the staged PRs.
  await firstSw.evaluate(async (seen) => {
    await chrome.storage.local.clear();
    await GHHost.store("github.com").set({ threadSeen: Object.fromEntries(seen.map((k) => [k, Date.now()])) });
  }, stage.seen);
  await patch(firstSw);
  await useHost(firstSw, WEB);
  await firstSw.evaluate(() => refresh(true));
  ctx.on("serviceworker", (sw) => sw.url().startsWith(`chrome-extension://${extId}/`) && restage(sw));
  guard = setInterval(() => {
    const sw = ctx.serviceWorkers().find((w) => w.url().startsWith(`chrome-extension://${extId}/`));
    if (sw) restage(sw);
  }, 3000);

  const name = (u) => new URL(u).pathname.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "") || "home";
  const shoot = async (p) => {
    const file = path.join(SHOTS, `${new Date().toISOString().replace(/[:.]/g, "-")}-${name(p.url())}.png`);
    await p.screenshot({ path: file });
    console.log(`Saved ${path.relative(process.cwd(), file)}`);
  };
  const openPanel = async (p) => {
    await p.click(`[data-ghc-threads='${panel}'] a, [data-ghc-threads='${panel}']`);
    await p.waitForSelector("#ghc-threads-panel .ghc-tp-row", { timeout: 5000 }).catch(() => {});
  };

  // The Review requests badge: the extension reads the count from the tab's page data in the page. Only that request
  // (JSON, without GitHub's own GitHub-Verified-Fetch header) is answered; GitHub's own requests go through.
  if (stage.reviewRequests != null) {
    await ctx.route(/^https:\/\/github\.com\/pulls([/?]|$)/, (route) => {
      const r = route.request();
      const h = r.headers();
      const u = new URL(r.url());
      const rr = /^\/pulls\/(review-requested|reviews)\b/.test(u.pathname) || /review-requested:@me/.test(u.searchParams.get("q") || "");
      if (rr && /json/.test(h.accept || "") && !h["github-verified-fetch"]) return route.fulfill({ contentType: "application/json", body: JSON.stringify({ payload: { openCount: stage.reviewRequests } }) });
      return route.continue();
    });
  }

  const pages = [page];
  await page.goto(urls[0]);
  for (const u of urls.slice(1)) {
    const p = await ctx.newPage();
    await p.goto(u);
    pages.push(p);
  }

  if (auto) {
    for (const p of pages) {
      await p.bringToFront();
      await p.waitForTimeout(6000); // the extension draws, and its "new" marks stop pulsing
      if (panel) await openPanel(p);
      await shoot(p);
    }
  } else {
    console.log("\nPose the page in the window (hover, open panels). In this terminal:");
    console.log("  Enter = screenshot of the tab in front, q + Enter = quit.\n");
    const rl = readline.createInterface({ input: process.stdin });
    for await (const line of rl) {
      if (line.trim() === "q") break;
      const open = ctx.pages();
      let front = null;
      for (const p of open) if (await p.evaluate(() => document.visibilityState === "visible" && document.hasFocus()).catch(() => false)) front = p;
      await shoot(front || open[open.length - 1]);
    }
    rl.close();
  }
} finally {
  clearInterval(guard);
  await ctx.close().catch(() => {});
  server?.close?.();
}
