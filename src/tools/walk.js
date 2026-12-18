'use strict';
/** Shared graph walk helpers for the tools. Pure functions on a store. */
const { LAYER_ORDER } = require('../../contracts/graph-v2');

/** Edge types that follow code flow. "contains" and "references" are not flow. "joins" is table-to-table. */
const FLOW_EDGES = ['calls', 'implements', 'http', 'route', 'renders', 'executes', 'reads', 'writes'];
const DB_EDGES = ['reads', 'writes', 'executes'];

/** Last part of a class name, for example "BasketService". */
const shortClass = (cls) => String(cls || '').split(/[./]/).filter(Boolean).pop() || '';

/** Rank of a layer: known layers by LAYER_ORDER, unknown layers after them, Test last. */
function layerRank(layer) {
  if (layer === 'Test') return 1000;
  const i = LAYER_ORDER.indexOf(layer);
  return i < 0 ? 999 : i;
}

/**
 * Breadth-first walk from nodes of one source. One store query per level.
 * Returns {nodes: [{node, depth, edgeType, viaId}], edges: [{viaId, node, edgeType}]}.
 * `edges` holds every flow edge seen, so a table that is read and written shows twice.
 * opts: {edgeTypes, stopLayers: Set, cap}
 */
async function bfs(store, roots, direction, maxDepth, opts = {}) {
  const edgeTypes = opts.edgeTypes || FLOW_EDGES;
  const cap = opts.cap || 300;
  const out = { nodes: [], edges: [] };
  if (!roots.length) return out;
  const sourceId = roots[0].sourceId;
  const visited = new Set(roots.map((r) => r.id));
  let frontier = [...visited];
  for (let level = 1; level <= maxDepth && frontier.length && out.nodes.length < cap; level++) {
    const rows = await store.getNeighbors(frontier, direction, sourceId, edgeTypes);
    const next = [];
    for (const r of rows) {
      if (r.edgeType === 'joins' || !edgeTypes.includes(r.edgeType)) continue;
      out.edges.push({ viaId: r.viaId, node: r.node, edgeType: r.edgeType, depth: level });
      if (visited.has(r.node.id)) continue;
      visited.add(r.node.id);
      out.nodes.push({ node: r.node, depth: level, edgeType: r.edgeType, viaId: r.viaId });
      if (!(opts.stopLayers && opts.stopLayers.has(r.node.layer))) next.push(r.node.id);
      if (out.nodes.length >= cap) break;
    }
    frontier = next;
  }
  return out;
}

const bySource = (nodes) => {
  const m = new Map();
  for (const n of nodes) (m.get(n.sourceId) || m.set(n.sourceId, []).get(n.sourceId)).push(n);
  return m;
};

module.exports = { FLOW_EDGES, DB_EDGES, shortClass, layerRank, bfs, bySource };
