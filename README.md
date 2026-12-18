# CodeGraph

Know what a change can break before you merge it, without making an AI agent read your source files.

CodeGraph is a Forge app for Jira and Rovo. A small extractor reads your codebase on your own machine and uploads a
**call graph**: methods, HTTP routes, tables, stored procedures and the links between them. The app stores the graph
in Forge SQL. Rovo and the Jira issue panel then answer questions from the graph in a few hundred tokens, where an
agent that searches and reads files needs tens or hundreds of thousands.

Two languages use the same app and the same tools:

| Language | Extractor | Reads |
|---|---|---|
| .NET (C#) | [codegraph-dotnet](https://github.com/mkaria2013/codegraph-dotnet) | ASP.NET Core, EF Core, Dapper, stored procedures, SQL scripts |
| Java | [codegraph-java](https://github.com/mkaria2013/codegraph-java) | Spring Boot, JPA / Hibernate, Spring Data, JDBC, SQL scripts |

## What you get

- **Rovo agent "CodeGraph Navigator".** Ask in plain words: "who calls OrderService.Submit", "which tables does the
  checkout endpoint write", "which entry points use table Orders". The agent names the language of each product and
  uses the right words for it (namespace and attribute for .NET, package and annotation for Java).
- **Jira issue panel "Code impact".** For an issue with linked commits: the changed members, the callers above them
  grouped by layer, the tables touched, a risk score, the tests that cover the change, and suggested reviewers.
- **Jira admin page "CodeGraph".** Shows the upload URL, creates the upload secret, lists the published products with
  their language and size, and gives the publish command for .NET and for Java.
- **MCP server (`rovo:mcp`).** The same tools for an outside MCP client.

Each codebase has a **product id**, and a product can have several sources (repositories). .NET and Java products
live side by side.

## Tools

All tools return `{ success, data, error, answerTokens }`, take an optional `product_id`, and page long answers
(40 members per page, grouped by layer and class, with totals so nothing is hidden).

| Tool | Answer |
|---|---|
| `list_products` | Products and sources with language, size and last publish |
| `find_method` | Members by name, `Class.Method`, or route |
| `get_callers` | Who calls a member, by layer, up to 5 levels, with the HTTP routes at the top |
| `get_callees` | What a member calls, down to tables and procedures |
| `get_method_detail` | One member: file, lines, summary, direct links |
| `get_layer_map` | Members of one layer |
| `get_feature_stack` | A feature from UI to database, layer by layer |
| `get_db_footprint` | Tables read and written and procedures executed below a member or feature |
| `get_table_usage` | Members that use a table, and the entry points above them |
| `diff_since` | Members changed since a commit or date |
| `get_issue_impact` | The impact of a Jira issue (the data of the issue panel) |

## Runs on Atlassian

The app has no external server and sends no data out of Atlassian. Storage is Forge SQL and Forge KVS. The upload
endpoint is a Forge web trigger with static responses. Each upload chunk is signed with HMAC-SHA256 and a secret that
the admin creates on the admin page. The Forge CLI reports the app as eligible for Runs on Atlassian.

## Measured results

Token saving for "who calls X": the tokens an agent reads with a text search over the real files, divided by the
tokens of the CodeGraph answer. Details and method: `docs/BENCHMARK.md` (.NET) and the README of codegraph-java.

| Codebase | Language | Members | Median saving |
|---|---|---|---|
| Jellyfin, Bitwarden server, nopCommerce (30 questions) | C# | 12.9k to 26.5k | 125x |
| Shopizer | Java | 7.7k | 193x |
| ThingsBoard | Java | 45.9k | 239x |
| Apache Fineract | Java | 43.8k | 359x |

The two rows of method differ: the .NET questions use the most-called methods; the Java questions use 20 random
service and repository methods with 2 to 30 callers. Both read the first 400 lines of each matching file.
On the Java projects a random sample of graph facts was checked against the source: calls and routes 100% correct.

## Install and publish

1. Install the app on your Jira site (install link: see the submission page).
2. In Jira, open **Settings, Apps, CodeGraph**. Select **Create upload secret** and run the shown line in PowerShell.
3. Publish a codebase with the command shown on that page.

.NET:

```powershell
CodeGraph.exe --publish --solution "C:\path\App.sln" --product my-shop --source my-shop-api --url "<upload URL>"
```

Java:

```powershell
$env:CODEGRAPH_UPLOAD_URL = "<upload URL>"
```

```powershell
java -jar codegraph-java.jar "C:\path\project" --publish --product my-shop --source my-shop-api
```

4. Open Rovo chat, pick the agent **CodeGraph Navigator**, and ask a question. To try the app without a codebase,
   select **Load sample (eShopOnWeb)** on the admin page.

The extractors read source only. The Java extractor does not build or run the project.

## Run it yourself (developer steps)

You need Node.js 22 LTS, an Atlassian developer site with Jira and Rovo, and the Forge CLI.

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

```powershell
forge deploy
```

```powershell
forge install --product jira
```

## Tests

```powershell
npm test
```

```powershell
node scripts/eval-rovo.js
```

`npm test` runs the unit tests (stores, upload, tools, Java and .NET graphs). `eval-rovo.js` runs ten reference
questions against the sample graph.

## More documents

- `docs/PROTOCOL.md`: the upload protocol.
- `docs/ROVO.md`: the agent, its actions and the eval questions.
- `docs/BENCHMARK.md`: the large-repository benchmark for .NET.
- `docs/DEMO-v2.md`: the demo story.
