import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const EXT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// The real GitHub the signed-in scripts (check, login, reload, probe-sw) open: GHC_HOST, else "host" in
// e2e/local.json (not committed: your own GitHub), else github.com. The fake-GitHub tests don't use it.
const local = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(EXT_DIR, "e2e", "local.json"), "utf8"));
  } catch {
    return {};
  }
})();
export const HOST = (process.env.GHC_HOST || local.host || "https://github.com").replace(/\/$/, "");
// The extension under test: this folder, loaded unpacked (the same files Arc loads).
export const EXT = EXT_DIR;
// Test browser profile, kept outside the extension folder (it holds the GitHub sign-in).
export const PROFILE = process.env.GHC_E2E_PROFILE || local.profile || path.join(os.homedir(), ".git-your-prs-together-e2e", "profile");
export const OUT = path.join(EXT, "e2e", "out");
// The manifest pins a public `key`, so the extension ID is fixed (sha256 of the DER key, first 32 hex digits mapped to
// a–p) and does not depend on the folder path.
const KEY = Buffer.from(JSON.parse(fs.readFileSync(path.join(EXT, "manifest.json"), "utf8")).key, "base64");
export const EXT_ID = [...crypto.createHash("sha256").update(KEY).digest("hex").slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("");

// The extension's own files, copied to a folder.
export function copyExtension(to) {
  for (const f of ["manifest.json", "background.js", "host.js", "session-source.js", "options.html", "options.js", "content", "icons"]) fs.cpSync(path.join(EXT, f), path.join(to, f), { recursive: true });
}
// A copy that passes for the one from the Chrome Web Store: only those ask for a rating (content/rate.js knows them by
// ID), and the store's ID can't be had here, so the copy takes the test one for it.
export const CWS_ID = "apgdipppmaonkcadndnopffmlaifhiil";
export function storeCopy(to) {
  copyExtension(to);
  const rate = path.join(to, "content", "rate.js");
  fs.writeFileSync(rate, fs.readFileSync(rate, "utf8").replace(`${CWS_ID}:`, `${EXT_ID}:`));
}

// Chrome keeps the extension's background worker in the profile's Service Worker cache and can go on running that
// old copy after background.js changed (the content scripts do load fresh). Clear it before every run.
export function freshWorker() {
  fs.rmSync(path.join(PROFILE, "Default", "Service Worker"), { recursive: true, force: true });
}

// The extension's background worker, once its chrome.* APIs are bound. A worker caught right as the extension installs
// can lack them for a moment (chrome.notifications undefined), which failed e2e:upgrade and e2e:notify now and then on CI.
export async function extensionWorker(ctx) {
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent("serviceworker", { timeout: 15000 }));
  await sw.evaluate(async () => {
    for (const start = Date.now(); !(chrome.notifications && chrome.storage && chrome.alarms); ) {
      if (Date.now() - start > 10000) throw new Error("the extension's worker never got its chrome.* APIs");
      await new Promise((r) => setTimeout(r, 50));
    }
  });
  return sw;
}

// Add a GitHub to the extension's list, the way the options page does (github.com is always on it), and wait until its
// page scripts are registered there (before any page opens). `web` is like "https://acme.ghe.com".
export async function useHost(sw, web) {
  await sw.evaluate(async (web) => {
    await migrated; // a profile from an older version
    const list = GHHost.sources((await chrome.storage.local.get("sources")).sources);
    const { host } = GHHost.parse(web);
    const found = list.find((s) => s.host === host);
    if (found) found.enabled = true;
    else list.push({ host, token: "", enabled: true });
    await chrome.storage.local.set({ sources: list });
    await syncPageScripts();
  }, web);
}
