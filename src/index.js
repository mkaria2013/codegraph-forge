/**
 * Forge entry points. Owner: Coordinator. Glue only: no feature logic here.
 * manifest.yml handlers: index.resolver (issue panel), index.adminResolver (admin page),
 * index.upload (web trigger codegraph-upload), index.rovoFindMethod, index.rovoGetCallers,
 * index.rovoGetCallees, index.rovoGetMethodDetail (Rovo actions, also exposed through rovo:mcp).
 */
const Resolver = require('@forge/resolver').default;
const { kvs } = require('@forge/kvs');
const { webTrigger } = require('@forge/api');
const { sql, migrationRunner } = require('@forge/sql');

const engine = require('./engine');
const { createGraphStore } = require('./storage/graphStore');
const { createForgeSqlStore } = require('./sql/forgeSqlStore');
const { handleUpload } = require('./sql/ingest');
const { createTools } = require('./tools');
const { registerResolvers } = require('./jira/resolvers');
const { KEYS } = require('../contracts/graph-v2');

const graphStore = createForgeSqlStore({ sql, migrationRunner });
const now = () => new Date().toISOString();

// v1 issue panel still reads the old KVS graph until T-111 moves it to v2.
const v1Store = createGraphStore(kvs);
const uiStore = Object.assign({}, v1Store, { listSources: () => graphStore.listSources() });

// UI resolvers. The issue panel (any Jira user) gets read functions only.
// The admin page (Jira admins only) manages sources and the upload secret.
const panelResolver = new Resolver();
registerResolvers(panelResolver, { store: uiStore, engine, kvs, webTrigger }, 'panel');
exports.resolver = panelResolver.getDefinitions();
const adminResolver = new Resolver();
registerResolvers(adminResolver, { store: uiStore, kvs, webTrigger, engine, now }, 'admin');
exports.adminResolver = adminResolver.getDefinitions();

// Web trigger: CodeGraph.exe --publish sends signed graph chunks here (docs/PROTOCOL.md).
exports.upload = (request) => handleUpload(request, { store: graphStore, getSecret: () => kvs.getSecret(KEYS.uploadSecret) });

// Rovo actions (and MCP tools). Rovo passes the action inputs as top-level payload fields.
const tools = createTools(graphStore, {});
const clean = (payload) => {
  const p = Object.assign({}, payload || {});
  delete p.context;
  if (p.depth !== undefined && p.depth !== '') p.depth = Number(p.depth);
  return p;
};
exports.rovoFindMethod = (payload) => tools.find_method(clean(payload));
exports.rovoGetCallers = (payload) => tools.get_callers(clean(payload));
exports.rovoGetCallees = (payload) => tools.get_callees(clean(payload));
exports.rovoGetMethodDetail = (payload) => tools.get_method_detail(clean(payload));
