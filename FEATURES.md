# Features

The full list of what the extension does, so that nothing gets forgotten or broken unnoticed. [README.md](README.md) explains the features to users; this is the checklist for whoever changes the code.

**Rules**
- Adding, changing or removing a behaviour: change its line here in the same commit.
- Before a release, walk through the lines marked **no test** by hand.
- "No token" is the normal case. A line says so when it needs one.

**Tested by:** `notify`, `reviewers`, `host`, `pages`, `upgrade` are `npm run e2e:<name>` (fake GitHub, no sign-in).

## Header
| Behaviour | Code | Tested by |
|---|---|---|
| Poop and fan beside GitHub's logo, same size, level with it, outside its link | `content/brand.js` | notify |
| The poop flies in once per page load; the fan winds up and slows to a stop | `content/brand.js` | notify |
| Hover: fan spins again, "Git Your PRs Together" pill with the version | `content/brand.js` | notify |
| The pill has a gear that opens the options page (or brings back the open one); the pill stays open on the way to it | `content/brand.js`, `background.js` | notify (Chromium); **no test** in Firefox |

## Several GitHubs
| Behaviour | Code | Tested by |
|---|---|---|
| github.com listed from the start; a `*.ghe.com` tenant joins on a first signed-in visit, or by hand; other sites refused | `host.js`, `background.js`, `content/common.js`, `options.js` | host |
| Enabled switch per GitHub: off means not read, notified or drawn on; token and data kept; no replay when on again | `options.js`, `background.js` | host |
| Each site shows only its own PRs; notifications come from all | `background.js`, `host.js` | host, notify |
| A token per GitHub, only ever sent to that GitHub | `background.js` | host |
| Not signed in to an unused github.com: no error bar there | `background.js` | host |
| Removing a GitHub forgets what was read from it | `background.js` | host |
| Updating from 0.8 keeps GitHub, token, settings, data and what was notified; github.com and the company GitHub are both switched on | `background.js` `migrate()` | upgrade, host |

## Data
| Behaviour | Code | Tested by |
|---|---|---|
| Reads GitHub's page JSON with the browser's sign-in, every minute and on page loads | `session-source.js` | notify |
| Falls back to the API with the token (**needs a token**) | `background.js` | notify (second run) |
| Signed out or SSO expired: red bar, naming the organizations | `session-source.js`, `content/statusbar.js` | notify |
| Page data unreadable and no token: the bar says a token works as a backup | `background.js` | host |
| Firefox containers: reads through an open GitHub tab, or says to keep one open | `session-source.js` | notify |

## Desktop notifications
| Behaviour | Code | Tested by |
|---|---|---|
| Re-review asked, approval dismissed | `background.js` | notify |
| My PR ready to merge, once per commit | `background.js`, `content/prstate.js` | notify |
| Comment or review on my PR, checks passed | `background.js` | notify |
| Reply to me: any answer after mine in a review thread; in the conversation only a comment that quotes me ("replied to you") or @mentions me ("mentioned you"). Also on PRs GitHub's `commenter:` search misses | `background.js`, `session-source.js` | notify |
| Each kind on/off; nothing replayed when switched on; bots don't notify; each event once | `background.js` | notify |
| Several updates on one PR grouped; more than 5 PRs become one summary | `background.js` | **no test** for the summary |
| Clicking a notification opens the comment, review or changes (only on a listed GitHub) | `background.js` | notify checks the link, **no test** for the click |

## Authored by me
| Behaviour | Code | Tested by |
|---|---|---|
| Count badge: red with unread comments, green when one is ready | `content/pulls.js` | notify |
| Sidebar list with a state per PR: needs attention, ready, in progress (with reason), their turn | `content/pulls.js`, `content/prstate.js` | notify, host |
| State chips in GitHub's own lists; red and green row highlights | `content/pulls.js` | notify |
| Merged or closed PRs leave the list even while GitHub still lists them | `session-source.js` | notify |
| Red marks pulse 3 times for a new comment, then stay still | `content/pulls.js` | notify |
| Opening a PR marks its comments as read; ready needs every comment answered | `content/prstate.js` | notify |

## Merge button
| Behaviour | Code | Tested by |
|---|---|---|
| On ready PRs, in the sidebar and in GitHub's lists | `content/merge.js` | notify |
| Asks first: allowed methods (last used per repo chosen), editable commit title | `content/merge.js` | notify |
| Checks again before merging: new commits or not ready means nothing is merged | `content/merge.js` | notify |
| Shows GitHub's refusal; merge-queue repos get a link instead | `content/merge.js` | notify |

## My threads, Re-review, Review requests
| Behaviour | Code | Tested by |
|---|---|---|
| "My threads" replaces "Assigned to me": new replies, open and resolved threads, last 3 weeks | `content/pulls.js` | notify |
| Conversation comments not meant for me: "N new comments", no badge, no notification | `background.js`, `content/pulls.js` | notify |
| Grey counter (open PRs I take part in), blue badge (with unread replies) | `content/pulls.js` | notify |
| Open only by default; "Show closed too" is remembered | `content/pulls.js` | notify |
| On a repo's PR page: that repo, with "All repos" | `content/pulls.js` | pages |
| "Re-review": PRs I'm asked to review again ("asked again") and PRs whose approval was dismissed, one row per PR, tab list and panel | `content/pulls.js` | notify (count), pages (lists and panel) |
| Files changed since my approval, and opening that comparison (**needs a token**) | `background.js` | host, notify (the notification's link) |
| Bottom bar: reviewed PRs with new commits; × hides until the next push, in every tab | `content/statusbar.js` | pages (not the token path) |
| Counter on "Review requests", with a +N / −N bubble; needs no token | `content/pulls.js` | pages |
| If GitHub's own count fails: counted through the API with a token, else "!" with the reason | `content/pulls.js`, `background.js` | pages |

## When the token is the reason something is missing
The prompt sits where the information would be. A token is optional, so none set is a hint, not a warning. Settings never open by themselves, there is no prompt on always-visible places (the lists under the tabs), and no separate switch: a working token turns the feature on. A new token-only feature uses `GHC.tokenNote`.

| Behaviour | Code | Tested by |
|---|---|---|
| No token: quiet line in the Re-review panel with "Add a token" (only when the list has PRs) | `content/common.js`, `content/pulls.js` | host |
| Token refused (expired, revoked): amber line there with "Check token" | `background.js`, `content/pulls.js` | host |
| Token can't read some of those PRs (scope, single sign-on): amber line counting them; a PR the API's search only hasn't caught up on doesn't count | `background.js`, `content/pulls.js` | host |
| Page data unreadable: red bar and panel error with "Add a token", or "Check token" when GitHub turned the token down; any other API error gets no button | `background.js`, `content/statusbar.js`, `content/pulls.js` | host |
| "Add a token" / "Check token" open the options at that GitHub's token box | `content/common.js`, `background.js` | host |
| The options don't just say "Works" for a token that couldn't read some of those PRs: they point at "Configure SSO" | `options.js` | host |

## Reviewer picker
| Behaviour | Code | Tested by |
|---|---|---|
| Contributors first, most commits first, with avatars; the PR's author left out | `content/reviewers.js` | reviewers |
| The list comes from the contributors graph; where GitHub has none (private repo on a Free plan), from the repo's "Contributors" box (top 14) | `content/common.js` | reviewers |
| Manual list per repo from the options wins | `content/common.js` | **no test** |
| List cached 10 minutes; an old list is better than none | `content/common.js` | reviewers |
| Search box; Enter picks the first match | `content/reviewers.js` | reviewers |
| Teams and others already requested stay visible, so they can be removed | `content/reviewers.js` | reviewers |
| "Show all users from the company" and "← Only contributors" | `content/reviewers.js` | reviewers |
| No list at all: a note, and GitHub's own list | `content/reviewers.js` | reviewers |
| Fills the picker's width, above GitHub's list (not beside it) | `content/reviewers.css` | reviewers |
| **Safety:** GitHub's search is cleared before the picker closes, so no reviewer is dropped | `content/reviewers.js` | reviewers |
| A contributor GitHub doesn't offer gets a message | `content/reviewers.js` | reviewers |

## Assignee picker
| Behaviour | Code | Tested by |
|---|---|---|
| Hides non-contributors; keeps who is assigned | `content/assignee.js` | reviewers |
| Hides nobody if there is no list, or only the top 14 | `content/assignee.js` | reviewers (no list); **no test** for top 14 |

## Auto-mark files as Viewed
| Behaviour | Code | Tested by |
|---|---|---|
| A file is ticked once its top and bottom were on screen and it scrolled out of the top | `content/autoviewed.js` | pages |
| Last files ticked on leaving (review button, PR tab, link, browser tab) | `content/autoviewed.js` | pages |
| The page stays put while a file collapses | `content/autoviewed.js` | pages |
| "Auto" switch per file, remembered per PR | `content/autoviewed.js` | pages |
| Floating pause switch; off entirely in the options | `content/autoviewed.js`, `options.js` | pages |
| "Uncheck all viewed" button (bottom left) un-ticks every file; a file is ticked again only after it's read again | `content/autoviewed.js` | pages |

## Options page
| Behaviour | Code | Tested by |
|---|---|---|
| GitHubs: address, token, Enabled, Remove | `options.js` | host, upgrade |
| Token: link to GitHub's form (name and scopes filled in), Show/Hide, checked when pasted (whose, refused, missing `repo`), only with its own GitHub | `options.js` | host |
| Token part hidden for an empty company entry | `options.html`, `options.js` | host |
| No Save button: changes save by themselves (typing after a pause or on closing the tab), "Saved" shows; a half-typed address is never saved | `options.js` | host |
| Remove asks first when a token would be deleted | `options.js` | host |
| "Allow access" when the browser doesn't let the extension read a GitHub | `options.js` | **no test** |
| Contributor lists per repo | `options.js` | upgrade (kept) |
| Auto-viewed on/off, notification kinds | `options.js` | notify, upgrade |
| "Send a test notification" | `options.js` | **no test** |
| Status per GitHub and the last notifications sent | `options.js` | host (status), **no test** for the log |
| Opens by itself on install only if the browser hasn't granted a GitHub | `background.js` | host |

## Asking for a rating
Browsers have no rating dialog or API for extensions: this links to the store's page. Only copies from a store in `STORES` (by extension ID) ask; Edge isn't in it until its listing's address is known. The local Firefox build has the store's ID, so it asks too.

| Behaviour | Code | Tested by |
|---|---|---|
| A dialog after a merge from the list, once per browser, from a week after installing (or after updating from before 0.9.12) | `content/rate.js`, `content/merge.js`, `background.js` | notify, upgrade (the week starts) |
| Not over a merge box that is open | `content/merge.js` | notify (the box of that merge), **no test** for the next one |
| "Rate this extension" at the bottom of the options page; using it counts as asked | `options.js` | notify |
| Unpacked copies: no dialog, no link | `content/rate.js` | host (the link) |
| Firefox: its own listing | `content/rate.js` | **no test** |

## Development
| Behaviour | Code | Tested by |
|---|---|---|
| An unpacked copy reloads itself when the version on disk changes | `background.js` | **no test** |
