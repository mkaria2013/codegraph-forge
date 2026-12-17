# TASKS

Owner: Coordinator. Status: TODO | DOING | DONE | BLOCKED. All times IST.
Read `GLOSSARY.md` and `contracts/graph-schema.js` before any task.

## Folder owners
| Folder | Owner |
|---|---|
| `manifest.yml`, `package.json` | W1 (platform) — the coordinator edits them until W1 starts |
| `contracts/`, `src/index.js`, `src/rovo/`, `*.md` in the root | C (coordinator) |
| `src/engine/`, `src/storage/`, `test/engine/`, `test/storage/` | W2 (graph engine + store) |
| `src/source/`, `src/jira/`, `src/frontend/`, `test/source/`, `test/jira/` | W3 (Jira surfaces + repo source) |
| `src/rovo/` (from Day 3) | W4 (Rovo agent) |
| `docs/`, `fixtures/`, `test/e2e/` | W5 (QA + release) |

## Module interfaces (the coordinator wires these in `src/index.js`)
- `src/engine/index.js` (W2)
  - `parseFile(path, source) -> FileNode`
  - `buildGraph({repo, ref, sources: [{path, source}], commits: Commit[]}) -> RepoGraph`
  - `blastRadius(graph, {files?: string[], issueKey?: string}) -> BlastRadius`
  - `dependentsOf(graph, path, depth = 3) -> {path, depth, via}[]`
  - `ownersOf(graph, pathOrFolder) -> {author, count}[]`
- `src/storage/graphStore.js` (W2)
  - `createGraphStore(kvs) -> { saveGraph(graph), loadGraph(repo), getConfig(), setConfig(cfg), getStatus(), setStatus(s) }`
  - `kvs` has `get(key)`, `set(key, value)`, `delete(key)` (the `@forge/kvs` default export, or an in-memory fake in tests).
- `src/source/repoSource.js` (W3)
  - `parseRepoUrl(url) -> {provider: 'bitbucket'|'github', owner, name, repo: 'bitbucket:owner/name'}` (throws on a bad URL)
  - `fetchSources(repoUrl, ref, fetchFn) -> {sources: [{path, source}], stats}` (tar.gz download, own tar reader, filter by `SUPPORTED_EXTENSIONS` and `LIMITS`)
  - `fetchCommits(repoUrl, ref, fetchFn) -> Commit[]`
- `src/jira/resolvers.js` (W3)
  - `registerResolvers(resolver, deps)` adds: `getConfig`, `saveConfig`, `startIndex`, `getIndexStatus`, `getIssueImpact`.
  - `deps = { store, queue, engine }` so that tests can use fakes.

## Day 1 — Fri Dec 18
| ID | Owner | Task | Status |
|---|---|---|---|
| T-001 | C | Repo skeleton, manifest (validated), contract, GLOSSARY, DECISIONS, agent files | DONE |
| T-002 | W2 | Engine: parser, graph builder, blast radius, risk score, owners, issue links. Unit tests. | DONE (23 tests) |
| T-003 | W2 | Graph store on KVS with chunks. Unit tests with an in-memory KVS. | DONE |
| T-004 | W3 | Repo source: URL parser, tar.gz reader, Bitbucket + GitHub archive and commits. Unit tests with a fixture archive. | DONE (19 tests with T-005) |
| T-005 | W3 | Jira resolvers and UI Kit screens: admin page (repo URL, index button, status) and issue panel (blast radius). | DONE (not yet run in Forge) |
| T-006 | C | `src/index.js` glue, queue worker, Rovo action handler. | DONE (8 tests) |
| T-007 | YOU | Install Node.js 22 LTS. Join the hackathon on Devpost. Make the developer site. Check that Rovo is on. | TODO |
| T-008 | YOU | `npm i -g @forge/cli`, `forge login`, `forge register`, `forge deploy`, `forge install`. | TODO |

Gate G1 (Fri 24:00): the app installs. `npm test` passes. `forge lint` shows 0 errors.

## Day 2 — Sat Dec 19
| ID | Owner | Task | Status |
|---|---|---|---|
| T-010 | W3 | Run a real index on the dev site. Fix all errors from `forge logs`. | TODO | — DONE (D-007)
| T-011 | W3 | Issue panel: polish layout, empty state, "not indexed" state, error state. | TODO |
| T-012 | W5 | Demo repo on Bitbucket: 3 to 5 services, real history, Jira keys in commits. | TODO |
| T-014 | W3 | Optional read-only API token on the admin page (kvs.setSecret). Panel note when commits are missing. | TODO |
| T-015 | W2 | Tune the risk formula: many dependents must give a high score. | TODO |
| T-013 | W2 | Test the engine on 3 public repos. Record time, file count and memory in DECISIONS.md. | TODO |

Gate G2 (Sat 22:00): the issue panel shows correct data for the demo repo and for one repo the team has not seen.

## Day 3 — Sun Dec 20
| ID | Owner | Task | Status |
|---|---|---|---|
| T-020 | W4 | Rovo agent: test 10 questions, tune the prompt. 9 of 10 must pass. | TODO |
| T-021 | W3 | Stretch: Bitbucket PR card (only after G2 passes). | TODO |
| T-022 | W5 | INSTALL.md draft and clean-site test plan. | TODO |

## Day 4 — Mon Dec 21: freeze at 12:00. Production deploy, install link, clean-site test.
## Day 5 — Tue Dec 22: video, Devpost text, submit by 18:00.
