# DECISIONS

Owner: Coordinator. Each decision has an ID, a date and a reason. Write in ASD-STE100.

## D-001 — Deadline and scope (Fri Dec 18)
- The Devpost deadline is Wed Dec 23, 01:30 IST (Tue Dec 22, 12:00 PT).
- We submit by Tue Dec 22, 18:00 IST.
- One submission can win one Grand Prize and one Bonus Prize. We target **Best Agents** only.
- Core: Jira issue panel, Jira admin page, Rovo agent with 3 actions, JS/TS engine.
- Stretch (Day 3): Bitbucket PR card, Confluence byline.
- After the deadline: rovo:mcp, Teamwork Graph (graph:connector), merge check.

## D-002 — Module names (checked Fri Dec 18)
Source: the JSON schema in `@forge/manifest` 13.11.0, and `validate()` from the same package.
- These module names exist: `jira:issuePanel`, `jira:adminPage`, `rovo:agent`, `action`, `rovo:skill`,
  `rovo:mcp`, `rovo:agentConnector`, `graph:connector`, `bitbucket:repoPullRequestCard`, `consumer`, `trigger`.
- There is no module named `rovo:action`. The Rovo action module is `action` (with `actionVerb` and `inputs`).
- The runtime `nodejs22.x` is valid.
- Egress uses the new format: `- address: host` plus `inScopeEUD`. The old string list gives a deprecation warning.
- A manifest with Jira modules and a Bitbucket module passes `validate()`. The install of such an app is **not yet tested**.
- Function `timeoutSeconds` is 1 to 900. The index worker uses 600.

## D-003 — Where the code comes from (Fri Dec 18)
Problem: Forge storage is separate for each installation. An install on a Bitbucket workspace and an install on
a Jira site do not share KVS. So the Jira panel and Rovo cannot read a graph that a Bitbucket install wrote.

Decision: the Jira-site install reads code directly from a public repository URL that an admin enters.
- Bitbucket: `https://bitbucket.org/{ws}/{repo}/get/{ref}.tar.gz` (one request, tested: HTTP 200, no redirect)
  and `https://api.bitbucket.org/2.0/repositories/{ws}/{repo}/commits` (tested: works with no login).
- GitHub (second): `https://codeload.github.com/{owner}/{repo}/tar.gz/{ref}` (tested: HTTP 200).
- Bitbucket is first, because it is an Atlassian product.
- Effect for judges: they need only a Jira site and a public repo URL. They do not need a Bitbucket workspace.
- Limit: public repositories only in the hackathon version. State this in INSTALL.md.

## D-004 — Storage and indexing
- Store one graph per repo in Forge KVS, split into chunks below 200 KB (`KEYS` in contracts/graph-schema.js).
- The admin page starts an index. The resolver puts a job on the queue `codegraph-index`.
  The consumer `index-worker` (600 s timeout) downloads, parses and stores the graph.
- No Forge SQL: KVS needs no migrations, and we have 5 days.

## D-005 — Parser and Day 1 results (Fri Dec 18)
- @babel/parser is pinned to 7.x. Version 8 is ESM-only and fails with require() on Node 18.
- Live end-to-end check on this PC (real downloads, in-memory store, real engine and Rovo actions):
  - github:expressjs/express: 142 files, 100 commits (20 with files), 3 issue keys, 6.0 s, 1 KVS chunk.
    lib/express.js has 117 dependents, risk 43 (medium).
  - bitbucket:atlassian/atlassian-connect-js: 130 files, 3.0 s. **0 commits**: the anonymous Bitbucket API
    was rate-limited after earlier calls from this PC.
- RISK: anonymous Bitbucket and GitHub API limits are per IP, and Forge functions share outbound IPs.
  Without commits there are no issue links and no owners. The import graph and blast radius still work.
- Day 2 answer (T-014): an optional read-only access token on the admin page, stored with kvs.setSecret,
  sent only to the API host. Without a token, the panel says that issue links are limited.
- The risk formula underweights many dependents (117 dependents gives only 43). Tune on Day 2 (T-015).

## D-006 — First Jira test: blank screen is a local DNS block (Fri Dec 18)
- forge deploy (development) and forge install on one-atlas-o8d6g.atlassian.net succeeded. forge lint: 0 issues.
- The admin page showed only grey loading bars. Console: "Failed to open iframe bridge ... Handshake timeout".
- Cause: the DNS server of this PC (192.168.65.49) refuses queries for *.cdn.prod.atlassian-dev.net
  ("Query refused"). Public DNS (8.8.8.8, 1.1.1.1) resolves it to CloudFront.
- With the public address, the app page returns HTTP 200 (the Forge UI Kit bundle). So the deploy is correct.
- Fix on this PC: Windows DNS set to 1.1.1.1 / 8.8.8.8 (fix-dns.ps1). Judges are not affected.

## D-007 — First full test in Jira passes (Fri Dec 18)
- Bug found: KVS keys must match ^[a-zA-Z0-9:._\s-#]+$. Repo id "github:o/n" has "/". Fix: safeKeyPart() in contracts/graph-schema.js changes "/" to "#". Test: test/contracts/keys.test.js.
- Admin page: index of github:expressjs/express = 142 files, 100 commits, 4.4 s.
- Issue panel on ENGS-29: correct empty state ("No code change found").
- Rovo agent "CodeGraph Navigator": find-dependents of lib/express.js = 117 files.
- Gap: Rovo said risk "high"; engine says 43 (medium). T-015 must make the score and the agent agree.
- Gap: admin page heading shows two times; fields had no labels. Fixed in adminPage.jsx (Label, HelperMessage).

## Open items
- [ ] YOU: confirm that Rovo is on for the developer site (Day 1).
- [ ] Confirm Bitbucket event names before any `trigger` is added (Day 3 stretch only).
- [ ] Test install of the mixed Jira + Bitbucket app (Day 3 stretch only).
