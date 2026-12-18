// The made-up PRs `npm run stage` shows on the real github.com: one of each state the dashboard knows. Edit freely:
// the format is e2e/fake-github.mjs's "world". `me` is the account signed in to the staging window.
//
// The extension draws the sidebar list, My threads, Re-review and the badges from this. GitHub's own list in the
// middle of the page stays real: chips and Merge buttons appear there only for real PRs, so a PR here gets them when
// its repo and number match a PR GitHub lists on that page.
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();

export default function stageWorld(me) {
  const approved = (n, extra = {}) => [{ id: `${n}1`, state: "APPROVED", author: "alice", at: ago(120), ...extra }];
  const pr = (repo, number, title, extra) => ({ repo, number, title, headSha: `head${number}`, comments: [], threads: [], reviews: [], ...extra });
  const waitingOn = [{ login: "carol", at: ago(60) }];
  return {
    world: {
      me,
      mine: [
        // Needs your attention: a new comment
        pr("acme/shop", 101, "Add Apple Pay to checkout", { checks: "SUCCESS", mergeState: "BLOCKED", pendingReviewers: waitingOn, comments: [{ author: "alice", at: ago(3) }] }),
        // GitHub would merge it, but bob just commented: red, no Merge button
        pr("acme/shop", 103, "Cache product images", { checks: "SUCCESS", mergeState: "CLEAN", reviewDecision: "APPROVED", reviews: approved(103), comments: [{ author: "bob", at: ago(2) }] }),
        // Ready to merge: green, Merge button
        pr("acme/api", 102, "Rate limit the login endpoint", { checks: "SUCCESS", mergeState: "CLEAN", reviewDecision: "APPROVED", reviews: approved(102) }),
        // GitHub would merge it, comment read but not answered: In progress ("1 comment to answer")
        pr("acme/api", 110, "Move sessions to Redis", { checks: "SUCCESS", mergeState: "CLEAN", reviewDecision: "APPROVED", reviews: approved(110), comments: [{ author: "erin", at: ago(30) }] }),
        // In progress: checks failing
        pr("acme/web", 106, "Dark mode for settings", { checks: "FAILURE", mergeState: "UNSTABLE", pendingReviewers: waitingOn }),
        // Their turn: waiting on reviewers
        pr("acme/web", 104, "Upgrade to React 19", { checks: "SUCCESS", mergeState: "BLOCKED", pendingReviewers: waitingOn }),
      ],
      theirs: [
        // My threads (PRs by others I commented on or reviewed)
        // two unread replies to me, and a thread I resolved
        { repo: "acme/web", number: 24, title: "Migrate the build to Vite", author: "grace", comments: [], threads: [
          { path: "vite.config.ts", comments: [{ author: me, at: ago(120) }, { author: "grace", at: ago(6) }, { author: "grace", at: ago(2) }] },
          { path: "package.json", resolved: true, comments: [{ author: "grace", at: ago(200) }, { author: me, at: ago(150) }] },
        ] },
        // one unread reply
        { repo: "acme/api", number: 21, title: "Retry failed webhooks", author: "bob", comments: [], threads: [{ path: "src/webhooks.ts", comments: [{ author: me, at: ago(50) }, { author: "bob", at: ago(1) }] }] },
        // an open thread where I wrote last: waiting on them
        { repo: "acme/infra", number: 26, title: "Terraform: add a staging database", author: "ivan", comments: [], threads: [{ path: "db.tf", comments: [{ author: "ivan", at: ago(300) }, { author: me, at: ago(40) }] }] },
        // all resolved
        { repo: "acme/shop", number: 25, title: "Fix currency rounding", author: "henry", comments: [], threads: [
          { path: "src/money.ts", resolved: true, comments: [{ author: "henry", at: ago(500) }, { author: me, at: ago(400) }] },
          { path: "src/money.test.ts", resolved: true, comments: [{ author: me, at: ago(480) }] },
        ] },
        // just a comment in the conversation, and a draft
        { repo: "acme/shop", number: 22, title: "Cache the user list", author: "erin", comments: [{ author: me, at: ago(90) }], threads: [] },
        { repo: "acme/web", number: 23, title: "New header", author: "frank", isDraft: true, comments: [{ author: me, at: ago(80) }], threads: [] },
        // merged with a reply I haven't read: listed with "Show closed too"
        { repo: "acme/api", number: 27, title: "Drop the v1 endpoints", author: "frank", state: "MERGED", comments: [{ author: me, at: ago(45) }, { author: "frank", at: ago(40), body: `@${me} done` }], threads: [] },
      ],
      // Asked to review again; reviewedSha: I reviewed an older commit (the re-review bar on the PR pages)
      reRequested: [
        { repo: "acme/web", number: 31, title: "New checkout flow", author: "carol", requestedAt: ago(5), requestedBy: "carol", reviewedSha: "old31" },
        { repo: "acme/api", number: 32, title: "Paginate the orders API", author: "bob", requestedAt: ago(25), requestedBy: "bob", reviewedSha: "old32" },
      ],
      // Re-review: my approval was dismissed by a new push
      dismissed: [
        { repo: "acme/shop", number: 41, title: "Bump payments SDK", author: "dave", approvedSha: "old41", headSha: "new41", approvedAt: ago(60), dismissedAt: ago(4) },
        { repo: "acme/web", number: 42, title: "Add feature flags", author: "grace", approvedSha: "old42", headSha: "new42", approvedAt: ago(180), dismissedAt: ago(35) },
        { repo: "acme/api", number: 43, title: "Split the user service", author: "ivan", approvedSha: "old43", headSha: "new43", approvedAt: ago(900), dismissedAt: ago(240) },
        { repo: "acme/infra", number: 44, title: "Rotate the TLS certificates", author: "henry", approvedSha: "old44", headSha: "new44", approvedAt: ago(1500), dismissedAt: ago(600) },
      ],
    },
    // The count on GitHub's "Review requests" tab (the extension's badge reads it from the tab's page data).
    reviewRequests: 4,
    // PRs already opened (their comments read), as "owner/repo#n".
    seen: ["acme/api#110"],
    // Re-review "N files changed since my approval": the token works that out, GitHub's page data can't. Given here.
    since: {
      "acme/shop#41": { files: 3, commits: 2, approx: false, paths: ["src/payments/sdk.ts", "package.json", "package-lock.json"] },
      "acme/web#42": { files: 1, commits: 1, approx: false, paths: ["src/flags.ts"] },
      "acme/api#43": { files: 12, commits: 5, approx: true, paths: ["src/users/service.ts", "src/users/repo.ts", "src/users/api.ts", "src/auth/session.ts", "test/users.test.ts"] },
      "acme/infra#44": { files: 2, commits: 1, approx: false, paths: ["certs/renew.sh", "nginx.conf"] },
    },
  };
}

// ---- The reviewers picker: a made-up organization (npm run stage:reviewers, and e2e:reviewers) ----
// Everyone in `members` is in the organization, so GitHub's own list ("Show all users from the company") offers them.
// `commits` makes a member a contributor of the repo: only those are in the extension's list.
const members = [
  ["amara-okafor", "Amara Okafor", 412], ["bruno-silva", "Bruno Silva"], ["chen-wei", "Chen Wei", 268],
  ["daria-kozlova", "Daria Kozlova"], ["elif-yilmaz", "Elif Yilmaz", 193], ["farid-haddad", "Farid Haddad"],
  ["grace-kim", "Grace Kim", 154], ["hugo-martin", "Hugo Martin"], ["ines-garcia", "Ines Garcia"],
  ["jonas-berg", "Jonas Berg", 97], ["kavya-rao", "Kavya Rao"], ["liam-obrien", "Liam O'Brien", 61],
  ["mei-tanaka", "Mei Tanaka"], ["noah-fischer", "Noah Fischer", 44], ["olga-petrova", "Olga Petrova"],
  ["pablo-ruiz", "Pablo Ruiz", 29], ["quinn-taylor", "Quinn Taylor"], ["rosa-lindqvist", "Rosa Lindqvist", 18],
  ["sven-dekker", "Sven Dekker"], ["tariq-aziz", "Tariq Aziz", 12], ["uma-nair", "Uma Nair"],
  ["viktor-horvat", "Viktor Horvat", 7], ["wanjiru-mwangi", "Wanjiru Mwangi"], ["ximena-torres", "Ximena Torres", 3],
  ["yusuf-demir", "Yusuf Demir"], ["zofia-nowak", "Zofia Nowak", 2], ["a-very-long-login-name-for-layout", "Maximiliana Featherstonehaugh-Vandersloot", 1],
];
// A drawn avatar (initials on a colour): no network, no real people.
const avatar = (name, k) => {
  const initials = name.split(/[ -]/).slice(0, 2).map((w) => w[0]).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="hsl(${(k * 47) % 360} 55% 45%)"/><text x="20" y="26" font-family="sans-serif" font-size="16" fill="#fff" text-anchor="middle">${initials}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
};

// list: where the contributors come from. "graph" (public or paid repos), "box" (a private repo on GitHub Free: no
// graph, only the home page's box with the top 14), "none" (neither answers).
export function reviewersWorld(me, list = "graph") {
  const people = Object.fromEntries(members.map(([login, name], k) => [login, { name, avatar: avatar(name, k) }]));
  people[me] = { name: "You", avatar: avatar("You", 3) };
  const contributors = [...members.filter((m) => m[2]), [me, "You", 88]]
    .map(([login, , commits]) => ({ login, commits, avatar: people[login].avatar }))
    .sort((a, b) => b.commits - a.commits);
  const repo = "acme/shop";
  return {
    me,
    mine: [],
    theirs: [],
    prAuthor: "chen-wei", // someone else's PR: you can be asked to review it, its author can't
    picker: { company: Object.keys(people), requested: ["grace-kim", "acme/payments-team"], people },
    contributors: list === "graph" ? { [repo]: contributors } : {},
    noInsights: list !== "graph",
    contributorBox: list === "box" ? { [repo]: contributors.map((c) => c.login) } : {},
    contributorCalls: 1, // the graph is ready (no "still computing" answer)
  };
}
