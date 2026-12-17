'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { registerResolvers } = require('../../src/jira/resolvers');

const URL_VALUE = 'https://example.atlassian.net/webtrigger/abc';

function setup({ graph = null, cfg = null, sources = [] } = {}) {
  const handlers = {};
  const resolver = { define: (n, fn) => { handlers[n] = fn; } };
  const secrets = {};
  const plain = {};
  const store = {
    getConfig: async () => cfg,
    loadGraph: async (repo) => (graph && graph.repo === repo ? graph : null),
    listSources: async () => sources,
  };
  const engine = { blastRadius: (g, q) => ({ changed: ['a.js'], q }) };
  const kvs = {
    setSecret: async (k, v) => { secrets[k] = v; },
    getSecret: async (k) => secrets[k],
    set: async (k, v) => { plain[k] = v; },
    get: async (k) => plain[k],
  };
  const webTrigger = { getUrl: async (key) => (key === 'codegraph-upload' ? URL_VALUE : null) };
  const randomBytes = (n) => Buffer.alloc(n, 7);
  registerResolvers(resolver, { store, engine, kvs, webTrigger, randomBytes, now: () => '2026-12-18T00:00:00Z' });
  return { handlers, secrets, plain };
}

test('registers the resolvers', () => {
  const { handlers } = setup();
  assert.deepStrictEqual(Object.keys(handlers).sort(), ['createUploadSecret', 'getIssueImpact', 'getUploadInfo', 'listSources', 'loadSample']);
});

test('listSources flattens the source rows', async () => {
  const sources = [{
    sourceId: 's1', productId: 'p1', activeVersion: 'v1', updatedAt: '2026-12-18T01:00:00Z',
    meta: { solution: 'App.sln', ref: 'main', generatedAt: 'G', tool: 't', counts: { nodes: 10, edges: 20, commits: 3 } },
  }];
  const { handlers } = setup({ sources });
  assert.deepStrictEqual(await handlers.listSources({}), [
    { sourceId: 's1', productId: 'p1', solution: 'App.sln', nodes: 10, edges: 20, commits: 3, updatedAt: '2026-12-18T01:00:00Z' },
  ]);
  assert.deepStrictEqual(await setup().handlers.listSources({}), []);
});

test('getUploadInfo returns the url and hasSecret', async () => {
  const { handlers } = setup();
  assert.deepStrictEqual(await handlers.getUploadInfo({}), { url: URL_VALUE, hasSecret: false, secretCreatedAt: null });
  await handlers.createUploadSecret({});
  assert.deepStrictEqual(await handlers.getUploadInfo({}), {
    url: URL_VALUE, hasSecret: true, secretCreatedAt: '2026-12-18T00:00:00Z',
  });
});

test('createUploadSecret stores the secret and returns it only once', async () => {
  const { handlers, secrets, plain } = setup();
  const r = await handlers.createUploadSecret({});
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.secret, Buffer.alloc(32, 7).toString('base64url'));
  assert.strictEqual(secrets['upload-secret'], r.secret);
  assert.deepStrictEqual(plain['upload-secret-meta'], { createdAt: '2026-12-18T00:00:00Z' });
  assert.ok(!JSON.stringify(plain).includes(r.secret));
  for (const name of ['getUploadInfo', 'listSources', 'loadSample']) {
    assert.ok(!JSON.stringify(await handlers[name]({})).includes(r.secret), name);
  }
});

test('createUploadSecret replaces the old secret', async () => {
  const { handlers, secrets } = setup();
  secrets['upload-secret'] = 'OLD';
  const r = await handlers.createUploadSecret({});
  assert.notStrictEqual(secrets['upload-secret'], 'OLD');
  assert.strictEqual(secrets['upload-secret'], r.secret);
});

test('loadSample is a placeholder', async () => {
  const { handlers } = setup();
  assert.deepStrictEqual(await handlers.loadSample({}), { ok: false, error: 'Sample not available yet' });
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
    state: 'ok', issueKey: 'SCRUM-1', repo: 'bitbucket:ws/rp', indexedAt: 'T', noCommits: true,
    result: { changed: ['a.js'], q: { issueKey: 'SCRUM-1' } },
  });
  const out2 = await handlers.getIssueImpact({ payload: { issueKey: 'X-2' } });
  assert.strictEqual(out2.issueKey, 'X-2');
});

test('the panel surface cannot call admin functions; the admin surface cannot call the panel function', () => {
  const names = (surface) => {
    const got = [];
    registerResolvers({ define: (n) => got.push(n) }, { store: {}, engine: {}, kvs: {}, webTrigger: {} }, surface);
    return got.sort();
  };
  assert.deepStrictEqual(names('panel'), ['getIssueImpact']);
  assert.deepStrictEqual(names('admin'), ['createUploadSecret', 'getUploadInfo', 'listSources', 'loadSample']);
});
