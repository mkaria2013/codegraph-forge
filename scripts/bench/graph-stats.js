'use strict';
/** Graph statistics for one repo (T-120). Run: node scripts/bench/graph-stats.js <repo> [--out file.json] */
const fs = require('fs');
const { REPOS, readGraph, BENCH_DIR } = require('./lib');
const { buildChunks } = require('../../test/load/measure');

function count(items, key) { const m = {}; for (const x of items) { const k = key(x); m[k] = (m[k] || 0) + 1; } return m; }

function stats(name) {
  const file = REPOS[name].graph;
  const g = readGraph(name);
  const size = fs.statSync(file).size;
  const chunks = buildChunks(g, 'bench-upload-0001', 1024 * 1024);
  const chunkBytes = chunks.map((c) => Buffer.byteLength(JSON.stringify(c)));
  const MEMBER = new Set(['Method', 'Property', 'Constructor']);
  const ids = new Map(g.nodes.map((n) => [n.id, n]));
  const edgeEndsMissing = g.edges.filter((e) => !ids.has(e.from) || !ids.has(e.to)).length;
  const out = {
    repo: name, nodes: g.nodes.length, edges: g.edges.length, commits: g.commits.length,
    members: g.nodes.filter((n) => MEMBER.has(n.kind)).length,
    methods: g.nodes.filter((n) => n.kind === 'Method').length,
    jsonBytes: size, chunks1MiB: chunks.length, maxChunkBytes: Math.max(...chunkBytes),
    byLayer: count(g.nodes, (n) => n.layer),
    byKind: count(g.nodes, (n) => n.kind),
    byLayerMembers: count(g.nodes.filter((n) => MEMBER.has(n.kind)), (n) => n.layer),
    edgesByType: count(g.edges, (e) => e.type),
    tableNodes: g.nodes.filter((n) => n.layer === 'Table').length,
    procedureNodes: g.nodes.filter((n) => n.layer === 'Procedure').length,
    routes: g.nodes.filter((n) => n.route).length,
    controllerMethods: g.nodes.filter((n) => n.layer === 'Controller' && n.kind === 'Method').length,
    controllerMethodsWithRoute: g.nodes.filter((n) => n.layer === 'Controller' && n.kind === 'Method' && n.route).length,
    commitsWithIssueKeys: g.commits.filter((c) => c.issueKeys && c.issueKeys.length).length,
    edgeEndsMissing, meta: g.meta,
  };
  return out;
}

if (require.main === module) {
  const name = process.argv[2];
  const s = stats(name);
  const i = process.argv.indexOf('--out');
  const outFile = i >= 0 ? process.argv[i + 1] : `${BENCH_DIR}/${name}-stats.json`;
  fs.writeFileSync(outFile, JSON.stringify(s, null, 2));
  console.log(JSON.stringify(s, null, 2));
}
module.exports = { stats };
