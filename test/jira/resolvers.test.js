'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { registerResolvers } = require('../../src/jira/resolvers');

const URL_VALUE = 'https://example.atlassian.net/webtrigger/abc';

function setup({ sources = [], tools, loadSample } = {}) {
  const handlers = {};
  const resolver = { define: (n, fn) => { handlers[n] = fn; } };
  const secrets = {};
  const plain = {};
  const store = { listSources: async () => sources };
  const kvs = {
    setSecret: async (k, v) => { secrets[k] = v; },
    getSecret: async (k) => secrets[k],
    set: async (k, v) => { plain[k] = v; },
    get: async (k) => plain[k],
  };
  const webTrigger = { getUrl: async (key) => (key === 'codegraph-upload' ? URL_VALUE : null) };
  const randomBytes = (n) => Buffer.alloc(n, 7);
  registerResolvers(resolver, { store, tools, loadSample, kvs, webTrigger, randomBytes, now: () => '2026-12-18T00:00:00Z' });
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
    { sourceId: 's1', productId: 'p1', solution: 'App.sln', language: 'csharp', nodes: 10, edges: 20, commits: 3, updatedAt: '2026-12-18T01:00:00Z' },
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

test('loadSample returns ok and counts', async () => {
  const { handlers } = setup({ loadSample: async () => ({ ok: true, counts: { nodes: 1316 }, activated: true }) });
  assert.deepStrictEqual(await handlers.loadSample({}), { ok: true, counts: { nodes: 1316 }, error: null });
});

test('loadSample shows errors and does not throw', async () => {
  const bad = setup({ loadSample: async () => ({ ok: false, error: 'Store is full.' }) });
  assert.deepStrictEqual(await bad.handlers.loadSample({}), { ok: false, counts: null, error: 'Store is full.' });
  const thrown = setup({ loadSample: async () => { throw new Error('boom'); } });
  assert.deepStrictEqual(await thrown.handlers.loadSample({}), { ok: false, counts: null, error: 'boom' });
  const none = setup();
  assert.strictEqual((await none.handlers.loadSample({})).ok, false);
});

const ctx = (key) => ({ context: { extension: { issue: { key } } } });

test('getIssueImpact passes the issue key and returns the data for every state', async () => {
  const calls = [];
  for (const state of ['ok', 'no-source', 'no-commits', 'no-methods']) {
    const tools = { get_issue_impact: async (a) => { calls.push(a); return { success: true, data: { issueKey: a.issue_key, state, commits: [] }, answerTokens: 42 }; } };
    const out = await setup({ tools }).handlers.getIssueImpact(ctx('CG-7'));
    assert.deepStrictEqual(out, { issueKey: 'CG-7', state, commits: [], answerTokens: 42 });
  }
  assert.deepStrictEqual(calls[0], { issue_key: 'CG-7' });
});

test('getIssueImpact returns an error state, not a throw', async () => {
  const fail = setup({ tools: { get_issue_impact: async () => ({ success: false, error: 'No data.' }) } });
  assert.deepStrictEqual(await fail.handlers.getIssueImpact(ctx('CG-1')), { state: 'error', message: 'No data.' });
  const thrown = setup({ tools: { get_issue_impact: async () => { throw new Error('down'); } } });
  assert.deepStrictEqual(await thrown.handlers.getIssueImpact(ctx('CG-1')), { state: 'error', message: 'down' });
  const nokey = setup({ tools: { get_issue_impact: async () => ({ success: true, data: {} }) } });
  assert.strictEqual((await nokey.handlers.getIssueImpact({})).state, 'error');
  assert.strictEqual((await setup().handlers.getIssueImpact(ctx('CG-1'))).state, 'error');
});

test('the panel surface cannot call admin functions; the admin surface cannot call the panel function', () => {
  const names = (surface) => {
    const got = [];
    registerResolvers({ define: (n) => got.push(n) }, { store: {}, tools: {}, kvs: {}, webTrigger: {} }, surface);
    return got.sort();
  };
  assert.deepStrictEqual(names('panel'), ['getIssueImpact']);
  assert.deepStrictEqual(names('admin'), ['createUploadSecret', 'getUploadInfo', 'listSources', 'loadSample']);
});
