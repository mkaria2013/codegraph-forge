'use strict';
/** Shared helpers for the benchmark scripts (T-120). */
const fs = require('fs');
const path = require('path');
const { createMemoryStore } = require('../../src/sql/memoryStore');
const { createTools } = require('../../src/tools');

const BENCH_DIR = process.env.BENCH_DIR || path.resolve(__dirname, '..', '..', '..', 'bench');

/** Repos: name -> graph file and clone folder. */
const REPOS = {
  eshop: { graph: path.join(__dirname, '..', '..', 'src', 'sample', 'eshop-graph.json'), clone: process.env.ESHOP_CLONE || path.resolve(__dirname, '..', '..', '..', 'eShopOnWeb') },
  jellyfin: { graph: path.join(BENCH_DIR, 'jellyfin-graph.json'), clone: path.join(BENCH_DIR, 'jellyfin') },
  bitwarden: { graph: path.join(BENCH_DIR, 'bitwarden-graph.json'), clone: path.join(BENCH_DIR, 'server') },
  nopcommerce: { graph: path.join(BENCH_DIR, 'nopcommerce-graph.json'), clone: path.join(BENCH_DIR, 'nopCommerce', 'src') },
};

const readGraph = (name) => JSON.parse(fs.readFileSync(REPOS[name].graph, 'utf8'));

/**
 * Add hash indexes to a memory store. The stock memory store scans all edges for each node (fine for 1,500 edges, not for 200,000).
 * Same results as the stock getNeighbors. Used so that the latency numbers measure the tool code, not an O(E) test store.
 */
function indexStore(store, sourceId) {
  const s = store._state.sources.get(sourceId);
  const mk = () => new Map();
  const add = (m, k, v) => { const a = m.get(k); if (a) a.push(v); else m.set(k, [v]); };
  const byFrom = mk(), byTo = mk(), implFrom = mk(), implTo = mk(), callsFrom = mk(), callsTo = mk();
  for (const e of s.edges) {
    add(byFrom, e.from, e); add(byTo, e.to, e);
    if (e.type === 'implements') { add(implFrom, e.from, e); add(implTo, e.to, e); }
    if (e.type === 'calls') { add(callsFrom, e.from, e); add(callsTo, e.to, e); }
  }
  const withSource = (n) => ({ ...n, sourceId });
  store.getNeighbors = async (ids, direction, sid, edgeTypes) => {
    const allowed = Array.isArray(edgeTypes) && edgeTypes.length ? new Set(edgeTypes) : null;
    const callers = direction === 'callers';
    const out = []; const seen = new Set();
    const push = (viaId, nodeId, edgeType) => {
      const n = s.nodes.get(nodeId); if (!n) return;
      const k = viaId + '\u0000' + nodeId + '\u0000' + edgeType;
      if (seen.has(k)) return; seen.add(k);
      out.push({ node: withSource(n), edgeType, viaId });
    };
    for (const id of ids) {
      for (const e of (callers ? byTo : byFrom).get(id) || []) {
        if (allowed && !allowed.has(e.type)) continue;
        push(id, callers ? e.from : e.to, e.type);
      }
      if (callers) {
        for (const impl of implFrom.get(id) || []) for (const c of callsTo.get(impl.to) || []) push(id, c.from, 'calls');
      } else {
        for (const c of callsFrom.get(id) || []) for (const impl of implTo.get(c.to) || []) push(id, impl.from, 'implements');
      }
    }
    return out;
  };
  return { byFrom, byTo, callsTo, callsFrom };
}

/** Load a graph into the memory store as one chunk. opts.indexed adds hash indexes. */
async function loadStore(graph, opts = {}) {
  const store = createMemoryStore();
  await store.ingestChunk({ protocol: 1, uploadId: 'bench', sourceId: graph.meta.sourceId, index: 0, total: 1, meta: graph.meta, nodes: graph.nodes, edges: graph.edges, commits: graph.commits });
  const idx = opts.indexed ? indexStore(store, graph.meta.sourceId) : null;
  return { store, tools: createTools(store, {}), idx };
}

const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);

/** Method names that are too generic to make a fair "who calls X" question. */
const GENERIC = new Set(['Dispose', 'ToString', 'Equals', 'GetHashCode', 'Add', 'Get', 'Set', 'Remove', 'Clear', 'Contains', 'Count', 'Close', 'Open', 'Read', 'Write', 'Create', 'Delete', 'Update', 'Run', 'Start', 'Stop', 'Parse', 'Execute', 'Invoke', 'Main', 'Configure', 'Initialize', 'Build', 'Reset', 'Next', 'Find', 'Map', 'Select', 'Where', 'Any', 'First', 'Last', 'Value', 'Name', 'Id', 'Type', 'Index', 'Item', 'Items', 'Length', 'Size']);

module.exports = { BENCH_DIR, REPOS, readGraph, loadStore, indexStore, median, mean, GENERIC };
