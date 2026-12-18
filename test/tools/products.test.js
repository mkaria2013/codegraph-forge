'use strict';
// Several products in one store: product_id keeps answers apart.
const { test } = require('node:test');
const assert = require('node:assert');
const { createMemoryStore } = require('../../src/sql/memoryStore');
const { createTools } = require('../../src/tools');
const { createHandlers } = require('../../src/rovo/handlers');
const { fixture, makeChunks } = require('../sql/helpers');

/** Two products with the same code: "shop" (source shop-web) and "other" (source other-api). */
async function twoProducts() {
  const store = createMemoryStore();
  const g = fixture();
  for (const c of makeChunks(g, 1, 'upload-a', 'shop-web')) await store.ingestChunk(c);
  const other = { ...g, meta: { ...g.meta, productId: 'other' } };
  for (const c of makeChunks(other, 1, 'upload-b', 'other-api')) await store.ingestChunk(c);
  return { store, tools: createTools(store, {}) };
}

test('list_products lists each product with its sources', async () => {
  const { tools } = await twoProducts();
  const r = await tools.list_products();
  assert.strictEqual(r.success, true);
  assert.deepStrictEqual(r.data.products.map((p) => p.productId).sort(), [fixture().meta.productId, 'other'].sort());
  assert.deepStrictEqual((await tools.list_products({ product_id: 'other' })).data.products.map((p) => p.sources[0].sourceId), ['other-api']);
});

test('find_method without product_id returns hits from both products, each tagged', async () => {
  const { tools } = await twoProducts();
  const r = await tools.find_method({ name_or_partial: 'additem' });
  assert.deepStrictEqual([...new Set(r.data.map((h) => h.productId))].sort(), [fixture().meta.productId, 'other'].sort());
});

test('product_id limits every lookup to that product', async () => {
  const { tools } = await twoProducts();
  const r = await tools.find_method({ name_or_partial: 'additem', product_id: 'other' });
  assert.ok(r.data.length > 0);
  assert.ok(r.data.every((h) => h.productId === 'other' && h.sourceId === 'other-api'));
  // Same method id in two products: ambiguous without product_id, resolved with it.
  const id = r.data[0].methodId;
  const amb = await tools.get_callers({ method_id: id });
  assert.strictEqual(amb.success, false);
  assert.match(amb.error, /product_id or source_id/);
  const one = await tools.get_callers({ method_id: id, product_id: 'other' });
  assert.strictEqual(one.success, true);
  assert.strictEqual(one.data.productId, 'other');
  const layer = await tools.get_layer_map({ layer: 'Service', product_id: 'other' });
  assert.ok(layer.data.count > 0);
  assert.ok(layer.data.classes.every((c) => !c.members.some((m) => m.sourceId && m.sourceId !== 'other-api')));
});

test('an unknown product_id gives a clear error that lists the known ids', async () => {
  const { tools } = await twoProducts();
  const r = await tools.find_method({ name_or_partial: 'additem', product_id: 'nope' });
  assert.strictEqual(r.success, false);
  assert.match(r.error, /Unknown product_id: nope\. Known products: .*other/);
});

test('Rovo handlers pass product_id through', async () => {
  const { tools } = await twoProducts();
  const h = createHandlers(tools);
  const r = await h['find-method']({ name_or_partial: 'additem', product_id: ' other ' });
  assert.ok(r.data.every((x) => x.productId === 'other'));
  const p = await h['list-products']({});
  assert.strictEqual(p.data.count, 2);
  assert.strictEqual(p.meter, null);
});
