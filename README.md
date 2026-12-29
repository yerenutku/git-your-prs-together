# Git Your PRs Together

**Turn GitHub into a command center for your pull requests.** See what needs your attention, what’s waiting on someone else, and what’s ready to merge.

**[Install for Chrome](https://chromewebstore.google.com/detail/git-your-prs-together/apgdipppmaonkcadndnopffmlaifhiil)** · **[Install for Firefox](https://addons.mozilla.org/en-US/firefox/addon/git-your-prs-together/)** · [Setup and troubleshooting](INSTALL.md)

![Before and after: the GitHub pull request sidebar gains PR status labels, review counts, My threads, and Re-review](docs/images/pr-dashboard-before-after.webp)

- **Triage your PRs.** Spot new comments, see who’s up next, and count the reviews waiting for you.
- **Merge from the list.** PRs that are ready, with every comment answered, get a Merge button.
- **Pick up where you left off.** Jump to unread replies in **My threads** and find PRs that need another look in **Re-review**.
- **Get the alerts you want.** Choose desktop notifications for replies, re-review requests, and PRs ready to merge.

<details>
<summary>See My threads and Re-review in action</summary>

![My threads shows unread replies and open conversations, and Re-review shows PRs to revisit](docs/images/threads-and-re-review.webp)

The file-by-file comparison shown in Re-review uses an optional GitHub token.

</details>

<details>
<summary>See how files are marked as viewed</summary>

![Files changed shows files marked as Viewed and switches to pause automatic marking](docs/images/auto-viewed-files.webp)

</details>

It works on **github.com** and on **GitHub Enterprise Cloud** (`yourcompany.ghe.com`), on [several at once](#several-githubs-at-once): github.com works out of the box, your company's address is picked up the first time you visit it. Self-hosted GitHub Enterprise Server isn't supported yet. It runs in Chrome, Edge, Arc, Brave and Firefox.

It works with your browser's GitHub sign-in. A personal access token is optional. Everything stays in your browser: the extension only talks to github.com and your company GitHubs (see [PRIVACY.md](PRIVACY.md)).

Not affiliated with or endorsed by GitHub.

## Features

[FEATURES.md](FEATURES.md) is the full list, behaviour by behaviour.

### The poop and the fan
When a page loads, a little poop flies in from the left to a fan beside GitHub's logo in the header, which winds up as it arrives and then slows to a stop, so you can see at a glance that the extension is running. Hover over it to spin the fan again and see the "Git Your PRs Together" pill with the version. The gear at the end of the pill opens the settings.

### Several GitHubs at once
- **Nothing to type in.** github.com is there from the start, and a company GitHub Enterprise Cloud address (`yourcompany.ghe.com`) joins the first time you open it signed in. You can also add one by hand on the options page.
- **Each one has an Enabled switch.** Switched off, it isn't read, notified or changed on screen; its token and data are kept. Switching it on again doesn't replay what happened meanwhile.
- **Updating from 0.8** keeps your GitHub, token and settings. github.com is switched on next to it.
- **Each site shows its own pull requests:** counters, states, My threads and Re-review on github.com are about github.com, and on your company's address about that one. **Notifications come from all of them.**
- **No Save button:** the options page saves each change as you make it.
- **A token per GitHub**, each optional, and each only ever sent to its own GitHub. The options page links to GitHub's token form (name and scopes filled in) and checks a pasted token at once: whose it is, whether GitHub refuses it, or lacks the `repo` scope.
- Not signed in to github.com because you only use your company's GitHub? Then github.com is left alone: no error bar there. The options page says so.
- Removing a GitHub forgets what was read from it.

### Where the data comes from
- **Your browser's sign-in, no token needed.** Every minute the background worker reads the same JSON that GitHub's own pages load: PR lists (`/pulls?q=…`) and, per PR, `page_data/conversation_comments`, `threads`, `review_requests`, `merge_box` and `status_checks`. It sees every PR you can see in the browser.
- **The token is a fallback.** If that page data can't be read, the extension uses the API with that GitHub's token from the options. The token also enables "files changed since my approval".
- **It says when a token would help, or has stopped working.** Where something is missing for lack of a token there is a short line with **Add a token**; where the token you added is refused or can't read a PR (expired, missing scope, no single sign-on authorization) it is a warning with **Check token**. Both open the options at that GitHub's token box. Settings never open by themselves.
- **Problems are shown, not hidden.** If you're signed out of GitHub, or your organization's single sign-on has expired, a red bar at the bottom of every GitHub page says so, instead of the extension quietly showing nothing.

### Desktop notifications
Each kind can be switched on or off in the options:

| Option | You get a notification when… |
|---|---|
| **A re-review is needed** | someone asks you to review a PR again ("carol asks for your re-review"), or your approval was dismissed, usually by a new push ("Your approval was dismissed") |
| **One of my PRs is ready to merge** | GitHub says all merge requirements are met (or, failing that: approved and checks passed) and every comment is answered or resolved. Once per commit. |
| **One of my PRs needs attention** | someone comments on or reviews your PR ("alice commented on your PR", "bob approved your PR"), or the checks on the latest commit pass |
| **New message in a thread I'm following** | someone replies to you on a PR you commented on or reviewed ("randy replied to you"): after your last comment in a review thread, or in the PR's conversation with a comment that quotes you. Or someone @mentions you there ("olga mentioned you"). Other comments in the conversation don't notify. |

- Every event notifies once. Turning a kind back on doesn't replay what you missed while it was off.
- On a first install or an update, older events are recorded silently. Anything from the last 15 minutes still notifies.
- Several updates on one PR become one notification ("+2 more updates"). More than 5 PRs at once become one summary.
- Clicking a notification opens the comment, the review, or the changes.
- Titles are short enough to fit on one line on macOS; the body shows the PR title and its repo and number.
- The options page has **Send a test notification**, a **Status** section (data source, last refresh) and the **last notifications sent**. If nothing pops up, check macOS System Settings → Notifications → your browser: the alert style must be Banners or Alerts, not None.

### "Authored by me": your PRs and their state
- **Count badge** on the "Authored by me" tab: red while a PR has comments you haven't read, green when one is ready to merge and nothing waits for you.
- **Sidebar list** under the tab: each open PR with its state:
  - **Needs your attention** ("N new comments"): comments or reviews you haven't seen or answered.
  - **Ready to merge**: GitHub's own merge verdict, and every comment answered (you replied after it) or its thread resolved. An approval's text ("LGTM") needs no answer. No label: the row is green and has a green Merge button.
  - **In progress**, with the reason: draft, checks failing or running, merge conflicts, comments or open threads to answer (also when GitHub would merge it), changes requested, branch behind.
  - **Their turn**: waiting on reviewers.
  - A PR you merge or close leaves the list (and the count) on the next refresh, also while GitHub's own lists still show it as open for a few minutes.
- **State chips** on your PRs in GitHub's own lists (Authored by me, Inbox, repo PR lists). A PR with unread comments is highlighted in red, one that's ready to merge in green (with its Merge button instead of a label).
- **Merge button** next to every PR that is ready to merge (never while a comment is unread or unanswered), in the sidebar list and in GitHub's lists. It asks first, in a small box: the merge methods the repo allows (its default chosen, or the one you used last in that repo) and GitHub's commit title, which you can edit. Confirm merges it the way GitHub's own merge button does, with your browser's sign-in. Right before merging it checks again: if new commits came in, or GitHub says it isn't ready any more, nothing is merged and it says why. Repos that merge through a merge queue get a link to the PR instead.
- **Rating:** after a week, the first merge from the list is followed by a question whether you want to rate the extension in the store. It's asked once; the link stays at the bottom of the options page.
- The red marks pulse 3 times when a comment is new, then stay still (also on later page loads) until a newer comment arrives.
- Opening a PR marks its comments as read.

### "My threads" tab
Replaces "Assigned to me" in the PR dashboard sidebar.
- Lists the PRs you commented on or reviewed in the last 3 weeks, with "N new replies", open and resolved threads. Comments in the conversation that don't mention or quote you are listed apart, as "N new comments". A click opens the first new reply.
- **Grey counter:** the open PRs you take part in. **Blue badge:** how many of them have replies you haven't read.
- **Open only** by default. "Show closed too" in the panel adds merged and closed PRs (remembered).
- PRs you open in the browser are also checked directly, because GitHub's `commenter:` search misses some PRs.
- On a repo's PR page it shows that repo; "All repos" switches to everything.

### "Re-review" tab
- PRs you reviewed where you're asked to review again ("asked again"), the same ones as the "asks for your re-review" notification.
- PRs whose approval from you was dismissed, usually by a new push. Listed in the panel and under the tab, with how many files changed since your approval (with a token: without one the panel has an **Add a token** button, and with one that doesn't work a **Check token** button, both taking you to the right box).
- Opens straight to "changes since my approval" when the approved commit is known (token), else to Files changed.

### Re-review bar
A bar at the bottom of every GitHub page lists the PRs you reviewed that got new commits since your last review. × hides one until its next push, in every tab.

### Review requests counter
A red counter on the "Review requests" tab, counted from GitHub's own page. When the number changes, a +N or −N bubble flies in. No token needed; if GitHub's own count can't be read and there is no token to count with instead, it shows "!" and the reason.

### Reviewer picker: contributors first
In a PR's "Reviewers" picker:
- The repo's **contributors** are listed first, most commits first, with avatars; the PR's author is left out. They come from GitHub's contributors graph (read with your browser's sign-in, refreshed every 10 minutes because the avatar links expire), or from the manual list in the options. No token needed. Private repos on a Free plan have no graph: there the list is the top 14 from the repo's home page.
- **Search contributors** with the picker's own search box; Enter picks the first match.
- **Show all users from the company** (the last item) switches to GitHub's own list; "← Only contributors" switches back.
- Picking someone drives GitHub's own picker, so the request goes through GitHub exactly as by hand.
- **Safety:** GitHub's picker saves when it closes and drops the selected reviewers its search hides. The extension clears that search, and waits for GitHub's list, before the picker closes.

### Assignee picker
Hides people who aren't contributors of the repo. Same list as the reviewer picker: GitHub's contributors graph with your browser's sign-in, or the manual list in the options. If the list can't be read, or only the top 14 of it, nobody is hidden.

### Auto-mark files as Viewed
In "Files changed", a file is ticked as Viewed once you've read it: its first and last line have both been on screen, and it has scrolled out of the top. The last files on the page are ticked when you finish (pointing at the review button or another PR tab, or leaving the page).
- An **Auto** switch on every file header turns this off for that file (remembered per PR).
- A floating switch pauses the feature, for example while searching the page.
- **Uncheck all viewed** (bottom left) un-ticks every file, to go through them again.
- Switch it off completely in the options.

## Install
Install it from your browser's add-on store, or load this folder unpacked. github.com works right away when you're signed in to it. For your company's GitHub (`yourcompany.ghe.com`), just open it in the same browser, signed in: there is no address to type.

**[INSTALL.md](INSTALL.md)** has the full steps, setting up notifications on macOS, updating, uninstalling and troubleshooting.

## Development
The extension is plain JavaScript (Manifest V3); there's no build step, and this folder loads unpacked in any Chromium browser as is. `npm install` only installs Playwright for the tests.

| Command | What it does |
|---|---|
| `npm run e2e:notify` | Plays a story against a fake GitHub (`e2e/fake-github.mjs`): comments, replies, ready to merge, merging from the dashboard, re-review, opting out and in, the "your turn" marks, signed out and SSO expired. It runs twice: with the session data and with the token. |
| `npm run e2e:reviewers` | The reviewer picker against a fake picker that behaves like GitHub's, including save-on-close, a made-up organization and repos without a contributors graph. |
| `npm run stage:reviewers` | A window with that made-up organization, to try the picker and its filter by hand (`-- --list box` or `none`, `--theme dark`); `--auto` saves screenshots to `e2e/out/stage/`. |
| `npm run e2e:host` | Several GitHubs: github.com by default on install (no options page), picking up a company GitHub on a visit, adding and removing one, refusing other sites, each showing only its own PRs, tokens going only to their own, the "Add a token" and "Check token" prompts (no token, refused, no single sign-on, page data unreadable), and moving 0.8's one-GitHub storage over. |
| `npm run e2e:pages` | On GitHub's pages: auto-marking files as Viewed (against a fake "Files changed"), the re-review bar, the "Review requests" counter, and a repo's PR page with "All repos". |
| `npm run e2e:upgrade` | A real update from the released v0.8.7 in one browser profile: the configured GitHub, token, settings and data are still there, and nothing is notified twice. |
| `npm run e2e:check -- <paths>` | Loads the extension into a signed-in test browser, opens real GitHub pages and reports what it drew, plus a screenshot in `e2e/out/`. |
| `npm run stage` | Screenshots for docs and stores: the real github.com in a window, the extension showing made-up PRs in every state (`e2e/stage-world.mjs`). Enter in the terminal saves a 2x screenshot to `e2e/out/stage/`. `--auto` shoots without a window, `--panel` opens My threads, `--theme dark`. It runs in its own profile (`~/.git-your-prs-together-e2e/stage-profile`, sign in to github.com there once); the extension code is unchanged, only its background's GitHub requests go to the fake. |
| `npm run stage:zen` | The same made-up PRs on the real github.com, in Zen with a staging profile of its own (sign in there once), to click through by hand. Your everyday Zen isn't touched. `-- --no-token` shows it as without a token. `-- --check` verifies the staging copy headless in Chromium. |
| `npm run e2e:login` | Opens the test browser to sign in; quit it with Cmd+Q afterwards. |
| `npm run package` | Builds the store uploads in `dist/`: `chrome-<version>.zip` (Chrome Web Store, Edge Add-ons), `firefox-<version>.zip` (addons.mozilla.org) and `firefox-<version>.xpi` (installing it locally). Runs before every `git push` too (`.githooks/pre-push`; once per clone: `git config core.hooksPath .githooks`). |
| `npm run deploy:local` | Rebuilds `dist/` and opens the new `.xpi` in Zen (click **Add**). A copy loaded unpacked from this folder (Chromium) reloads itself within a minute when the version changes. |
| `npm run zen` | Runs the Firefox build in Zen with its own profile and reloads it when `dist/firefox` changes (INSTALL.md). |

To release, push a `v<version>` tag that matches `version` in `manifest.json`; pushing to `main` only runs the tests. See [RELEASING.md](RELEASING.md).

The signed-in scripts (`e2e:check`, `e2e:login`, `e2e:reload`) open github.com unless you set `GHC_HOST=https://yourcompany.ghe.com` or put `{ "host": "https://yourcompany.ghe.com" }` in `e2e/local.json` (not committed).
| `npm run e2e:reload` | Reloads the extension under an open GitHub tab and lists any errors. |

## Files
| File | What it is |
|---|---|
| `manifest.json` | Extension manifest (the Chromium one; `scripts/package.mjs` derives Firefox's); bump `version` on every change |
| `host.js` | The GitHubs: parses github.com / `*.ghe.com` into the web and API addresses, and keeps each one's data apart |
| `background.js` | Service worker: refreshes the data, notifications, the token API path |
| `session-source.js` | Reads GitHub's page data with the browser's sign-in |
| `content/prstate.js` | The state of one of your PRs (shared by the worker and the pages) |
| `content/pulls.js` / `.css` | PR dashboard: counters, Authored states, My threads, Re-review |
| `content/merge.js` | The Merge button and its confirm box (styles in `pulls.css`) |
| `content/rate.js` / `.css` | The one-time question for a store rating after a merge, and the store link on the options page |
| `content/statusbar.js` / `.css` | The bar at the bottom (re-review, errors) |
| `content/reviewers.js` / `.css` | Contributor-first reviewer picker |
| `content/assignee.js` | Assignee picker filter |
| `content/autoviewed.js` / `.css` | Auto-mark files as Viewed |
| `content/brand.js` / `.css` | The poop, fan and name pill (with the settings gear) next to GitHub's logo |
| `options.html` / `options.js` | Options and status page |
| `e2e/` | Playwright tests and the fake GitHub |
| `scripts/package.mjs` | Builds the per-browser store zips |
| `scripts/zen.mjs` | `npm run zen` |
| `scripts/deploy-local.mjs` | `npm run deploy:local` |
| `.githooks/pre-push` | Rebuilds `dist/` before every push |
| `scripts/publish-edge.mjs` | Submits a zip to Edge Add-ons (used by the release workflow) |
| `.github/workflows/release.yml` | Tests pushes to `main` and pull requests; a `v<version>` tag releases and submits to the stores |
| `PRIVACY.md` | Privacy policy (link it from the store listings) |

## License
[MIT](LICENSE)

![A smiling fan in a hard hat holding pull requests](icons/readme-icon.png)
