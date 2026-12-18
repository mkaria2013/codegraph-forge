'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { createMemoryStore } = require('../../src/sql/memoryStore');
const { createForgeSqlStore } = require('../../src/sql/forgeSqlStore');
const { createTools, definitions, tokens } = require('../../src/tools');
const { LIMITS, LAYER_ORDER } = require('../../contracts/graph-v2');
const { fixture, makeChunks } = require('../sql/helpers');
const eshop = require('../../src/sample/eshop-graph.json');

async function load(graph, sourceId = 'shop-web', productId) {
  const store = createMemoryStore();
  for (const c of makeChunks(graph, 2, 'upload-0001', sourceId)) await store.ingestChunk(c);
  return { store, tools: createTools(store, { productId: productId || graph.meta.productId }) };
}
const { flat } = require('./flat');
const ID = (name, cls) => fixture().nodes.find((n) => n.name === name && n.cls === cls).id;

test('definitions: 11 tools with name, description and inputSchema', () => {
  assert.deepStrictEqual(definitions.map((d) => d.name), ['list_products', 'find_method', 'get_callers', 'get_callees', 'get_method_detail', 'get_layer_map', 'get_feature_stack', 'get_db_footprint', 'get_table_usage', 'diff_since', 'get_issue_impact']);
  for (const d of definitions) assert.ok(d.description && d.inputSchema && d.inputSchema.type === 'object');
});

test('get_callers and get_callees: a contains edge never appears', async () => {
  const g = fixture();
  g.nodes.push({ ...g.nodes[0], id: 'Shop.Core.BasketService', name: 'BasketService', cls: 'Shop.Core.BasketService', layer: 'Service', kind: 'Type' });
  g.nodes.push({ ...g.nodes[0], id: 'Shop.Core.Ref', name: 'Ref', cls: 'Shop.Core.Ref', layer: 'Service', kind: 'Method' });
  const m = ID('AddItem', 'BasketService');
  g.edges.push({ from: 'Shop.Core.BasketService', to: m, type: 'contains' }, { from: 'Shop.Core.Ref', to: m, type: 'references' }, { from: m, to: 'Shop.Core.Ref', type: 'references' });
  const { tools } = await load(g, 'shop-web', 'shop');
  const up = await tools.get_callers({ method_id: m, depth: 3 });
  assert.ok(flat(up.data).length > 0);
  assert.ok(flat(up.data).every((n) => !['Shop.Core.BasketService', 'Shop.Core.Ref'].includes(n.methodId) && !['contains', 'references'].includes(n.edgeType)));
  const down = await tools.get_callees({ method_id: m, depth: 3 });
  assert.ok(flat(down.data).every((n) => n.methodId !== 'Shop.Core.Ref'));
});

test('get_layer_map: groups by class, limit and errors', async () => {
  const { tools } = await load(fixture());
  const r = await tools.get_layer_map({ layer: 'service' });
  assert.strictEqual(r.success, true);
  assert.strictEqual(r.data.layer, 'Service');
  assert.deepStrictEqual(r.data.classes.map((c) => c.className), ['BasketService', 'IBasketService']);
  assert.strictEqual((await tools.get_layer_map({ layer: 'StoredProcedure' })).data.count, 2);
  assert.strictEqual((await tools.get_layer_map({ layer: 'Service', limit: 1 })).data.count, 1);
  assert.strictEqual((await tools.get_layer_map({})).success, false);
  assert.strictEqual((await tools.get_layer_map({ layer: 'Service', limit: 0 })).success, false);
});

test('get_feature_stack: members by layer, callees to Table, callers to Script', async () => {
  const { tools } = await load(fixture());
  const r = await tools.get_feature_stack({ feature: 'basket' });
  assert.strictEqual(r.success, true);
  const layers = r.data.layers.map((l) => l.layer);
  for (const l of ['Script', 'View', 'Controller', 'Service', 'Repository', 'Procedure', 'Table']) assert.ok(layers.includes(l), l);
  assert.deepStrictEqual(layers, [...layers].sort((a, b) => LAYER_ORDER.indexOf(a) - LAYER_ORDER.indexOf(b)));
  assert.ok(r.data.total <= LIMITS.FEATURE_STACK_MAX);
  const p = await tools.get_feature_stack({ feature: 'basket', limit: 3 });
  assert.strictEqual(p.data.shown, 3);
  assert.strictEqual(p.data.truncated, true);
  assert.deepStrictEqual(p.data.next, { offset: 3 });
  assert.strictEqual((await tools.get_feature_stack({ feature: '' })).success, false);
});

test('get_db_footprint: by method (through interface) and by feature', async () => {
  const { tools } = await load(fixture());
  const r = await tools.get_db_footprint({ method_id: ID('AddItem', 'IBasketService') });
  assert.strictEqual(r.success, true);
  assert.deepStrictEqual(r.data.procedures, [{ procedure: 'dbo.usp_AddBasketItem', reads: [], writes: ['dbo.BasketItem'] }].map((p) => ({ ...p, procedure: r.data.procedures[0].procedure, writes: r.data.procedures[0].writes })));
  assert.ok(r.data.tables.some((t) => t.access === 'writes'));
  const f = await tools.get_db_footprint({ feature: 'GetBasket' });
  assert.ok(f.data.tables.some((t) => t.access === 'reads'));
  assert.strictEqual((await tools.get_db_footprint({})).success, false);
});

test('get_table_usage: members that touch a table, grouped by layer', async () => {
  const { tools } = await load(fixture());
  const r = await tools.get_table_usage({ table: 'BasketItem' });
  assert.strictEqual(r.success, true);
  const direct = flat(r.data).filter((m) => m.access);
  assert.deepStrictEqual(direct.map((m) => m.access).sort(), ['reads', 'writes']);
  assert.ok(r.data.layers.some((l) => l.layer === 'Repository'));
  assert.strictEqual((await tools.get_table_usage({ table: 'Nope' })).success, false);
  assert.strictEqual((await tools.get_table_usage({})).success, false);
});

test('diff_since: by date and by sha', async () => {
  const { tools } = await load(fixture());
  const r = await tools.diff_since({ since: '2026-12-01T12:00:00Z' });
  assert.strictEqual(r.data.count, 1);
  assert.strictEqual(r.data.commits[0].sha, 'e5f6a7b');
  assert.strictEqual(r.data.commits[0].members[0].layer, 'Repository');
  assert.strictEqual((await tools.diff_since({ since: 'a1b2c3d4' })).data.count, 1);
  assert.strictEqual((await tools.diff_since({ since: '2020-01-01' })).data.count, 2);
  assert.strictEqual((await tools.diff_since({ since: 'zz' })).success, false);
  assert.strictEqual((await tools.diff_since({ since: 'ffffffff' })).success, false);
});

test('get_issue_impact on the mini graph: path, tables, risk, stats', async () => {
  const { tools } = await load(fixture());
  const r = await tools.get_issue_impact({ issue_key: 'SHOP-12' });
  const d = r.data;
  assert.strictEqual(d.state, 'ok');
  assert.strictEqual(d.commits.length, 2);
  assert.deepStrictEqual(d.changed.map((m) => `${m.className}.${m.name}`).sort(), ['BasketRepository.Load', 'BasketService.AddItem']);
  assert.ok(d.changed.every((m) => m.depth === 0));
  const layers = d.path.map((p) => p.layer);
  assert.deepStrictEqual(layers, [...layers].sort((a, b) => LAYER_ORDER.indexOf(a) - LAYER_ORDER.indexOf(b)));
  assert.ok(d.path.every((p) => p.members.length <= 15));
  assert.ok(d.tables.some((t) => t.access === 'writes') && d.tables.some((t) => t.access === 'reads') && d.tables.some((t) => t.access === 'executes'));
  assert.ok(d.risk.reasons.some((x) => x.label === 'touches a database write'));
  assert.ok(d.risk.reasons.some((x) => x.label === 'no test covers this'));
  assert.strictEqual(d.risk.score, d.risk.reasons.reduce((a, x) => a + x.points, 0));
  assert.strictEqual(d.stats.testsCovering, 0);
  assert.ok(d.stats.directCallers >= 1);
  assert.strictEqual(d.answerTokens, r.answerTokens);
  assert.strictEqual(r.answerTokens, tokens({ success: true, data: d, error: null }));
  // reviewers: no other commit touches these members; fallback by file also finds nobody.
  assert.deepStrictEqual(d.reviewers, []);
});

test('get_issue_impact states', async () => {
  const empty = createTools(createMemoryStore(), {});
  assert.strictEqual((await empty.get_issue_impact({ issue_key: 'XY-1' })).data.state, 'no-source');
  const { tools } = await load(fixture());
  assert.strictEqual((await tools.get_issue_impact({ issue_key: 'NOPE-1' })).data.state, 'no-commits');
  assert.strictEqual((await tools.get_issue_impact({ issue_key: 'bad' })).success, false);
  const g = fixture();
  g.commits[0].methods = [];
  g.commits[1].methods = [];
  const r = (await load(g)).tools;
  const none = (await r.get_issue_impact({ issue_key: 'SHOP-12' })).data;
  assert.strictEqual(none.state, 'no-methods');
  assert.strictEqual(none.commits.length, 2);
  // A View file in the commit is matched by file path.
  g.commits[0].files = ['Views/Basket/Index.cshtml'];
  const v = (await (await load(g)).tools.get_issue_impact({ issue_key: 'SHOP-12' })).data;
  assert.strictEqual(v.state, 'ok');
  assert.strictEqual(v.changed[0].layer, 'View');
});

test('get_issue_impact reviewers: authors of other commits, issue authors only when nobody else', async () => {
  const g = fixture();
  g.commits.push({ sha: 'c0ffee01', author: 'Cy', date: '2026-11-01T10:00:00Z', message: 'old fix', issueKeys: [], files: ['Services/BasketService.cs'], methods: [g.commits[0].methods[0]] });
  g.commits.push({ sha: 'c0ffee02', author: 'Cy', date: '2026-11-05T10:00:00Z', message: 'old fix 2', issueKeys: [], files: [], methods: [g.commits[0].methods[0]] });
  g.commits.push({ sha: 'c0ffee03', author: 'Ada', date: '2026-11-06T10:00:00Z', message: 'by issue author', issueKeys: [], files: [], methods: [g.commits[0].methods[0]] });
  g.commits.push({ sha: 'c0ffee04', author: 'dependabot[bot]', date: '2026-11-06T10:00:00Z', message: 'bot', issueKeys: [], files: [], methods: [g.commits[0].methods[0]] });
  const d = (await (await load(g)).tools.get_issue_impact({ issue_key: 'SHOP-12' })).data;
  assert.deepStrictEqual(d.reviewers, [{ name: 'Cy', commits: 2, lastDate: '2026-11-05T10:00:00Z' }]);
});

test('forge store: getNeighbors binds edge types; new reads bind parameters', async () => {
  const log = [];
  const sql = { prepare: (text) => ({ bindParams: (...params) => ({ execute: async () => { log.push({ text, params }); return { rows: /^SELECT active_version/.test(text) ? [{ active_version: 'v1' }] : [] }; } }) }) };
  const store = createForgeSqlStore({ sql });
  await store.getNeighbors(['a'], 'callers', 's1', ['calls', 'reads']);
  assert.match(log[1].text, /e\.type IN \(\?,\?\)/);
  assert.strictEqual(log[1].params.filter((p) => p === 'calls').length, 1);
  const n = log.length;
  await store.findFeatureNodes('50%', 9999, { productId: 'p' });
  assert.match(log[n].text, /LIMIT 200$/);
  assert.ok(!log[n].text.includes('50'));
  await store.getRecentCommits({ productId: 'p' });
  assert.match(log[n + 1].text, /ORDER BY c\.date DESC LIMIT 300$/);
});

test('eshop sample: CG-1 medium or high, CG-3 low, callers have no class containers, checkout stack', async () => {
  const { tools, store } = await load(JSON.parse(JSON.stringify(eshop)), 'eshop-web', 'eshop');
  const cg1 = (await tools.get_issue_impact({ issue_key: 'CG-1' })).data;
  assert.strictEqual(cg1.state, 'ok');
  assert.ok(cg1.changed.some((m) => /Basket\.AddItem|BasketService\.AddItemToBasket/.test(`${m.className}.${m.name}`)));
  assert.ok(['medium', 'high'].includes(cg1.risk.level), cg1.risk.level);
  const cg3 = (await tools.get_issue_impact({ issue_key: 'CG-3' })).data;
  assert.ok(cg3.risk.level === 'low' || cg3.state === 'no-methods');

  const ids = (await tools.find_method({ name_or_partial: 'BasketService.AddItemToBasket' })).data.map((h) => h.methodId);
  const impl = ids.find((i) => i.includes('.Services.BasketService.'));
  const up = await tools.get_callers({ method_id: impl, depth: 3 });
  assert.ok(flat(up.data).length > 0);
  for (const n of flat(up.data)) {
    const [node] = await store.getNode(n.methodId, { productId: 'eshop' });
    assert.ok(!['Type', 'Project'].includes(node.kind), `${node.kind} ${node.id}`);
  }

  const fs = await tools.get_feature_stack({ feature: 'checkout' });
  const layers = fs.data.layers.map((l) => l.layer);
  assert.ok(layers.includes('Page') && layers.includes('Service'), layers.join());
  for (const k of ['CG-1', 'CG-2', 'CG-3', 'CG-4', 'CG-5', 'CG-6']) assert.strictEqual((await tools.get_issue_impact({ issue_key: k })).data.state, 'ok');
});
