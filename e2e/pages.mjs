// What the extension does on GitHub's pages beyond the notification story, against the fake GitHub:
//   autoviewed  "Files changed": files ticked as Viewed once read, the last ones on leaving, the page staying put,
//               the per-file "Auto" switch and the pause switch (content/autoviewed.js)
//   bar         the re-review bar at the bottom (content/statusbar.js)
//   counter     the count on "Review requests" and its +N / −N bubble (content/pulls.js)
//   repo        a repository's PR page: only that repo, with "All repos" (content/pulls.js)
//
//   npm run e2e:pages
//   npm run e2e:pages -- autoviewed bar   # some sections only
//   HEADED=1 npm run e2e:pages            # watch it
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { EXT, OUT, useHost } from "./config.mjs";
import { API, DOTCOM, DOTCOM_API, NO_NETWORK, WEB, diffId, fulfill, serve } from "./fake-github.mjs";

const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
let failed = 0;
let total = 0;
function check(what, ok, detail) {
  total++;
  if (!ok) failed++;
  console.log(`${ok ? "  ✓" : "  ✗"} ${what}${ok ? "" : `\n      ${JSON.stringify(detail)}`}`);
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
fs.mkdirSync(OUT, { recursive: true });
const shot = (name) => path.join(OUT, `pages-${name}.png`);

const world = { me: "me", mine: [], theirs: [], reRequested: [], dismissed: [] };
const server = await serve(() => world);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ghc-pages-"));
const ctx = await chromium.launchPersistentContext(profile, {
  channel: "chromium",
  headless: process.env.HEADED !== "1",
  viewport: { width: 1280, height: 800 },
  // A wheel turn scrolls at once: on Linux (CI) it is animated, and the extension's correction while a file collapses
  // cuts the animation short, which would make the "your own scrolling is kept" check depend on timing.
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, "--disable-smooth-scrolling", NO_NETWORK],
});
for (const origin of [WEB, DOTCOM]) await ctx.route(`${origin}/**`, (route) => fulfill(route, world));

let sw;
let extId;
const poll = () => sw.evaluate(() => refresh(true));
const stored = (key) => sw.evaluate((key) => GHHost.store("acme.ghe.com").get(key).then((s) => s[key]), key);

// ---------- Files changed ----------

const FILES = [
  { path: "src/a.ts", height: 300 },
  { path: "src/big.ts", height: 1500 }, // taller than the screen
  { path: "src/c.ts", height: 300, legacy: true }, // the older Viewed checkbox
  { path: "src/d.ts", height: 300 },
  { path: "src/e.ts", height: 200 },
  { path: "src/f.ts", height: 200 },
];
const [A, BIG, C, D, E, F] = FILES.map((f) => f.path);
const ALL = [A, BIG, C, D, E, F];
const card = (p) => `[id="${diffId(p)}"]`;

async function autoviewed() {
  console.log("\n===== Auto-mark files as Viewed =====");
  world.files = FILES;
  const page = await ctx.newPage();
  const settle = (ms = 1200) => page.waitForTimeout(ms);
  const ticked = () => page.evaluate(() => [...document.querySelectorAll(".file[data-viewed='true']")].map((c) => c.dataset.path));
  const tickLog = () => page.evaluate(() => JSON.parse(localStorage.getItem("fakeTicks") || "[]"));
  const waitTicked = (paths) =>
    page.waitForFunction((paths) => paths.every((p) => document.querySelector(`.file[data-path="${p}"]`)?.dataset.viewed === "true"), paths, { timeout: 8000 }).catch(() => {});
  const rect = (p) => page.$eval(card(p), (e) => e.getBoundingClientRect().toJSON());
  const scrollPos = () => page.evaluate(() => scrollY);
  const to = async (y) => {
    await page.evaluate((y) => scrollTo({ top: y, behavior: "instant" }), y);
    await page.waitForTimeout(130); // long enough for the extension to look
  };
  // Scroll so that a file's bottom edge is at this height of the screen (negative: just above it).
  const bottomAt = async (p, y) => to((await scrollPos()) + (await rect(p)).bottom - y);
  const read = async (p) => {
    // down a screen half at a time until the file's last line is in view, then past it
    while ((await rect(p)).bottom > 800) await to((await scrollPos()) + 400);
    await bottomAt(p, 400);
    await bottomAt(p, -20);
  };
  const open = async ({ pr = 11, tab = "files", keep = false } = {}) => {
    await page.goto(`${WEB}/blank`);
    if (!keep) await page.evaluate(() => localStorage.clear()); // what the fake GitHub remembers as Viewed
    await page.mouse.move(640, 400);
    await page.goto(`${WEB}/acme/app/pull/${pr}/${tab}`);
    await page.waitForSelector("#ghc-switch:not([hidden])");
    await page.waitForTimeout(600);
  };
  // Read to the end of the page: the files above the screen get ticked, the last three stay on it.
  const openAtEnd = async (before) => {
    await open();
    await before?.();
    const end = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
    for (let y = 300; y < end + 300; y += 300) await to(y);
    await waitTicked([A, BIG, C]);
    await settle(1500);
    await to(1e6);
    await settle(800);
  };

  console.log("\nA file is ticked once its top and bottom were on screen and it scrolled out of the top");
  await open();
  await settle();
  check("nothing is ticked just for being on screen", same(await ticked(), []), await ticked());
  await bottomAt(A, 150);
  await settle();
  check("…nor while part of it is still on screen", same(await ticked(), []), await ticked());
  await bottomAt(A, -20);
  await waitTicked([A]);
  await page.waitForSelector("#ghc-toast-layer .ghc-toast", { timeout: 5000 }).catch(() => {}); // once the page has settled
  const toast = await page.locator("#ghc-toast-layer .ghc-toast").allInnerTexts();
  check("scrolled out of the top: ticked, and only that file", same(await ticked(), [A]), await ticked());
  check("a short-lived note names the file", toast.length === 1 && /a\.ts/.test(toast[0]), toast);
  await settle();
  await read(BIG);
  await waitTicked([BIG]);
  check("a file taller than the screen counts once both ends were seen", same(await ticked(), [A, BIG]), await ticked());
  await settle();
  await read(C);
  await waitTicked([C]);
  check("GitHub's older Viewed checkbox is ticked too", same(await ticked(), [A, BIG, C]) && (await page.isChecked(`${card(C)} input.js-reviewed-checkbox`)), await ticked());
  await settle();
  await to(0);
  await page.click(`${card(A)} button.viewed`); // I un-tick it to look again
  await settle(600);
  await read(A);
  await settle();
  check("a file you un-tick yourself stays un-ticked", !(await ticked()).includes(A), await ticked());

  await open();
  await to(1e6);
  await settle(1500);
  check("jumping past files: only the one that was really seen, top to bottom, is ticked", same(await ticked(), [A]), await ticked());

  await open({ tab: "changes" });
  await bottomAt(A, -20);
  await waitTicked([A]);
  check("works on the newer /changes address too", same(await ticked(), [A]), await ticked());

  console.log("\nThe page stays put while a file collapses");
  const shiftOnTick = async (during) => {
    await open();
    await bottomAt(A, -20);
    const before = { top: (await rect(BIG)).top, y: await scrollPos(), height: (await rect(A)).height };
    await page.waitForFunction((s) => document.querySelector(s).dataset.viewed === "true", card(A), { timeout: 5000, polling: "raf" });
    await during?.();
    await settle(1500);
    const after = { top: (await rect(BIG)).top, y: await scrollPos(), height: (await rect(A)).height };
    return { before, after, moved: after.top - before.top, collapsed: before.height - after.height };
  };
  let s = await shiftOnTick();
  check("the file being read doesn't move when the one above collapses (and GitHub's own jump to it is undone)", s.collapsed > 250 && Math.abs(s.moved) <= 2 && s.after.y < s.before.y - 250, s);
  // The wheel turns after GitHub's jump to the ticked file, a frame later. A frame only shows the sum of all scrolling:
  // a wheel turn landing in the jump's own frame can't be told apart from it (and a wheel event's deltaY isn't how far
  // it scrolls, so the difference can't be made up afterwards). That one-frame race made this check fail at random.
  const afterJump = async () => {
    await page.waitForFunction((s) => document.querySelector(s).dataset.jumped === "true", card(A), { timeout: 5000, polling: "raf" });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  };
  s = await shiftOnTick(async () => {
    await afterJump();
    await page.mouse.wheel(0, 150);
  });
  check("your own scrolling meanwhile is kept", Math.abs(s.moved + 150) <= 3, s);
  await open();
  await page.click("#ghc-switch");
  await bottomAt(A, -20);
  const was = (await rect(BIG)).top;
  await page.$eval(`${card(A)} button.viewed`, (b) => b.click());
  await settle(500);
  const now = (await rect(BIG)).top;
  check("(without the extension correcting it, this page does jump)", Math.abs(now - was) > 30, { was, now });
  await page.click("#ghc-switch");

  console.log("\nThe last files are ticked on leaving");
  await open();
  await page.hover("#submit-review");
  await page.$eval("#submit-review", (b) => b.click());
  await settle();
  check("not at the end of the page: pointing at or clicking \"Submit review\" ticks nothing that's on screen", same(await ticked(), []), await ticked());

  await openAtEnd();
  check("at the end, the files still on screen wait while you read them", same(await ticked(), [A, BIG, C]), await ticked());
  await page.screenshot({ path: shot("1-end-of-files") });
  await page.hover("#submit-review");
  await waitTicked(ALL);
  check("pointing at the review button ticks them", same(await ticked(), ALL), await ticked());

  await openAtEnd();
  const atOnce = await page.evaluate(() => {
    document.querySelector("#submit-review").click();
    return [...document.querySelectorAll(".file[data-viewed='true']")].length;
  });
  check("clicking it (without hovering first) ticks them at once", atOnce === ALL.length, atOnce);

  await openAtEnd();
  await page.hover("#tab-commits");
  await waitTicked(ALL);
  check("pointing at another PR tab ticks them", same(await ticked(), ALL), await ticked());

  const lastThree = (log) => [D, E, F].every((p) => log.includes(`/acme/app/pull/11 ${p} on`));
  for (const [what, leave] of [
    ["clicking a PR tab", () => page.$eval("#tab-conversation", (a) => a.click())],
    ["clicking a link elsewhere", () => page.$eval("#elsewhere", (a) => a.click())],
    ["going to another address", () => page.goto(`${WEB}/acme/other`)],
  ]) {
    await openAtEnd();
    const url = page.url();
    await leave();
    await page.waitForURL((u) => u.href !== url);
    const log = await tickLog();
    check(`${what} ticks them before leaving`, lastThree(log), log);
  }

  // Headless Chromium never hides a tab, so say it is hidden inside the extension's own script world.
  await openAtEnd();
  const cdp = await ctx.newCDPSession(page);
  const worlds = [];
  cdp.on("Runtime.executionContextCreated", ({ context }) => worlds.push(context));
  await cdp.send("Runtime.enable");
  const own = worlds.find((w) => w.auxData?.type === "isolated" && w.name.startsWith("Git Your PRs Together"));
  if (own) {
    await cdp.send("Runtime.evaluate", {
      contextId: own.id,
      expression: 'Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange"))',
    });
  }
  await settle(300);
  check("switching to another browser tab ticks them", own && same(await ticked(), ALL), { world: !!own, ticked: await ticked() });
  await cdp.detach();

  await openAtEnd();
  await page.mouse.move(1, 400);
  await waitTicked(ALL);
  check("moving the mouse to the edge of the window ticks them", same(await ticked(), ALL), await ticked());

  console.log("\n\"Auto\" switch per file, remembered per PR");
  const switches = () =>
    page.evaluate(() =>
      [...document.querySelectorAll(".file")].map((c) => {
        const control = c.querySelector("label.js-reviewed-toggle, button.viewed");
        const t = control?.previousElementSibling;
        return t?.classList.contains("ghc-file-av") && t.dataset.file === c.id ? t.getAttribute("aria-checked") : null;
      })
    );
  const fileSwitch = (p) => `${card(p)} .ghc-file-av`;
  const isOn = (p) => page.getAttribute(fileSwitch(p), "aria-checked");
  await open();
  check("every file has one, left of its Viewed button, on", same(await switches(), ALL.map(() => "true")), await switches());
  await page.click(fileSwitch(A));
  await settle(300);
  let skip = await stored("autoViewedSkip");
  check("switching one off doesn't tick the file, and is stored for this PR", (await isOn(A)) === "false" && !(await ticked()).length && same(Object.keys(skip || {}), ["acme/app#11"]) && same(Object.keys(skip["acme/app#11"]), [diffId(A)]), { on: await isOn(A), skip });
  await page.screenshot({ path: shot("2-file-switch-off") });
  await read(A);
  await settle();
  await read(BIG);
  await waitTicked([BIG]);
  check("that file is not ticked when read, the others are", same(await ticked(), [BIG]), await ticked());
  await page.reload();
  await page.waitForSelector(".ghc-file-av");
  await settle(600);
  check("still off after a reload", (await isOn(A)) === "false" && (await isOn(BIG)) === "true", await switches());
  await openAtEnd(() => page.evaluate((s) => document.querySelector(s).click(), fileSwitch(E)));
  await page.$eval("#submit-review", (b) => b.click());
  check("a switched-off file isn't ticked on leaving either", same(await ticked(), [BIG, C, D, F]), await ticked());
  await open({ pr: 12 });
  const other = await isOn(A);
  await bottomAt(A, -20);
  await waitTicked([A]);
  check("the same file on another PR is still automatic", other === "true" && same(await ticked(), [A]), { other, ticked: await ticked() });
  await open();
  await page.click(fileSwitch(A));
  await page.click(fileSwitch(E));
  await settle(300);
  skip = await stored("autoViewedSkip");
  check("switched on again: forgotten from storage", same(skip, {}), skip);
  await bottomAt(A, -20);
  await waitTicked([A]);
  check("…and ticked when read", same(await ticked(), [A]), await ticked());
  world.files = FILES.map((f) => ({ ...f, noButton: true }));
  await open();
  check("no switch where GitHub offers no Viewed button", (await page.locator(".ghc-file-av").count()) === 0, await page.locator(".ghc-file-av").count());
  world.files = FILES;

  console.log("\nPause switch, and off entirely in the options");
  const pause = () => page.getAttribute("#ghc-switch", "aria-checked");
  await open();
  check("\"Files changed\" has a floating switch, on", (await page.isVisible("#ghc-switch")) && (await pause()) === "true", await pause());
  await page.goto(`${WEB}/acme/app/pull/11`);
  await settle(500);
  check("…hidden on the PR's other tabs", !(await page.isVisible("#ghc-switch")), null);
  await open();
  await page.click("#ghc-switch");
  await settle(600);
  check("clicking it pauses, and dims the per-file switches", (await pause()) === "false" && (await page.locator(".ghc-file-av.ghc-file-av-paused").count()) === ALL.length, await pause());
  await page.screenshot({ path: shot("3-paused") });
  await read(A);
  await settle();
  check("while paused nothing is ticked when read", same(await ticked(), []), await ticked());
  await to(1e6);
  await settle(600);
  await page.$eval("#submit-review", (b) => b.click());
  await settle(300);
  check("…nor on leaving", same(await ticked(), []), await ticked());
  await page.reload();
  await page.waitForSelector("#ghc-switch:not([hidden])");
  await settle(600);
  check("still paused after a reload", (await pause()) === "false", await pause());

  const options = await ctx.newPage();
  const openOptions = async () => {
    await options.goto(`chrome-extension://${extId}/options.html`);
    await options.waitForFunction(() => document.querySelector(".source.extra .host")?.value);
  };
  const setOption = async (on) => {
    await openOptions();
    await options.setChecked("#avEnabled", on);
    if (await options.locator("#save").count()) await options.click("#save"); // without a Save button it saves by itself
    await options.waitForSelector("#status:text('Saved')");
  };
  await openOptions();
  check("the options page shows it as off", !(await options.isChecked("#avEnabled")), null);
  await setOption(true);
  await open();
  await bottomAt(A, -20);
  await waitTicked([A]);
  check("switched on in the options: files are ticked again", (await pause()) === "true" && same(await ticked(), [A]), { pause: await pause(), ticked: await ticked() });
  await setOption(false);
  await open();
  await read(A);
  await settle();
  check("switched off in the options: nothing is ticked on any page", (await pause()) === "false" && same(await ticked(), []), { pause: await pause(), ticked: await ticked() });
  await page.click("#ghc-switch");
  await settle(300);
  await openOptions();
  check("resuming with the floating switch shows in the options too", await options.isChecked("#avEnabled"), null);
  await options.close();

  console.log("\n\"Uncheck all viewed\"");
  const resetAll = "#ghc-uncheck-all";
  await openAtEnd();
  await page.$eval("#submit-review", (b) => b.click()); // all of them ticked
  await settle(300);
  const label = await page.textContent(resetAll);
  check("\"Files changed\" has the button, bottom left", (await page.isVisible(resetAll)) && label === "Uncheck all viewed" && (await ticked()).length === ALL.length, { label, ticked: await ticked() });
  await page.click(resetAll);
  await settle(2000);
  check("it un-ticks every file, and none is ticked again just for being on screen", same(await ticked(), []), await ticked());
  await to(0);
  await read(A);
  await waitTicked([A]);
  check("a file read again is ticked again", same(await ticked(), [A]), await ticked());
  await page.goto(`${WEB}/acme/app/pull/11`);
  await settle(500);
  check("…hidden on the PR's other tabs", !(await page.isVisible(resetAll)), null);
  await page.close();
  delete world.files;
}

// ---------- the re-review bar ----------

async function bar() {
  console.log("\n===== Bottom bar: reviewed PRs with new commits =====");
  const pr = (repo, number, title, author, reviewedSha, headSha) => ({ repo, number, title, author, reviewedSha, headSha, requestedAt: ago(30) });
  world.reRequested = [
    pr("acme/web", 31, "New checkout flow", "carol", "old1", "new1"),
    pr("acme/api", 33, "Cache tokens", "bob", "old3", "new3"),
    pr("acme/api", 32, "Untouched since my review", "bob", "same2", "same2"),
  ];
  const page = await ctx.newPage();
  await page.emulateMedia({ reducedMotion: "reduce" }); // the bar bounces, which makes it hard to click
  const chips = (tab = page) =>
    tab.evaluate(() => {
      const b = document.querySelector("#ghc-bar");
      if (!b || b.hidden || !b.getClientRects().length) return null;
      return {
        label: b.querySelector("strong")?.textContent,
        items: [...b.querySelectorAll(".ghc-chip a")].map((a) => ({ text: a.textContent, href: a.getAttribute("href"), tip: a.title })),
      };
    });
  const numbers = async (tab) => (await chips(tab))?.items.map((i) => Number(i.text.match(/#(\d+)/)[1])) ?? null;
  const waitBar = async (expected, tab = page) => {
    await tab.waitForFunction(
      (expected) => {
        const b = document.querySelector("#ghc-bar");
        const got = !b || b.hidden ? null : [...b.querySelectorAll(".ghc-chip a")].map((a) => Number(a.textContent.match(/#(\d+)/)[1]));
        return JSON.stringify(got) === JSON.stringify(expected);
      },
      expected,
      { timeout: 5000 }
    ).catch(() => {});
    return numbers(tab);
  };
  const dismiss = (n) => page.click(`#ghc-bar .ghc-chip:has(a[href$='/pull/${n}']) button`);

  await poll();
  await page.goto(`${WEB}/acme/app/issues`);
  await waitBar([33, 31]);
  let b = await chips();
  check("lists the PRs with new commits since my review, not the unchanged one", b?.label === "Re-review (2)" && same(await numbers(), [33, 31]), b);
  check("each links to its PR, says repo#number and title, and names the author", same(b?.items[1], { text: "acme/web#31 New checkout flow", href: `${WEB}/acme/web/pull/31`, tip: "by carol" }), b);
  await page.screenshot({ path: shot("4-bar") });
  await page.goto(`${WEB}/pulls`);
  check("it's on other pages too", same(await waitBar([33, 31]), [33, 31]), await numbers());
  await page.goto(`${WEB}/acme/app/issues`);
  await waitBar([33, 31]);
  const tip = await page.getAttribute("#ghc-bar .ghc-chip button", "title");
  const already = await ctx.newPage(); // a second tab, open before the click
  await already.goto(`${WEB}/acme/app/pulls`);
  await waitBar([33, 31], already);
  await dismiss(31);
  check("× hides that one", tip === "Dismiss until next push" && same(await waitBar([33]), [33]) && (await chips())?.label === "Re-review (1)", await chips());
  check("…in a tab that was already open too, without a reload", same(await waitBar([33], already), [33]), await numbers(already));
  await already.close();
  const later = await ctx.newPage();
  await later.goto(`${WEB}/acme/app/issues`);
  check("…and in a tab opened afterwards", same(await waitBar([33], later), [33]), await numbers(later));
  await later.close();
  const kept = await stored("barDismissed");
  check("it is stored for this GitHub, for that commit", same(Object.keys(kept || {}), ["acme/web#31@new1"]), kept);
  await page.reload();
  await waitBar([33]);
  await page.goto(`${WEB}/pulls`);
  await page.waitForTimeout(800);
  check("…also after a reload and on the next page", same(await numbers(), [33]), await numbers());
  await poll();
  await page.waitForTimeout(500);
  check("…and after a refresh with nothing new", same(await numbers(), [33]), await numbers());
  world.reRequested[0].headSha = "new1b";
  await poll();
  check("a new push brings it back, without a reload", same(await waitBar([33, 31]), [33, 31]), await numbers());
  Object.assign(world.reRequested[0], { reviewedSha: "new1b", updatedAt: new Date().toISOString() }); // I reviewed the latest commit
  await poll();
  check("reviewing it takes it off", same(await waitBar([33]), [33]), await numbers());
  await dismiss(33);
  check("with nothing left, the bar is gone", (await waitBar(null)) === null, await chips());
  world.reRequested = [];
  await poll();
  await page.close();
}

// ---------- "Review requests" counter ----------

async function counter() {
  console.log("\n===== Counter on \"Review requests\" =====");
  const requests = (n) => Array.from({ length: n }, (_, k) => ({ repo: "acme/app", number: 100 + k, title: `Please review ${k}`, author: "olga" }));
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    window.__bubbles = [];
    window.__rings = 0;
    new MutationObserver((changes) => {
      for (const n of changes.flatMap((c) => [...c.addedNodes])) {
        if (n.nodeType !== 1) continue;
        if (n.matches(".ghc-rr-bubble")) window.__bubbles.push({ text: n.textContent, up: n.classList.contains("ghc-up"), shownThen: document.querySelector(".ghc-rr-num")?.textContent });
        if (n.matches(".ghc-rr-ring")) window.__rings++;
      }
    }).observe(document, { childList: true, subtree: true });
  });
  const badge = () =>
    page.evaluate(() => {
      const b = document.querySelector(".ghc-rr-badge");
      return b && {
        text: b.textContent,
        title: b.title,
        zero: b.classList.contains("ghc-rr-zero"),
        inTab: !!b.closest("a[href='/pulls/review-requested']"),
        copies: document.querySelectorAll(".ghc-rr-badge").length,
        bubbles: window.__bubbles,
        rings: window.__rings,
      };
    });
  // Load the dashboard with this many review requests, and wait until the badge has settled on it.
  const load = async (n, text = String(n)) => {
    world.reviewRequests = requests(n);
    await page.goto(`${WEB}/pulls`);
    await page.waitForFunction((text) => document.querySelector(".ghc-rr-num")?.textContent === text && !document.querySelector(".ghc-rr-bubble"), text, { timeout: 6000 }).catch(() => {});
    await page.waitForTimeout(300);
    return badge();
  };

  await sw.evaluate(() => chrome.storage.local.remove("rrShown@acme.ghe.com")); // what was shown before
  let b = await load(2);
  check("shows how many the tab lists, on the \"Review requests\" tab", b?.text === "2" && b.inTab && b.copies === 1 && b.title === "2 open review requests", b);
  check("no bubble the first time", b?.bubbles.length === 0, b);
  b = await load(2);
  check("no bubble when nothing changed", b?.bubbles.length === 0, b);
  b = await load(5);
  check("more since last time: a red \"+3\" flies in while the old number still shows, then 5, with a ring", same(b?.bubbles, [{ text: "+3", up: true, shownThen: "2" }]) && b.text === "5" && b.rings === 1, b);
  world.reviewRequests = requests(9);
  await page.goto(`${WEB}/pulls`);
  await page.waitForSelector(".ghc-rr-bubble", { timeout: 5000 }).catch(() => {});
  await page.screenshot({ path: shot("5-counter-bubble") });
  b = await load(1);
  check("fewer: a green \"−8\", then 1", same(b?.bubbles, [{ text: "−8", up: false, shownThen: "9" }]) && b.text === "1" && b.title === "1 open review request", b);
  b = await load(0);
  check("none left: 0, greyed", b?.text === "0" && b.zero, b);
  b = await load(120, "99+");
  check("a huge number shows as 99+", b?.text === "99+" && !b.zero && /^120 /.test(b.title), b);
  await page.$eval("a[href='/pulls/review-requested']", (a) => {
    const fresh = a.cloneNode(true);
    fresh.querySelector(".ghc-rr-badge")?.remove();
    a.replaceWith(fresh); // GitHub redraws its sidebar on every navigation
  });
  await page.waitForTimeout(500);
  b = await badge();
  check("GitHub redraws the tab: the badge moves into the new one", b?.inTab && b.copies === 1 && b.text === "99+", b);
  await page.emulateMedia({ reducedMotion: "reduce" });
  b = await load(3);
  check("with reduced motion the number just changes", b?.text === "3" && b.bubbles.length === 0, b);

  // GitHub's own count stops working (it changed its page data, say).
  const broken = (route) => route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
  const countPage = `${WEB}/pulls/review-requested`;
  const setToken = (token) =>
    sw.evaluate(async (token) => {
      const list = GHHost.sources((await chrome.storage.local.get("sources")).sources);
      for (const s of list) if (s.host === "acme.ghe.com") s.token = token;
      await chrome.storage.local.set({ sources: list });
    }, token);
  await ctx.route(countPage, broken);
  b = await load(3, "!");
  check("no token and GitHub can't be counted: \"!\" and the reason, not \"…\" for ever", b?.text === "!" && b.zero && /Couldn't count review requests: page data unavailable \(500\)/.test(b.title), b);
  await setToken("fake-token");
  b = await load(4);
  check("with a token it counts through the API instead", b?.text === "4" && b.title === "4 open review requests", b);
  await setToken("");
  b = await load(4, "!");
  check("token removed again: \"!\", not the number the API gave earlier", b?.text === "!", b);
  await ctx.unroute(countPage, broken);
  b = await load(6);
  check("GitHub can be counted again: the number is back, without any token", b?.text === "6", b);
  await page.close();
  delete world.reviewRequests;
}

// ---------- a repository's PR page ----------

async function repo() {
  console.log("\n===== A repo's PR page: that repo, with \"All repos\" =====");
  const reply = (author) => [{ comments: [{ author: "me", at: ago(50) }, { author, at: ago(5) }] }];
  const mine = (repo, number, title) => ({ repo, number, title, headSha: "aaa1", checks: "PENDING", mergeState: "BLOCKED", comments: [], threads: [], reviews: [] });
  world.mine = [mine("acme/app", 51, "My app change"), mine("acme/api", 52, "My api change")];
  world.theirs = [
    { repo: "acme/app", number: 61, title: "Their app change", author: "randy", comments: [], threads: reply("randy") },
    { repo: "acme/api", number: 62, title: "Their api change", author: "bob", comments: [], threads: reply("bob") },
  ];
  world.dismissed = [
    { repo: "acme/app", number: 71, title: "Approved app change", author: "dave", approvedSha: "old1", headSha: "new1", approvedAt: ago(60), dismissedAt: ago(10) },
    { repo: "acme/api", number: 72, title: "Approved api change", author: "dave", approvedSha: "old2", headSha: "new2", approvedAt: ago(60), dismissedAt: ago(9) },
  ];
  // Reviewed, and asked to review again: listed in Re-review too (the "asks for your re-review" notification's PR).
  world.reRequested = [{ repo: "acme/app", number: 73, title: "Asked again app change", author: "erin", requestedAt: ago(5), requestedBy: "erin" }];
  await sw.evaluate(() => chrome.storage.local.remove(["threadSeen@acme.ghe.com"]));
  await poll();
  const page = await ctx.newPage();
  const tabs = () =>
    page.evaluate(() => {
      const n = (s) => document.querySelector(`${s}:not([hidden])`)?.textContent ?? null;
      return {
        open: n("[data-ghc-threads='threads'] .ghc-threads-open"),
        unread: n("[data-ghc-threads='threads'] .ghc-threads-count"),
        reReview: n("[data-ghc-threads='reapprove'] .ghc-threads-count"),
        authored: [...document.querySelectorAll(".ghc-au-row .ghc-side-title")].map((e) => e.textContent).sort(),
        reList: [...document.querySelectorAll("[data-ghc-threads='reapprove-list'] .ghc-side-title")].map((e) => e.textContent).sort(),
      };
    });
  const panel = () =>
    page.evaluate(() => {
      const p = document.querySelector("#ghc-threads-panel");
      return p && {
        head: p.querySelector(".ghc-tp-head strong").textContent,
        toggle: p.querySelector(".ghc-tp-toggle:not(.ghc-tp-open-only)")?.textContent ?? null,
        rows: [...p.querySelectorAll(".ghc-tp-row .ghc-tp-title")].map((e) => e.textContent).sort(),
        chips: [...p.querySelectorAll(".ghc-tp-row")].map((r) => `${r.querySelector(".ghc-tp-title").textContent}: ${[...r.querySelectorAll(".ghc-tp-chip")].map((c) => c.textContent).join(", ")}`).sort(),
        where: [...p.querySelectorAll(".ghc-tp-repo")].map((e) => e.textContent.split(" · ")[0]).sort(),
        empty: p.querySelector(".ghc-tp-empty")?.textContent ?? null,
      };
    });
  const go = async (where) => {
    await page.goto(`${WEB}${where}`);
    await page.waitForSelector("[data-ghc-threads='threads']");
    await page.waitForTimeout(800);
  };
  const openPanel = async (kind) => {
    await page.click(`[data-ghc-threads='${kind}'] a`);
    await page.waitForSelector("#ghc-threads-panel");
  };
  const toggle = () => page.click("#ghc-threads-panel .ghc-tp-toggle:not(.ghc-tp-open-only)");

  await go("/acme/app/pulls");
  let t = await tabs();
  check("the tab counts are about this repo", t.open === "1" && t.unread === "1" && t.reReview === "2", t);
  check("the lists under the tabs too: my PRs and the ones to review again", same(t.authored, ["My app change"]) && same(t.reList, ["Approved app change", "Asked again app change"]), t);
  await openPanel("threads");
  let p = await panel();
  check("My threads lists this repo's only, says so, and offers \"All repos\"", p.head === "My threads (open) in app" && same(p.rows, ["Their app change"]) && same(p.where, ["#61"]) && p.toggle === "All repos", p);
  await page.screenshot({ path: shot("6-repo-threads") });
  await toggle();
  p = await panel();
  check("\"All repos\" lists every repo, named", p.head === "My threads (open)" && same(p.rows, ["Their api change", "Their app change"]) && same(p.where, ["acme/api#62", "acme/app#61"]) && p.toggle === "This repo", p);
  await toggle();
  p = await panel();
  check("\"This repo\" goes back", p.head === "My threads (open) in app" && same(p.rows, ["Their app change"]), p);
  await openPanel("reapprove");
  p = await panel();
  check("Re-review lists this repo's only", p.head === "Re-review in app" && same(p.rows, ["Approved app change", "Asked again app change"]) && p.toggle === "All repos", p);
  check("…saying why each is there: asked again, or approval dismissed", p.chips.some((c) => /^Asked again app change: asked again 5m ago$/.test(c)) && p.chips.some((c) => /^Approved app change: .*approval dismissed/.test(c)), p.chips);
  await page.screenshot({ path: shot("7-repo-rereview") });
  await toggle();
  p = await panel();
  check("…and every repo with \"All repos\"", p.head === "Re-review" && same(p.rows, ["Approved api change", "Approved app change", "Asked again app change"]), p);

  await go("/acme/other/pulls");
  await openPanel("threads");
  p = await panel();
  check("a repo with nothing of mine says so, still offering \"All repos\"", p.rows.length === 0 && /in this repo/.test(p.empty || "") && p.toggle === "All repos", p);

  await go("/pulls");
  t = await tabs();
  await openPanel("threads");
  p = await panel();
  check("the overall PR page counts and lists every repo, with no toggle", t.open === "2" && t.unread === "2" && t.reReview === "3" && t.authored.length === 2 && p.rows.length === 2 && p.toggle === null, { t, p });
  await page.close();
  world.mine = [];
  world.theirs = [];
  world.dismissed = [];
  world.reRequested = [];
}

// ---------- run ----------

const SECTIONS = { autoviewed, bar, counter, repo };
const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(SECTIONS);
try {
  sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent("serviceworker", { timeout: 15000 }));
  extId = new URL(sw.url()).host;
  // In the service worker: GitHub calls go to the fake server, notifications are swallowed, no background polling.
  await sw.evaluate(
    async ({ port, hosts }) => {
      const realFetch = self.fetch.bind(self);
      self.fetch = (input, init = {}) => {
        const url = typeof input === "string" ? input : input.url;
        if (hosts.some((h) => url.startsWith(h + "/"))) return realFetch(`http://127.0.0.1:${port}/${encodeURIComponent(url)}`, { ...init, credentials: "omit" });
        return realFetch(input, init);
      };
      const quiet = async (id) => id;
      try {
        chrome.notifications.create = quiet;
      } catch {}
      if (chrome.notifications.create !== quiet) Object.defineProperty(chrome.notifications, "create", { value: quiet });
      await chrome.alarms.clearAll();
    },
    { port: server.port, hosts: [WEB, API, DOTCOM, DOTCOM_API] }
  );
  await useHost(sw, WEB);
  for (const name of wanted) {
    if (!SECTIONS[name]) throw new Error(`no section "${name}": ${Object.keys(SECTIONS).join(", ")}`);
    await SECTIONS[name]();
  }
} catch (e) {
  check("the run finished", false, String(e.stack || e));
} finally {
  await ctx.close();
  server.close();
  fs.rmSync(profile, { recursive: true, force: true });
}
console.log(`\n${total - failed}/${total} checks passed. Screenshots: ${path.join(OUT, "pages-*.png")}`);
process.exit(failed ? 1 : 0);
