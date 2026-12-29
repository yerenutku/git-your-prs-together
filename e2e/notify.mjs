// Notifications and "your turn" marks, end to end, against a fake GitHub (e2e/fake-github.mjs).
// Loads this folder unpacked into a fresh Chromium profile (no sign-in needed), plays a story step by step
// (someone comments on my PR, someone replies to me, my PR becomes ready, a re-review is needed, I opt out…)
// and checks which desktop notifications the extension shows and what it draws on the PR pages.
// The story runs twice: with the data from GitHub's pages and the browser's sign-in ("session", no token),
// and signed out with a token ("token": the API fallback).
//
//   npm run e2e:notify
//   npm run e2e:notify -- session    # one source only
//   HEADED=1 npm run e2e:notify     # watch it
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { CWS_ID, OUT, storeCopy, useHost, extensionWorker } from "./config.mjs";
import { API, DOTCOM, DOTCOM_API, NO_NETWORK, WEB, fulfill, serve } from "./fake-github.mjs";

const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
const ME = "me";
const MODES = process.argv.slice(2).length ? process.argv.slice(2) : ["session", "token"];
const results = [];
let failed = 0;
let mode = "";
function check(step, what, ok, detail) {
  results.push({ mode, step, what, ok: !!ok, ...(ok ? {} : { detail }) });
  if (!ok) failed++;
  console.log(`${ok ? "  ✓" : "  ✗"} ${what}${ok ? "" : `\n      ${JSON.stringify(detail)}`}`);
}
fs.mkdirSync(OUT, { recursive: true });
for (mode of MODES) {
  console.log(`\n===== ${mode === "session" ? "Session: GitHub's page data, browser signed in, no token" : "Token: GitHub's page data unavailable, API with a token"} =====`);
  await story(mode);
}
console.log(`\n${results.length - failed}/${results.length} checks passed. Screenshots: ${path.join(OUT, "notify-*.png")}`);
fs.writeFileSync(path.join(OUT, "notify.json"), JSON.stringify(results, null, 2));
process.exit(failed ? 1 : 0);

async function story(mode) {
let world = {
  pageData: mode === "session", // token run: signed in, but GitHub's page data can't be read, so the token takes over
  me: ME,
  // Before the extension is installed: an old comment (history) and one from 2 minutes ago (news).
  mine: [{ repo: "acme/app", number: 11, title: "Add login screen", headSha: "aaa1", checks: "PENDING", mergeState: "BLOCKED", comments: [{ author: "olga", at: ago(24 * 60) }, { author: "sa-snyk", at: ago(2) }], threads: [], reviews: [] }],
  theirs: [
    { repo: "acme/api", number: 21, title: "Rate limit the token endpoint", author: "bob", comments: [], threads: [{ comments: [{ author: ME, at: ago(50) }] }] },
    { repo: "acme/app", number: 22, title: "Update SKILL.md", author: "randy", unsearchable: true, comments: [{ author: "randy", at: ago(30) }], threads: [] },
    // Merged, with a reply I never read: only listed when My threads shows closed PRs too.
    { repo: "acme/api", number: 23, title: "Old merged change", author: "frank", state: "MERGED", comments: [{ author: ME, at: ago(45) }, { author: "frank", at: ago(40), body: "@me merged" }], threads: [] },
  ],
  reRequested: [],
  dismissed: [],
};
const mine = (n) => world.mine.find((p) => p.number === n);
const theirs = (n) => world.theirs.find((p) => p.number === n);

const server = await serve(() => world);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ghc-notify-"));
const ext = fs.mkdtempSync(path.join(os.tmpdir(), "ghc-notify-ext-"));
storeCopy(ext); // as installed from the Chrome Web Store
const shot = (name) => path.join(OUT, `notify-${mode}-${name}.png`);
const ctx = await chromium.launchPersistentContext(profile, {
  channel: "chromium",
  headless: process.env.HEADED !== "1",
  viewport: { width: 1280, height: 800 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, NO_NETWORK],
});

// Pages (and the content scripts' own fetches) go to the fake GitHub too.
const routed = []; // URLs the pages (and their content scripts) asked for
for (const origin of [WEB, DOTCOM]) {
  await ctx.route(`${origin}/**`, async (route) => {
    routed.push(route.request().url());
    await fulfill(route, world);
  });
}

try {
  const sw = await extensionWorker(ctx);
  const extId = new URL(sw.url()).host;

  // In the service worker: GitHub calls go to the fake server, notifications are recorded instead of shown,
  // no background polling (each step polls once, explicitly).
  await sw.evaluate(
    async ({ port, hosts, token }) => {
      const realFetch = self.fetch.bind(self);
      self.fetch = (input, init = {}) => {
        const url = typeof input === "string" ? input : input.url;
        if (hosts.some((h) => url.startsWith(h + "/"))) return realFetch(`http://127.0.0.1:${port}/${encodeURIComponent(url)}`, { ...init, credentials: "omit" });
        return realFetch(input, init);
      };
      self.__notes = [];
      const record = async (id, opts) => (self.__notes.push({ id, ...opts }), id);
      try {
        chrome.notifications.create = record;
      } catch {}
      if (chrome.notifications.create !== record) Object.defineProperty(chrome.notifications, "create", { value: record });
      await chrome.alarms.clearAll();
      if (token) await chrome.storage.local.set({ sources: [{ host: "acme.ghe.com", token }] });
    },
    { port: server.port, hosts: [WEB, API, DOTCOM, DOTCOM_API], token: mode === "token" ? "fake-token" : null }
  );
  await useHost(sw, WEB);

  // One poll of the extension; returns the notifications it showed: [{ title, message, context, url }]
  async function poll() {
    return sw.evaluate(async () => {
      self.__notes = [];
      await refresh(true);
      const { notifUrls = {} } = await chrome.storage.session.get("notifUrls");
      return self.__notes.map((n) => ({ title: n.title, message: n.message, context: n.contextMessage, url: notifUrls[n.id] }));
    });
  }
  async function step(name, change, expect) {
    console.log(`\n${name}`);
    change?.();
    const notes = await poll();
    expect(notes);
    return notes;
  }
  const one = (notes, title, extra = {}) => notes.length === 1 && notes[0].title.includes(title) && Object.entries(extra).every(([k, v]) => String(notes[0][k] || "").includes(v));
  const none = (notes) => notes.length === 0;
  const fits = (notes) => notes.every((x) => x.title.length <= 40 && /\n\S+#\d+$/.test(x.message)); // one line on macOS; PR in the body

  // Change the notification options the way a person does: on the options page, which saves by itself.
  async function setOption(id, on) {
    const p = await ctx.newPage();
    await p.goto(`chrome-extension://${extId}/options.html`);
    await p.waitForFunction(() => document.querySelector(".source.extra .host")?.value);
    await p.setChecked(`#${id}`, on);
    await p.waitForSelector("#status:text('Saved')");
    await p.close();
  }

  // ---- the story ----

  await step("1. First run after install", null, (n) =>
    check(1, "nothing old is replayed, but the comment from 2 minutes ago is news", one(n, "sa-snyk commented on your PR", { context: "acme/app#11" }), n)
  );

  await step(
    "2. Alice comments on my PR",
    () => mine(11).comments.push({ author: "alice", at: ago(1) }),
    (n) => check(2, "\"alice commented on your PR\", opens the comment", one(n, "alice commented on your PR", { context: "acme/app#11", url: "issuecomment-" }), n)
  );

  await step(
    "3. A bot comments on my PR",
    () => mine(11).comments.push({ author: "sonar[bot]", at: ago(0.5) }),
    (n) => check(3, "bots in the conversation don't notify", none(n), n)
  );

  await step(
    "4. Bob replies to my comment on his PR",
    () => theirs(21).threads[0].comments.push({ author: "bob", at: ago(0.5) }),
    (n) => check(4, "\"bob replied to you\", opens the reply", one(n, "bob replied to you", { context: "acme/api#21", url: "discussion_r" }), n)
  );

  // GitHub's commenter: search never returns #22. I open it in the browser and comment; then Randy answers.
  const opened = await ctx.newPage();
  await opened.goto(`${WEB}/acme/app/pull/22`);
  await opened.waitForTimeout(500);
  await opened.close();
  await step(
    "4b. I comment on Randy's PR, which GitHub's search doesn't find",
    () => theirs(22).comments.push({ author: ME, at: ago(0), body: "Looks good overall.\r\nCould you also **document** the install step?" }), // after I opened it
    (n) => check(4, "my own comment doesn't notify", none(n), n)
  );
  await step(
    "4c. Randy comments on the PR, not to me",
    () => theirs(22).comments.push({ author: "randy", at: ago(0), body: "Rebased on main, ready for QA." }),
    (n) => check(4, "a comment in the conversation that isn't for me doesn't notify", none(n), n)
  );
  await step(
    "4d. Randy quotes my comment and answers",
    () => theirs(22).comments.push({ author: "randy", at: ago(0), body: "> Could you also **document** the install step?\r\n\r\nDone." }),
    (n) => {
      check(4, "\"randy replied to you\", although search doesn't list the PR", one(n, "randy replied", { context: "acme/app#22" }), n);
      check(4, "the title fits on one line and the body names the PR (\"Update SKILL.md\" + \"app#22\")", fits(n) && n[0]?.message === "Update SKILL.md\napp#22", n);
    }
  );
  await step(
    "4e. Olga mentions me there",
    () => theirs(22).comments.push({ author: "olga", at: ago(0), body: "cc @Me, please have a look" }),
    (n) => check(4, "\"olga mentioned you\": a mention is for me", one(n, "olga mentioned you", { context: "acme/app#22", url: "issuecomment-" }), n)
  );
  const judged = await sw.evaluate(() => {
    const toMe = addressedTo("some-one", ["Short\n> quoted from olga earlier\nWhy is the cache cleared here? It looks odd."]);
    const yes = ["@some-one done", "(@Some-One)", "> Why is the cache cleared here?\n\nRace.", "> Short\nok", ">Why is the cache cleared here? It looks odd.\r\nyes"];
    const no = ["", "LGTM", "@some-one-else done", "@some-one/team", "mail x@some-one", "`@some-one`", "```\n@some-one\n```", "> quoted from olga earlier\nyes", "> odd.\nhm", "> > Why is the cache cleared here?\n> Race.\n\nAgreed", "> @some-one can you check\n\nI will"];
    const how = [toMe("@some-one done"), toMe("> Why is the cache cleared here?\n\nRace."), toMe("> Why is the cache cleared here?\n\n@some-one a race")].join();
    return { missed: yes.filter((b) => !toMe(b)), wrong: no.filter(toMe), how };
  });
  check(4, "mentions and quotes of me are told apart from other people's", !judged.missed.length && !judged.wrong.length && judged.how === "mention,quote,quote", judged);
  const reread = await ctx.newPage(); // I read Randy's answer
  await reread.goto(`${WEB}/acme/app/pull/22`);
  await reread.waitForTimeout(500);
  await reread.close();

  await step(
    "4f. Randy comments on the PR once more",
    () => theirs(22).comments.push({ author: "randy", at: new Date().toISOString(), body: "CI is green again." }),
    (n) => check(4, "still no notification for a comment that isn't for me", none(n), n)
  );

  await step(
    "5. I answer the comments and my PR becomes ready to merge",
    () => {
      mine(11).comments.push({ author: ME, at: ago(0.4) }); // a PR with unanswered comments is never ready
      Object.assign(mine(11), { checks: "SUCCESS", mergeState: "CLEAN", reviewDecision: "APPROVED" });
    },
    (n) => check(5, "\"Your PR is ready to merge\" (checks passed folded into it)", one(n, "ready to merge", { context: "acme/app#11" }), n)
  );

  await step("6. Nothing changes", null, (n) => check(6, "nothing is notified twice", none(n), n));

  await step(
    "7. Carol asks me to re-review",
    () => world.reRequested.push({ repo: "acme/web", number: 31, title: "New checkout flow", author: "carol", requestedAt: ago(0.5), requestedBy: "carol" }),
    (n) => check(7, "\"carol asks for your re-review\", opens Files changed", one(n, "carol asks for your re-review", { context: "acme/web#31", url: "/files" }), n)
  );

  await step(
    "8. A push dismisses my approval",
    () => world.dismissed.push({ repo: "acme/web", number: 41, title: "Bump SDK", author: "dave", approvedSha: "old1", headSha: "new1", approvedAt: ago(60), dismissedAt: ago(0.5) }),
    // Only the API knows which commit I approved; GitHub's page data doesn't, so the session opens Files changed.
    (n) => check(8, `"Your approval was dismissed", opens ${mode === "token" ? "the changes since my approval" : "Files changed"}`, one(n, "approval was dismissed", { context: "acme/web#41", url: mode === "token" ? "/files/old1..new1" : "/pull/41/files" }), n)
  );

  console.log("\n9. Opting out and in (options page)");
  await setOption("nThreads", false);
  await step(
    "9a. Bob replies again, threads switched off",
    () => theirs(21).threads[0].comments.push({ author: "bob", at: ago(0.2) }),
    (n) => check(9, "no notification while \"thread I'm following\" is off", none(n), n)
  );
  await setOption("nThreads", true);
  await step("9b. Switched back on", null, (n) => check(9, "turning it on doesn't replay the reply missed while off", none(n), n));
  await step(
    "9c. Bob replies once more",
    () => theirs(21).threads[0].comments.push({ author: "bob", at: ago(0.1) }),
    (n) => check(9, "notifies again once switched on", one(n, "bob replied"), n)
  );

  for (const [id, label, change] of [
    ["nAttention", "a comment on my PR", () => mine(11).comments.push({ author: "alice", at: ago(0.05) })],
    ["nReady", "a PR becoming ready (\"checks passed\" still comes, it's part of \"needs attention\")", () => world.mine.push({ repo: "acme/app", number: 12, title: "Fix typo", headSha: "bbb1", checks: "SUCCESS", mergeState: "CLEAN", reviewDecision: "APPROVED", comments: [], threads: [], reviews: [{ id: "121", state: "APPROVED", author: "alice", at: ago(0.05), body: "LGTM" }] })],
    ["nReReview", "a re-review request", () => world.reRequested.push({ repo: "acme/web", number: 32, title: "Refactor cart", author: "carol", requestedAt: ago(0.05) })],
  ]) {
    await setOption(id, false);
    const allowed = id === "nReady" ? (n) => n.every((x) => !/ready to merge/.test(x.title)) : none;
    await step(`9d. ${id} off: ${label}`, change, (n) => check(9, `no notification for ${label} while ${id} is off`, allowed(n), n));
    await setOption(id, true);
  }

  // ---- a second GitHub next to it ----
  console.log("\n9e. I also work on github.com, with the same repo and PR number there");
  world.dotcom = {
    pageData: world.pageData,
    me: ME,
    mine: [{ repo: "acme/app", number: 11, title: "Open source login", headSha: "ccc1", checks: "PENDING", mergeState: "BLOCKED", comments: [], threads: [], reviews: [] }],
  };
  if (mode === "token") await sw.evaluate(() => chrome.storage.local.set({ sources: GHHost.sources([{ host: "github.com", token: "dotcom-token" }, { host: "acme.ghe.com", token: "fake-token" }]) }));
  await step("9e. First poll of github.com", null, (n) => check(9, "nothing is replayed for either GitHub", none(n), n));
  await step(
    "9f. Gina comments on my github.com PR",
    () => world.dotcom.mine[0].comments.push({ author: "gina", at: ago(0.03) }),
    (n) => check(9, "notifies, and opens the comment on github.com", one(n, "gina commented on your PR", { context: "acme/app#11", url: "https://github.com/acme/app/pull/11#" }), n)
  );
  {
    const st = await sw.evaluate(() => chrome.storage.local.get(["authored@github.com", "authored@acme.ghe.com"]));
    const titles = Object.fromEntries(Object.entries(st).map(([k, v]) => [k, v.items.map((i) => i.title)]));
    check(9, "each GitHub's PRs are kept apart", JSON.stringify(titles["authored@github.com"]) === '["Open source login"]' && titles["authored@acme.ghe.com"].includes("Add login screen") && !titles["authored@acme.ghe.com"].includes("Open source login"), titles);
    const p = await ctx.newPage();
    await p.goto(`${DOTCOM}/pulls/authored`);
    await p.waitForSelector(".ghc-au-row", { timeout: 5000 }).catch(() => {});
    const rows = await p.locator(".ghc-au-row .ghc-side-title").allInnerTexts();
    await p.screenshot({ path: shot("0-dotcom") });
    check(9, "a github.com page lists only github.com's PRs", JSON.stringify(rows) === '["Open source login"]', rows);
    await p.close();
  }
  delete world.dotcom;
  await sw.evaluate(async (token) => {
    await chrome.storage.local.set({ sources: GHHost.sources(token ? [{ host: "acme.ghe.com", token }] : [{ host: "acme.ghe.com" }]) });
  }, mode === "token" ? "fake-token" : null);

  // ---- what stays on the page once the notification is gone ----
  console.log("\n10. On GitHub's PR pages, after the notifications are gone");
  mine(11).comments.push({ author: "erin", at: ago(0.02) }); // something new and unread on my PR
  theirs(21).threads[0].comments.push({ author: "bob", at: ago(0.02) }); // and a reply to me
  await poll();
  const page = await ctx.newPage();
  await page.goto(`${WEB}/pulls/authored`);
  const marks = async () => {
    await page.waitForTimeout(1500);
    return page.evaluate(() => {
      const t = (s) => document.querySelector(s)?.textContent.trim() || null;
      return {
        authoredCount: t(".ghc-au-count"),
        authoredHot: !!document.querySelector(".ghc-au-count.ghc-au-hot"),
        chip11: t("a[href$='/pull/11'] ~ .ghc-au-chip, li:has(a[href$='/pull/11']) .ghc-au-chip"),
        tip11: document.querySelector("li:has(a[href$='/pull/11']) .ghc-au-chip")?.title || null,
        sideRow11: t(".ghc-au-row[href*='/pull/11'] .ghc-au-state, .ghc-au-row[href*='app/pull/11'] .ghc-au-state"),
        merge11: !!document.querySelector("main li:has(a[href$='/pull/11']) .ghc-merge-btn"),
        threadsCount: (() => {
          const c = document.querySelector("[data-ghc-threads='threads'] .ghc-threads-count");
          return c && !c.hidden ? c.textContent : null;
        })(),
        threadsOpen: document.querySelector("[data-ghc-threads='threads'] .ghc-threads-open:not([hidden])")?.textContent || null,
        reReviewCount: (() => {
          const c = document.querySelector("[data-ghc-threads='reapprove'] .ghc-threads-count");
          return c && !c.hidden ? c.textContent : null;
        })(),
      };
    });
  };
  let m = await marks();
  await page.screenshot({ path: shot("1-unread") });
  check(10, "my PR #11 shows its unread comments in the list, and no Merge button while a comment is unanswered (GitHub says it's ready)", /^\d+ new comments?$/.test(m.chip11 || "") && !m.merge11, m);
  check(10, "the Authored count is red (something waits for me)", m.authoredHot, m);
  check(10, "\"My threads\" shows 1 PR with new replies", m.threadsCount === "1", m);
  check(10, "\"My threads\" counts the open PRs I take part in (2: bob's and Randy's, not the merged one)", m.threadsOpen === "2", m);
  // carol's two re-review requests (steps 7 and 9d) and the dismissed approval (step 8): what the notifications were about.
  check(10, "\"Re-review\" counts the 2 PRs I'm asked to review again and the 1 dismissed approval", m.reReviewCount === "3", m);
  // The "new comments" marks pulse a few times, then stay still, also after a reload.
  const anims = () =>
    page.evaluate(() =>
      [".ghc-au-count.ghc-au-hot", ".ghc-au-row-hot", ".ghc-au-row-hot .ghc-au-chip"].map((q) => {
        const e = document.querySelector(q);
        return e ? `${q}:${getComputedStyle(e).animationName}` : `${q}:missing`;
      })
    );
  const a0 = await anims();
  check(10, "the new-comment marks (count, row) pulse when the comment is new", a0.slice(0, 2).every((x) => !/:none$|missing/.test(x)), a0);
  await page.waitForTimeout(5000);
  const a1 = await anims();
  check(10, "…and are still after the pulses (about 4 s)", a1.every((x) => !/ghc-au-(badge|row|blink)$/.test(x)), a1);
  await page.reload();
  await page.waitForTimeout(1500);
  const a2 = await anims();
  check(10, "…and stay still on the next page load", a2.every((x) => !/ghc-au-(badge|row|blink)$/.test(x)), a2);

  // The poop and fan in the header.
  const drawing = () =>
    page.evaluate(() => {
      const t = document.querySelector("header .gypt-sticker");
      const logo = document.querySelector("header svg.octicon-mark-github").getBoundingClientRect();
      const r = t?.getBoundingClientRect();
      return t && {
        text: t.textContent,
        offCentre: Math.abs(r.y + r.height / 2 - (logo.y + logo.height / 2)),
        tallerThanLogo: r.height - logo.height,
        inPage: r.top >= 0,
        besideLogo: r.left >= logo.right,
        outsideLink: !t.closest("a"),
        stillCopy: getComputedStyle(t.parentElement, "::after").content,
        pill: getComputedStyle(t.querySelector(".gypt-name")).visibility,
        logoOnTop: !!document.elementFromPoint(logo.x + logo.width / 2, logo.y + logo.height / 2)?.closest("a"),
      };
    });
  const idle = await drawing();
  check(10, "the poop and fan sit beside GitHub's logo, outside its link (no GitHub tooltip on them), drawn once, the name pill hidden", idle?.inPage && idle.besideLogo && idle.outsideLink && idle.stillCopy === "none" && idle.logoOnTop && idle.pill === "hidden", idle);
  check(10, "they are the logo's size and level with it", idle?.offCentre <= 1.5 && idle.tallerThanLogo <= 2, idle);
  await page.reload();
  const flight = await page.waitForSelector(".gypt-flight", { state: "attached", timeout: 4000 }).then(
    (f) => f.evaluate((e) => ({ onTop: e.matches(":popover-open"), seconds: parseFloat(getComputedStyle(e).animationDuration), times: getComputedStyle(e).animationIterationCount, from: e.style.getPropertyValue("--gypt-from"), left: e.style.left })),
    () => null
  );
  // GitHub redraws its header right after loading: the flight must carry on
  await page.evaluate(() => document.querySelector("header").replaceWith(document.querySelector("header").cloneNode(true)));
  const stillFlying = await page.locator("body > .gypt-flight").count();
  // how fast the fan turns right now, in degrees a second
  const fanSpeed = () =>
    page.evaluate(async () => {
      const read = () => Number(document.querySelector("header .gypt-blades").style.transform.match(/-?[\d.]+/)?.[0] || 0);
      const a = read();
      const t = performance.now();
      await new Promise((ok) => setTimeout(ok, 150));
      return Math.round((((read() - a + 360) % 360) / (performance.now() - t)) * 1000);
    });
  const fanFlying = await fanSpeed();
  const landed = await page.waitForFunction(() => !document.querySelector(".gypt-flight") && !document.documentElement.matches(".gypt-flying"), null, { timeout: 6000 }).then(() => true, () => false);
  await page.waitForTimeout(1200);
  const fanSlowing = await fanSpeed();
  await page.waitForTimeout(2200);
  const fanStopped = await fanSpeed();
  check(10, "the fan spins as the poop comes in, then slows down to a stop", fanFlying > 0 && fanSlowing > 50 && fanSlowing < 650 && fanStopped === 0, { fanFlying, fanSlowing, fanStopped });
  check(10, "on a page load the poop flies in once from the screen's left edge, in front of everything, also when the header is redrawn meanwhile", flight?.onTop && flight.seconds === 1.4 && flight.times === "1" && flight.from === `-${flight.left}` && stillFlying === 1 && landed && !(await page.locator(".gypt-flight").count()), { flight, stillFlying, landed });
  await page.hover("header .gypt-sticker");
  const hoverStart = await fanSpeed();
  await page.waitForTimeout(1500);
  const hoverFull = await fanSpeed();
  const hovered = await drawing();
  await page.screenshot({ path: shot("1b-name-pill") });
  check(10, "hovering them shows the \"Git Your PRs Together\" pill", hovered.pill === "visible" && hovered.text === "Git Your PRs Together", hovered);
  await page.mouse.move(700, 500);
  await page.waitForTimeout(500);
  const left = await fanSpeed();
  await page.waitForTimeout(2200);
  const rest = await fanSpeed();
  check(10, "on hover the fan winds up from slow to fast, and slows to a stop when the mouse leaves", hoverStart < 450 && hoverFull > 600 && left > 0 && left < hoverFull && rest === 0, { hoverStart, hoverFull, left, rest });

  // The gear in the pill opens the options page. The mouse goes there the way a person's does: down from the fan,
  // across the gap above the pill, then along it.
  const centre = (sel) => page.locator(sel).evaluate((e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  const fanAt = await centre("header .gypt-sticker");
  await page.mouse.move(fanAt.x, fanAt.y);
  await page.waitForTimeout(250);
  const gearAt = await centre("header .gypt-settings");
  await page.mouse.move(fanAt.x, gearAt.y, { steps: 12 });
  await page.mouse.move(gearAt.x, gearAt.y, { steps: 20 });
  await page.waitForTimeout(400);
  const onGear = await page.evaluate(() => ({
    pill: getComputedStyle(document.querySelector("header .gypt-name")).visibility,
    hit: ((r) => !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest(".gypt-settings"))(document.querySelector("header .gypt-settings").getBoundingClientRect()),
    label: document.querySelector("header .gypt-settings").getAttribute("aria-label"),
    text: document.querySelector("header .gypt-sticker").textContent,
  }));
  await page.screenshot({ path: shot("1c-settings-gear") });
  check(10, "the pill stays open while the mouse goes from the fan to its gear button, which is labelled and adds no text", onGear.pill === "visible" && onGear.hit && onGear.label === "Git Your PRs Together settings" && onGear.text === "Git Your PRs Together", onGear);
  const optionsUrl = `chrome-extension://${extId}/options.html`;
  const settingsTab = await Promise.all([ctx.waitForEvent("page", { timeout: 5000 }), page.mouse.click(gearAt.x, gearAt.y)]).then(([p]) => p, () => null);
  await settingsTab?.waitForLoadState();
  await settingsTab?.waitForSelector("#defaultSource").catch(() => {});
  if (settingsTab) await settingsTab.screenshot({ path: shot("1d-settings-opened") });
  // a second click brings that tab back rather than opening another
  const tabsBefore = ctx.pages().filter((p) => p.url().startsWith(optionsUrl)).length;
  await page.bringToFront();
  await page.hover("header .gypt-sticker");
  await page.click("header .gypt-settings");
  await page.waitForTimeout(1000);
  const tabsAfter = ctx.pages().filter((p) => p.url().startsWith(optionsUrl)).length;
  check(10, "clicking the gear opens the options page, and clicking it again brings that tab back instead of a second one", settingsTab?.url().startsWith(optionsUrl) && tabsBefore === 1 && tabsAfter === 1, { url: settingsTab?.url(), tabsBefore, tabsAfter });
  await settingsTab?.close();
  await page.bringToFront();
  await page.mouse.move(700, 500);


  await page.click("[data-ghc-threads='threads'] a, [data-ghc-threads='threads']");
  await page.waitForSelector("#ghc-threads-panel .ghc-tp-row");
  const panelText = await page.locator("#ghc-threads-panel").innerText();
  await page.screenshot({ path: shot("2-my-threads") });
  check(10, "the My threads panel lists bob's PR with a new reply", /Rate limit the token endpoint/.test(panelText) && /new repl/.test(panelText), panelText);
  check(10, "Randy's comment that isn't for me is listed as a new comment, not as a reply", /Update SKILL\.md[\s\S]*1 new comment\b/.test(panelText) && (panelText.match(/new repl/g) || []).length === 1, panelText);
  check(10, "My threads shows open PRs only by default (the merged one is hidden)", !/Old merged change/.test(panelText), panelText);
  await page.click("#ghc-threads-panel .ghc-tp-open-only");
  const allText = await page.locator("#ghc-threads-panel").innerText();
  const allCount = await page.locator("[data-ghc-threads='threads'] .ghc-threads-count").innerText();
  await page.screenshot({ path: shot("2b-my-threads-all") });
  check(10, "\"Show closed too\" lists the merged PR, and the tab counts its unread reply", /Old merged change/.test(allText) && /Merged/.test(allText) && allCount === "2", { allText, allCount });
  await page.click("#ghc-threads-panel .ghc-tp-open-only");
  check(10, "\"Open only\" hides it again", !/Old merged change/.test(await page.locator("#ghc-threads-panel").innerText()), null);
  await page.keyboard.press("Escape");

  // Opening a PR = I've looked: its marks go away.
  await page.goto(`${WEB}/acme/app/pull/11`);
  await page.goto(`${WEB}/acme/api/pull/21`);
  await page.goto(`${WEB}/acme/app/pull/12`); // and alice's "LGTM" on #12: an approval needs no answer, so #12 is ready
  await page.waitForTimeout(500);
  await page.goto(`${WEB}/pulls/authored`);
  m = await marks();
  await page.screenshot({ path: shot("3-after-opening") });
  check(10, "after opening #11, nothing on it is new any more, but erin's comment is unanswered: \"In progress\", no Merge button", m.chip11 === "In progress" && /\d+ comments? to answer/.test(m.tip11 || "") && !m.merge11 && !m.authoredHot, m);
  check(10, "after opening #21, My threads has nothing new", m.threadsCount === null, m);
  mine(11).comments.push({ author: ME, at: ago(0.01) }); // I answer erin
  await poll();
  await page.reload();
  m = await marks();
  check(10, "once I've answered, #11 is ready again: its Merge button, no label", !m.chip11 && m.merge11, m);

  // ---- Firefox containers: GitHub signed in only inside a container (Zen space), the background's requests aren't ----
  if (mode === "session") {
    console.log("\n10b. Signed in only in the GitHub tab (a Firefox container): the data comes through the tab");
    world.signedInInTabsOnly = true;
    await sw.evaluate(() => (self.__testTabRelay = true)); // the Firefox path, in Chromium
    await page.goto(`${WEB}/pulls/authored`);
    await page.waitForTimeout(500);
    routed.length = 0;
    await poll();
    const stored = () => sw.evaluate(() => GHHost.store("acme.ghe.com").get(["authored", "myThreads"]));
    let st = await stored();
    check("10b", "my PRs and threads still load, without an error", st.authored?.me === ME && !st.authored?.error && st.myThreads?.me === ME && st.authored.items.some((i) => i.number === 11), { me: st.authored?.me, error: st.authored?.error });
    check("10b", "…read through the open tab", routed.some((u) => u.includes("/pulls?q=")) && routed.some((u) => u.includes("/page_data/")), routed.slice(0, 5));

    console.log("\n10b2. …also through a tab without this version's page scripts (opened before an update)");
    await sw.evaluate(() => chrome.scripting.unregisterContentScripts({ ids: ["pages"] }));
    await page.goto(`${WEB}/pulls/authored`);
    await page.waitForTimeout(500);
    const bare = await page.evaluate(() => !document.querySelector("[data-ghc-threads], #ghc-bar"));
    await sw.evaluate(() => chrome.storage.local.remove("authored@acme.ghe.com"));
    routed.length = 0;
    await poll();
    st = await stored();
    check("10b2", "the tab has none of the extension's page scripts, and the data still loads through it", bare && st.authored?.me === ME && !st.authored?.error && routed.some((u) => u.includes("/pulls?q=")), { bare, me: st.authored?.me, error: st.authored?.error });
    await sw.evaluate(() => syncPageScripts());

    console.log("\n10c. …and no GitHub tab open: say how to fix it");
    await page.goto("about:blank");
    await poll();
    st = await stored();
    check("10c", "the error says to keep a GitHub tab open", /keep a GitHub tab open/.test(st.authored?.error || ""), st.authored?.error);
    check("10c", "the PRs from before stay listed", st.authored?.items?.some((i) => i.number === 11), st.authored?.items?.length);

    world.signedInInTabsOnly = false;
    await sw.evaluate(() => (self.__testTabRelay = false));
    await poll();
  }

  // ---- merging a ready PR from the dashboard (GitHub's page data: the session run only) ----
  if (mode === "session") {
    console.log("\n10d. A Merge button on my PRs that are ready to merge");
    world.mine.push(
      { repo: "acme/app", number: 13, title: "Half-done refactor", headSha: "ccc1", checks: "PENDING", mergeState: "BLOCKED", comments: [], threads: [], reviews: [] },
      { repo: "acme/queue", number: 14, title: "Queued repo change", headSha: "ddd1", checks: "SUCCESS", mergeState: "CLEAN", reviewDecision: "APPROVED", mergeQueue: true, comments: [], threads: [], reviews: [] }
    );
    world.merges = [];
    await poll();
    await page.goto(`${WEB}/pulls/authored`);
    await page.waitForSelector("main li:has(a[href$='/pull/12']) .ghc-merge-btn", { timeout: 5000 }).catch(() => {});
    const btns = await page.evaluate(() => ({
      list: [...document.querySelectorAll("main li .ghc-merge-btn")].map((b) => b.closest("li").querySelector("a").getAttribute("href").split("/pull/")[1]).sort(),
      side: [...document.querySelectorAll(".ghc-au-li-ready .ghc-merge-btn")].map((b) => b.dataset.key).sort(),
    }));
    check("10d", "the ready PRs (#11, #12, #14) have a Merge button in GitHub's list, the one in progress (#13) has none", JSON.stringify(btns.list) === JSON.stringify(["11", "12", "14"]), btns);
    check("10d", "…and in the sidebar list", btns.side.length === 3 && btns.side.every((k) => /#(11|12|14)$/.test(k)), btns);
    const looks = await page.evaluate(() => {
      const row = (n) => document.querySelector(`main li:has(a[href$='/pull/${n}'])`);
      const side = (n) => document.querySelector(`.ghc-au-li-ready:has(a[href$='/pull/${n}'])`);
      const bg = (e) => e && getComputedStyle(e).backgroundColor;
      return {
        listChips: [12, 14].map((n) => row(n)?.querySelector(".ghc-au-chip")?.textContent || null),
        listGreen: [12, 14].map((n) => !!row(n)?.classList.contains("ghc-au-row-ready")),
        sideChips: [12, 14].map((n) => side(n)?.querySelector(".ghc-au-state")?.textContent || null),
        sideBg: bg(side(12)),
        button: bg(row(12)?.querySelector(".ghc-merge-btn")),
      };
    });
    check("10d", "a ready PR shows only the Merge button, no \"Ready to merge\" label (list and sidebar)", looks.listChips.every((c) => !c) && looks.sideChips.every((c) => !c), looks);
    check("10d", "…its row is green (list and sidebar), and the button is solid green", looks.listGreen.every(Boolean) && looks.sideBg === "rgb(218, 251, 225)" && looks.button === "rgb(31, 136, 61)", looks);
    await page.screenshot({ path: shot("4b-merge-buttons") });

    const pop = "#ghc-merge-pop";
    const openMerge = async (n) => {
      await page.click(`main li:has(a[href$='/pull/${n}']) .ghc-merge-btn`);
      await page.waitForSelector(pop);
      await page.waitForFunction(() => {
        const p = document.querySelector("#ghc-merge-pop");
        return p && (p.querySelector(".ghc-merge-confirm:not(:disabled)") || p.querySelector(".ghc-merge-error"));
      }, null, { timeout: 5000 }).catch(() => {});
      return page.evaluate(() => {
        const p = document.querySelector("#ghc-merge-pop");
        return p && {
          methods: [...p.querySelectorAll("select option")].map((o) => o.value),
          method: p.querySelector("select")?.value,
          title: p.querySelector(".ghc-merge-title")?.value,
          confirm: p.querySelector(".ghc-merge-confirm")?.textContent,
          into: p.querySelector(".ghc-merge-into")?.textContent,
          error: p.querySelector(".ghc-merge-error")?.textContent || null,
        };
      });
    };
    let box = await openMerge(12);
    await page.screenshot({ path: shot("5-merge-confirm") });
    check("10d", "clicking Merge asks first: GitHub's methods for the repo, its default (squash) chosen, GitHub's commit title", box?.method === "SQUASH" && JSON.stringify(box.methods) === '["SQUASH","MERGE"]' && box.title === "Fix typo (#12)" && box.confirm === "Confirm squash and merge" && /into main/.test(box.into), box);
    check("10d", "…without opening the PR, and nothing is merged yet", page.url().endsWith("/pulls/authored") && world.merges.length === 0, { url: page.url(), merges: world.merges });
    await page.click(`${pop} .ghc-merge-cancel`);
    check("10d", "Cancel closes it, nothing merged", !(await page.$(pop)) && world.merges.length === 0, world.merges);

    box = await openMerge(12);
    await page.selectOption(`${pop} select`, "MERGE");
    await page.waitForFunction(() => /^Merge pull request/.test(document.querySelector("#ghc-merge-pop .ghc-merge-title")?.value || ""), null, { timeout: 5000 }).catch(() => {});
    box = await page.evaluate(() => ({ title: document.querySelector("#ghc-merge-pop .ghc-merge-title").value, confirm: document.querySelector("#ghc-merge-pop .ghc-merge-confirm").textContent }));
    check("10d", "choosing \"Create a merge commit\" shows GitHub's merge-commit title", box.title === "Merge pull request #12 from acme/feature-12" && box.confirm === "Confirm merge", box);
    await page.click(`${pop} .ghc-merge-confirm`);
    await page.waitForSelector(`${pop} .ghc-merge-done`, { timeout: 5000 }).catch(() => {});
    const sent = world.merges[0];
    check(
      "10d",
      "Confirm merges it the way GitHub's merge box does (JSON, page nonce, method, title, message, author email)",
      world.merges.length === 1 && sent.pr === "acme/app#12" && /application\/json/.test(sent.contentType || "") && sent.body.mergeMethod === "MERGE" && sent.body.commitTitle === "Merge pull request #12 from acme/feature-12" && sent.body.commitMessage === "Fix typo" && sent.body.authorEmail === "me@acme.test" && sent.body.bypassBranchProtections === false,
      world.merges
    );
    await page.waitForFunction(() => !document.querySelector("main li:has(a[href$='/pull/12']) .ghc-merge-btn"), null, { timeout: 8000 }).catch(() => {});
    let st = await sw.evaluate(() => GHHost.store("acme.ghe.com").get("authored"));
    check("10d", "the extension refreshes: #12 is gone from my open PRs, though GitHub's search still lists it as open", !st.authored.items.some((i) => i.number === 12), st.authored.items.map((i) => i.number));
    await page.keyboard.press("Escape");

    console.log("\n10e. Safety: nothing is merged when something changed after the box opened");
    box = await openMerge(11);
    check("10e", "the method I used last in this repo (merge commit) is chosen", box?.method === "MERGE", box);
    mine(11).headSha = "aaa2"; // someone pushes while the box is open
    await page.click(`${pop} .ghc-merge-confirm`);
    await page.waitForSelector(`${pop} .ghc-merge-error`, { timeout: 5000 }).catch(() => {});
    let err = await page.locator(`${pop} .ghc-merge-error`).innerText().catch(() => "");
    check("10e", "new commits pushed meanwhile: not merged, it says so", /New commits/.test(err) && world.merges.length === 1, { err, merges: world.merges.length });
    await page.keyboard.press("Escape");

    mine(11).mergeError = "Repository rule violations found";
    box = await openMerge(11);
    await page.click(`${pop} .ghc-merge-confirm`);
    await page.waitForSelector(`${pop} .ghc-merge-error`, { timeout: 5000 }).catch(() => {});
    err = await page.locator(`${pop} .ghc-merge-error`).innerText().catch(() => "");
    await page.screenshot({ path: shot("6-merge-refused") });
    check("10e", "GitHub refuses: its reason is shown and the PR stays open", /Repository rule violations/.test(err) && world.mine.some((p) => p.number === 11), err);
    delete mine(11).mergeError;
    await page.keyboard.press("Escape");

    box = await openMerge(14);
    check("10e", "a repo that merges through a merge queue: says so, no Confirm button", /merge queue/.test(box?.error || "") && !box.confirm, box);
    await page.keyboard.press("Escape");
    check("10e", "nothing else was merged", world.merges.filter((m) => m.pr !== "acme/app#11").length === 1, world.merges);
    world.mine = world.mine.filter((p) => p.number !== 13 && p.number !== 14);

    console.log("\n10g. Asking for a rating in the store: once, after a merge, when used for a week");
    const merge = async (n) => {
      world.mine.push({ repo: "acme/app", number: n, title: `Ready ${n}`, headSha: `r${n}`, checks: "SUCCESS", mergeState: "CLEAN", reviewDecision: "APPROVED", comments: [], threads: [], reviews: [] });
      await poll();
      await page.goto(`${WEB}/pulls/authored`);
      await page.waitForSelector(`main li:has(a[href$='/pull/${n}']) .ghc-merge-btn`, { timeout: 5000 });
      await openMerge(n);
      await page.click(`${pop} .ghc-merge-confirm`);
      await page.waitForSelector(`${pop} .ghc-merge-done`, { timeout: 5000 });
    };
    const rating = "#ghc-rate";
    const asks = () => page.waitForSelector(rating, { timeout: 4500 }).then(() => true, () => false);
    const asking = () => sw.evaluate(() => chrome.storage.local.get(["usedSince", "rateAsked"]));
    const since = (days) => sw.evaluate((at) => chrome.storage.local.set({ usedSince: at }), Date.now() - days * 864e5);
    check("10g", "installing starts the week", Date.now() - (await asking()).usedSince < 10 * 60_000, await asking());
    await since(6);
    await merge(16);
    check("10g", "after 6 days a merge doesn't ask", !(await asks()) && !(await asking()).rateAsked, await asking());
    await since(8);
    await merge(17);
    check("10g", "not while the merge box still says it's merged", !(await page.$(rating)), null);
    const asked = await asks();
    const dialog = asked && (await page.evaluate(() => {
      const d = document.querySelector("#ghc-rate");
      const a = d.querySelector("a");
      const r = d.getBoundingClientRect();
      return { modal: d.matches(":modal"), box: !!document.querySelector("#ghc-merge-pop"), text: d.innerText, href: a.href, target: a.target, rel: a.rel, centred: Math.abs(r.left + r.right - innerWidth) < 20 && Math.abs(r.top + r.bottom - innerHeight) < 20 };
    }));
    await page.screenshot({ path: shot("7-rate") });
    check("10g", "after a week the next merge does, in a dialog in the middle once the merge box has closed", dialog && dialog.modal && dialog.centred && !dialog.box, dialog);
    check("10g", "its button opens the store's review page in a new tab, without saying which GitHub you came from", dialog && dialog.href === `https://chromewebstore.google.com/detail/${CWS_ID}/reviews` && dialog.target === "_blank" && /noreferrer/.test(dialog.rel) && /Chrome Web Store/.test(dialog.text), dialog);
    await page.click(`${rating} .ghc-rate-no`).catch(() => {});
    const gone = await page.waitForSelector(rating, { state: "detached", timeout: 2000 }).then(() => true, () => false);
    check("10g", "\"No thanks\" closes it", gone, null);
    await merge(18);
    check("10g", "it never asks again", !(await asks()), await asking());

    await sw.evaluate(() => chrome.storage.local.remove("rateAsked"));
    const opts = await ctx.newPage();
    await opts.goto(`chrome-extension://${extId}/options.html`);
    const link = opts.locator("#rate a");
    check("10g", "the options page links to the same review page", (await link.isVisible()) && (await link.getAttribute("href")) === dialog.href, await opts.innerHTML("#rate"));
    await link.evaluate((a) => (a.addEventListener("click", (e) => e.preventDefault()), a.click())); // no store in this test
    await opts.waitForTimeout(300);
    check("10g", "going there from the options counts as asked", !!(await asking()).rateAsked, await asking());
    await opts.close();
    world.mine = world.mine.filter((p) => ![16, 17, 18].includes(p.number));
    await poll();
  }

  // ---- GitHub's search lags behind a merge by minutes (seen on a real PR): only the PR's own data says it's merged ----
  console.log("\n10f. A PR merged on GitHub while GitHub's search still lists it as open");
  world.mine.push({ repo: "acme/app", number: 15, title: "Merged on GitHub", headSha: "eee1", checks: "SUCCESS", mergeState: "CLEAN", reviewDecision: "APPROVED", comments: [], threads: [], reviews: [] });
  await poll();
  let au = (await sw.evaluate(() => GHHost.store("acme.ghe.com").get("authored"))).authored;
  check("10f", "while open, #15 is one of my open PRs", au.items.some((i) => i.number === 15), au.items.map((i) => i.number));
  Object.assign(mine(15), { state: "MERGED", lagging: true });
  await poll();
  au = (await sw.evaluate(() => GHHost.store("acme.ghe.com").get("authored"))).authored;
  check(
    "10f",
    "merged, but GitHub's search still lists it: it leaves my open PRs, and isn't counted",
    !au.items.some((i) => i.number === 15) && au.closed?.includes("acme/app#15") && au.total === au.items.length,
    { items: au.items.map((i) => i.number), closed: au.closed, total: au.total }
  );
  await page.goto(`${WEB}/pulls/authored`);
  await page.waitForTimeout(1500);
  const lag = await page.evaluate(() => ({
    listed: !!document.querySelector("main li a[href$='/pull/15']"),
    button: !!document.querySelector("main li:has(a[href$='/pull/15']) .ghc-merge-btn, main li:has(a[href$='/pull/15']) .ghc-au-chip"),
    side: !!document.querySelector(".ghc-au-side a[href$='/pull/15']"),
    count: document.querySelector(".ghc-au-count")?.textContent.trim() || null,
  }));
  await page.screenshot({ path: shot("6b-merged-search-lags") });
  check(
    "10f",
    "on the page: GitHub's own (late) list still shows #15, but without a Merge button or state, it's not in the sidebar, and the count leaves it out",
    lag.listed && !lag.button && !lag.side && lag.count === String(au.items.length),
    { ...lag, open: au.items.length }
  );
  world.mine = world.mine.filter((p) => p.number !== 15);
  await poll();

  // ---- when the data can't be read, say so (instead of quietly showing nothing) ----
  if (mode === "session") {
    console.log("\n11. The organization's single sign-on expires");
    world.ssoExpired = true;
    await poll();
    await page.goto(`${WEB}/pulls/authored`);
    await page.waitForTimeout(1000);
    let bar = await page.locator("#ghc-bar").innerText().catch(() => "");
    await page.screenshot({ path: shot("4-sso-expired") });
    check(11, "the bar says single sign-on expired", /single sign-on expired/i.test(bar), bar);
    check(11, "and names the organization", /for Acme:/.test(bar), bar);

    console.log("\n11b. Signing in again clears it on the next page load (no waiting for the poll)");
    world.ssoExpired = false;
    await page.goto(`${WEB}/pulls/authored`);
    await page.waitForFunction(() => !/single sign-on/i.test(document.querySelector("#ghc-bar")?.innerText || ""), null, { timeout: 5000 }).catch(() => {});
    bar = await page.locator("#ghc-bar").innerText().catch(() => "");
    check("11b", "the error is gone", !/single sign-on/i.test(bar), bar);

    console.log("\n12. Signed out of GitHub, no token");
    world.ssoExpired = false;
    world.signedIn = false;
    await poll();
    await page.goto(`${WEB}/pulls/authored`); // lands on the sign-in page, where the bar says why
    await page.waitForTimeout(1000);
    bar = await page.locator("#ghc-bar").innerText().catch(() => "");
    check(12, "the bar says not signed in", /not signed in/i.test(bar), bar);
    world.signedIn = true;
  }
} finally {
  await ctx.close();
  server.close();
  fs.rmSync(profile, { recursive: true, force: true });
  fs.rmSync(ext, { recursive: true, force: true });
}
}
