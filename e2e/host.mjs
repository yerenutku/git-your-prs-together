// Several GitHubs: github.com is there by default (no options page on install), a company GitHub is added when you visit
// it signed in (or by hand on the options page), each with its own optional token. Page scripts run on github.com and
// *.ghe.com except those switched off; every GitHub's data is its own; a token only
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
const GHSources = (s) => s.sources || [{ host: "github.com", token: "", enabled: true }];
const list = (s) => JSON.stringify((s || []).map(({ host, token, enabled }) => [host, token, enabled]));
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
  // [where the page scripts run, where they're kept out (switched off)]
  const registered = () => sw.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).flatMap((s) => [[...s.matches].sort(), [...(s.excludeMatches || [])].sort()]));
  const everywhere = (...off) => JSON.stringify([["https://*.ghe.com/*", `${DOTCOM}/*`], off.map((o) => `${o}/*`).sort()]);
  const both = everywhere();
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
  // The options page checks a pasted token with its own GitHub; answered here.
  const checked = [];
  for (const api of [DOTCOM_API, API]) {
    await page.route(`${api}/user`, (route) => {
      const token = route.request().headers().authorization?.replace("Bearer ", "");
      checked.push(`${new URL(api).host} ${token}`);
      const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-expose-headers": "x-oauth-scopes" };
      if (token === "wrong-token") return route.fulfill({ status: 401, headers: cors, json: {} });
      return route.fulfill({ headers: { ...cors, "x-oauth-scopes": token === "narrow-token" ? "read:user" : "read:user, repo" }, json: { login: "octo" } });
    });
  }
  await page.waitForTimeout(500);
  check("opened by hand it shows no welcome", !(await page.isVisible("#welcome")), null);
  check("github.com is listed, with no way to remove or change it", (await page.isVisible("#defaultSource")) && (await page.locator("#defaultSource .remove, #defaultSource input.host").count()) === 0, await page.innerHTML("#sources"));
  check("page scripts are registered for github.com and any *.ghe.com already", JSON.stringify(await registered()) === both, await registered());
  const entry = () => page.evaluate(() => [...document.querySelectorAll(".source.extra")].map((r) => [r.querySelector(".host").value, r.querySelector(".enabled").checked]));
  check("no company entry to fill in", (await entry()).length === 0, await entry());
  check("no link to a store: this copy isn't from one", !(await page.isVisible("#rate")), null);
  check("its Enabled switch is on", await page.isChecked("#defaultSource .enabled"), null);
  await page.screenshot({ path: path.join(OUT, "host-1-default.png"), fullPage: true });
  console.log("\nVisiting a company GitHub: no address to type");
  const only = list([{ host: "github.com", token: "", enabled: true }]);
  const found = list([{ host: "github.com", token: "", enabled: true }, { host: "acme.ghe.com", token: "", enabled: true }]);
  world.signedIn = false;
  await visit(ACME);
  check("its sign-in page adds nothing", list(GHSources(await stored())) === only, (await stored()).sources);
  world.signedIn = true;
  const first = await visit(ACME, "host-1b-visited.png");
  check("visiting it signed in adds it, switched on", list((await stored()).sources) === found, (await stored()).sources);
  check("its PRs are read and listed on that same visit", JSON.stringify(first.rows) === '["Company login"]', first);
  check("the options page, already open, gets its row", JSON.stringify(await entry()) === '[["acme.ghe.com",true]]', await entry());
  await visit(ACME);
  check("visiting again adds it once only", list((await stored()).sources) === found, (await stored()).sources);
  await sw.evaluate(() => chrome.storage.local.remove("sources"));
  await page.waitForTimeout(800);
  await page.reload();
  await page.waitForTimeout(500);
  await page.click("#addSource"); // the rest adds it by hand, with a token

  console.log("\nPasting a token");
  const state = (card) => page.textContent(`${card} .token-state`);
  const type = async (card, token) => {
    await page.fill(`${card} .token`, token);
    await page.press(`${card} .token`, "Tab"); // leaving the box
    // Polled from here: the extension page's CSP refuses waitForFunction's own polling.
    for (let i = 0; i < 100 && /^(Checking.*)?$/.test(await state(card)); i++) await page.waitForTimeout(100);
    return state(card);
  };
  check("an empty company entry has no token part yet", !(await page.isVisible(".source.extra .token")), null);
  const link = await page.getAttribute("#defaultSource .create", "href");
  check("\"Create a token\" opens GitHub's form with the name and scopes filled in", link === `${DOTCOM}/settings/tokens/new?scopes=repo,read:user&description=Git%20Your%20PRs%20Together`, link);
  check("a good token says whose it is", /Works: signed in as octo/.test(await type("#defaultSource", "good-token")), await state("#defaultSource"));
  check("a refused one says so", /doesn't accept this token/.test(await type("#defaultSource", "wrong-token")), await state("#defaultSource"));
  check("one without the repo scope is warned about", /lacks the repo scope/.test(await type("#defaultSource", "narrow-token")), await state("#defaultSource"));
  await page.waitForTimeout(900);
  check("what's in a token box is saved by itself, with no Save button", (await stored()).sources?.[0]?.token === "narrow-token" && (await page.locator("#save").count()) === 0, (await stored()).sources);
  await page.click("#defaultSource .reveal");
  check("Show shows the token", (await page.getAttribute("#defaultSource .token", "type")) === "text", null);
  await page.fill(".source.extra .host", "acme.ghe.com");
  await type(".source.extra", "acme-token");
  check("each token is checked with its own GitHub only", checked.at(-1) === "api.acme.ghe.com acme-token" && checked.slice(0, -1).every((c) => c.startsWith("api.github.com ")), checked);
  await page.screenshot({ path: path.join(OUT, "host-0-token.png"), fullPage: true });
  // Those tokens were saved and used as they were typed: start over as if never.
  await page.waitForTimeout(2000);
  await sw.evaluate(() => chrome.storage.local.clear());
  await page.waitForTimeout(800);
  await page.reload();
  await page.waitForTimeout(500);
  await page.click("#addSource");

  console.log("\nA wrong address, a duplicate");
  await page.fill(".source.extra .host", "acme.ghe.co");
  await page.waitForTimeout(900);
  check("a half-typed address is left alone: no message, nothing added", (await page.textContent(".source.extra .error")) === "" && list(GHSources(await stored())) === only, (await stored()).sources);
  await page.fill(".source.extra .host", "gitlab.com");
  await page.press(".source.extra .host", "Enter");
  check("another site is refused with a message", /ghe\.com/.test(await page.textContent(".source.extra .error")), await page.textContent(".source.extra .error"));
  await page.fill(".source.extra .host", "github.com");
  await page.press(".source.extra .host", "Enter");
  check("github.com can't be added twice", /already in the list/.test(await page.textContent(".source.extra .error")), await page.textContent(".source.extra .error"));
  check("and neither is saved", list(GHSources(await stored())) === only, (await stored()).sources);

  console.log("\nAdding acme.ghe.com, with its token");
  await page.fill(".source.extra .host", "https://acme.ghe.com/pulls");
  await page.press(".source.extra .host", "Tab");
  await page.fill(".source.extra .token", "acme-token");
  await page.waitForSelector("#status:text('Saved')");
  await page.waitForTimeout(900);
  await page.screenshot({ path: path.join(OUT, "host-2-saved.png"), fullPage: true });
  check("stores both, github.com first", list((await stored()).sources) === list([{ host: "github.com", token: "", enabled: true }, { host: "acme.ghe.com", token: "acme-token", enabled: true }]), (await stored()).sources);
  check("shows the cleaned-up address, now fixed", (await page.inputValue(".source.extra .host")) === "acme.ghe.com" && (await page.getAttribute(".source.extra .host", "readonly")) !== null, await page.inputValue(".source.extra .host"));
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
  await page.waitForSelector("#status:text('Saved')");
  await sw.evaluate(() => (self.__tokens = []));
  await poll();
  const sent = [...new Set(await sw.evaluate(() => self.__tokens))].sort();
  check("each token goes to its own GitHub only", JSON.stringify(sent) === JSON.stringify(["api.acme.ghe.com acme-token", "api.github.com dotcom-token"]), sent);
  delete world.pageData;
  delete world.dotcom.pageData;
  await poll();

  console.log("\nNo token: a quiet hint where something is missing");
  const setToken = (token) => sw.evaluate(async (token) => {
    const { sources } = await chrome.storage.local.get("sources");
    await chrome.storage.local.set({ sources: sources.map((s) => (s.host === "acme.ghe.com" ? { ...s, token } : s)) });
  }, token);
  // The options pages the buttons open check the token themselves; answered like the worker's requests.
  const answerUser = (route) =>
    route.fulfill({
      status: world.tokenRefused ? 401 : 200,
      headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-expose-headers": "x-oauth-scopes", "x-oauth-scopes": "read:user, repo" },
      json: world.tokenRefused ? { message: "Bad credentials" } : { login: "me" },
    });
  await ctx.route(`${API}/user`, answerUser);
  await ctx.route(`${DOTCOM_API}/user`, (route) => route.fulfill({ headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" }, json: { login: "octo" } }));
  const dismissed = (repo, number, title) => ({ repo, number, title, author: "dave", approvedSha: "old1", headSha: "new1", approvedAt: ago(60), dismissedAt: ago(5) });
  await setToken("");
  world.dismissed = [dismissed("acme/web", 41, "Bump SDK")];
  await poll();
  const gh = await ctx.newPage();
  const openPanel = async () => {
    await gh.goto(`${ACME}/pulls/authored`);
    await gh.click("[data-ghc-threads='reapprove'] a");
    await gh.waitForSelector("#ghc-threads-panel .ghc-tp-row");
    await gh.waitForTimeout(700);
  };
  const note = () =>
    gh.evaluate(() => {
      const p = document.querySelector("#ghc-threads-panel .ghc-token-note");
      return p && { text: p.innerText.replace(/\s+/g, " "), warn: p.classList.contains("ghc-token-warn"), button: p.querySelector("button")?.innerText };
    });
  const panelText = () => gh.locator("#ghc-threads-panel").innerText({ timeout: 2000 }).catch(() => "");
  const barState = async () => {
    await gh.goto(`${ACME}/pulls/authored`);
    await gh.waitForTimeout(1200);
    return gh.evaluate(() => {
      const b = document.querySelector("#ghc-bar");
      return b && !b.hidden ? { text: b.innerText.replace(/\s+/g, " "), error: b.classList.contains("ghc-error"), buttons: [...b.querySelectorAll("button.ghc-token")].map((x) => x.innerText) } : null;
    });
  };
  // The options page a button opens, once it has checked the token.
  const follow = async (selector, shot) => {
    const [opened] = await Promise.all([ctx.waitForEvent("page"), gh.click(selector)]);
    await opened.waitForSelector(".source.wanted");
    for (let i = 0; i < 50 && /^Checking/.test((await opened.textContent(".source.wanted .token-state")) || ""); i++) await opened.waitForTimeout(100);
    await opened.waitForTimeout(500);
    const out = { url: opened.url(), focused: await opened.evaluate(() => document.activeElement.matches(".source.extra .token")), state: await opened.textContent(".source.wanted .token-state") };
    if (shot) await opened.screenshot({ path: path.join(OUT, shot) });
    return { ...out, page: opened };
  };

  await openPanel();
  let n = await note();
  check("the Re-review panel says how to see the files changed, as a hint and not a warning", n && !n.warn && /files changed/.test(n.text) && n.button === "Add a token", n);
  await gh.screenshot({ path: path.join(OUT, "host-7-add-token.png") });
  let to = await follow("#ghc-threads-panel .ghc-token");
  check("its button opens the options at that GitHub's token box", to.url === `${optionsUrl}#token=acme.ghe.com` && to.focused, to.url);
  await to.page.fill(".source.extra .token", "acme-token");
  await to.page.waitForSelector("#status:text('Saved')");
  await to.page.close({ runBeforeUnload: true });
  await poll();
  const since = (await stored())["reApprove@acme.ghe.com"]?.items?.[0]?.since;
  check("with the token, the files changed since my approval are known, from GitHub's pages plus the API", since?.files === 1, (await stored())["reApprove@acme.ghe.com"]);
  await gh.waitForTimeout(800);
  let panel = await panelText();
  check("the panel shows it, and the note is gone", /1 file changed/.test(panel) && !(await note()), panel);
  await gh.screenshot({ path: path.join(OUT, "host-8-token-works.png") });

  console.log("\nA token GitHub doesn't accept any more");
  world.tokenRefused = true;
  await poll();
  await openPanel();
  n = await note();
  check("a warning says the token isn't accepted, with \"Check token\"", n?.warn && /doesn't accept your token/.test(n.text) && n.button === "Check token", n);
  check("no red bar: everything else still comes from GitHub's pages", !(await gh.isVisible("#ghc-bar")), await panelText());
  await gh.screenshot({ path: path.join(OUT, "host-9-token-refused.png") });
  to = await follow("#ghc-threads-panel .ghc-token", "host-10-options-refused.png");
  check("\"Check token\" opens the options, which say the same", to.focused && /doesn't accept this token/.test(to.state), to.state);
  await to.page.close();
  delete world.tokenRefused;

  console.log("\nA token without single sign-on for one organization");
  world.dismissed = [dismissed("acme/web", 41, "Bump SDK"), dismissed("acme-secure/vault", 42, "Rotate keys")];
  world.ssoBlocked = ["acme-secure/vault#42"];
  await poll();
  await openPanel();
  n = await note();
  panel = await panelText();
  check("a warning counts the PR the token can't read", n?.warn && /can't read one of these PRs/.test(n.text) && /SSO/.test(n.text) && n.button === "Check token", n);
  check("the other PR still shows its files", /1 file changed/.test(panel), panel);
  await gh.screenshot({ path: path.join(OUT, "host-11-token-sso.png") });
  to = await follow("#ghc-threads-panel .ghc-token", "host-12-options-sso.png");
  check("the options don't just say \"Works\": they point at single sign-on", /can't read a PR/.test(to.state) && /Configure SSO/.test(to.state), to.state);
  await to.page.close();
  delete world.ssoBlocked;
  world.unindexed = ["acme-secure/vault#42"];
  await poll();
  await openPanel();
  check("a PR the API's search merely hasn't caught up on is no reason to warn", !(await note()), await note());
  delete world.unindexed;

  console.log("\nGitHub's pages can't be read");
  world.pageData = false;
  await setToken("");
  await poll();
  let bar = await barState();
  check("no token: the red bar says a token works as a backup, with \"Add a token\"", bar?.error && /A token works as a backup/.test(bar.text) && JSON.stringify(bar.buttons) === '["Add a token"]', bar);
  await gh.screenshot({ path: path.join(OUT, "host-13-bar-add-token.png") });
  await gh.click("[data-ghc-threads='reapprove'] a");
  await gh.waitForSelector("#ghc-threads-panel .ghc-tp-error");
  panel = await panelText();
  check("the panel says it once, with one button and no second note", (await gh.locator("#ghc-threads-panel .ghc-token").count()) === 1 && !(await note()), panel);
  await gh.screenshot({ path: path.join(OUT, "host-14-panel-error.png") });
  await setToken("acme-token");
  world.tokenRefused = true;
  await poll();
  bar = await barState();
  check("a refused token: the bar says it didn't work either, with \"Check token\"", bar?.error && /your token didn't work either/.test(bar.text) && JSON.stringify(bar.buttons) === '["Check token"]', bar);
  await gh.screenshot({ path: path.join(OUT, "host-15-bar-check-token.png") });
  to = await follow("#ghc-bar .ghc-token");
  check("its button opens the options at the token box", to.focused && to.url === `${optionsUrl}#token=acme.ghe.com`, to.url);
  await to.page.close();
  delete world.tokenRefused;
  world.apiDown = true;
  await poll();
  bar = await barState();
  check("an API that is down isn't blamed on the token: no button", bar?.error && /500/.test(bar.text) && bar.buttons.length === 0, bar);
  delete world.apiDown;
  delete world.pageData;
  await poll();
  check("readable again: the bar is gone", !(await barState()), await barState());
  await gh.close();
  await ctx.unroute(`${API}/user`, answerUser);
  world.dismissed = [];
  await poll();

  console.log("\nAn options page left open, while settings change elsewhere");
  await page.reload();
  await page.waitForTimeout(500);
  await page.focus(".source.extra .token");
  await setToken("newer-token");
  await page.dispatchEvent(".source.extra .token", "change"); // as when it loses focus with nothing typed
  await page.waitForTimeout(800);
  check("it doesn't write its old values over the newer ones", (await stored()).sources[1].token === "newer-token", (await stored()).sources);
  await setToken("acme-token");

  console.log("\nClosing the tab right after typing");
  const typing = await ctx.newPage();
  await typing.goto(optionsUrl);
  await typing.waitForTimeout(500);
  await typing.locator("#repos").pressSequentially("acme/app: alice");
  await typing.close({ runBeforeUnload: true });
  await new Promise((r) => setTimeout(r, 800));
  check("what was typed is saved", JSON.stringify((await stored()).repoContributors) === '{"acme/app":["alice"]}', (await stored()).repoContributors);

  console.log("\nSwitching one off and on again");
  const save = () => page.waitForTimeout(1000); // saves by itself
  await page.reload();
  await page.uncheck(".source.extra .enabled");
  await save();
  let off = await stored();
  check("off: its token and data are kept", off.sources[1].enabled === false && off.sources[1].token === "acme-token" && off["authored@acme.ghe.com"]?.items?.length === 1, off.sources);
  check("off: no page scripts there", JSON.stringify(await registered()) === everywhere(ACME), await registered());
  check("off: nothing is drawn there, and visiting doesn't switch it on", !(await visit(ACME)).on && (await stored()).sources[1].enabled === false, (await stored()).sources);
  world.mine[0].comments.push({ author: "bob", at: ago(40) });
  const at = off["authored@acme.ghe.com"].at;
  const quiet = await poll();
  check("off: not read and not notified", (await stored())["authored@acme.ghe.com"].at === at && quiet.length === 0, { quiet });
  await page.reload();
  check("off: the options page says so", /acme\.ghe\.com: Switched off/.test(await page.textContent("#dataStatus")), await page.textContent("#dataStatus"));
  await page.screenshot({ path: path.join(OUT, "host-6-switched-off.png"), fullPage: true });
  await page.check(".source.extra .enabled");
  await save();
  const replay = await poll();
  check("on again: runs there, and what happened meanwhile isn't replayed", JSON.stringify(await registered()) === both && replay.length === 0, { replay });
  await page.uncheck("#defaultSource .enabled");
  await page.uncheck(".source.extra .enabled");
  await save();
  await poll();
  check("both off: nothing runs on either", JSON.stringify(await registered()) === everywhere(ACME, DOTCOM) && !(await visit(ACME)).on && !(await visit(DOTCOM)).on, await registered());
  await page.check("#defaultSource .enabled");
  await page.check(".source.extra .enabled");
  await save();
  check("both back on", JSON.stringify(await registered()) === both, await registered());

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
  check("the old GitHub and its token are in the list, next to github.com, both switched on", list(s.sources) === list([{ host: "github.com", token: "", enabled: true }, { host: "acme.ghe.com", token: "acme-token", enabled: true }]), s.sources);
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
  await page.check("#defaultSource .enabled");
  let asked = "";
  page.once("dialog", (d) => ((asked = d.message()), d.dismiss()));
  await page.click(".source.extra .remove");
  await page.waitForTimeout(500);
  check("Remove asks first when a token would be lost; saying no keeps it", /token/.test(asked) && (await entry()).length === 1 && (await stored()).sources.length === 2, asked);
  page.once("dialog", (d) => d.accept());
  await page.click(".source.extra .remove");
  await page.waitForTimeout(1200);
  s = await stored();
  check("only github.com is left", list(s.sources) === list([{ host: "github.com", token: "", enabled: true }]), s.sources);
  check("its row is gone", (await entry()).length === 0, await entry());
  const left = Object.keys(s).filter((k) => k.endsWith("@acme.ghe.com"));
  check("and its data is gone", left.length === 0, left);
  v = await visit(ACME);
  s = await stored();
  check("visiting it again brings it back, without the old token", v.on && list(s.sources) === list([{ host: "github.com", token: "", enabled: true }, { host: "acme.ghe.com", token: "", enabled: true }]), s.sources);
} finally {
  await ctx.close();
  server.close();
  fs.rmSync(profile, { recursive: true, force: true });
}
console.log(`\n${results.length - failed}/${results.length} checks passed. Screenshots: ${path.join(OUT, "host-*.png")}`);
process.exit(failed ? 1 : 0);
