'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { createMemoryStore } = require('../../src/sql/memoryStore');
const { createTools, definitions, tokens } = require('../../src/tools');
const { LIMITS } = require('../../contracts/graph-v2');
const { fixture, makeChunks } = require('../sql/helpers');
const { flat } = require('./flat');

async function loaded(graph = fixture(), extraSources = []) {
  const store = createMemoryStore();
  for (const c of makeChunks(graph, 2, 'upload-0001')) await store.ingestChunk(c);
  for (const [i, sid] of extraSources.entries()) for (const c of makeChunks(graph, 1, `upload-x00${i}`, sid)) await store.ingestChunk(c);
  return { store, tools: createTools(store, { productId: 'shop' }) };
}
const ID = (name, cls) => fixture().nodes.find((n) => n.name === name && n.cls === cls).id;

test('tokens(obj) = ceil(JSON length / 4)', () => {
  assert.strictEqual(tokens({ a: 1 }), Math.ceil('{"a":1}'.length / 4));
  assert.strictEqual(tokens('abcd'), Math.ceil('"abcd"'.length / 4));
});

test('definitions list the 11 tools with C# input names', () => {
  assert.deepStrictEqual(definitions.map((d) => d.name).slice(0, 5), ['list_products', 'find_method', 'get_callers', 'get_callees', 'get_method_detail']);
  assert.strictEqual(definitions.length, 11);
  assert.ok('name_or_partial' in definitions[1].inputSchema.properties);
  assert.ok('source_id' in definitions[2].inputSchema.properties);
  for (const d of definitions) assert.ok('product_id' in d.inputSchema.properties, d.name);
});

test('find_method: exact name first, C# output fields, answerTokens', async () => {
  const { tools } = await loaded();
  const r = await tools.find_method({ name_or_partial: 'additem' });
  assert.strictEqual(r.success, true);
  assert.strictEqual(r.error, null);
  assert.strictEqual(r.data.length, 3);
  assert.deepStrictEqual(Object.keys(r.data[0]), ['methodId', 'sourceId', 'layer', 'memberKind', 'routePath', 'filePath', 'lineStart', 'productId']);
  assert.strictEqual(r.data[0].sourceId, 'shop-web');
  assert.deepStrictEqual(r.data.map((h) => h.layer).sort(), ['Controller', 'Service', 'Service']);
  assert.strictEqual(r.answerTokens, tokens({ success: r.success, data: r.data, error: r.error }));
  // Match by route and by partial id.
  assert.strictEqual((await tools.find_method({ name_or_partial: '/basket/index' })).data.length, 2);
  assert.strictEqual((await tools.find_method({ name_or_partial: 'BasketService.GetBasket' })).data.length, 1);
});

test('find_method: needs text, returns an empty list when nothing matches, caps at 50', async () => {
  const { tools } = await loaded();
  assert.strictEqual((await tools.find_method({ name_or_partial: '  ' })).success, false);
  assert.deepStrictEqual((await tools.find_method({ name_or_partial: 'zzz-none' })).data, []);
  const g = fixture();
  g.nodes = Array.from({ length: 80 }, (_, i) => ({ ...g.nodes[0], id: 'Many.m' + i, name: 'm' + i, cls: 'Many' }));
  g.edges = []; g.commits = [];
  const { tools: t2 } = await loaded(g);
  assert.strictEqual((await t2.find_method({ name_or_partial: 'Many' })).data.length, LIMITS.FIND_MAX);
});

test('find_method treats % and _ as plain text', async () => {
  const { tools } = await loaded();
  assert.deepStrictEqual((await tools.find_method({ name_or_partial: '%' })).data, []);
});

test('get_callers: depth 1 and depth 3 with depth, edgeType and skip of visited nodes', async () => {
  const { tools } = await loaded();
  const repoAdd = ID('Add', 'BasketRepository');
  const d1 = await tools.get_callers({ method_id: repoAdd });
  assert.deepStrictEqual(flat(d1.data).map((n) => [n.name, n.className, n.depth, n.edgeType || 'calls']), [['AddItem', 'BasketService', 1, 'calls']]);
  assert.strictEqual(d1.data.root, repoAdd);
  assert.strictEqual(d1.data.sourceId, 'shop-web');
  const d3 = await tools.get_callers({ method_id: repoAdd, depth: 3 });
  const names = flat(d3.data).map((n) => `${n.className}.${n.name}@${n.depth}`);
  // BasketService.AddItem is called through the interface by BasketController.AddItem (interface resolution).
  // Listed by layer (LAYER_ORDER). Entry points come first in the paging order (see paging.test.js).
  assert.deepStrictEqual(names, ['js.addToBasket@3', 'BasketController.AddItem@2', 'BasketService.AddItem@1']);
  assert.deepStrictEqual(Object.keys(flat(d3.data).find((n) => n.className === 'BasketService')), ['layer', 'className', 'filePath', 'methodId', 'name', 'lineStart', 'depth']);
  assert.strictEqual(d3.data.total, 3);
  assert.strictEqual(d3.data.truncated, false);
});

test('get_callees: resolves an interface call to the implementation', async () => {
  const { tools } = await loaded();
  const r = await tools.get_callees({ method_id: ID('AddItem', 'BasketController'), depth: 1 });
  const pairs = flat(r.data).map((n) => `${n.className}.${n.name}:${n.edgeType || 'calls'}`).sort();
  assert.deepStrictEqual(pairs, ['BasketService.AddItem:implements', 'IBasketService.AddItem:calls']);
});

test('get_callees: depth 5 walks to the table; joins edges are skipped', async () => {
  const { tools } = await loaded();
  const r = await tools.get_callees({ method_id: ID('AddItem', 'BasketController'), depth: 5 });
  const all = flat(r.data);
  const tables = all.filter((n) => n.layer === 'Table');
  assert.deepStrictEqual(tables.map((t) => t.name), ['BasketItem']);
  assert.ok(all.every((n) => n.edgeType !== 'joins'));
  assert.ok(Math.max(...all.map((n) => n.depth)) <= 5);
  // From a table: "joins" is not followed, so Basket does not reach BasketItem.
  const t = await tools.get_callers({ method_id: ID('Basket', 'dbo'), depth: 1 });
  assert.ok(flat(t.data).every((n) => n.name !== 'BasketItem'));
});

test('traversal: one store query per level; a root with more than 50 callees lists all of them, in pages, and is not expanded', async () => {
  const g = fixture();
  g.nodes = [{ ...g.nodes[0], id: 'root', name: 'root', cls: 'R' }];
  g.edges = [];
  for (let i = 0; i < 150; i++) {
    g.nodes.push({ ...g.nodes[0], id: 'leaf' + i, name: 'leaf' + i, cls: 'L' });
    g.edges.push({ from: 'root', to: 'leaf' + i, type: 'calls' });
  }
  g.commits = [];
  const { store } = await loaded(g);
  let calls = 0;
  const counting = { ...store, getNeighbors: (...a) => { calls++; return store.getNeighbors(...a); } };
  const tools = createTools(counting, { productId: 'shop' });
  const r = await tools.get_callees({ method_id: 'root', depth: 5 });
  assert.strictEqual(r.data.total, 150);
  assert.strictEqual(r.data.shown, LIMITS.TRAVERSE_SHOW_MAX);
  assert.strictEqual(r.data.truncated, true);
  assert.deepStrictEqual(r.data.next, { offset: 40 });
  assert.strictEqual(r.data.hubs[0].callees, 150);
  assert.strictEqual(r.data.hubs[0].root, true);
  assert.strictEqual(calls, 1);
});

test('get_callers and get_callees: error cases', async () => {
  const { tools } = await loaded();
  const id = ID('Add', 'BasketRepository');
  assert.strictEqual((await tools.get_callers({})).error, 'method_id is required.');
  assert.match((await tools.get_callers({ method_id: 'nope' })).error, /not found/);
  for (const depth of [0, 6, 1.5, 'x']) assert.strictEqual((await tools.get_callers({ method_id: id, depth })).error, 'depth must be between 1 and 5.');
  const r = await tools.get_callers({ method_id: id });
  assert.strictEqual(r.success, true);
});

test('same method id in 2 sources: error asks for source_id, and source_id resolves it', async () => {
  const { tools } = await loaded(fixture(), ['shop-api']);
  const id = ID('Add', 'BasketRepository');
  const amb = await tools.get_callers({ method_id: id });
  assert.strictEqual(amb.success, false);
  assert.match(amb.error, /source_id/);
  const ok = await tools.get_callers({ method_id: id, source_id: 'shop-api' });
  assert.strictEqual(ok.success, true);
  assert.strictEqual(ok.data.sourceId, 'shop-api');
});

test('get_method_detail: full record and direct callers and callees', async () => {
  const { tools } = await loaded();
  const r = await tools.get_method_detail({ method_id: ID('AddItem', 'BasketService') });
  assert.strictEqual(r.success, true);
  assert.strictEqual(r.data.node.summary, 'Adds an item to the basket.');
  assert.strictEqual(r.data.node.className, 'BasketService');
  assert.ok('bodyHash' in r.data.node && 'lineEnd' in r.data.node);
  assert.deepStrictEqual(flat(r.data.callers).map((n) => `${n.className}.${n.name}`), ['BasketController.AddItem']);
  assert.deepStrictEqual(flat(r.data.callees).map((n) => `${n.className}.${n.name}`).sort(), ['BasketRepository.Add', 'IBasketService.AddItem']);
  assert.ok(r.answerTokens > 0);
  assert.strictEqual((await tools.get_method_detail({ method_id: 'nope' })).success, false);
});

test('the long node id (over 300 characters) works end to end', async () => {
  const { tools } = await loaded();
  const long = fixture().nodes.find((n) => n.id.length > 300);
  const found = await tools.find_method({ name_or_partial: 'Main' });
  assert.strictEqual(found.data[0].methodId, long.id);
  assert.strictEqual((await tools.get_method_detail({ method_id: long.id })).success, true);
});
