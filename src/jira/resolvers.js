'use strict';
const { parseRepoUrl } = require('../source/repoSource');

/**
 * Register the Jira resolver functions.
 * @param resolver  A Resolver from @forge/resolver (resolver.define(name, fn)).
 * @param deps      {store, queue, engine, now}. queue.push({body}) is the @forge/events Queue.
 */
function registerResolvers(resolver, deps) {
  const { store, queue, engine } = deps;
  const now = deps.now || (() => new Date().toISOString());

  resolver.define('getConfig', async () => (await store.getConfig()) || { repoUrl: '', ref: '' });

  resolver.define('saveConfig', async (req) => {
    const p = (req && req.payload) || {};
    const repoUrl = String(p.repoUrl || '').trim();
    const ref = String(p.ref || '').trim();
    try {
      parseRepoUrl(repoUrl);
    } catch (e) {
      return { ok: false, error: e.message };
    }
    await store.setConfig({ repoUrl, ref });
    return { ok: true };
  });

  resolver.define('startIndex', async () => {
    const config = await store.getConfig();
    if (!config || !config.repoUrl) {
      return { state: 'error', message: 'No repository is set. Save a repository URL first.' };
    }
    const status = { state: 'running', startedAt: now() };
    await store.setStatus(status);
    // @forge/events Queue.push takes an event {body} or an array of events.
    await queue.push({ body: { repoUrl: config.repoUrl, ref: config.ref || '' } });
    return status;
  });

  resolver.define('getIndexStatus', async () => (await store.getStatus()) || { state: 'idle' });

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
      result: engine.blastRadius(graph, { issueKey }),
    };
  });
}

module.exports = { registerResolvers };
