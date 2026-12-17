# CodeGraph

Know what a change can break before you merge it.

CodeGraph is a Forge app for Jira and Rovo. It indexes a public Bitbucket or GitHub repository
(JavaScript and TypeScript), builds an import graph, and links Jira issues to the files that their commits change.

- **Jira issue panel "Code impact"**: risk score, changed files, files that depend on them, suggested reviewers, tests to run.
- **Rovo agent "CodeGraph Navigator"** with three actions: `get-blast-radius`, `find-dependents`, `find-owners`.
- **Jira admin page "CodeGraph"**: enter the repository URL and index it.

Everything runs on Forge: no external server and no API key.

## Run it yourself (developer steps)

You need Node.js 22 LTS, an Atlassian developer site with Jira (and Rovo for the agent), and the Forge CLI.

```powershell
npm install -g @forge/cli
```

```powershell
forge login
```

```powershell
npm install
```

```powershell
forge register
```

`forge register` puts your own app ID into `manifest.yml`. Then deploy and install:

```powershell
forge deploy
```

```powershell
forge install --product jira
```

Open Jira settings, Apps, CodeGraph. Enter a public repository URL, for example
`https://bitbucket.org/atlassian/atlassian-connect-js`, and select **Index now**.

## Tests

```powershell
npm test
```

## Team files
`TASKS.md`, `DECISIONS.md` and `GLOSSARY.md` describe how the
team builds this app. All team messages use ASD-STE100 Simplified Technical English.
