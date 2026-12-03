// Puts the current code into the browsers you use day to day (npm run deploy:local), before you check a change:
//   Arc:  loads the extension unpacked from this folder and reloads it by itself when the version changes; this script
//         never touches Arc.
//   Zen:  rebuilds dist/ and opens dist/firefox-<version>.xpi in Zen, which asks you to confirm the update.
// SKIP_ZEN=1 leaves Zen out.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
execFileSync("node", ["scripts/package.mjs"], { cwd: ROOT, stdio: "inherit" });

// Arc: never scripted (driving it with AppleScript once closed the user's main window). A copy loaded unpacked from this
// folder reloads itself within a minute when the version here changes (reloadIfNewOnDisk in background.js).
console.log(`Arc: picks up ${version} by itself within a minute (it's loaded from this folder).`);

if (!process.env.SKIP_ZEN) {
  const xpi = path.join(ROOT, `dist/firefox-${version}.xpi`);
  if (!fs.existsSync("/Applications/Zen.app")) console.log("Zen: not installed, skipped.");
  else {
    execFileSync("open", ["-a", "Zen", xpi]);
    console.log(`Zen: opened ${path.relative(ROOT, xpi)}; click Add in Zen to update.`);
  }
}
