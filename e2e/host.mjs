// Several GitHubs: github.com is there by default (no options page on install), others are added on the options page,
// each with its own optional token. Page scripts run on exactly those; every GitHub's data is its own; a token only
// goes to its own GitHub; removing one forgets its data; and the one-GitHub storage of 0.8 moves over without
// notifying anything again. Against the fake GitHub (e2e/fake-github.mjs), which answers for both acme.ghe.com and
// github.com.
//
//   npm run e2e:host
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { EXT, OUT } from "./config.mjs";
import { API, DOTCOM, DOTCOM_API, NO_NETWORK, WEB as ACME, fulfill, serve } from "./fake-github.mjs";

const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
const pr = (title) => ({ repo: "acme/app", number: 11, title, headSha: "aaa1", checks: "PENDING", mergeState: "BLOCKED", comments: [], threads: [], reviews: [] });
// Signed in on the company's GitHub only; world.dotcom (github.com) comes later.
const world = { me: "me", mine: [pr("Company login")], theirs: [], reRequested: [], dismissed: [] };
const results = [];
let failed = 0;
function check(what, ok, detail) {
  results.push({ what, ok: !!ok, ...(ok ? {} : { detail }) });
  if (!ok) failed++;
  console.log(`${ok ? "  ✓" : "  ✗"} ${what}${ok ? "" : `\n      ${JSON.stringify(detail)}`}`);
}

fs.mkdirSync(OUT, { recursive: true });
const server = await serve(() => world);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ghc-host-"));
const ctx = await chromium.launchPersistentContext(profile, {
  channel: "chromium",
  headless: process.env.HEADED !== "1",
  viewport: { width: 1100, height: 900 },
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, NO_NETWORK],
});
for (const origin of [ACME, DOTCOM]) {
  await ctx.route(`${origin}/**`, (route) => fulfill(route, world));
}

try {
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent("serviceworker", { timeout: 15000 }));
  const extId = new URL(sw.url()).host;
  // The worker's GitHub requests go to the fake too. Each token it sends is noted with where it went.
  await sw.evaluate(
    async ({ port, hosts }) => {
      const realFetch = self.fetch.bind(self);
      self.__tokens = [];
      self.fetch = (input, init = {}) => {
        const url = typeof input === "string" ? input : input.url;
        if (init.headers?.Authorization) self.__tokens.push(`${new URL(url).host} ${init.headers.Authorization.replace("Bearer ", "")}`);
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
  const stored = () => sw.evaluate(() => chrome.storage.local.get(null));
  const registered = () => sw.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).flatMap((s) => s.matches).sort());
  const both = JSON.stringify([`${ACME}/*`, `${DOTCOM}/*`]);
  const poll = () =>
    sw.evaluate(async () => {
      self.__notes = [];
      await refresh(true);
      return self.__notes;
    });
  // What the extension drew on a GitHub's PR page.
  const visit = async (origin, shot) => {
    const p = await ctx.newPage();
    await p.goto(`${origin}/pulls/authored`);
    const on = await p.waitForSelector(".gypt-sticker, #ghc-bar", { state: "attached", timeout: 4000 }).then(() => true, () => false);
    await p.waitForTimeout(1200);
    const rows = await p.locator(".ghc-au-row .ghc-side-title").allInnerTexts();
    const bar = await p.locator("#ghc-bar:visible").innerText({ timeout: 500 }).catch(() => "");
    if (shot) await p.screenshot({ path: path.join(OUT, shot) });
    await p.close();
    return { on, rows, bar };
  };

  console.log("\nFirst install: github.com, nothing to set up");
  const optionsUrl = `chrome-extension://${extId}/options.html`;
  await new Promise((r) => setTimeout(r, 1500));
  check("the options page doesn't open (the browser already allows github.com)", !ctx.pages().some((p) => p.url() === optionsUrl), ctx.pages().map((p) => p.url()));
  for (let i = 0; i < 25 && !(await registered()).length; i++) await new Promise((r) => setTimeout(r, 200));
  const page = await ctx.newPage();
  await page.goto(optionsUrl);
  await page.waitForLoadState();
  await page.waitForTimeout(500);
  check("opened by hand it shows no welcome", !(await page.isVisible("#welcome")), null);
  check("github.com is listed, with no way to remove or change it", (await page.isVisible("#defaultSource")) && (await page.locator("#defaultSource button, #defaultSource input.host").count()) === 0, await page.innerHTML("#sources"));
  check("page scripts are registered for github.com already", JSON.stringify(await registered()) === JSON.stringify([`${DOTCOM}/*`]), await registered());
  await page.screenshot({ path: path.join(OUT, "host-1-default.png"), fullPage: true });

  console.log("\nA wrong address, a duplicate");
  await page.click("#addSource");
  await page.fill(".source.extra .host", "gitlab.com");
  await page.click("#save");
  check("another site is refused with a message", /ghe\.com/.test(await page.textContent(".source.extra .error")), await page.textContent(".source.extra .error"));
  await page.fill(".source.extra .host", "github.com");
  await page.click("#save");
  check("github.com can't be added twice", /already in the list/.test(await page.textContent(".source.extra .error")), await page.textContent(".source.extra .error"));
  check("and nothing is saved", !(await stored()).sources, (await stored()).sources);

  console.log("\nAdding acme.ghe.com, with its token");
  await page.fill(".source.extra .host", "https://acme.ghe.com/pulls");
  await page.fill(".source.extra .token", "acme-token");
  await page.click("#save");
  await page.waitForSelector("#status:text('Saved')");
  await page.screenshot({ path: path.join(OUT, "host-2-saved.png"), fullPage: true });
  check("stores both, github.com first", JSON.stringify((await stored()).sources) === JSON.stringify([{ host: "github.com", token: "" }, { host: "acme.ghe.com", token: "acme-token" }]), (await stored()).sources);
  check("shows the cleaned-up address", (await page.inputValue(".source.extra .host")) === "acme.ghe.com", await page.inputValue(".source.extra .host"));
  await page.waitForTimeout(500);
  check("registers the page scripts for both", JSON.stringify(await registered()) === both, await registered());
  await poll();
  check("reads the company's PRs", (await stored())["authored@acme.ghe.com"]?.items?.[0]?.title === "Company login", (await stored())["authored@acme.ghe.com"]);
  let v = await visit(ACME);
  check("lists them on acme.ghe.com", v.on && JSON.stringify(v.rows) === '["Company login"]', v);

  console.log("\nNot signed in to github.com (someone who only uses the company's GitHub)");
  v = await visit(DOTCOM, "host-3-dotcom-unused.png");
  check("no red bar on github.com", v.on && !v.bar && !v.rows.length, v);
  await page.reload();
  await page.waitForTimeout(500);
  check("the options page says it isn't used", /github\.com: Not signed in in this browser, so nothing is read/.test(await page.textContent("#dataStatus")), await page.textContent("#dataStatus"));
  await page.screenshot({ path: path.join(OUT, "host-4-status.png"), fullPage: true });

  console.log("\nSigning in to github.com too");
  world.dotcom = { me: "octo", mine: [pr("Open source login")] };
  await poll();
  v = await visit(DOTCOM, "host-5-dotcom.png");
  check("github.com shows its own PRs only", JSON.stringify(v.rows) === '["Open source login"]' && !v.bar, v);
  v = await visit(ACME);
  check("acme.ghe.com still shows its own only", JSON.stringify(v.rows) === '["Company login"]', v);
  world.dotcom.signedIn = false;
  await poll();
  v = await visit(DOTCOM);
  check("once it was used, signing out of github.com is reported there", /not signed in/i.test(v.bar), v);
  v = await visit(ACME);
  check("…and only there", !v.bar, v);
  world.dotcom.signedIn = true;

  console.log("\nTokens");
  world.pageData = false; // GitHub's page data unreadable on both: the tokens take over
  world.dotcom.pageData = false;
  await page.reload();
  await page.fill("#defaultSource .token", "dotcom-token");
  await page.click("#save");
  await page.waitForSelector("#status:text('Saved')");
  await sw.evaluate(() => (self.__tokens = []));
  await poll();
  const sent = [...new Set(await sw.evaluate(() => self.__tokens))].sort();
  check("each token goes to its own GitHub only", JSON.stringify(sent) === JSON.stringify(["api.acme.ghe.com acme-token", "api.github.com dotcom-token"]), sent);
  delete world.pageData;
  delete world.dotcom.pageData;
  await poll();

  console.log("\nUpdating from 0.8 (one GitHub, plain storage keys)");
  world.mine[0].comments.push({ author: "alice", at: ago(30) });
  await poll(); // recorded as notified
  const old = await sw.evaluate(async () => {
    const all = await chrome.storage.local.get(null);
    await chrome.storage.local.clear();
    await new Promise((ok) => setTimeout(ok, 500));
    const plain = Object.fromEntries(Object.entries(all).filter(([k]) => k.endsWith("@acme.ghe.com") && !k.startsWith("everWorked")).map(([k, v]) => [k.split("@")[0], v]));
    await chrome.storage.local.set({ ...plain, apiBase: "https://api.acme.ghe.com", token: "acme-token" });
    await migrate();
    return Object.keys(plain);
  });
  let s = await stored();
  check("the old GitHub and its token are in the list, next to github.com", JSON.stringify(s.sources) === JSON.stringify([{ host: "github.com", token: "" }, { host: "acme.ghe.com", token: "acme-token" }]), s.sources);
  check("its data moved under its host", old.length > 3 && old.every((k) => `${k}@acme.ghe.com` in s && !(k in s)) && !("apiBase" in s) && !("token" in s), { old, now: Object.keys(s) });
  world.dotcom = undefined;
  const again = await poll();
  check("nothing notified before is notified again", again.length === 0, again);

  console.log("\nUpdating from 0.8 on github.com without ever picking a host");
  const bare = await sw.evaluate(async () => {
    const before = await chrome.storage.local.get(null);
    await chrome.storage.local.clear();
    await chrome.storage.local.set({ authored: { me: "octo", items: [], at: 1 }, notifyState: { seen: true } });
    await migrate();
    const after = await chrome.storage.local.get(null);
    await chrome.storage.local.clear();
    await chrome.storage.local.set(before);
    return after;
  });
  check("its data moves under github.com", bare["authored@github.com"]?.me === "octo" && !!bare["notifyState@github.com"] && !("authored" in bare), Object.keys(bare));

  console.log("\nRemoving acme.ghe.com");
  await page.reload();
  await page.click(".source.extra .remove");
  await page.click("#save");
  await page.waitForSelector("#status:text('Saved')");
  await page.waitForTimeout(800);
  s = await stored();
  check("only github.com is left", JSON.stringify(s.sources) === JSON.stringify([{ host: "github.com", token: "" }]), s.sources);
  check("the page scripts left acme.ghe.com", JSON.stringify(await registered()) === JSON.stringify([`${DOTCOM}/*`]), await registered());
  const left = Object.keys(s).filter((k) => k.endsWith("@acme.ghe.com"));
  check("and its data is gone", left.length === 0, left);
  v = await visit(ACME);
  check("nothing runs there any more", !v.on, v);
} finally {
  await ctx.close();
  server.close();
  fs.rmSync(profile, { recursive: true, force: true });
}
console.log(`\n${results.length - failed}/${results.length} checks passed. Screenshots: ${path.join(OUT, "host-*.png")}`);
process.exit(failed ? 1 : 0);
