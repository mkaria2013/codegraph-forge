'use strict';
// Java graphs (meta.language = "java"): the same 11 tools work, and a source without language is "csharp".
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { createMemoryStore } = require('../../src/sql/memoryStore');
const { createTools } = require('../../src/tools');
const { validateChunk } = require('../../src/sql/ingest');
const { computeMeter, buildLineIndex, TOKENS_PER_LINE } = require('../../src/rovo/meter');
const { shortClass } = require('../../src/tools/walk');
const { PROTOCOL_VERSION } = require('../../contracts/graph-v2');
const { fixture, makeChunks } = require('../sql/helpers');

const java = () => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'java-graph.json'), 'utf8'));
const P = 'org.petshop.owner';
const IFIND = `${P}.OwnerService.findOwner(int)`;
const IUPD = `${P}.OwnerServiceImpl.updateOwner(${P}.Owner)`;

async function setup(withDotnet = false) {
  const store = createMemoryStore();
  for (const c of makeChunks(java(), 1, 'upload-java', 'petshop-api')) assert.strictEqual((await store.ingestChunk(c)).ok, true);
  if (withDotnet) for (const c of makeChunks(fixture(), 1, 'upload-net', 'shop-web')) await store.ingestChunk(c);
  return { store, tools: createTools(store, {}) };
}
const flat = (d) => JSON.stringify(d);

test('find_method finds a Java method by Class.method, and a closed-generic repository member', async () => {
  const { tools } = await setup();
  const a = await tools.find_method({ name_or_partial: 'OwnerService.findOwner' });
  assert.strictEqual(a.success, true);
  assert.ok(a.data.some((h) => h.methodId === IFIND));
  assert.ok(a.data.every((h) => h.productId === 'petshop'));
  const r = await tools.find_method({ name_or_partial: 'OwnerRepository.save' });
  assert.strictEqual(r.data.length, 1);
  assert.strictEqual(r.data[0].layer, 'Repository');
  assert.ok(r.data[0].methodId.endsWith('.save(S)'));
  const ctor = await tools.find_method({ name_or_partial: '.ctor' });
  assert.ok(ctor.data.some((h) => h.methodId.includes('OwnerServiceImpl..ctor(')));
});

test('get_callers goes from the interface method up to the controller route; the test is only counted', async () => {
  const { tools } = await setup();
  const r = await tools.get_callers({ method_id: IFIND, depth: 3 });
  assert.strictEqual(r.success, true);
  const text = flat(r.data);
  assert.ok(text.includes('OwnerController') && text.includes('/api/owners/{ownerId}'));
  assert.ok(!text.includes('OwnerServiceImplTest'), 'tests are hidden by default');
  assert.strictEqual(r.data.tests, 1);
  const withTests = await tools.get_callers({ method_id: IFIND, depth: 3, include_tests: true });
  assert.ok(flat(withTests.data).includes('findOwnerReturnsOwner'));
});

test('get_callees resolves the interface call to the implementation and reaches the repository', async () => {
  const { tools } = await setup();
  const c = await tools.find_method({ name_or_partial: 'OwnerController.findOwner' });
  const r = await tools.get_callees({ method_id: c.data[0].methodId, depth: 5 });
  assert.strictEqual(r.success, true);
  const text = flat(r.data);
  assert.ok(text.includes('OwnerServiceImpl'), 'implementation reached');
  assert.ok(text.includes('findById'), 'closed-generic member reached');
  assert.ok(text.includes('OwnerRepository'), 'short class name of the closed-generic member');
});

test('get_db_footprint and get_table_usage work for a Java table', async () => {
  const { tools } = await setup();
  const fp = await tools.get_db_footprint({ method_id: IUPD, depth: 5 });
  assert.strictEqual(fp.success, true);
  assert.ok(flat(fp.data).includes('owners'));
  assert.ok(flat(fp.data).includes('writes'));
  const tu = await tools.get_table_usage({ table: 'Owners' });
  assert.strictEqual(tu.success, true);
  const text = flat(tu.data);
  assert.ok(text.includes('OwnerRepository') && text.includes('save') && text.includes('findById'));
  assert.ok(text.includes('OwnerController'), 'callers above the repository');
});

test('get_issue_impact for a Java commit names the changed method, route layer and risk', async () => {
  const { tools } = await setup();
  const r = await tools.get_issue_impact({ issue_key: 'PET-7' });
  assert.strictEqual(r.success, true);
  assert.strictEqual(r.data.state, 'ok');
  assert.ok(r.data.changed.some((m) => m.methodId === IUPD));
  const text = flat(r.data);
  assert.ok(text.includes('OwnerController'));
  assert.ok(r.data.tables.some((t) => /owners/i.test(JSON.stringify(t))));
  assert.ok(r.data.risk.score > 0);
  assert.ok(r.data.reviewers.length >= 1);
});

test('list_products gives language java, and csharp for a source without language', async () => {
  const { tools } = await setup(true);
  const r = await tools.list_products();
  const by = Object.fromEntries(r.data.products.map((p) => [p.productId, p]));
  assert.strictEqual(by.petshop.language, 'java');
  assert.deepStrictEqual(by.petshop.languages, ['java']);
  assert.strictEqual(by.petshop.sources[0].language, 'java');
  assert.strictEqual(fixture().meta.language, undefined);
  const dn = by[fixture().meta.productId];
  assert.strictEqual(dn.language, 'csharp');
  assert.strictEqual(dn.sources[0].language, 'csharp');
});

test('a product with a Java source and a .NET source lists both languages', async () => {
  const store = createMemoryStore();
  for (const c of makeChunks(java(), 1, 'upload-java', 'petshop-api')) await store.ingestChunk(c);
  const g = fixture();
  g.meta.productId = 'petshop';
  for (const c of makeChunks(g, 1, 'upload-net', 'petshop-web')) await store.ingestChunk(c);
  const r = await createTools(store, {}).list_products({ product_id: 'petshop' });
  const p = r.data.products[0];
  assert.deepStrictEqual(p.languages, ['csharp', 'java']);
  assert.strictEqual(p.language, 'mixed');
  assert.deepStrictEqual(p.sources.map((s) => s.language).sort(), ['csharp', 'java']);
});

test('upload meta.language: csharp, java and missing are valid; other values are rejected', () => {
  const chunk = (language) => ({ protocol: PROTOCOL_VERSION, uploadId: 'upload-1234', sourceId: 's1', total: 1, index: 0, meta: { productId: 'p', ...(language === undefined ? {} : { language }) }, nodes: [], edges: [], commits: [] });
  for (const ok of [undefined, 'csharp', 'java']) assert.strictEqual(validateChunk(chunk(ok)), null);
  assert.match(validateChunk(chunk('cobol')), /meta\.language must be one of: csharp, java/);
  assert.match(validateChunk(chunk(5)), /meta\.language/);
});

test('shortClass handles Java inner types and qualified type arguments; .NET names stay as they are', () => {
  assert.strictEqual(shortClass('org.petshop.owner.Outer.Inner'), 'Inner');
  assert.strictEqual(shortClass('org.petshop.owner.OwnerRepository<java.util.List<org.x.Owner>>'), 'OwnerRepository');
  assert.strictEqual(shortClass('org.x.Repo<org.x.Owner>'), 'Repo');
  assert.strictEqual(shortClass('Shop.Infra.EfRepository<T>'), 'EfRepository<T>');
  assert.strictEqual(shortClass('BlazorAdmin.Services.Decorator<TLookupData, TReponse>'), 'Decorator<TLookupData, TReponse>');
});

test('token meter counts .java files like .cs files (baseline = lines x tokens per line)', () => {
  const answer = (file) => ({ answerTokens: 100, data: [{ filePath: file, lineStart: 5 }] });
  const nodes = (file) => [{ file, line: 5, lineEnd: 400 }];
  const cs = computeMeter(answer('Services/OwnerService.cs'), buildLineIndex(nodes('Services/OwnerService.cs')));
  const jv = computeMeter(answer('src/main/java/org/petshop/OwnerService.java'), buildLineIndex(nodes('src/main/java/org/petshop/OwnerService.java')));
  assert.strictEqual(jv.baselineTokens, 400 * TOKENS_PER_LINE);
  assert.deepStrictEqual(jv, cs);
  // Files in a real Java answer are counted too.
  return setup().then(async ({ store, tools }) => {
    const r = await tools.get_callers({ method_id: IFIND, depth: 3 });
    const m = computeMeter(r, buildLineIndex(await store.getAllActiveNodes({})));
    assert.ok(m.files >= 1 && m.baselineTokens > 0 && m.ratio !== null);
  });
});
