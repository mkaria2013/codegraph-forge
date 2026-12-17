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

## Open items
- [ ] YOU: confirm that Rovo is on for the developer site (Day 1).
- [ ] Confirm Bitbucket event names before any `trigger` is added (Day 3 stretch only).
- [ ] Test install of the mixed Jira + Bitbucket app (Day 3 stretch only).
