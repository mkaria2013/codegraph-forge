# GLOSSARY

All agents use these words with these meanings only. Write all messages in ASD-STE100 Simplified Technical English.
Technical names (file paths, module names, function names) are allowed as they are.

| Word | Meaning | Do not use |
|---|---|---|
| graph | The stored data of one repository (`RepoGraph`). | code map, tree |
| file node | One entry in `graph.files`. | vertex, module (for a file) |
| import | A link from one file to a file that it imports. | edge, dependency link |
| dependent | A file that imports a changed file, directly or through other files. | consumer, child |
| blast radius | The changed files, their dependents, the risk and the reviewers (`BlastRadius`). | impact set, ripple |
| risk score | A number from 0 to 100 for one change. | danger, severity |
| owner | A person who changed a file often in recent commits. | maintainer, assignee |
| index | To download, parse and store a repository. | scan, crawl, ingest |
| surface | One place where a user sees CodeGraph (issue panel, admin page, Rovo agent). | view, widget |
| gate | A check that must pass before the next day starts. | milestone |
| contract | The file `contracts/graph-schema.js`. | spec, interface |

## STE rules (short form)
1. Write a procedure sentence in 20 words or fewer. Write a description sentence in 25 words or fewer.
2. Write one instruction in one sentence. Use the imperative.
3. Use the active voice.
4. Use articles ("a", "the").
5. Write a paragraph of 6 sentences or fewer.
6. Put WARNING or CAUTION before the step it applies to.
7. Give numbers and units, not "fast" or "big".

## Message templates
```
TASK: T-<nnn>
TO: W<n> (<role>)
DAY: <n>
GOAL: <one sentence>
INPUT: <files, functions>
STEPS:
1. <instruction>
DONE WHEN: <measurable check>
DO NOT: <limits>
```
```
REPORT: T-<nnn>
FROM: W<n>
STATUS: DONE | PARTIAL | FAILED
RESULT: <what works now>
TESTS: <n> pass. <n> fail.
CHANGED: <files>
NOTE: <risks, items for the coordinator>
```
```
BLOCKED: T-<nnn>
FROM: W<n>
PROBLEM: <one sentence>
NEED: <what must change, and who must change it>
EFFECT: <what stops>
SUGGESTION: <one possible answer>
```
