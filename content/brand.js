// Beside GitHub's logo in the header: a poop flying into a fan (the extension is on). Hovering it shows the
// "Git Your PRs Together" pill with the version and a gear that opens the settings. The drawings are in brand.css,
// which also paints the fan until this runs; then the poop flies in.
(() => {
  const VERSION = chrome.runtime.getManifest().version; // read once: chrome.* throws after an extension reload
  const LOGO = "header svg.octicon-mark-github, .AppHeader svg.octicon-mark-github, .Header svg.octicon-mark-github";

  const el = (cls, ...children) => {
    const e = document.createElement("span");
    e.className = cls;
    e.append(...children);
    return e;
  };

  const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

  // The fan turns while the poop comes in and while the mouse is on it. It winds up from a standstill and runs down
  // again: a CSS animation can only start and stop at full speed, so the angle is set here, frame by frame.
  const FULL = 720; // degrees a second
  const WIND_UP = 1.2; // seconds from still to full speed
  const RUN_DOWN = 2; // and back
  let speed = 0;
  let angle = 0;
  let blowing = false; // the page-load spin
  let frame = 0;

  function spin() {
    if (frame || still()) return;
    let last = performance.now();
    const step = (now) => {
      frame = 0;
      if (!GHC.alive()) return;
      const dt = Math.min(Math.max((now - last) / 1000, 0), 0.05);
      last = now;
      const on = blowing || !!document.querySelector(".gypt-sticker:hover");
      speed = on ? Math.min(FULL, speed + (FULL / WIND_UP) * dt) : Math.max(0, speed - (FULL / RUN_DOWN) * dt);
      angle = (angle + speed * dt) % 360;
      for (const b of document.querySelectorAll(".gypt-blades")) b.style.transform = `rotate(${angle}deg)`;
      if (on || speed > 0) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  }
  // on the document: it also works for a header GitHub restored from its cache (a copy has no listeners of its own)
  document.addEventListener("pointerover", (e) => GHC.alive() && e.target.closest?.(".gypt-sticker") && spin());
  // The gear in the pill: the options page. Only the background can open it (content scripts have no
  // runtime.openOptionsPage in any browser).
  document.addEventListener("click", (e) => {
    if (!GHC.alive() || !e.target.closest?.(".gypt-settings")) return;
    e.preventDefault();
    e.stopPropagation();
    chrome.runtime.sendMessage({ type: "openSettings" }).catch(() => {});
  });

  let flown = false; // the poop flies in once per page load, not each time GitHub redraws its header

  function fly(tag) {
    flown = true;
    if (still()) return;
    const to = tag.querySelector(".gypt-poop").getBoundingClientRect();
    const poop = el("gypt-flight");
    poop.setAttribute("aria-hidden", "true");
    Object.assign(poop.style, { left: `${to.left}px`, top: `${to.top}px`, width: `${to.width}px`, height: `${to.height}px` });
    poop.style.setProperty("--gypt-from", `${-to.left}px`);
    const root = document.documentElement.classList;
    root.add("gypt-flying");
    blowing = true;
    spin();
    poop.addEventListener("animationend", () => {
      poop.remove();
      root.remove("gypt-flying");
      setTimeout(() => (blowing = false), 600); // a moment after the poop arrives the fan starts to run down
    });
    poop.popover = "manual";
    document.body.append(poop);
    poop.showPopover?.(); // the top layer: above GitHub's menu button and logo
  }

  function place() {
    const svg = document.querySelector(LOGO);
    const home = svg?.closest("a") || svg?.parentElement;
    if (!home || home.parentElement.querySelector(":scope > .gypt-sticker")) return;
    const version = el("gypt-version");
    version.dataset.version = VERSION; // drawn by CSS, so the pill's text stays the name
    const gear = document.createElement("button");
    gear.type = "button";
    gear.className = "gypt-settings";
    gear.title = "Settings";
    gear.setAttribute("aria-label", "Git Your PRs Together settings");
    const name = el("gypt-name", "Git Your ", el("gypt-prs", "PRs"), " Together", version, gear);
    const tag = el("gypt-sticker", el("gypt-poop"), el("gypt-fan", el("gypt-blades")), name);
    for (const e of tag.querySelectorAll(".gypt-poop, .gypt-fan")) e.setAttribute("aria-hidden", "true"); // the gear stays reachable
    home.after(tag); // beside the link, not in it: no "Homepage" tooltip over the drawing
    if (!flown) fly(tag);
  }

  place();
  const run = GHC.debounce(() => (GHC.alive() ? place() : mo.disconnect()), 100);
  const mo = new MutationObserver(() => (GHC.alive() ? run() : mo.disconnect())); // GitHub swaps the header on navigation
  mo.observe(document.documentElement, { childList: true, subtree: true });
})();
