'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { registerResolvers } = require('../../src/jira/resolvers');

function setup({ graph = null, cfg = null } = {}) {
  const handlers = {};
  const resolver = { define: (n, fn) => { handlers[n] = fn; } };
  const state = { cfg, status: null, pushed: [] };
  const store = {
    getConfig: async () => state.cfg,
    setConfig: async (c) => { state.cfg = c; },
    getStatus: async () => state.status,
    setStatus: async (s) => { state.status = s; },
    loadGraph: async (repo) => (graph && graph.repo === repo ? graph : null),
  };
  const queue = { push: async (e) => { state.pushed.push(e); return { jobId: 'j1' }; } };
  const engine = { blastRadius: (g, q) => ({ changed: ['a.js'], q }) };
  registerResolvers(resolver, { store, queue, engine, now: () => '2026-12-18T00:00:00Z' });
  return { handlers, state };
}

test('registers the five resolvers', () => {
  const { handlers } = setup();
  assert.deepStrictEqual(Object.keys(handlers).sort(), ['getConfig', 'getIndexStatus', 'getIssueImpact', 'saveConfig', 'startIndex']);
});

test('getConfig returns a default', async () => {
  const { handlers } = setup();
  assert.deepStrictEqual(await handlers.getConfig({}), { repoUrl: '', ref: '' });
});

test('saveConfig validates and stores', async () => {
  const { handlers, state } = setup();
  const bad = await handlers.saveConfig({ payload: { repoUrl: 'https://example.com/x' } });
  assert.strictEqual(bad.ok, false);
  assert.match(bad.error, /not valid/);
  assert.strictEqual(state.cfg, null);
  const good = await handlers.saveConfig({ payload: { repoUrl: ' https://bitbucket.org/ws/rp ', ref: ' main ' } });
  assert.deepStrictEqual(good, { ok: true });
  assert.deepStrictEqual(state.cfg, { repoUrl: 'https://bitbucket.org/ws/rp', ref: 'main' });
});

test('startIndex needs a config, then sets status and pushes one event', async () => {
  const { handlers, state } = setup();
  const none = await handlers.startIndex({});
  assert.strictEqual(none.state, 'error');
  assert.strictEqual(state.pushed.length, 0);
  state.cfg = { repoUrl: 'https://bitbucket.org/ws/rp', ref: 'dev' };
  const st = await handlers.startIndex({});
  assert.deepStrictEqual(st, { state: 'running', startedAt: '2026-12-18T00:00:00Z' });
  assert.deepStrictEqual(state.status, st);
  assert.deepStrictEqual(state.pushed, [{ body: { repoUrl: 'https://bitbucket.org/ws/rp', ref: 'dev' } }]);
});

test('getIndexStatus defaults to idle', async () => {
  const { handlers, state } = setup();
  assert.deepStrictEqual(await handlers.getIndexStatus({}), { state: 'idle' });
  state.status = { state: 'done' };
  assert.deepStrictEqual(await handlers.getIndexStatus({}), { state: 'done' });
});

test('getIssueImpact: not-indexed without config or graph', async () => {
  const a = setup();
  assert.deepStrictEqual(await a.handlers.getIssueImpact({ payload: {} }), { state: 'not-indexed' });
  const b = setup({ cfg: { repoUrl: 'https://bitbucket.org/ws/rp', ref: '' } });
  assert.deepStrictEqual(await b.handlers.getIssueImpact({ payload: {} }), { state: 'not-indexed' });
});

test('getIssueImpact returns the blast radius for the context issue key', async () => {
  const graph = { repo: 'bitbucket:ws/rp', indexedAt: 'T' };
  const { handlers } = setup({ graph, cfg: { repoUrl: 'https://bitbucket.org/ws/rp', ref: '' } });
  const out = await handlers.getIssueImpact({ context: { extension: { issue: { key: 'SCRUM-1' } } }, payload: {} });
  assert.deepStrictEqual(out, {
    state: 'ok', issueKey: 'SCRUM-1', repo: 'bitbucket:ws/rp', indexedAt: 'T',
    result: { changed: ['a.js'], q: { issueKey: 'SCRUM-1' } },
  });
  const out2 = await handlers.getIssueImpact({ payload: { issueKey: 'X-2' } });
  assert.strictEqual(out2.issueKey, 'X-2');
});
