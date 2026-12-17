'use strict';
const { parseRepoUrl } = require('../source/repoSource');

/**
 * Register the Jira resolver functions.
 * @param resolver  A Resolver from @forge/resolver (resolver.define(name, fn)).
 * @param deps      {store, queue, engine, kvs, now}. queue.push({body}) is the @forge/events Queue.
 * @param surface   'admin' | 'panel' | undefined (all). The issue panel is open to every Jira user,
 *                  so it gets only the read function getIssueImpact. Settings and token functions
 *                  exist only on the admin page function, which Jira shows to admins only.
 */
const PANEL_FUNCTIONS = ['getIssueImpact'];

function registerResolvers(target, deps, surface) {
  const resolver = {
    define(name, fn) {
      if (surface === 'panel' && !PANEL_FUNCTIONS.includes(name)) return;
      if (surface === 'admin' && PANEL_FUNCTIONS.includes(name)) return;
      target.define(name, fn);
    },
  };
  const { store, queue, engine, kvs } = deps;
  const TOKEN_KEY = 'repo-token';
  const now = deps.now || (() => new Date().toISOString());

  // The token is never returned. Only a true/false flag leaves this function.
  const hasToken = async () => {
    if (!kvs || !kvs.getSecret) return false;
    try {
      const t = await kvs.getSecret(TOKEN_KEY);
      return typeof t === 'string' && t.length > 0;
    } catch (e) {
      return false;
    }
  };

  resolver.define('getConfig', async () => {
    const cfg = (await store.getConfig()) || { repoUrl: '', ref: '' };
    return { repoUrl: cfg.repoUrl || '', ref: cfg.ref || '', hasToken: await hasToken() };
  });

  resolver.define('saveToken', async (req) => {
    const token = String((req && req.payload && req.payload.token) || '').trim();
    if (!token) return { ok: false, error: 'The token is empty. Enter a token, or leave the field empty.' };
    if (!kvs || !kvs.setSecret) return { ok: false, error: 'Secret storage is not available.' };
    await kvs.setSecret(TOKEN_KEY, token);
    return { ok: true, hasToken: true };
  });

  resolver.define('clearToken', async () => {
    if (kvs && kvs.deleteSecret) await kvs.deleteSecret(TOKEN_KEY);
    return { ok: true, hasToken: false };
  });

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
      noCommits: Object.keys(graph.issueFiles || {}).length === 0 && Object.keys(graph.owners || {}).length === 0,
      result: engine.blastRadius(graph, { issueKey }),
    };
  });
}

module.exports = { registerResolvers };
