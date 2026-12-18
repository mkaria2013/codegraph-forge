'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { createForgeSqlStore } = require('../../src/sql/forgeSqlStore');
const { MIGRATIONS } = require('../../src/sql/schema');
const { hashId } = require('../../src/sql/util');
const { fixture, makeChunks } = require('./helpers');

/** Fake of the @forge/sql `sql` object. Records every statement. `answer(text, params)` returns canned rows. */
function fakeSql(answer = () => []) {
  const log = [];
  const sql = {
    prepare(text) {
      return {
        bindParams(...params) {
          return { execute: async () => { log.push({ text, params }); return { rows: answer(text, params) }; } };
        },
      };
    },
    executeRaw: async () => { throw new Error('executeRaw must not be used'); },
  };
  return { sql, log };
}

const fakeMigrationRunner = () => {
  const names = [];
  const r = { enqueue(name, ddl) { names.push([name, ddl]); return r; }, run: async () => names };
  return { runner: r, names };
};

/** State-aware answers for one new upload of `total` chunks. */
function uploadAnswers({ total, received = 1, active = null, seenChunk = false, meta }) {
  return (text, params) => {
    if (text.startsWith('SELECT active_version FROM sources')) return active ? [{ active_version: active }] : [];
    if (text.startsWith('SELECT upload_id FROM uploads')) return [];
    if (text.startsWith('SELECT source_id, total FROM uploads')) return [{ source_id: 'shop-web', total }];
    if (text.startsWith('SELECT idx FROM upload_chunks')) return seenChunk ? [{ idx: 0 }] : [];
    if (text.startsWith('SELECT COUNT(*)')) return [{ c: received }];
    if (text.startsWith('SELECT meta FROM uploads')) return [{ meta: JSON.stringify(meta || { productId: 'shop' }) }];
    return [];
  };
}

test('schema: migrations run in order through migrationRunner on first use only', async () => {
  const { sql } = fakeSql(uploadAnswers({ total: 2 }));
  const { runner, names } = fakeMigrationRunner();
  const store = createForgeSqlStore({ sql, migrationRunner: runner });
  const [c0] = makeChunks(fixture(), 2, 'upload-0001');
  await store.ingestChunk(c0);
  await store.ingestChunk(c0);
  assert.deepStrictEqual(names.map((n) => n[0]), MIGRATIONS.map((m) => m.name));
  assert.ok(names.every(([, ddl]) => /^CREATE TABLE IF NOT EXISTS/.test(ddl)));
  assert.ok(names.find(([n]) => n === 'v104_edges')[1].includes('idx_edges_to'));
});

test('ingest: every statement uses bound parameters and no user data is in the SQL text', async () => {
  const g = fixture();
  g.nodes[0].name = "x'); DROP TABLE nodes; --";
  g.nodes[1].id = "evil' OR '1'='1";
  const { sql, log } = fakeSql(uploadAnswers({ total: 2 }));
  const store = createForgeSqlStore({ sql });
  const [c0] = makeChunks(g, 2, 'upload-0001');
  await store.ingestChunk(c0);
  assert.ok(log.length > 5);
  for (const { text, params } of log) {
    assert.ok(!text.includes('DROP TABLE'), text);
    assert.ok(!text.includes('evil'), text);
    assert.ok(!text.includes('upload-0001'), text);
    const marksCount = (text.match(/\?/g) || []).length;
    assert.strictEqual(marksCount, params.length, text);
  }
  const nodeInsert = log.find((l) => l.text.startsWith('REPLACE INTO nodes'));
  assert.ok(nodeInsert.params.includes("x'); DROP TABLE nodes; --"));
});

test('ingest: rows are keyed by the SHA-1 of the id and the full id stays in a column', async () => {
  const { sql, log } = fakeSql(uploadAnswers({ total: 1 }));
  const store = createForgeSqlStore({ sql });
  const g = fixture();
  const [c0] = makeChunks(g, 1, 'upload-0001');
  await store.ingestChunk(c0);
  const ins = log.find((l) => l.text.startsWith('REPLACE INTO nodes'));
  const long = g.nodes.find((n) => n.id.length > 300);
  assert.ok(ins.params.includes(hashId(long.id)));
  assert.ok(ins.params.includes(long.id));
  assert.strictEqual(hashId(long.id).length, 40);
  const edgeIns = log.find((l) => l.text.startsWith('INSERT IGNORE INTO edges'));
  assert.ok(edgeIns.params.includes(hashId(g.edges[0].from)));
});

test('ingest: batches of at most batchRows rows and at most maxStatementChars characters', async () => {
  const g = fixture();
  g.nodes = Array.from({ length: 650 }, (_, i) => ({ ...g.nodes[0], id: 'N' + i, name: 'n' + i }));
  g.edges = Array.from({ length: 700 }, (_, i) => ({ from: 'N' + i % 650, to: 'N' + (i + 1) % 650, type: 'calls' }));
  g.commits = [];
  const { sql, log } = fakeSql(uploadAnswers({ total: 2 }));
  const store = createForgeSqlStore({ sql, batchRows: 300 });
  const [c0] = makeChunks(g, 2, 'upload-0001');
  c0.nodes = g.nodes; c0.edges = g.edges;
  await store.ingestChunk(c0);
  const nodeStmts = log.filter((l) => l.text.startsWith('REPLACE INTO nodes'));
  assert.deepStrictEqual(nodeStmts.map((l) => l.params.length / 17), [300, 300, 50]);
  const edgeStmts = log.filter((l) => l.text.startsWith('INSERT IGNORE INTO edges'));
  assert.deepStrictEqual(edgeStmts.map((l) => l.params.length / 6), [300, 300, 100]);

  const small = fakeSql(uploadAnswers({ total: 2 }));
  const store2 = createForgeSqlStore({ sql: small.sql, batchRows: 1000, maxStatementChars: 2000 });
  const big = { ...c0, nodes: Array.from({ length: 20 }, (_, i) => ({ ...g.nodes[0], id: 'B' + i, summary: 's'.repeat(300) })) , edges: [] };
  await store2.ingestChunk(big);
  const stmts = small.log.filter((l) => l.text.startsWith('REPLACE INTO nodes'));
  assert.ok(stmts.length > 1);
  assert.ok(stmts.every((l) => l.params.filter((p) => typeof p === 'string').join('').length <= 2400));
});

test('ingest: a middle chunk does not activate and does not switch sources', async () => {
  const { sql, log } = fakeSql(uploadAnswers({ total: 3, received: 2 }));
  const store = createForgeSqlStore({ sql });
  const [, c1] = makeChunks(fixture(), 3, 'upload-0001');
  const res = await store.ingestChunk(c1);
  assert.deepStrictEqual(res, { ok: true, received: 2, total: 3, activated: false });
  assert.ok(!log.some((l) => l.text.startsWith('INSERT INTO sources')));
});

test('ingest: last chunk activates in one statement, drops its upload row, then deletes the old version chunk by chunk', async () => {
  let marked = null;
  const base = uploadAnswers({ total: 2, received: 2, active: 'old-version-1' });
  const answer = (text, params) => {
    if (text.startsWith('INSERT INTO uploads') && params[0] === 'old-version-1') marked = 'old-version-1';
    if (text.startsWith('SELECT upload_id FROM uploads')) return marked ? [{ upload_id: marked }] : [];
    if (text.startsWith('SELECT source_id FROM sources WHERE active_version')) return [];
    if (text.startsWith('SELECT DISTINCT chunk_idx')) return [{ chunk_idx: 0 }, { chunk_idx: 1 }];
    return base(text, params);
  };
  const { sql, log } = fakeSql(answer);
  const store = createForgeSqlStore({ sql });
  const chunks = makeChunks(fixture(), 2, 'upload-0002');
  const res = await store.ingestChunk(chunks[1]);
  assert.deepStrictEqual(res, { ok: true, received: 2, total: 2, activated: true });
  const at = (pred) => log.findIndex(pred);
  const iSwitch = at((l) => l.text.startsWith('INSERT INTO sources'));
  assert.ok(iSwitch > 0);
  assert.deepStrictEqual(log[iSwitch].params.slice(0, 3), ['shop-web', 'shop', 'upload-0002']);
  // The new version's upload row goes first, so a later purge can never delete the live version.
  const iDrop = at((l) => l.text.startsWith('DELETE FROM uploads') && l.params[0] === 'upload-0002');
  const iMark = at((l) => l.text.startsWith('INSERT INTO uploads') && l.params[0] === 'old-version-1');
  assert.ok(iSwitch < iDrop && iDrop < iMark);
  const deletes = log.map((l, i) => ({ ...l, i })).filter((l) => /^DELETE FROM (nodes|edges|commits|commit_methods) WHERE version = \? AND chunk_idx = \?$/.test(l.text));
  assert.strictEqual(deletes.length, 8);
  assert.ok(deletes.every((d) => d.i > iMark && d.params[0] === 'old-version-1'));
  assert.ok(!log.some((l) => /^DELETE FROM (nodes|edges|commits|commit_methods) WHERE version = \?$/.test(l.text)), 'no unbounded delete');
  assert.ok(log.slice(deletes[7].i).some((l) => l.text.startsWith('DELETE FROM uploads') && l.params[0] === 'old-version-1'));
});

test('purge: a live version in uploads loses only its upload row, never its data', async () => {
  const answer = (text, params) => {
    if (text.startsWith('SELECT upload_id FROM uploads')) return [{ upload_id: 'live-1' }];
    if (text.startsWith('SELECT source_id FROM sources WHERE active_version')) return params[0] === 'live-1' ? [{ source_id: 'shop-web' }] : [];
    if (text.startsWith('SELECT DISTINCT chunk_idx')) return [{ chunk_idx: 0 }];
    return uploadAnswers({ total: 2 })(text, params);
  };
  const { sql, log } = fakeSql(answer);
  const store = createForgeSqlStore({ sql });
  const [c0] = makeChunks(fixture(), 2, 'upload-0001');
  await store.ingestChunk(c0);
  const live = log.filter((l) => l.params[0] === 'live-1');
  assert.ok(!live.some((l) => /^DELETE FROM (nodes|edges|commits|commit_methods)/.test(l.text)));
  assert.ok(live.some((l) => l.text.startsWith('DELETE FROM uploads')));
});

test('ingest: retry of a stored chunk deletes only that chunk rows, then writes them again', async () => {
  const { sql, log } = fakeSql(uploadAnswers({ total: 2, received: 1, seenChunk: true }));
  const store = createForgeSqlStore({ sql });
  const [c0] = makeChunks(fixture(), 2, 'upload-0001');
  await store.ingestChunk(c0);
  const dels = log.filter((l) => /^DELETE FROM \w+ WHERE version = \? AND chunk_idx = \?$/.test(l.text));
  assert.strictEqual(dels.length, 4);
  assert.deepStrictEqual(dels[0].params, ['upload-0001', 0]);
  assert.ok(log.findIndex((l) => l.text.startsWith('REPLACE INTO nodes')) > log.indexOf(dels[3]));
});

test('ingest: retry after activation answers ok and writes nothing', async () => {
  const { sql, log } = fakeSql(uploadAnswers({ total: 2, active: 'upload-0001' }));
  const store = createForgeSqlStore({ sql });
  const [, c1] = makeChunks(fixture(), 2, 'upload-0001');
  const res = await store.ingestChunk(c1);
  assert.deepStrictEqual(res, { ok: true, received: 2, total: 2, activated: true });
  // Only the cleanup of the upload row, in case a failure came after activation. No data rows are written.
  assert.deepStrictEqual(log.map((l) => l.text.slice(0, 18)), ['SELECT upload_id F', 'SELECT active_vers', 'DELETE FROM upload', 'DELETE FROM upload']);
  assert.ok(log.slice(2).every((l) => l.params[0] === 'upload-0001'));
});

test('ingest: expired uploads are deleted with their rows', async () => {
  const answer = (text) => (text.startsWith('SELECT upload_id FROM uploads') ? [{ upload_id: 'stale-upload-1' }]
    : text.startsWith('SELECT DISTINCT chunk_idx') ? [{ chunk_idx: 0 }] : uploadAnswers({ total: 2 })(text));
  const { sql, log } = fakeSql(answer);
  const store = createForgeSqlStore({ sql, now: () => 10 * 3600 * 1000 });
  const [c0] = makeChunks(fixture(), 2, 'upload-0001');
  await store.ingestChunk(c0);
  const sel = log.find((l) => l.text.startsWith('SELECT upload_id FROM uploads'));
  assert.deepStrictEqual(sel.params, [10 * 3600 * 1000 - 60 * 60 * 1000]);
  const stale = log.filter((l) => l.params[0] === 'stale-upload-1');
  assert.strictEqual(stale.filter((l) => /^DELETE FROM (nodes|edges|commits|commit_methods) WHERE version = \? AND chunk_idx = \?$/.test(l.text)).length, 4);
  assert.strictEqual(stale.filter((l) => /^DELETE FROM (uploads|upload_chunks)/.test(l.text)).length, 2);
});

test('ingest: total or sourceId that differs from the stored upload returns ok false', async () => {
  const { sql } = fakeSql(uploadAnswers({ total: 9 }));
  const store = createForgeSqlStore({ sql });
  const [c0] = makeChunks(fixture(), 2, 'upload-0001');
  const res = await store.ingestChunk(c0);
  assert.strictEqual(res.ok, false);
});

test('commits: commit_methods rows link issue key to node hash', async () => {
  const { sql, log } = fakeSql(uploadAnswers({ total: 1 }));
  const store = createForgeSqlStore({ sql });
  const g = fixture();
  const [c0] = makeChunks(g, 1, 'upload-0001');
  await store.ingestChunk(c0);
  const cm = log.find((l) => l.text.startsWith('INSERT IGNORE INTO commit_methods'));
  // 2 commits: SHOP-12 -> 1 method, SHOP-12 and SHOP-15 -> 1 method each = 3 rows of 6 values.
  assert.strictEqual(cm.params.length, 18);
  assert.ok(cm.params.includes('SHOP-15'));
  assert.ok(cm.params.includes(hashId(g.commits[0].methods[0])));
});

test('reads: findNodes binds a lower-case escaped LIKE pattern and a clamped LIMIT', async () => {
  const { sql, log } = fakeSql(() => [{ id: 'a.B', source_id: 's1', name: 'B', cls: 'a', ns: 'ns', layer: 'Service', kind: 'Method', file: 'f.cs', line: '7', line_end: 9, route: null, role: null, summary: null, hash: 'h' }]);
  const store = createForgeSqlStore({ sql });
  const nodes = await store.findNodes('50%_Off\\', 9999, { productId: 'shop' });
  const q = log[0];
  assert.match(q.text, /LIMIT 50$/);
  assert.ok(q.text.includes('s.product_id = ?'));
  assert.ok(!q.text.includes('Off'));
  assert.strictEqual(q.params[0], 'shop');
  assert.strictEqual(q.params[1], '%50\\%\\_off\\\\%');
  assert.strictEqual(nodes[0].line, 7);
  assert.strictEqual(nodes[0].sourceId, 's1');
});

test('reads: getNode and getNodesByLayer bind the hash and the layer', async () => {
  const { sql, log } = fakeSql(() => []);
  const store = createForgeSqlStore({ sql });
  await store.getNode('Some.Id(x)', { sourceId: 'shop-web' });
  assert.deepStrictEqual(log[0].params, ['shop-web', hashId('Some.Id(x)')]);
  await store.getNodesByLayer('Service', 5000, {});
  assert.deepStrictEqual(log[1].params, ['service']);
  assert.match(log[1].text, /LIMIT 200$/);
});

test('reads: getNeighbors reads the live version once, then binds it in the direct and implements statements', async () => {
  const idA = 'A.run()';
  const idB = 'B.run()';
  const answer = (text) => /^SELECT active_version/.test(text) ? [{ active_version: 'v1' }] : /impl\.type/.test(text) ? [] : [
    { id: 'C.x()', source_id: 'shop-web', name: 'x', cls: 'C', ns: '', layer: 'Service', kind: 'Method', file: 'c.cs', line: 3, line_end: 4, route: null, role: null, summary: null, hash: '', edge_type: 'calls', via_hash: hashId(idB) },
    { id: 'D.y()', source_id: 'shop-web', name: 'y', cls: 'D', ns: '', layer: 'Service', kind: 'Method', file: 'd.cs', line: 3, line_end: 4, route: null, role: null, summary: null, hash: '', edge_type: 'calls', via_hash: hashId(idA) },
  ];
  const { sql, log } = fakeSql(answer);
  const store = createForgeSqlStore({ sql });
  const rows = await store.getNeighbors([idA, idB], 'callers', 'shop-web');
  assert.strictEqual(log.length, 3);
  assert.deepStrictEqual(log[0].params, ['shop-web']);
  assert.ok(!/JOIN sources/.test(log[1].text + log[2].text), 'no sources join in the neighbor statements');
  assert.deepStrictEqual(log[1].params, ['v1', 'v1', hashId(idA), hashId(idB)]);
  assert.match(log[2].text, /impl\.type = 'implements'/);
  assert.deepStrictEqual(log[2].params, ['v1', 'v1', 'v1', hashId(idA), hashId(idB)]);
  // Rows come back in the order of the requested ids, with viaId mapped from the hash.
  assert.deepStrictEqual(rows.map((r) => [r.viaId, r.node.id, r.edgeType]), [[idA, 'D.y()', 'calls'], [idB, 'C.x()', 'calls']]);

  await store.getNeighbors([idA], 'callees', 'shop-web');
  assert.match(log[4].text, /e\.from_hash IN/);
  assert.match(log[5].text, /'implements' AS edge_type/);

  // No live version for the source: no neighbor statements run.
  const empty = fakeSql(() => []);
  assert.deepStrictEqual(await createForgeSqlStore({ sql: empty.sql }).getNeighbors([idA], 'callers', 'gone'), []);
  assert.strictEqual(empty.log.length, 1);
});

test('reads: getAllActiveNodes pages with LIMIT and OFFSET', async () => {
  let n = 0;
  const row = { id: 'x', source_id: 's', name: 'x', cls: 'c', ns: '', layer: 'L', kind: 'k', file: '', line: null, line_end: null, hash: '' };
  const { sql, log } = fakeSql(() => (n++ === 0 ? new Array(2000).fill(row) : [row]));
  const store = createForgeSqlStore({ sql });
  const all = await store.getAllActiveNodes({ productId: 'shop' });
  assert.strictEqual(all.length, 2001);
  assert.match(log[1].text, /LIMIT 2000 OFFSET 2000$/);
});

test('reads: getCommitsByIssue binds the issue key pattern and joins methods', async () => {
  const answer = (text) => text.startsWith('SELECT c.sha')
    ? [{ sha: 'a1', author: 'Ada', date: '2026-12-01', message: 'm', issue_keys: '["SHOP-12"]', files: '["f.cs"]', source_id: 'shop-web' }]
    : [{ sha: 'a1', source_id: 'shop-web', id: 'M.x()' }];
  const { sql, log } = fakeSql(answer);
  const store = createForgeSqlStore({ sql });
  const out = await store.getCommitsByIssue('SHOP-12', { productId: 'shop' });
  assert.deepStrictEqual(log[0].params, ['shop', '%"SHOP-12"%']);
  assert.deepStrictEqual(out[0].methods, ['M.x()']);
  assert.deepStrictEqual(out[0].files, ['f.cs']);
});

test('reads: listSources maps columns and parses meta', async () => {
  const { sql } = fakeSql(() => [{ source_id: 's', product_id: 'p', active_version: 'v', meta: '{"tool":"t"}', updated_at: 'now' }]);
  const store = createForgeSqlStore({ sql });
  assert.deepStrictEqual(await store.listSources(), [{ sourceId: 's', productId: 'p', activeVersion: 'v', meta: { tool: 't' }, updatedAt: 'now' }]);
});

test('activation: a version that is neither live nor an upload in progress is marked for purge', async () => {
  const base = uploadAnswers({ total: 2, received: 2, active: 'old-version-1' });
  const answer = (text, params) => {
    if (text === 'SELECT DISTINCT version FROM nodes') return [{ version: 'upload-0002' }, { version: 'orphan-9' }, { version: 'busy-3' }];
    if (text === 'SELECT active_version FROM sources') return [{ active_version: 'upload-0002' }];
    if (text === 'SELECT upload_id FROM uploads') return [{ upload_id: 'busy-3' }];
    return base(text, params);
  };
  const { sql, log } = fakeSql(answer);
  const store = createForgeSqlStore({ sql });
  await store.ingestChunk(makeChunks(fixture(), 2, 'upload-0002')[1]);
  const marked = log.filter((l) => l.text.startsWith('INSERT INTO uploads') && l.text.includes('started_at = 0')).map((l) => l.params[0]);
  assert.deepStrictEqual(marked.sort(), ['old-version-1', 'orphan-9']);
});
