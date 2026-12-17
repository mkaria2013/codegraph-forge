'use strict';
/**
 * The first 4 CodeGraph tools: find_method, get_callers, get_callees, get_method_detail.
 * Names, inputs, limits and output fields follow CodeGraph.McpServer (C#).
 * createTools(store, scope) -> {find_method, get_callers, get_callees, get_method_detail}
 *   each tool is async (args) -> {success, data, error, answerTokens}; args use the C# snake_case names.
 *   scope = {productId?, sourceId?}: which sources the tools read.
 */
const { LIMITS } = require('../../contracts/graph-v2');
const { ok, err } = require('./tokens');

const isBlank = (v) => v === undefined || v === null || String(v).trim() === '';

/** find_method hit. Same fields as the C# anonymous object. */
const toHit = (n) => ({
  methodId: n.id, sourceId: n.sourceId, layer: n.layer, memberKind: n.kind, routePath: n.route, filePath: n.file, lineStart: n.line,
});

/** Traversal item. Same fields as GraphNodeResult in C#. */
const toGraphNode = (n, depth, edgeType) => ({
  methodId: n.id, name: n.name, className: n.cls, namespace: n.ns, layer: n.layer, filePath: n.file, lineStart: n.line, depth, edgeType,
});

/** Full node record (CodeNode in C#). */
const toRecord = (n) => ({
  methodId: n.id, sourceId: n.sourceId, name: n.name, className: n.cls, namespace: n.ns, layer: n.layer, memberKind: n.kind,
  filePath: n.file, lineStart: n.line, lineEnd: n.lineEnd, routePath: n.route, role: n.role, summary: n.summary, bodyHash: n.hash,
});

const definitions = [
  {
    name: 'find_method',
    description: `Find active members in the configured product or source by name, class, or partial signature. Each hit includes sourceId. Returns at most ${LIMITS.FIND_MAX} targeted matches.`,
    inputSchema: { type: 'object', properties: { name_or_partial: { type: 'string', description: 'Member name, type name, class name, or partial fully-qualified signature.' } }, required: ['name_or_partial'] },
  },
  {
    name: 'get_callers',
    description: `Get recursive active caller chains for an exact method_id. Depth is capped at ${LIMITS.TRAVERSE_MAX_DEPTH} and output at ${LIMITS.TRAVERSE_MAX_NODES} nodes.`,
    inputSchema: {
      type: 'object',
      properties: {
        method_id: { type: 'string', description: 'Exact MethodId returned by find_method.' },
        depth: { type: 'integer', minimum: 1, maximum: 5, description: 'Traversal depth from 1 through 5.' },
        source_id: { type: 'string', description: 'Source id from find_method. Required when the same method id exists in more than one source.' },
      },
      required: ['method_id'],
    },
  },
  {
    name: 'get_callees',
    description: 'Get recursive active callee chains for an exact method_id, resolving interface calls to implementations.',
    inputSchema: {
      type: 'object',
      properties: {
        method_id: { type: 'string', description: 'Exact MethodId returned by find_method.' },
        depth: { type: 'integer', minimum: 1, maximum: 5, description: 'Traversal depth from 1 through 5.' },
        source_id: { type: 'string', description: 'Source id from find_method. Required when the same method id exists in more than one source.' },
      },
      required: ['method_id'],
    },
  },
  {
    name: 'get_method_detail',
    description: 'Get the full node record and direct active callers and callees for an exact method_id.',
    inputSchema: {
      type: 'object',
      properties: {
        method_id: { type: 'string', description: 'Exact MethodId returned by find_method.' },
        source_id: { type: 'string', description: 'Source id from find_method. Required when the same method id exists in more than one source.' },
      },
      required: ['method_id'],
    },
  },
];

function createTools(store, scope = {}) {
  /** Resolve one node. Returns {node} or {error}. */
  async function resolve(methodId, sourceId) {
    if (isBlank(methodId)) return { error: 'method_id is required.' };
    const sc = { ...scope };
    if (!isBlank(sourceId)) sc.sourceId = String(sourceId);
    const found = await store.getNode(String(methodId), sc);
    if (found.length === 0) return { error: `Active method_id was not found: ${methodId}` };
    if (found.length > 1) {
      return { error: `method_id exists in more than one source. Pass source_id: ${found.map((n) => n.sourceId).join(', ')}.` };
    }
    return { node: found[0] };
  }

  /** Breadth-first walk, one store query per level. Skips "joins" edges. Stops at the node cap. */
  async function traverse(root, depth, direction, limit = LIMITS.TRAVERSE_MAX_NODES) {
    const results = [];
    const visited = new Set([root.id]);
    let frontier = [root.id];
    for (let level = 1; level <= depth && frontier.length && results.length < limit; level++) {
      const rows = await store.getNeighbors(frontier, direction, root.sourceId);
      const next = [];
      for (const r of rows) {
        if (r.edgeType === 'joins' || visited.has(r.node.id)) continue;
        visited.add(r.node.id);
        results.push(toGraphNode(r.node, level, r.edgeType));
        next.push(r.node.id);
        if (results.length >= limit) break;
      }
      frontier = next;
    }
    return results;
  }

  async function find_method(args = {}) {
    if (isBlank(args.name_or_partial)) return err('name_or_partial is required.');
    const nodes = await store.findNodes(String(args.name_or_partial).trim(), LIMITS.FIND_MAX, scope);
    return ok(nodes.map(toHit));
  }

  async function walk(args, direction) {
    const r = await resolve(args.method_id, args.source_id);
    if (!r.node) return err(r.error);
    const depth = args.depth === undefined || args.depth === null ? 1 : args.depth;
    if (!Number.isInteger(depth) || depth < 1 || depth > LIMITS.TRAVERSE_MAX_DEPTH) return err('depth must be between 1 and 5.');
    const nodes = await traverse(r.node, depth, direction);
    return ok({ root: r.node.id, sourceId: r.node.sourceId, nodes });
  }

  const get_callers = (args = {}) => walk(args, 'callers');
  const get_callees = (args = {}) => walk(args, 'callees');

  async function get_method_detail(args = {}) {
    const r = await resolve(args.method_id, args.source_id);
    if (!r.node) return err(r.error);
    const [callers, callees] = await Promise.all([traverse(r.node, 1, 'callers'), traverse(r.node, 1, 'callees')]);
    return ok({ node: toRecord(r.node), callers, callees });
  }

  return { find_method, get_callers, get_callees, get_method_detail };
}

module.exports = { createTools, definitions };
