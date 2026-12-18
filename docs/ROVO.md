# ROVO: CodeGraph Navigator agent

The agent has 10 actions. Each action calls one tool in `src/tools`. The handlers are in `src/rovo/handlers.js`.
The prompt is in `docs/rovo-prompt.txt` (1790 characters; the limit is 4000). The manifest part is in `docs/rovo-manifest-snippet.yml`.

## Actions

| Action key | Tool | Handler in index.js | Inputs (all strings) |
|---|---|---|---|
| find-method | find_method | rovoFindMethod | name_or_partial |
| get-callers | get_callers | rovoGetCallers | method_id, depth, source_id |
| get-callees | get_callees | rovoGetCallees | method_id, depth, source_id |
| get-method-detail | get_method_detail | rovoGetMethodDetail | method_id, source_id |
| get-layer-map | get_layer_map | rovoGetLayerMap | layer |
| get-feature-stack | get_feature_stack | rovoGetFeatureStack | name_or_partial |
| get-db-footprint | get_db_footprint | rovoGetDbFootprint | method_id, depth, source_id |
| get-table-usage | get_table_usage | rovoGetTableUsage | table, depth |
| diff-since | diff_since | rovoDiffSince | date (yyyy-MM-dd) |
| get-issue-impact | get_issue_impact | rovoGetIssueImpact | issue_key (or the open issue) |

Each result is the tool result plus `meter`. The handler converts `depth` to a number. It removes `context` and blank inputs.
For get-issue-impact the key comes from `issue_key`, then `issueKey`, then `context.jira.issueKey`, then `context.issueKey`.
The input name `issue_key` for get_issue_impact is an assumption. Check it against W2's tool.

## Token meter

`meter = {answerTokens, baselineTokens, ratio, files}`.
- answerTokens: the tokens of the tool answer (ceil of JSON length / 4).
- baselineTokens: for each distinct file in the answer, (lines in the file) x 10 tokens per line. Lines in a file = the largest `lineEnd` of any node in that file in the graph. If the graph gives no size, the minimum is 50 lines.
- ratio: baselineTokens / answerTokens, 1 decimal.

The constant is 10 tokens per line (`TOKENS_PER_LINE` in `src/rovo/meter.js`). Forge has no file contents, so this is an estimate.
The .NET eval of CodeGraph measured 41.1x fewer tokens on 50 prompts. That is a .NET number. It is not the live number of this app.
Run `node scripts/token-meter.js` for the table on the sample graph.

## Eval: 10 questions (`node scripts/eval-rovo.js`)

The eval runs the routed action on the sample graph and checks the facts. It does not test the LLM. Check the LLM layer by hand.

| # | Question | Action | Expected facts |
|---|---|---|---|
| 1 | Who calls BasketService.AddItemToBasket? | get-callers, depth 3 | IndexModel.OnPost |
| 2 | What does BasketService.AddItemToBasket call? | get-callees, depth 2 | Basket.AddItem |
| 3 | Show the detail of CheckoutModel.OnPost | get-method-detail | Checkout.cshtml.cs |
| 4 | What does the checkout page call, down to the database? | get-callees, depth 5 | OrderService.CreateOrderAsync |
| 5 | Who calls Order.SetNote? | get-callers, depth 3 | OrderService.CreateOrderAsync |
| 6 | Overview of the Service layer | get-layer-map | BasketService |
| 7 | Show the stack of the Checkout feature | get-feature-stack | CheckoutModel |
| 8 | What tables does checkout touch? | get-db-footprint, depth 5 | a successful answer (the sample has no table nodes) |
| 9 | Who uses the table Orders? | get-table-usage | a successful answer (the sample has no table nodes) |
| 10 | What is the impact of CG-1? | get-issue-impact | BasketService.AddItemToBasket |

Questions 6 to 10 wait for the new tools (T-110). The eval marks them PENDING until the tools exist.

## Outside MCP client check: how to connect

Goal: use the app tools from an MCP client outside Atlassian, for example a desktop AI assistant or an IDE.
- The manifest has a `rovo:mcp` module (`codegraph-mcp`) with the 10 tools. Forge runs it inside Atlassian and exposes the tools to Rovo.
- UNVERIFIED: whether Forge gives an MCP endpoint that an outside client can call, and how the client signs in. We did not find this in a source that we can confirm. Before the demo, read the Forge docs for `rovo:mcp` and test with one outside client.
- If Forge does not allow it, use the Atlassian Rovo MCP server or the C# MCP server (`CodeGraph.McpServer`) for the outside client check. Same tool names, same inputs.
