'use strict';
const { parseRepoUrl } = require('../source/repoSource');

/**
 * Register the Jira resolver functions.
 * @param resolver  A Resolver from @forge/resolver (resolver.define(name, fn)).
 * @param deps      {store, engine, kvs, webTrigger, now, randomBytes}.
 *                  store.listSources() returns the code sources.
 *                  kvs is @forge/kvs (get, set, setSecret).
 *                  webTrigger is {getUrl(moduleKey)} from @forge/api.
 *                  now() returns an ISO time. randomBytes(n) is crypto.randomBytes.
 * @param surface   'admin' | 'panel' | undefined (all). The issue panel is open to every Jira user,
 *                  so it gets only the read function getIssueImpact. The upload functions
 *                  exist only on the admin page function, which Jira shows to admins only.
 */
const PANEL_FUNCTIONS = ['getIssueImpact'];
const SECRET_KEY = 'upload-secret';
const SECRET_META_KEY = 'upload-secret-meta';
const TRIGGER_KEY = 'codegraph-upload';

function registerResolvers(target, deps, surface) {
  const resolver = {
    define(name, fn) {
      if (surface === 'panel' && !PANEL_FUNCTIONS.includes(name)) return;
      if (surface === 'admin' && PANEL_FUNCTIONS.includes(name)) return;
      target.define(name, fn);
    },
  };
  const { store, engine, kvs, webTrigger } = deps;
  const now = deps.now || (() => new Date().toISOString());
  const randomBytes = deps.randomBytes || require('node:crypto').randomBytes;

  // Only the creation date leaves this function. The secret value never does.
  const readMeta = async () => {
    try {
      const m = kvs && kvs.get ? await kvs.get(SECRET_META_KEY) : null;
      return m && typeof m.createdAt === 'string' ? m : null;
    } catch (e) {
      return null;
    }
  };

  resolver.define('listSources', async () => {
    const rows = (store && store.listSources ? await store.listSources() : []) || [];
    return rows.map((r) => {
      const meta = r.meta || {};
      const counts = meta.counts || {};
      return {
        sourceId: r.sourceId,
        productId: r.productId,
        solution: meta.solution || '',
        nodes: counts.nodes || 0,
        edges: counts.edges || 0,
        commits: counts.commits || 0,
        updatedAt: r.updatedAt || meta.generatedAt || '',
      };
    });
  });

  resolver.define('getUploadInfo', async () => {
    const meta = await readMeta();
    return {
      url: await webTrigger.getUrl(TRIGGER_KEY),
      hasSecret: Boolean(meta),
      secretCreatedAt: meta ? meta.createdAt : null,
    };
  });

  resolver.define('createUploadSecret', async () => {
    if (!kvs || !kvs.setSecret || !kvs.set) return { ok: false, error: 'Secret storage is not available.' };
    const secret = randomBytes(32).toString('base64url');
    const createdAt = now();
    await kvs.setSecret(SECRET_KEY, secret);
    await kvs.set(SECRET_META_KEY, { createdAt });
    // This is the only response that holds the secret.
    return { ok: true, secret, createdAt };
  });

  resolver.define('loadSample', async () => ({ ok: false, error: 'Sample not available yet' }));

  resolver.define('getIssueImpact', async (req) => {
    const ext = req && req.context && req.context.extension;
    const issueKey = (ext && ext.issue && ext.issue.key) || (req && req.payload && req.payload.issueKey);
    const config = await store.getConfig();
    if (!config || !config.repoUrl) return { state: 'not-indexed' };
    let repo;
    try {
      repo = parseRepoUrl(config.repoUrl).repo;
    } catch (e) {
      return { state: 'not-indexed' };
    }
    const graph = await store.loadGraph(repo);
    if (!graph) return { state: 'not-indexed' };
    return {
      state: 'ok',
      issueKey,
      repo,
      indexedAt: graph.indexedAt,
      noCommits: Object.keys(graph.issueFiles || {}).length === 0 && Object.keys(graph.owners || {}).length === 0,
      result: engine.blastRadius(graph, { issueKey }),
    };
  });
}

module.exports = { registerResolvers };
