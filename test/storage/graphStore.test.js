'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { KEYS, LIMITS } = require('../../contracts/graph-schema');
const { createGraphStore, splitByBytes } = require('../../src/storage/graphStore');

function fakeKvs() {
  const m = new Map();
  return {
    m,
    async get(k) { return m.has(k) ? JSON.parse(JSON.stringify(m.get(k))) : undefined; },
    async set(k, v) { m.set(k, JSON.parse(JSON.stringify(v))); },
    async delete(k) { m.delete(k); },
  };
}

function bigGraph(repo, files, text) {
  const g = { version: 1, repo, ref: 'main', indexedAt: '2026-12-18T00:00:00Z', files: {}, owners: {}, issueFiles: {},
    stats: { filesSeen: files, filesParsed: files, filesSkipped: 0, truncated: false } };
  for (let i = 0; i < files; i++) {
    g.files[`src/f${i}.js`] = { path: `src/f${i}.js`, imports: [], externals: [text + i], symbols: [], loc: i, isTest: false };
  }
  return g;
}

test('round trip with more than 3 chunks and non-ASCII text', async () => {
  const kvs = fakeKvs();
  const store = createGraphStore(kvs);
  const g = bigGraph('github:o/n', 7000, 'héllo-日本語-😀-');
  await store.saveGraph(g);
  const meta = kvs.m.get(KEYS.graphMeta('github:o/n'));
  assert.ok(meta.chunks > 3, `chunks ${meta.chunks}`);
  assert.strictEqual(meta.ref, 'main');
  assert.deepStrictEqual(meta.stats, g.stats);
  for (let i = 0; i < meta.chunks; i++) {
    const c = kvs.m.get(KEYS.graphChunk('github:o/n', i));
    assert.ok(Buffer.byteLength(c, 'utf8') < LIMITS.KVS_CHUNK_BYTES);
  }
  assert.deepStrictEqual(await store.loadGraph('github:o/n'), g);
});

test('splitByBytes never cuts inside a multi-byte character', () => {
  const text = 'a😀é日'.repeat(50);
  for (const size of [4, 5, 7, 11]) {
    const parts = splitByBytes(text, size);
    assert.strictEqual(parts.join(''), text);
    for (const p of parts) assert.ok(Buffer.byteLength(p) <= size && !p.includes('\uFFFD'));
  }
});

test('loadGraph returns null with no meta', async () => {
  assert.strictEqual(await createGraphStore(fakeKvs()).loadGraph('github:x/y'), null);
});

test('a smaller save deletes old extra chunks', async () => {
  const kvs = fakeKvs();
  const store = createGraphStore(kvs, { chunkBytes: 2000 });
  await store.saveGraph(bigGraph('r', 50, 'x'));
  const before = kvs.m.get(KEYS.graphMeta('r')).chunks;
  assert.ok(before > 2);
  const small = bigGraph('r', 2, 'x');
  await store.saveGraph(small);
  const after = kvs.m.get(KEYS.graphMeta('r')).chunks;
  assert.ok(after < before);
  for (let i = after; i < before; i++) assert.strictEqual(kvs.m.has(KEYS.graphChunk('r', i)), false);
  assert.deepStrictEqual(await store.loadGraph('r'), small);
});

test('config and status', async () => {
  const store = createGraphStore(fakeKvs());
  assert.strictEqual(await store.getConfig(), null);
  assert.deepStrictEqual(await store.getStatus(), { state: 'idle' });
  await store.setConfig({ repoUrl: 'https://bitbucket.org/a/b', ref: 'main' });
  await store.setStatus({ state: 'running', message: 'go', startedAt: 'now' });
  assert.deepStrictEqual(await store.getConfig(), { repoUrl: 'https://bitbucket.org/a/b', ref: 'main' });
  assert.strictEqual((await store.getStatus()).state, 'running');
});
