'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { generate } = require('../../tools/synth-graph');
const { buildChunks } = require('./measure');
const { handleUpload } = require('../../src/sql/ingest');
const { createMemoryStore } = require('../../src/sql/memoryStore');
const { LAYER_ORDER, EDGE_TYPES } = require('../../contracts/graph-v2');
const { signedRequest } = require('../sql/helpers');

const SECRET = 'test-secret-value';

test('synthetic graph (5000 nodes) has the contract shape and the planned proportions', () => {
  const g = generate({ nodes: 5000 });
  assert.strictEqual(g.nodes.length, 5000);
  assert.ok(g.edges.length >= 5000 * 1.2 && g.edges.length <= 5000 * 1.2 + 10);
  assert.strictEqual(g.commits.length, 300);
  assert.ok(g.nodes.every((n) => LAYER_ORDER.includes(n.layer)));
  assert.ok(g.edges.every((e) => EDGE_TYPES.includes(e.type)));
  assert.strictEqual(new Set(g.nodes.map((n) => n.id)).size, 5000, 'node ids are unique');
  assert.ok(g.commits.some((c) => c.issueKeys.length > 0));
  const ids = new Set(g.nodes.map((n) => n.id));
  assert.ok(g.edges.every((e) => ids.has(e.from) && ids.has(e.to)), 'every edge joins two nodes');
  const indeg = new Map();
  for (const e of g.edges) indeg.set(e.to, (indeg.get(e.to) || 0) + 1);
  assert.ok(Math.max(...indeg.values()) >= 500, 'a hub has 500 or more callers');
});

test('same seed gives the same graph', () => {
  assert.deepStrictEqual(generate({ nodes: 300, seed: 7 }), generate({ nodes: 300, seed: 7 }));
});

test('synthetic graph passes upload validation and activates in memoryStore', async () => {
  const g = generate({ nodes: 5000 });
  const store = createMemoryStore();
  const deps = { store, getSecret: async () => SECRET };
  const chunks = buildChunks(g, 'synth-upload-0001', 256 * 1024);
  assert.ok(chunks.length > 2);
  let last;
  for (const c of chunks) {
    const res = await handleUpload(signedRequest(SECRET, c), deps);
    assert.strictEqual(res.statusCode, 200, res.body);
    last = JSON.parse(res.body);
  }
  assert.strictEqual(last.activated, true);
  assert.strictEqual((await store.getAllActiveNodes()).length, 5000);
});
