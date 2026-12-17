/**
 * Forge entry points. Owner: Coordinator. Glue only: no feature logic here.
 * manifest.yml handlers: index.resolver (issue panel), index.adminResolver, index.indexWorker, index.rovoBlastRadius,
 * index.rovoDependents, index.rovoOwners.
 */
const Resolver = require('@forge/resolver').default;
const { kvs } = require('@forge/kvs');
const { fetch } = require('@forge/api');
const { Queue } = require('@forge/events');

const engine = require('./engine');
const { createGraphStore } = require('./storage/graphStore');
const { parseRepoUrl, fetchSources, fetchCommits } = require('./source/repoSource');
const { registerResolvers } = require('./jira/resolvers');
const { createActions } = require('./rovo/actions');

const QUEUE_KEY = 'codegraph-index';

const store = createGraphStore(kvs);
const queue = new Queue({ key: QUEUE_KEY });
const now = () => new Date().toISOString();

// UI resolvers. Two functions: the issue panel (any Jira user) can only read impact.
// The admin page (Jira admins only) can change settings, the token and start an index.
const deps = { store, queue, engine, kvs, now };
const panelResolver = new Resolver();
registerResolvers(panelResolver, deps, 'panel');
exports.resolver = panelResolver.getDefinitions();
const adminResolver = new Resolver();
registerResolvers(adminResolver, deps, 'admin');
exports.adminResolver = adminResolver.getDefinitions();

// Queue consumer: download, parse and store one repository.
exports.indexWorker = async (event) => {
  const body = (event && event.body) || {};
  const startedAt = now();
  try {
    await engine.init?.();
    const { repo } = parseRepoUrl(body.repoUrl);
    const t0 = Date.now();
    // Optional read-only token. Never log it.
    let token;
    try {
      token = (await kvs.getSecret('repo-token')) || undefined;
    } catch (e) {
      token = undefined;
    }
    const { sources, stats } = await fetchSources(body.repoUrl, body.ref, fetch, { token });
    const commits = await fetchCommits(body.repoUrl, stats.ref || body.ref, fetch, { token });
    const graph = engine.buildGraph({ repo, ref: stats.ref || body.ref || '', sources, commits });
    await store.saveGraph(graph);
    const seconds = Math.round((Date.now() - t0) / 100) / 10;
    await store.setStatus({
      state: 'done',
      repo,
      startedAt,
      finishedAt: now(),
      seconds,
      message: `Indexed ${graph.stats.filesParsed} files and ${commits.length} commits in ${seconds} s.`,
      stats: { ...graph.stats, commits: commits.length, issueKeys: Object.keys(graph.issueFiles).length },
    });
  } catch (err) {
    console.error('Index failed', err);
    await store.setStatus({ state: 'error', startedAt, finishedAt: now(), message: String((err && err.message) || err) });
  }
};

// Rovo actions
async function loadConfiguredGraph() {
  const cfg = await store.getConfig();
  if (!cfg || !cfg.repoUrl) return null;
  const { repo } = parseRepoUrl(cfg.repoUrl);
  const graph = await store.loadGraph(repo);
  return graph ? { graph, repo } : null;
}
const actions = createActions({ loadGraph: loadConfiguredGraph, engine });
exports.rovoBlastRadius = (payload) => actions.getBlastRadius(payload);
exports.rovoDependents = (payload) => actions.findDependents(payload);
exports.rovoOwners = (payload) => actions.findOwners(payload);
