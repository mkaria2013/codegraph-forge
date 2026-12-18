/**
 * Forge entry points. Owner: Coordinator. Glue only: no feature logic here.
 * manifest.yml handlers: index.resolver (issue panel), index.adminResolver (admin page),
 * index.upload (web trigger codegraph-upload), and 11 Rovo actions (also exposed through rovo:mcp):
 * index.rovoListProducts, rovoFindMethod, rovoGetCallers, rovoGetCallees, rovoGetMethodDetail, rovoGetLayerMap,
 * rovoGetFeatureStack, rovoGetDbFootprint, rovoGetTableUsage, rovoDiffSince, rovoGetIssueImpact.
 */
const Resolver = require('@forge/resolver').default;
const { kvs } = require('@forge/kvs');
const { webTrigger } = require('@forge/api');
const { sql, migrationRunner } = require('@forge/sql');

const { createForgeSqlStore } = require('./sql/forgeSqlStore');
const { handleUpload, toOutputKey } = require('./sql/ingest');
const { createTools } = require('./tools');
const { registerResolvers } = require('./jira/resolvers');
const { createHandlers } = require('./rovo/handlers');
const { KEYS } = require('../contracts/graph-v2');

const graphStore = createForgeSqlStore({ sql, migrationRunner });
const now = () => new Date().toISOString();

const tools = createTools(graphStore, {});
const uiStore = { listSources: () => graphStore.listSources() };

// Admin "Load sample": store the bundled eShopOnWeb graph (src/sample) like a normal publish.
// It uses the sample's own product and source ids, so it replaces an earlier copy instead of adding a duplicate.
async function loadSample() {
  const g = require('./sample/eshop-graph.json');
  const uploadId = 'sample-' + Date.now();
  const sourceId = g.meta.sourceId;
  const parts = [];
  const per = 1000;
  for (let i = 0; i < g.nodes.length; i += per) parts.push({ nodes: g.nodes.slice(i, i + per) });
  for (let i = 0; i < g.edges.length; i += per) parts.push({ edges: g.edges.slice(i, i + per) });
  parts.push({ commits: g.commits });
  let res;
  for (let index = 0; index < parts.length; index++) {
    const chunk = Object.assign({ protocol: 1, uploadId, sourceId, index, total: parts.length }, parts[index]);
    if (index === 0) chunk.meta = g.meta;
    res = await graphStore.ingestChunk(chunk);
    if (!res || res.ok === false) return res || { ok: false, error: 'ingest failed' };
  }
  return Object.assign({}, res, { counts: g.meta.counts });
}

// UI resolvers. The issue panel (any Jira user) gets read functions only.
// The admin page (Jira admins only) manages sources, the upload secret and the sample.
const panelResolver = new Resolver();
registerResolvers(panelResolver, { tools }, 'panel');
exports.resolver = panelResolver.getDefinitions();
const adminResolver = new Resolver();
registerResolvers(adminResolver, { store: uiStore, kvs, webTrigger, now, loadSample }, 'admin');
exports.adminResolver = adminResolver.getDefinitions();

// Web trigger: CodeGraph.exe --publish sends signed graph chunks here (docs/PROTOCOL.md).
// Static web trigger: the reply is one of the fixed outputs in manifest.yml, so no data leaves Atlassian.
exports.upload = async (request) => ({ outputKey: toOutputKey(await handleUpload(request, { store: graphStore, getSecret: () => kvs.getSecret(KEYS.uploadSecret) })) });

// Rovo actions (and MCP tools). See src/rovo/handlers.js for input handling and the token meter.
const rovo = createHandlers(tools, { store: graphStore });
exports.rovoListProducts = (p) => rovo['list-products'](p);
exports.rovoFindMethod = (p) => rovo['find-method'](p);
exports.rovoGetCallers = (p) => rovo['get-callers'](p);
exports.rovoGetCallees = (p) => rovo['get-callees'](p);
exports.rovoGetMethodDetail = (p) => rovo['get-method-detail'](p);
exports.rovoGetLayerMap = (p) => rovo['get-layer-map'](p);
exports.rovoGetFeatureStack = (p) => rovo['get-feature-stack'](p);
exports.rovoGetDbFootprint = (p) => rovo['get-db-footprint'](p);
exports.rovoGetTableUsage = (p) => rovo['get-table-usage'](p);
exports.rovoDiffSince = (p) => rovo['diff-since'](p);
exports.rovoGetIssueImpact = (p) => rovo['get-issue-impact'](p);
