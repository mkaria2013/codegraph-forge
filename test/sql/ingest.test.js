'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { handleUpload, verifySignature } = require('../../src/sql/ingest');
const { createMemoryStore } = require('../../src/sql/memoryStore');
const { LIMITS, HEADERS } = require('../../contracts/graph-v2');
const { fixture, makeChunks, sign, signedRequest } = require('./helpers');

const SECRET = 'test-secret-value';
const setup = (extra = {}) => {
  const store = createMemoryStore(extra);
  return { store, deps: { store, getSecret: async () => SECRET } };
};
const post = async (deps, chunk) => {
  const res = await handleUpload(signedRequest(SECRET, chunk), deps);
  return { status: res.statusCode, body: JSON.parse(res.body) };
};

test('good signature: chunk is stored and answered with 200', async () => {
  const { deps } = setup();
  const [c0] = makeChunks(fixture(), 2, 'upload-0001');
  const r = await post(deps, c0);
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.body, { ok: true, received: 1, total: 2, activated: false });
});

test('bad signature: 401 and nothing stored', async () => {
  const { store, deps } = setup();
  const [c0] = makeChunks(fixture(), 1, 'upload-0001');
  const req = signedRequest('wrong-secret', c0);
  const res = await handleUpload(req, deps);
  assert.strictEqual(res.statusCode, 401);
  assert.strictEqual(store._state.uploads.size, 0);
  assert.ok(!res.body.includes(SECRET));
});

test('missing signature header, or no secret set: 401', async () => {
  const { deps } = setup();
  const [c0] = makeChunks(fixture(), 1, 'upload-0001');
  assert.strictEqual((await handleUpload({ body: JSON.stringify(c0), headers: {} }, deps)).statusCode, 401);
  const noSecret = { store: deps.store, getSecret: async () => null };
  assert.strictEqual((await handleUpload(signedRequest(SECRET, c0), noSecret)).statusCode, 401);
});

test('signature header name is case-insensitive and the value can be a string', async () => {
  const { deps } = setup();
  const [c0] = makeChunks(fixture(), 1, 'upload-0001');
  const body = JSON.stringify(c0);
  const res = await handleUpload({ body, headers: { 'X-CodeGraph-Signature': sign(SECRET, body) } }, deps);
  assert.strictEqual(res.statusCode, 200);
});

test('verifySignature rejects a short or non-hex value without throwing', () => {
  assert.strictEqual(verifySignature(SECRET, Buffer.from('x'), 'sha256=abcd'), false);
  assert.strictEqual(verifySignature(SECRET, Buffer.from('x'), undefined), false);
});

test('400 for bad JSON, wrong protocol and bad shape (with a good signature)', async () => {
  const { deps } = setup();
  const body = '{not json';
  const bad = await handleUpload({ body, headers: { [HEADERS.SIGNATURE]: sign(SECRET, body) } }, deps);
  assert.strictEqual(bad.statusCode, 400);
  const [c0] = makeChunks(fixture(), 1, 'upload-0001');
  assert.strictEqual((await post(deps, { ...c0, protocol: 99 })).status, 400);
  assert.strictEqual((await post(deps, { ...c0, index: 5 })).status, 400);
  assert.strictEqual((await post(deps, { ...c0, uploadId: 'a b' })).status, 400);
  assert.strictEqual((await post(deps, { ...c0, meta: undefined })).status, 400);
  assert.strictEqual((await post(deps, { ...c0, edges: [{ from: 'a', to: 'b', type: 'bogus' }] })).status, 400);
  assert.strictEqual((await post(deps, { ...c0, nodes: [{ name: 'x' }] })).status, 400);
});

test('413 when the body is larger than the chunk limit', async () => {
  const { deps } = setup();
  const res = await handleUpload({ body: 'x'.repeat(LIMITS.MAX_CHUNK_BYTES + 1), headers: {} }, deps);
  assert.strictEqual(res.statusCode, 413);
});

test('500 when the store throws, and the message is hidden', async () => {
  const store = { ingestChunk: async () => { throw new Error('secret db detail'); } };
  const [c0] = makeChunks(fixture(), 1, 'upload-0001');
  const res = await handleUpload(signedRequest(SECRET, c0), { store, getSecret: async () => SECRET });
  assert.strictEqual(res.statusCode, 500);
  assert.ok(!res.body.includes('secret db detail'));
});

test('chunks in any order: activation only after the last one', async () => {
  const { store, deps } = setup();
  const chunks = makeChunks(fixture(), 3, 'upload-0001');
  const order = [2, 0, 1];
  const results = [];
  for (const i of order) results.push((await post(deps, chunks[i])).body);
  assert.deepStrictEqual(results.map((r) => [r.received, r.activated]), [[1, false], [2, false], [3, true]]);
  const found = await store.getNode(fixture().nodes[0].id, {});
  assert.strictEqual(found.length, 1);
  assert.strictEqual((await store.listSources())[0].activeVersion, 'upload-0001');
});

test('retry of the same chunk is safe: it does not count twice', async () => {
  const { store, deps } = setup();
  const chunks = makeChunks(fixture(), 2, 'upload-0001');
  await post(deps, chunks[0]);
  const again = await post(deps, chunks[0]);
  assert.strictEqual(again.body.received, 1);
  assert.strictEqual(again.body.activated, false);
  const last = await post(deps, chunks[1]);
  assert.strictEqual(last.body.activated, true);
  // A retry of the last chunk after activation still answers ok and activated.
  const late = await post(deps, chunks[1]);
  assert.deepStrictEqual([late.status, late.body.activated], [200, true]);
  assert.strictEqual((await store.getAllActiveNodes({})).length, 15);
});

test('version swap: a new upload replaces the old graph only when it is complete', async () => {
  const { store, deps } = setup();
  const g1 = fixture();
  for (const c of makeChunks(g1, 2, 'upload-0001')) await post(deps, c);
  const g2 = fixture();
  g2.nodes = g2.nodes.slice(0, 5);
  g2.edges = [];
  g2.commits = [];
  const v2 = makeChunks(g2, 2, 'upload-0002');
  await post(deps, v2[0]);
  // Half of version 2 is stored. Readers still see version 1.
  assert.strictEqual((await store.getAllActiveNodes({})).length, 15);
  assert.strictEqual((await store.listSources())[0].activeVersion, 'upload-0001');
  await post(deps, v2[1]);
  assert.strictEqual((await store.getAllActiveNodes({})).length, 5);
  assert.strictEqual((await store.listSources())[0].activeVersion, 'upload-0002');
});

test('different total or sourceId for the same uploadId: 400', async () => {
  const { deps } = setup();
  const chunks = makeChunks(fixture(), 3, 'upload-0001');
  await post(deps, chunks[0]);
  const r = await post(deps, { ...chunks[1], total: 4 });
  assert.strictEqual(r.status, 400);
  assert.strictEqual(r.body.ok, false);
});

test('an unfinished upload older than the TTL is dropped', async () => {
  let now = 1_000_000;
  const { store, deps } = setup({ now: () => now });
  const chunks = makeChunks(fixture(), 2, 'upload-0001');
  await post(deps, chunks[0]);
  assert.strictEqual(store._state.uploads.size, 1);
  now += (LIMITS.UPLOAD_TTL_MINUTES + 1) * 60 * 1000;
  const other = makeChunks(fixture(), 2, 'upload-0002');
  await post(deps, other[0]);
  assert.deepStrictEqual([...store._state.uploads.keys()], ['upload-0002']);
  // The late chunk of the dropped upload starts a new upload; it does not activate with half the data.
  const r = await post(deps, chunks[1]);
  assert.strictEqual(r.body.activated, false);
});
