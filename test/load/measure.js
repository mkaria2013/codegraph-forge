'use strict';
/**
 * Load measurement (T-114). Not a test. Run: node test/load/measure.js [--nodes 80000] [--batch 300]
 * Sends all chunks of a synthetic graph through handleUpload + createForgeSqlStore with a fake sql object.
 * The fake records each statement. Time is estimated: statements x latency (no real waiting).
 * The chunker copies the C# ChunkBuilder (nodes, then edges, then commits; 4 KiB envelope reserve).
 */
const crypto = require('crypto');
const { generate } = require('../../tools/synth-graph');
const { createForgeSqlStore } = require('../../src/sql/forgeSqlStore');
const { handleUpload } = require('../../src/sql/ingest');
const { PROTOCOL_VERSION, HEADERS } = require('../../contracts/graph-v2');

const SECRET = 'test-secret-value';

function buildChunks(graph, uploadId, maxBytes) {
  const metaJson = JSON.stringify(graph.meta);
  const budget = maxBytes - 4096 - Buffer.byteLength(metaJson);
  const groups = [{ nodes: [], edges: [], commits: [], bytes: 0 }];
  const add = (item, key) => {
    const json = JSON.stringify(item);
    const size = Buffer.byteLength(json) + 1;
    let g = groups[groups.length - 1];
    if (g.bytes + size > budget) { g = { nodes: [], edges: [], commits: [], bytes: 0 }; groups.push(g); }
    g.bytes += size;
    g[key].push(item);
  };
  graph.nodes.forEach((x) => add(x, 'nodes'));
  graph.edges.forEach((x) => add(x, 'edges'));
  graph.commits.forEach((x) => add(x, 'commits'));
  return groups.map((g, index) => {
    const c = { protocol: PROTOCOL_VERSION, uploadId, sourceId: graph.meta.sourceId, index, total: groups.length };
    if (index === 0) c.meta = graph.meta;
    if (g.nodes.length) c.nodes = g.nodes;
    if (g.edges.length) c.edges = g.edges;
    if (g.commits.length) c.commits = g.commits;
    return c;
  });
}

/** Fake `sql` with the few reads that ingestChunk needs. Records every statement. */
function makeFakeSql() {
  const log = [];
  const uploads = new Map();
  const chunks = new Set();
  const sql = {
    prepare(text) {
      return {
        bindParams(...params) {
          return {
            async execute() {
              log.push({ text, params: params.length, chars: text.length + params.reduce((a, p) => a + (typeof p === 'string' ? p.length : 8), 0) });
              if (text.startsWith('INSERT IGNORE INTO uploads')) if (!uploads.has(params[0])) uploads.set(params[0], { source_id: params[1], total: params[2], meta: null });
              if (text.startsWith('UPDATE uploads SET meta')) uploads.get(params[1]).meta = params[0];
              if (text.startsWith('SELECT source_id, total FROM uploads')) return { rows: [uploads.get(params[0])] };
              if (text.startsWith('SELECT meta FROM uploads')) return { rows: [uploads.get(params[0])] };
              if (text.startsWith('INSERT IGNORE INTO upload_chunks')) chunks.add(params[1]);
              if (text.startsWith('SELECT COUNT(*)')) return { rows: [{ c: chunks.size }] };
              return { rows: [] };
            },
          };
        },
      };
    },
  };
  return { sql, log };
}

function kind(text) {
  const m = /^(REPLACE INTO|INSERT IGNORE INTO|INSERT INTO|DELETE FROM|SELECT|UPDATE)\s+(?:\w+\s+)?(\w+)?/.exec(text);
  return m ? `${m[1]} ${(/(?:INTO|FROM|UPDATE)\s+(\w+)/.exec(text) || [])[1] || ''}`.trim() : text.slice(0, 20);
}

async function measure(graph, chunkBytes, batchRows) {
  const { sql, log } = makeFakeSql();
  const store = createForgeSqlStore({ sql, batchRows, now: () => 1e12 });
  const chunks = buildChunks(graph, 'synth-upload-0001', chunkBytes);
  const rows = [];
  for (const c of chunks) {
    const body = JSON.stringify(c);
    const sig = 'sha256=' + crypto.createHmac('sha256', SECRET).update(body).digest('hex');
    const before = log.length;
    const t0 = process.hrtime.bigint();
    const res = await handleUpload({ body, headers: { [HEADERS.SIGNATURE]: [sig] } }, { store, getSecret: async () => SECRET });
    const cpuMs = Number(process.hrtime.bigint() - t0) / 1e6;
    if (res.statusCode !== 200) throw new Error(`chunk ${c.index} failed: ${res.statusCode} ${res.body}`);
    rows.push({ rowCount: (c.nodes||[]).length + (c.edges||[]).length + (c.commits||[]).length, index: c.index, bytes: Buffer.byteLength(body), statements: log.length - before, cpuMs, activated: JSON.parse(res.body).activated, maxParams: Math.max(...log.slice(before).map((s) => s.params)), maxChars: Math.max(...log.slice(before).map((s) => s.chars)) });
  }
  return { chunks: rows, log };
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? Number(args[i + 1]) : d; };
  const nodes = opt('nodes', 80000);
  const batch = opt('batch', 300);
  const graph = generate({ nodes });
  console.log(`graph: ${graph.nodes.length} nodes, ${graph.edges.length} edges, ${graph.commits.length} commits; batchRows=${batch}`);
  for (const kb of [2048, 1024, 512, 256]) {
    const { chunks } = await measure(graph, kb * 1024, batch);
    const stm = chunks.map((c) => c.statements);
    const last = chunks[chunks.length - 1];
    const maxS = Math.max(...stm);
    const avgS = stm.reduce((a, b) => a + b, 0) / stm.length;
    const sum = stm.reduce((a, b) => a + b, 0);
    const fmt = (n) => n.toFixed(1);
    console.log(`\nchunk ${kb} KiB: ${chunks.length} chunks, total statements ${sum}, avg/chunk ${fmt(avgS)}, max/chunk ${maxS}, last(activation) ${last.statements}`);
    console.log(`  max body ${(Math.max(...chunks.map((c) => c.bytes)) / 1024).toFixed(0)} KiB, max params/statement ${Math.max(...chunks.map((c) => c.maxParams))}, max chars/statement ${Math.max(...chunks.map((c) => c.maxChars))}, max JS ms/chunk ${fmt(Math.max(...chunks.map((c) => c.cpuMs)))}`);
    const maxRows = Math.max(...chunks.map((c) => c.rowCount));
    console.log(`  rows/chunk max ${maxRows}; calibrated to the live run (27 s for 2986 rows = 9 ms/row, upper bound): ${fmt((maxRows * 9) / 1000)} s/chunk`);
    for (const lat of [30, 120]) {
      console.log(`  @${lat} ms: avg ${fmt((avgS * lat) / 1000)} s/chunk, max ${fmt((maxS * lat) / 1000)} s/chunk, activation ${fmt((last.statements * lat) / 1000)} s, whole upload ${fmt((sum * lat) / 1000)} s`);
    }
  }
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { buildChunks, makeFakeSql, measure, kind };
