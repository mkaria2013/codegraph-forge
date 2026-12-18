'use strict';
/** Shared graph walk helpers for the tools. Pure functions on a store. */
const { LAYER_ORDER, LIMITS } = require('../../contracts/graph-v2');

/** Edge types that follow code flow. "contains" and "references" are not flow. "joins" is table-to-table. */
const FLOW_EDGES = ['calls', 'implements', 'http', 'route', 'renders', 'executes', 'reads', 'writes'];
const DB_EDGES = ['reads', 'writes', 'executes'];

/** Last part of a class name, for example "BasketService". */
const shortClass = (cls) => {
  let s = String(cls || '');
  // Type arguments with a qualified name (Java "pkg.Repo<pkg.Owner>") hold dots. Cut them first. "Repo<T>" is not cut.
  const lt = s.indexOf('<');
  if (lt > 0 && s.slice(lt).includes('.')) s = s.slice(0, lt);
  return s.split(/[./]/).filter(Boolean).pop() || '';
};

/** Rank of a layer: known layers by LAYER_ORDER, unknown layers after them, Test last. */
function layerRank(layer) {
  if (layer === 'Test') return 1000;
  const i = LAYER_ORDER.indexOf(layer);
  return i < 0 ? 999 : i;
}

/**
 * Breadth-first walk from nodes of one source. One store query per level.
 * Returns {nodes: [{node, depth, edgeType, viaId}], edges: [{viaId, node, edgeType}], hubs, skipped, limited}.
 * `edges` holds every flow edge seen, so a table that is read and written shows twice.
 * opts:
 *   edgeTypes, stopLayers: Set (listed, not expanded), cap (walk limit, default LIMITS.TRAVERSE_WALK_MAX; `limited` is true when it stops the walk)
 *   skipLayers: Set. Members of these layers are not listed and not expanded. Their ids are in `skipped` (so they are counted).
 *   hubMax: a node with more than hubMax direct neighbours is a hub (skipped test members do not count).
 *     A hub below the root is listed but not expanded. A hub root lists all its direct neighbours but they are not expanded.
 *     Each hub goes to `hubs`: {node, count, root}.
 */
async function bfs(store, roots, direction, maxDepth, opts = {}) {
  const edgeTypes = opts.edgeTypes || FLOW_EDGES;
  const cap = opts.cap || LIMITS.TRAVERSE_WALK_MAX;
  const out = { nodes: [], edges: [], hubs: [], skipped: new Set(), limited: false };
  if (!roots.length) return out;
  const sourceId = roots[0].sourceId;
  const visited = new Set(roots.map((r) => r.id));
  const nodeOf = new Map(roots.map((r) => [r.id, r]));
  let frontier = [...visited];
  for (let level = 1; level <= maxDepth && frontier.length; level++) {
    if (out.nodes.length >= cap) { out.limited = true; break; }
    const rows = await store.getNeighbors(frontier, direction, sourceId, edgeTypes);
    const per = new Map(); // viaId -> rows kept (not skipped, not joins)
    for (const r of rows) {
      if (r.edgeType === 'joins' || !edgeTypes.includes(r.edgeType)) continue;
      if (opts.skipLayers && opts.skipLayers.has(r.node.layer)) { out.skipped.add(r.node.id); continue; }
      (per.get(r.viaId) || per.set(r.viaId, []).get(r.viaId)).push(r);
    }
    const hubVia = new Set();
    if (opts.hubMax) {
      for (const [via, list] of per) {
        const count = new Set(list.map((r) => r.node.id)).size;
        if (count > opts.hubMax && nodeOf.get(via)) { hubVia.add(via); out.hubs.push({ node: nodeOf.get(via), count, root: level === 1 }); }
      }
    }
    const next = [];
    for (const r of rows) {
      if (r.edgeType === 'joins' || !edgeTypes.includes(r.edgeType)) continue;
      if (opts.skipLayers && opts.skipLayers.has(r.node.layer)) continue;
      const isHub = hubVia.has(r.viaId);
      if (isHub && level > 1) continue; // a hub below the root: its neighbours are not walked
      out.edges.push({ viaId: r.viaId, node: r.node, edgeType: r.edgeType, depth: level });
      if (visited.has(r.node.id)) continue;
      if (out.nodes.length >= cap) { out.limited = true; continue; }
      visited.add(r.node.id);
      nodeOf.set(r.node.id, r.node);
      out.nodes.push({ node: r.node, depth: level, edgeType: r.edgeType, viaId: r.viaId });
      if (!isHub && !(opts.stopLayers && opts.stopLayers.has(r.node.layer))) next.push(r.node.id);
    }
    frontier = next;
  }
  // A root hub: its direct neighbours were listed and not expanded (frontier above was left empty of them).
  return out;
}

const bySource = (nodes) => {
  const m = new Map();
  for (const n of nodes) (m.get(n.sourceId) || m.set(n.sourceId, []).get(n.sourceId)).push(n);
  return m;
};

module.exports = { FLOW_EDGES, DB_EDGES, shortClass, layerRank, bfs, bySource };
