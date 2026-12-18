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

## D-008 — Engine on 3 repos (T-013)
Run: `node scripts/bench.js` (Node, global fetch, anonymous GitHub API). Risk formula after T-015. Dependents count uses depth 3.
Commit counts, time and heap for axios and vite are from the first run (100 commits each). The second run hit the anonymous API limit ("rate limited", 0 commits), so express shows its second-run time without commits.

| Repo | Files parsed | Files skipped | Truncated | Commits | Seconds | Peak heap MB | Top 3 files by dependents (dependents, score, level) |
|---|---|---|---|---|---|---|---|
| expressjs/express | 142 | 74 | no | rate limited | 1.0 (no commits) | 20.4 | lib/express.js (117, 70, high); index.js (113, 81, high); lib/application.js (101, 70, high) |
| axios/axios | 288 | 248 | no | 100 | 4.4 | 32.9 | lib/utils.js (133, 73, high); lib/helpers/bind.js (126, 70, high); lib/core/AxiosError.js (100, 73, high) |
| vitejs/vite | 800 | 936 | yes (MAX_FILES 800) | 100 | 10.1 | 42.3 | packages/vite/src/shared/utils.ts (199, 73, high); packages/vite/src/shared/constants.ts (198, 73, high); packages/vite/src/node/constants.ts (179, 73, high) |

- Before T-015, lib/express.js scored 43 (medium). With the log scale alone it scored 68, because it has only 3 direct dependents. A floor rule (100 or more dependents give at least 70) was added.
- Vite is cut at 800 files, so its dependent counts are lower bounds.

## D-009 — Day 2 result (Sat Dec 19, done early)
- Risk: log scale on all dependents + floor 70 when 100 or more dependents (W2). lib/express.js = 70 high.
- Panel (W3): 4 states, risk Lozenge, "why this score" table, repo line. Live on the dev site.
- Token (W3): optional, kvs.setSecret('repo-token'). Never returned; getConfig gives hasToken only.
- Security (coordinator): the issue panel and the admin page now use different functions.
  Panel function = getIssueImpact only. Admin function (admins only) = config, token, index.
- Demo repo (W5): tools/make-demo-repo.js, 25 commits, SHOP-1 high 77, SHOP-2 medium 60, SHOP-3 low 25.
- Open: the user pushes acme-shop-demo to a public GitHub repo and creates SHOP-1..6 in a Jira project with key SHOP (docs/DEMO.md). Then gate G2 can be checked.

## D-010 — Pivot: the user's .NET CodeGraph is the engine (Fri Dec 18)
- The user's real CodeGraph is a .NET tool: Roslyn extractor + SQL Server + 9 MCP tools for Cursor. Eval: 41x fewer tokens than ripgrep, 50/50 correct.
- Forge runs JS only, so CodeGraph.exe stays on the developer machine and publishes the graph to Forge. Forge stores and serves it.
- Spike (branch spike/mcp-sql, app v3.0.0 on dev): Forge SQL recursive CTE works; web trigger accepts 4 MB (8 MB fails); rovo:mcp deploys.
- Deploy notes: a web trigger is a major version change (needs --approve MAJOR_VERSION_RULE and forge install --upgrade). Forge warns that app.rovo is required for rovo:mcp from 5 Jan 2027.
- Retire the JS/TS file engine and GitHub fetch. Keep the Forge shell (panels, Rovo, queue, tests).
- Plan v2: artifact "CodeGraph Forge build plan".

## D-011 (Sat Dec 19): v2 live upload works
- CodeGraph.exe --publish uploaded eShopOnWeb to the dev site: 1316 nodes, 1525 edges, 145 commits, 1 chunk (1.1 MB), activated, 27.4 s end to end.
- The .NET repo history was rebuilt as one clean commit because the imported appsettings.json held a real SQL password. The user must rotate that password.
- The upload secret was shown in chat once; the user replaced it. Rule: the secret goes only into the terminal.

## D-012 (Fri Dec 18, a day early): Gate G1 passed
- Rovo agent "CodeGraph Navigator" in Jira answered "Who calls BasketService.AddItemToBasket?" from Forge SQL:
  IndexModel.OnPost (src/Web/Pages/Basket/Index.cshtml.cs:33) plus 2 unit tests, depth 1, 491 tokens. Correct against the source.
- Follow-up for Sun: callers must skip "contains" edges (seen in a local depth-3 run on the interface id).

## D-013 (Fri Dec 18): Sunday scope live, Rovo grounded in real tables
- CodeGraph.exe now links Entity Framework Core: Table nodes from DbSet properties, reads/writes from DbContext and generic repository calls. eShopOnWeb: 7 tables, 58 data edges.
- Live Rovo: "impact of CG-1" -> risk 61 high, reviewer Lena Fischer, table Baskets, 1804 tokens. "checkout down to the database" -> Baskets, Catalog, Orders (all from the graph), 3460 tokens.
- Bug found in the live test: two Rovo actions sent wrong input names, and the agent invented tables. Fixed the inputs; the prompt now forbids naming objects that no action returned.
- Reviewers come only from commits in the 90 days before the issue's newest commit.
- Upload chunk default is 1 MiB (live rate about 2 ms per row; 2 MiB chunks risk the web trigger time limit).
- Token saving on eShopOnWeb is about 3.6x (small repo, 10k lines). The 41.1x figure is the user's .NET eval on a large solution. Present both honestly.
