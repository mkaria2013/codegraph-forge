'use strict';
/** T-121: grouped answers, test filter, 40 per page, hubs, paging and completeness. */
const { test } = require('node:test');
const assert = require('node:assert');
const { createMemoryStore } = require('../../src/sql/memoryStore');
const { createTools } = require('../../src/tools');
const { buildArgs, ACTIONS, compactImpact } = require('../../src/rovo/handlers');
const { LIMITS } = require('../../contracts/graph-v2');
const { generate } = require('../../tools/synth-graph');
const { checkOne } = require('../../scripts/bench/completeness');
const { flat } = require('./flat');

const node = (id, cls, layer, extra = {}) => ({
  id, name: id.split('.').pop(), cls, ns: 'App.' + layer, layer, kind: 'Method', file: `src/${cls}.cs`, line: 10, lineEnd: 20,
  route: null, role: null, summary: null, hash: 'AB'.repeat(32), ...extra,
});

async function build(nodes, edges) {
  const store = createMemoryStore();
  const meta = { productId: 'shop', sourceId: 'shop-web', solution: 'S.sln', ref: 'main', generatedAt: '2026-12-01T00:00:00Z', tool: 't', counts: { nodes: nodes.length, edges: edges.length, commits: 0 } };
  await store.ingestChunk({ protocol: 1, uploadId: 'upload-0001', sourceId: 'shop-web', index: 0, total: 1, meta, nodes, edges, commits: [] });
  return { store, tools: createTools(store, {}) };
}
const calls = (from, to, type = 'calls') => ({ from, to, type });

test('grouping: class name and file path once per class, no namespace on members, layer counts', async () => {
  const nodes = [node('App.Root', 'Root', 'Service')];
  const edges = [];
  for (let i = 0; i < 5; i++) { nodes.push(node('App.Web.CtrlA.M' + i, 'App.Web.CtrlA', 'Controller')); edges.push(calls('App.Web.CtrlA.M' + i, 'App.Root')); }
  nodes.push(node('App.Web.CtrlB.Z', 'App.Web.CtrlB', 'Controller')); edges.push(calls('App.Web.CtrlB.Z', 'App.Root'));
  const { tools } = await build(nodes, edges);
  const r = await tools.get_callers({ method_id: 'App.Root' });
  const d = r.data;
  assert.strictEqual(d.layers.length, 1);
  assert.strictEqual(d.layers[0].layer, 'Controller');
  assert.strictEqual(d.layers[0].count, 6);
  assert.strictEqual(d.layers[0].classes.length, 2);
  const a = d.layers[0].classes.find((c) => c.className === 'CtrlA');
  assert.strictEqual(a.filePath, 'src/App.Web.CtrlA.cs');
  assert.strictEqual(a.members.length, 5);
  for (const m of a.members) {
    assert.deepStrictEqual(Object.keys(m), ['methodId', 'name', 'lineStart', 'depth']);
  }
  assert.ok(!JSON.stringify(d).includes('"namespace"'));
  assert.strictEqual(d.total, 6); assert.strictEqual(d.shown, 6); assert.strictEqual(d.truncated, false); assert.strictEqual(d.next, undefined);
});

test('tests: hidden by default with a count and the way to list them; include_tests lists them', async () => {
  const nodes = [node('App.Root', 'Root', 'Service'), node('App.Svc.Real', 'Svc', 'Service')];
  const edges = [calls('App.Svc.Real', 'App.Root')];
  for (let i = 0; i < 7; i++) { nodes.push(node('App.Tests.T.Test' + i, 'App.Tests.T', 'Test')); edges.push(calls('App.Tests.T.Test' + i, 'App.Root')); }
  const { tools } = await build(nodes, edges);
  const d = (await tools.get_callers({ method_id: 'App.Root' })).data;
  assert.strictEqual(d.tests, 7);
  assert.deepStrictEqual(d.showTests, { include_tests: true });
  assert.deepStrictEqual(d.omittedByLayer, { Test: 7 });
  assert.strictEqual(d.total, 1);
  assert.ok(!d.layers.some((l) => l.layer === 'Test'));
  for (const v of [true, 'true']) {
    const t = (await tools.get_callers({ method_id: 'App.Root', include_tests: v })).data;
    assert.strictEqual(t.total, 8);
    assert.strictEqual(t.layers.find((l) => l.layer === 'Test').count, 7);
    assert.strictEqual(t.showTests, undefined);
  }
  const det = (await tools.get_method_detail({ method_id: 'App.Root' })).data;
  assert.strictEqual(det.callers.tests, 7);
  assert.strictEqual((await tools.get_method_detail({ method_id: 'App.Root', include_tests: true })).data.callers.total, 8);
});

test('page of 40: entry points first, then database writers, then the rest; every member once over all pages', async () => {
  const nodes = [node('App.Db.T', 'Db', 'Table', { kind: 'Table' })];
  const edges = [];
  for (let i = 0; i < 60; i++) { nodes.push(node('App.Repo.Read' + String(i).padStart(2, '0'), 'App.Repo', 'Repository')); edges.push(calls('App.Repo.Read' + String(i).padStart(2, '0'), 'App.Db.T', 'reads')); }
  nodes.push(node('App.Repo.Write', 'App.Repo', 'Repository')); edges.push(calls('App.Repo.Write', 'App.Db.T', 'writes'));
  for (let i = 0; i < 3; i++) { nodes.push(node('App.Web.C.Act' + i, 'App.Web.C', 'Controller')); edges.push(calls('App.Web.C.Act' + i, 'App.Db.T')); }
  const { tools } = await build(nodes, edges);
  const p1 = (await tools.get_callers({ method_id: 'App.Db.T' })).data;
  assert.strictEqual(p1.total, 64);
  assert.strictEqual(p1.shown, LIMITS.TRAVERSE_SHOW_MAX);
  assert.strictEqual(p1.truncated, true);
  assert.deepStrictEqual(p1.next, { offset: 40 });
  assert.strictEqual(p1.entryPoints, 3);
  const names1 = flat(p1).map((m) => m.name);
  for (const n of ['Act0', 'Act1', 'Act2', 'Write']) assert.ok(names1.includes(n), n);
  assert.deepStrictEqual(p1.omittedByLayer, { Repository: 24 });
  assert.strictEqual(p1.hubs[0].root, true);
  assert.strictEqual(p1.hubs[0].callers, 64);
  const p2 = (await tools.get_callers({ method_id: 'App.Db.T', offset: 40 })).data;
  assert.strictEqual(p2.shown, 24);
  assert.strictEqual(p2.truncated, false);
  const all = [...flat(p1), ...flat(p2)].map((m) => m.methodId);
  assert.strictEqual(new Set(all).size, 64);
  assert.strictEqual(all.length, 64);
  // Same query twice gives the same page.
  assert.deepStrictEqual((await tools.get_callers({ method_id: 'App.Db.T', offset: 40 })).data, p2);
  assert.match((await tools.get_callers({ method_id: 'App.Db.T', offset: -1 })).error, /offset/);
  assert.match((await tools.get_callers({ method_id: 'App.Db.T', offset: 'x' })).error, /offset/);
});

test('hub below the root: listed, not expanded, named in hubs with the exact follow-up call', async () => {
  const nodes = [node('App.Root', 'Root', 'Service'), node('App.Hub.Get', 'Hub', 'Service')];
  const edges = [calls('App.Hub.Get', 'App.Root')];
  for (let i = 0; i < 60; i++) { nodes.push(node('App.Web.C.A' + i, 'App.Web.C', 'Controller')); edges.push(calls('App.Web.C.A' + i, 'App.Hub.Get')); }
  const { tools } = await build(nodes, edges);
  const r = (await tools.get_callers({ method_id: 'App.Root', depth: 3 })).data;
  assert.deepStrictEqual(flat(r).map((m) => m.methodId), ['App.Hub.Get']);
  assert.strictEqual(r.total, 1);
  assert.deepStrictEqual(r.hubs, [{ name: 'Hub.Get', callers: 60, call: { tool: 'get_callers', method_id: 'App.Hub.Get', product_id: 'shop' } }]);
  assert.strictEqual(r.hubsTotal, 1);
  // The follow-up call lists them.
  const next = (await tools.get_callers({ method_id: 'App.Hub.Get' })).data;
  assert.strictEqual(next.total, 60);
});

test('callees walk: same shape, hubs use "callees"', async () => {
  const nodes = [node('App.Root', 'Root', 'Controller'), node('App.Hub.Get', 'Hub', 'Service')];
  const edges = [calls('App.Root', 'App.Hub.Get')];
  for (let i = 0; i < 55; i++) { nodes.push(node('App.R.M' + i, 'App.R', 'Repository')); edges.push(calls('App.Hub.Get', 'App.R.M' + i)); }
  const { tools } = await build(nodes, edges);
  const r = (await tools.get_callees({ method_id: 'App.Root', depth: 3 })).data;
  assert.strictEqual(r.total, 1);
  assert.strictEqual(r.hubs[0].callees, 55);
  assert.strictEqual(r.hubs[0].call.tool, 'get_callees');
});

test('large synthetic graph: all pages together equal the reference walk (hubs, tests, depth, order)', async () => {
  const g = generate({ nodes: 6000, seed: 7 });
  const store = createMemoryStore();
  await store.ingestChunk({ protocol: 1, uploadId: 'upload-0001', sourceId: g.meta.sourceId, index: 0, total: 1, meta: g.meta, nodes: g.nodes, edges: g.edges, commits: [] });
  const tools = createTools(store, {});
  const inDeg = new Map();
  for (const e of g.edges) if (e.type === 'calls') inDeg.set(e.to, (inDeg.get(e.to) || 0) + 1);
  const hub = [...inDeg.entries()].sort((a, b) => b[1] - a[1])[0][0];
  assert.ok(inDeg.get(hub) > 100);
  const root = (await store.getNode(hub, {}))[0];
  let multi = 0;
  for (const includeTests of [false, true]) {
    const r = await checkOne(store, tools.get_callers, root, 'callers', 3, includeTests);
    assert.deepStrictEqual(r.problems, []);
    if (r.pages > 1) multi++;
  }
  assert.ok(multi >= 1, 'the hub needs more than one page');
  const ctrl = g.nodes.filter((n) => n.layer === 'Controller').slice(0, 5);
  for (const c of ctrl) {
    const r = await checkOne(store, tools.get_callees, (await store.getNode(c.id, {}))[0], 'callees', 4, false);
    assert.deepStrictEqual(r.problems, []);
  }
});

test('feature stack and table usage: pages, tests count, include_tests', async () => {
  const nodes = [node('App.Db.T', 'Db', 'Table', { kind: 'Table' }), node('App.Basket.Get', 'App.Basket', 'Controller'), node('App.Tests.B.Check', 'App.Tests.B', 'Test')];
  const edges = [calls('App.Basket.Get', 'App.Db.T', 'reads'), calls('App.Tests.B.Check', 'App.Basket.Get')];
  const { tools } = await build(nodes, edges);
  const fs = (await tools.get_feature_stack({ feature: 'Basket' })).data;
  assert.ok(fs.total >= 1);
  assert.ok(flat(fs).every((m) => m.layer !== 'Test'));
  assert.ok(fs.tests >= 0);
  const tu = (await tools.get_table_usage({ table: 'T' })).data;
  assert.strictEqual(tu.tests, 1);
  assert.deepStrictEqual(flat(tu).map((m) => m.name), ['Get']);
  assert.strictEqual(flat(tu)[0].access, 'reads');
  const tu2 = (await tools.get_table_usage({ table: 'T', include_tests: 'true' })).data;
  assert.strictEqual(flat(tu2).length, 2);
});

test('layer map pages with offset', async () => {
  const nodes = [];
  for (let i = 0; i < 7; i++) nodes.push(node('App.S.M' + i, 'App.S', 'Service'));
  const { tools } = await build(nodes, []);
  const a = (await tools.get_layer_map({ layer: 'Service', limit: 3 })).data;
  assert.strictEqual(a.truncated, true);
  assert.deepStrictEqual(a.next, { offset: 3 });
  const b = (await tools.get_layer_map({ layer: 'Service', limit: 3, offset: 6 })).data;
  assert.strictEqual(b.truncated, false);
  assert.strictEqual(b.count, 1);
});

test('Rovo handlers accept include_tests and offset as strings', () => {
  const spec = ACTIONS['get-callers'];
  assert.deepStrictEqual(buildArgs(spec, { method_id: 'M', include_tests: 'true', offset: '40' }).args, { method_id: 'M', include_tests: true, offset: 40 });
  assert.deepStrictEqual(buildArgs(spec, { method_id: 'M', include_tests: 'FALSE' }).args, { method_id: 'M', include_tests: false });
  assert.match(buildArgs(spec, { method_id: 'M', include_tests: 'maybe' }).error, /true or false/);
  assert.match(buildArgs(spec, { method_id: 'M', offset: '1.5' }).error, /whole number/);
});

test('compactImpact: every cut is counted in omitted, with a follow-up call', () => {
  const members = Array.from({ length: 10 }, (_, i) => ({ methodId: 'm' + i, name: 'n' + i, className: 'C' + (i % 2), layer: 'Service', filePath: 'f' + (i % 2) + '.cs', lineStart: i, depth: -1 }));
  const result = { success: true, error: null, answerTokens: 1, data: {
    issueKey: 'CG-1', state: 'ok', commits: Array.from({ length: 8 }, (_, i) => ({ sha: 's' + i })), commitsTotal: 8,
    changed: members.slice(0, 10).map((m) => ({ ...m, layer: 'Service' })), changedTotal: 30,
    path: [{ layer: 'Service', count: 25, more: 15, members }, { layer: 'Test', count: 12, more: 12, members: [] }],
    tables: [], tablesTotal: 0, risk: { score: 1, level: 'low', reasons: [] }, reviewers: [], stats: {},
  } };
  const c = compactImpact(result).data;
  assert.strictEqual(c.path[0].classes.reduce((a, g) => a + g.members.length, 0), 6);
  assert.strictEqual(c.path[0].more, 19);
  assert.deepStrictEqual(c.omitted, { changed: 22, commits: 3, byLayer: { Service: 19 }, tests: 12 });
  assert.strictEqual(c.next.tool, 'get-callers');
  assert.strictEqual(c.next.method_id, 'm0');
  assert.strictEqual(c.path[1].members.length, 0);
});
