// The reviewers picker with a made-up organization (e2e/stage-world.mjs): to see how it looks and try the filter by
// hand. A fake PR page of the fake GitHub, no sign-in, no network; nothing here reaches a real PR.
//
//   npm run stage:reviewers              # a window; close it to quit. Add -- --list box (or none), --theme dark
//   npm run stage:reviewers -- --auto    # no window: screenshots of every case in e2e/out/stage/
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { EXT, OUT, useHost } from "./config.mjs";
import { API, NO_NETWORK, WEB, fulfill, serve } from "./fake-github.mjs";
import { reviewersWorld } from "./stage-world.mjs";

const args = process.argv.slice(2);
const option = (name, otherwise) => (args.includes(name) ? args[args.indexOf(name) + 1] : otherwise);
const auto = args.includes("--auto");
const SHOTS = path.join(OUT, "stage");
const PR = `${WEB}/acme/shop/pull/7`;

let world = reviewersWorld("you", option("--list", "graph"));
const server = await serve(() => world);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ghc-stage-reviewers-"));
fs.mkdirSync(SHOTS, { recursive: true });
const ctx = await chromium.launchPersistentContext(profile, {
  channel: "chromium",
  headless: auto,
  viewport: { width: 900, height: 700 },
  deviceScaleFactor: 2,
  colorScheme: option("--theme", "light"),
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, NO_NETWORK],
});
await ctx.route(`${WEB}/**`, (route) => fulfill(route, world));
try {
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent("serviceworker", { timeout: 15000 }));
  // The extension's background asks the fake too (else it reports that GitHub can't be read).
  await sw.evaluate(
    ({ port, hosts }) => {
      const realFetch = self.fetch.bind(self);
      self.fetch = (input, init = {}) => {
        const url = typeof input === "string" ? input : input.url;
        if (hosts.some((h) => url.startsWith(h + "/"))) return realFetch(`http://127.0.0.1:${port}/${encodeURIComponent(url)}`, { ...init, credentials: "omit" });
        return Promise.reject(new Error(`unexpected request: ${url}`));
      };
    },
    { port: server.port, hosts: [WEB, API] }
  );
  await sw.evaluate(async () => {
    // github.com off: this scenario is the fake company GitHub only.
    await chrome.storage.local.set({ sources: [{ host: "github.com", token: "", enabled: false }] });
  });
  await useHost(sw, WEB);
  await sw.evaluate(() => refresh(true));
  const page = ctx.pages()[0] || (await ctx.newPage());
  const show = async () => {
    await page.goto(PR);
    await page.click("#rv-open");
    await page.waitForSelector(".ghc-rv-item, .ghc-rv-note", { timeout: 10000 });
    await page.waitForFunction(() => !/Loading/.test(document.querySelector(".ghc-rv")?.textContent || ""), null, { timeout: 10000 });
  };
  const shoot = async (name) => {
    const file = path.join(SHOTS, `reviewers-${name}.png`);
    await page.screenshot({ path: file });
    console.log(`Saved ${path.relative(process.cwd(), file)}`);
  };
  await show();
  if (auto) {
    await shoot("1-contributors");
    await page.evaluate(() => [...document.querySelectorAll(".ghc-rv-item")].pop().scrollIntoView({ block: "end" }));
    await shoot("1b-contributors-end");
    await page.fill(".ghc-rv-search", "ra");
    await shoot("2-filtered");
    await page.fill(".ghc-rv-search", "bruno");
    await shoot("3-no-match");
    await page.click(".ghc-rv-all");
    await page.waitForTimeout(500);
    await shoot("4-everyone");
    for (const [n, list] of [["5", "box"], ["6", "none"]]) {
      world = reviewersWorld("you", list);
      await sw.evaluate(() => chrome.storage.local.remove("contribWeb:acme/shop@acme.ghe.com"));
      await show();
      await shoot(`${n}-${list === "box" ? "private-free-repo" : "no-list"}`);
    }
  } else {
    console.log("Try the picker in the window: filter, pick, \"Show all users from the company\". Close the window to quit.");
    await new Promise((ok) => ctx.on("close", ok));
  }
} finally {
  await ctx.close().catch(() => {});
  fs.rmSync(profile, { recursive: true, force: true });
  server.close();
}
