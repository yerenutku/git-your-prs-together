# Privacy policy: Git Your PRs Together

_Last updated: 16 December 2026_

Git Your PRs Together is a browser extension that shows the state of your GitHub pull requests and notifies you when it's your turn.

## What it reads
- **GitHub, as you.** It reads pull request data (lists of PRs, their comments, reviews, review requests, checks and merge state) from github.com and from the `*.ghe.com` addresses you visit signed in (or add on its options page), unless you switch one off there. It reads it the way GitHub's own pages do, with your browser's existing GitHub sign-in, or with a personal access token if you enter one for that address. github.com is always read; if you aren't signed in to it, the requests return nothing.
- **The GitHub pages you open** on those addresses, to add its labels, tabs and pickers to them.

## What it changes on GitHub
Three features act on GitHub for you, and GitHub saves the result under your account, as if you had done it yourself:
- **Auto-viewed** (on by default) marks a pull request's file as "Viewed" after you've read it. You can pause it with the switch on the page, or turn it off for a single file.
- **The reviewers picker**: when you select or unselect someone in its list, it searches for them in GitHub's reviewer picker and clicks their entry there, which requests their review or removes that request.
- **Merge** (on your PRs that GitHub says are ready to merge): only after you click Merge and then confirm, it asks GitHub to merge that pull request with the method and commit title you confirmed, the same request GitHub's own merge button sends.

## What it stores
Everything is stored in your browser's extension storage (`chrome.storage.local` / `browser.storage.local`) on your device:
- your settings, including the optional personal access tokens;
- the PR data above, which comments and notifications you've already seen, and which re-review reminders you dismissed;
- the merge method you last used in each repository;
- when you started using the extension and whether it has asked you for a store rating, so that it asks only once.

Removing the extension deletes all of it.

## What it sends, and to whom
- It sends its requests to github.com and those addresses (and their API addresses, `api.<address>`). A token is only sent to the address you entered it for, also when the options page checks it as you paste it.
- The reviewers picker also shows people's avatars, loaded from the image links GitHub provides. On github.com these are on GitHub's image server, `avatars.githubusercontent.com`.
- It sends **nothing** to the developer or to anyone other than GitHub. There are no analytics, no tracking and no ads.
- If you click a "Rate" link, the extension's page in your browser's store opens in a new tab. The extension doesn't tell the store anything.
- It doesn't sell, share or transfer any data, and doesn't use it for anything other than showing you your pull requests.

## Contact
Questions or problems: open an issue on the project's repository.
