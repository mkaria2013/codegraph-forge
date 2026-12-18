'use strict';
/**
 * The 11 CodeGraph tools: list_products, find_method, get_callers, get_callees, get_method_detail, get_layer_map, get_feature_stack,
 * get_db_footprint, get_table_usage, diff_since, get_issue_impact.
 * get_callers and get_callees follow only flow edges (FLOW_EDGES in walk.js): never contains or references.
 * Names, inputs, limits and output fields follow CodeGraph.McpServer (C#).
 * createTools(store, scope) -> {find_method, ..., get_issue_impact}
 *   each tool is async (args) -> {success, data, error, answerTokens}; args use the C# snake_case names.
 *   scope = {productId?, sourceId?}: fixed scope. Each call can narrow it with product_id and source_id.
 */
const { LIMITS, LAYER_ORDER } = require('../../contracts/graph-v2');
const { ok, err } = require('./tokens');
const { FLOW_EDGES, DB_EDGES, shortClass, layerRank, bfs, bySource } = require('./walk');
const { getIssueImpact, withTokens } = require('./issueImpact');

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

const PRODUCT_PROP = { type: 'string', description: 'Product id from list_products, such as eshop or jellyfin. Limits the answer to that product. Omit to search all products.' };

const definitions = [
  {
    name: 'list_products',
    description: 'List the products (codebases) in the graph with their sources, member counts and last upload time. Use it to get a product_id.',
    inputSchema: { type: 'object', properties: { product_id: PRODUCT_PROP } },
  },
  {
    name: 'find_method',
    description: `Find active members in the configured product or source by name, class, or partial signature. Each hit includes sourceId. Returns at most ${LIMITS.FIND_MAX} targeted matches.`,
    inputSchema: { type: 'object', properties: { name_or_partial: { type: 'string', description: 'Member name, type name, class name, or partial fully-qualified signature.' }, product_id: PRODUCT_PROP }, required: ['name_or_partial'] },
  },
  {
    name: 'get_callers',
    description: `Get recursive active caller chains for an exact method_id. Depth is capped at ${LIMITS.TRAVERSE_MAX_DEPTH} and output at ${LIMITS.TRAVERSE_MAX_NODES} nodes.`,
    inputSchema: {
      type: 'object',
      properties: {
        product_id: PRODUCT_PROP,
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
        product_id: PRODUCT_PROP,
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
        product_id: PRODUCT_PROP,
        method_id: { type: 'string', description: 'Exact MethodId returned by find_method.' },
        source_id: { type: 'string', description: 'Source id from find_method. Required when the same method id exists in more than one source.' },
      },
      required: ['method_id'],
    },
  },
  {
    name: 'get_layer_map',
    description: `Get active members of one layer (Controller, Api, Service, Manager, Repository, Model, Test, Page, View, Script, Route, Procedure, Table, Other), grouped by class. At most ${LIMITS.LAYER_MAP_MAX} members.`,
    inputSchema: {
      type: 'object',
      properties: {
        product_id: PRODUCT_PROP,
        layer: { type: 'string', description: 'Layer name.' },
        limit: { type: 'integer', minimum: 1, maximum: LIMITS.LAYER_MAP_MAX, description: `Maximum members. Default and cap: ${LIMITS.LAYER_MAP_MAX}.` },
      },
      required: ['layer'],
    },
  },
  {
    name: 'get_feature_stack',
    description: `Find a feature across layers. Matches members by name, class, route or file, expands callees down to Procedure and Table and callers up to Page, View and Script, and groups the result by layer. At most ${LIMITS.FEATURE_STACK_MAX} members.`,
    inputSchema: {
      type: 'object',
      properties: {
        product_id: PRODUCT_PROP,
        feature: { type: 'string', description: 'Feature or page name, such as Checkout or Basket.' },
        limit: { type: 'integer', minimum: 1, maximum: LIMITS.FEATURE_STACK_MAX, description: `Maximum members. Default and cap: ${LIMITS.FEATURE_STACK_MAX}.` },
      },
      required: ['feature'],
    },
  },
  {
    name: 'get_db_footprint',
    description: 'Walk from a method (or an interface member, through its implementations) or from a feature text to the procedures it executes and the tables they read and write.',
    inputSchema: {
      type: 'object',
      properties: {
        product_id: PRODUCT_PROP,
        method_id: { type: 'string', description: 'Exact MethodId returned by find_method.' },
        feature: { type: 'string', description: 'Feature text. Use this when method_id is not known.' },
        depth: { type: 'integer', minimum: 1, maximum: 5, description: 'Traversal depth from 1 through 5. Default 5.' },
        source_id: { type: 'string', description: 'Source id. Required when the same method id exists in more than one source.' },
      },
    },
  },
  {
    name: 'get_table_usage',
    description: 'List the members that read, write or execute a table, and the callers above them, grouped by layer. At most 100 members.',
    inputSchema: {
      type: 'object',
      properties: {
        product_id: PRODUCT_PROP,
        table: { type: 'string', description: 'Table name, such as BasketItem or dbo.BasketItem.' },
        depth: { type: 'integer', minimum: 1, maximum: 5, description: 'Levels of callers above the table. Default 3.' },
        source_id: { type: 'string', description: 'Source id. Optional.' },
      },
      required: ['table'],
    },
  },
  {
    name: 'diff_since',
    description: 'List the commits after a date or a commit sha, with the members they changed. At most 50 commits, newest first.',
    inputSchema: {
      type: 'object',
      properties: {
        product_id: PRODUCT_PROP,
        since: { type: 'string', description: 'ISO date (2026-12-01 or full ISO 8601) or a commit sha (7 to 40 hex characters).' },
        source_id: { type: 'string', description: 'Source id. Optional.' },
      },
      required: ['since'],
    },
  },
  {
    name: 'get_issue_impact',
    description: 'Show the impact of a Jira issue: its commits, the members they changed, callers and callees by layer, tables, risk score, reviewers and stats.',
    inputSchema: {
      type: 'object',
      properties: {
        product_id: PRODUCT_PROP,
        issue_key: { type: 'string', description: 'Jira issue key, for example CG-1.' },
        source_id: { type: 'string', description: 'Source id. Optional.' },
      },
      required: ['issue_key'],
    },
  },
];

function createTools(store, scope = {}) {
  /** Scope for one call: the fixed scope plus product_id and source_id from the args. */
  const scopeFor = (args = {}) => {
    const sc = { ...scope };
    if (!isBlank(args.product_id)) sc.productId = String(args.product_id).trim();
    if (!isBlank(args.source_id)) sc.sourceId = String(args.source_id).trim();
    return sc;
  };
  /** sourceId -> productId, read once per call. */
  async function productMap() {
    const m = new Map();
    for (const s of await store.listSources()) m.set(s.sourceId, s.productId);
    return m;
  }
  /** Error text when product_id names no product. */
  async function unknownProduct(args) {
    if (isBlank(args.product_id)) return null;
    const ids = [...new Set((await store.listSources()).map((s) => s.productId))];
    return ids.includes(String(args.product_id).trim()) ? null : `Unknown product_id: ${args.product_id}. Known products: ${ids.join(', ') || 'none'}.`;
  }

  async function list_products(args = {}) {
    const products = new Map();
    const want = isBlank(args.product_id) ? null : String(args.product_id).trim();
    for (const s of await store.listSources()) {
      if (want && s.productId !== want) continue;
      const p = products.get(s.productId) || products.set(s.productId, { productId: s.productId, sources: [] }).get(s.productId);
      const c = (s.meta && s.meta.counts) || {};
      p.sources.push({ sourceId: s.sourceId, nodes: c.nodes, edges: c.edges, commits: c.commits, updatedAt: s.updatedAt });
    }
    return ok({ count: products.size, products: [...products.values()] });
  }

  /** Resolve one node. Returns {node} or {error}. */
  async function resolve(args) {
    const methodId = args.method_id;
    if (isBlank(methodId)) return { error: 'method_id is required.' };
    const bad = await unknownProduct(args);
    if (bad) return { error: bad };
    const sc = scopeFor(args);
    const found = await store.getNode(String(methodId), sc);
    if (found.length === 0) return { error: `Active method_id was not found: ${methodId}` };
    if (found.length > 1) {
      return { error: `method_id exists in more than one source. Pass product_id or source_id: ${found.map((n) => n.sourceId).join(', ')}.` };
    }
    return { node: found[0] };
  }

  /** Breadth-first walk, one store query per level. Skips "joins" edges. Stops at the node cap. */
  async function traverse(root, depth, direction, limit = LIMITS.TRAVERSE_MAX_NODES) {
    const results = [];
    const visited = new Set([root.id]);
    let frontier = [root.id];
    for (let level = 1; level <= depth && frontier.length && results.length < limit; level++) {
      const rows = await store.getNeighbors(frontier, direction, root.sourceId, FLOW_EDGES);
      const next = [];
      for (const r of rows) {
        if (r.edgeType === 'joins' || !FLOW_EDGES.includes(r.edgeType) || visited.has(r.node.id)) continue;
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
    const bad = await unknownProduct(args);
    if (bad) return err(bad);
    const nodes = await store.findNodes(String(args.name_or_partial).trim(), LIMITS.FIND_MAX, scopeFor(args));
    const pm = await productMap();
    return ok(nodes.map((n) => ({ ...toHit(n), productId: pm.get(n.sourceId) || null })));
  }

  async function walk(args, direction) {
    const r = await resolve(args);
    if (!r.node) return err(r.error);
    const depth = args.depth === undefined || args.depth === null ? 1 : args.depth;
    if (!Number.isInteger(depth) || depth < 1 || depth > LIMITS.TRAVERSE_MAX_DEPTH) return err('depth must be between 1 and 5.');
    const nodes = await traverse(r.node, depth, direction);
    return ok({ root: r.node.id, sourceId: r.node.sourceId, productId: (await productMap()).get(r.node.sourceId) || null, nodes });
  }

  const get_callers = (args = {}) => walk(args, 'callers');
  const get_callees = (args = {}) => walk(args, 'callees');

  async function get_method_detail(args = {}) {
    const r = await resolve(args);
    if (!r.node) return err(r.error);
    const [callers, callees] = await Promise.all([traverse(r.node, 1, 'callers'), traverse(r.node, 1, 'callees')]);
    return ok({ node: toRecord(r.node), callers, callees });
  }

  const limitOf = (v, max) => {
    if (v === undefined || v === null) return max;
    return Number.isInteger(v) && v >= 1 ? Math.min(v, max) : null;
  };
  const depthOf = (v, dflt) => (v === undefined || v === null ? dflt : Number.isInteger(v) && v >= 1 && v <= LIMITS.TRAVERSE_MAX_DEPTH ? v : null);
  const normLayer = (l) => {
    const t = String(l).trim();
    if (/^stored ?procedure$/i.test(t)) return 'Procedure';
    return LAYER_ORDER.find((x) => x.toLowerCase() === t.toLowerCase()) || t;
  };
  const sortedGroups = (map) => [...map.entries()].sort((a, b) => layerRank(a[0]) - layerRank(b[0]));

  async function get_layer_map(args = {}) {
    if (isBlank(args.layer)) return err('layer is required.');
    const limit = limitOf(args.limit, LIMITS.LAYER_MAP_MAX);
    if (limit === null) return err(`limit must be between 1 and ${LIMITS.LAYER_MAP_MAX}.`);
    const layer = normLayer(args.layer);
    const bad = await unknownProduct(args);
    if (bad) return err(bad);
    const nodes = await store.getNodesByLayer(layer, limit, scopeFor(args));
    const multi = new Set(nodes.map((n) => n.sourceId)).size > 1;
    const groups = new Map();
    for (const n of nodes) {
      const k = n.sourceId + '\u0000' + n.ns + '\u0000' + n.cls;
      const g = groups.get(k) || groups.set(k, { namespace: n.ns, className: shortClass(n.cls), filePath: n.file, members: [] }).get(k);
      const m = { methodId: n.id, name: n.name, memberKind: n.kind, lineStart: n.line };
      if (multi) m.sourceId = n.sourceId;
      if (n.file !== g.filePath) m.filePath = n.file;
      g.members.push(m);
    }
    return ok({ layer, count: nodes.length, classes: [...groups.values()] });
  }

  async function get_feature_stack(args = {}) {
    if (isBlank(args.feature)) return err('feature is required.');
    const limit = limitOf(args.limit, LIMITS.FEATURE_STACK_MAX);
    if (limit === null) return err(`limit must be between 1 and ${LIMITS.FEATURE_STACK_MAX}.`);
    const bad = await unknownProduct(args);
    if (bad) return err(bad);
    const seeds = await store.findFeatureNodes(String(args.feature).trim(), Math.max(1, Math.ceil(limit / 2)), scopeFor(args));
    const found = new Map(); // sourceId\0id -> {node, depth}
    const add = (n, depth) => {
      const k = n.sourceId + '\u0000' + n.id;
      if (!found.has(k) && found.size < limit) found.set(k, { node: n, depth });
    };
    seeds.forEach((n) => add(n, 0));
    for (const [, roots] of bySource(seeds)) {
      const down = await bfs(store, roots, 'callees', 4, { stopLayers: new Set(['Procedure', 'Table']), cap: limit });
      const up = await bfs(store, roots, 'callers', 4, { stopLayers: new Set(['Page', 'View', 'Script']), cap: limit });
      down.nodes.forEach((r) => add(r.node, r.depth));
      up.nodes.forEach((r) => add(r.node, -r.depth));
    }
    const groups = new Map();
    for (const { node: n, depth } of found.values()) {
      const m = { methodId: n.id, sourceId: n.sourceId, memberKind: n.kind, className: shortClass(n.cls), name: n.name, filePath: n.file, lineStart: n.line, depth };
      if (n.route) m.routePath = n.route;
      (groups.get(n.layer) || groups.set(n.layer, []).get(n.layer)).push(m);
    }
    return ok({ feature: String(args.feature).trim(), count: found.size, layers: sortedGroups(groups).map(([layer, members]) => ({ layer, members })) });
  }

  /** Procedures, tables and access types reached from root nodes (one source each). */
  async function dbReach(roots, depth) {
    const procs = new Map(); // proc name -> {procedure, reads:Set, writes:Set}
    const tables = new Map(); // name\0access
    const proc = (name) => procs.get(name) || procs.set(name, { procedure: name, reads: new Set(), writes: new Set() }).get(name);
    for (const [sid, group] of bySource(roots)) {
      // Interface member: add its implementations as extra roots.
      const impl = await store.getNeighbors(group.map((n) => n.id), 'callers', sid, ['implements']);
      const all = [...group, ...impl.filter((r) => r.edgeType === 'implements').map((r) => r.node)];
      const down = await bfs(store, all, 'callees', depth);
      const names = new Map(down.nodes.map((r) => [r.node.id, r.node]));
      for (const e of down.edges) {
        if (!DB_EDGES.includes(e.edgeType)) continue;
        if (e.edgeType === 'executes') proc(e.node.name);
        else {
          const from = names.get(e.viaId);
          if (from && from.layer === 'Procedure') proc(from.name)[e.edgeType].add(e.node.name);
          tables.set(e.node.name + '\u0000' + e.edgeType, { name: e.node.name, access: e.edgeType });
        }
      }
    }
    return {
      procedures: [...procs.values()].map((p) => ({ procedure: p.procedure, reads: [...p.reads].sort(), writes: [...p.writes].sort() })).sort((a, b) => a.procedure.localeCompare(b.procedure)),
      tables: [...tables.values()].sort((a, b) => a.name.localeCompare(b.name) || a.access.localeCompare(b.access)),
    };
  }

  async function get_db_footprint(args = {}) {
    const depth = depthOf(args.depth, LIMITS.TRAVERSE_MAX_DEPTH);
    if (depth === null) return err('depth must be between 1 and 5.');
    let roots;
    if (!isBlank(args.method_id)) {
      const r = await resolve(args);
      if (!r.node) return err(r.error);
      roots = [r.node];
    } else if (!isBlank(args.feature)) {
      roots = await store.findFeatureNodes(String(args.feature).trim(), LIMITS.FEATURE_STACK_MAX, scopeFor(args));
    } else {
      return err('method_id or feature is required.');
    }
    const out = await dbReach(roots, depth);
    return ok({ roots: roots.length, ...out });
  }

  async function get_table_usage(args = {}) {
    if (isBlank(args.table)) return err('table is required.');
    const depth = depthOf(args.depth, 3);
    if (depth === null) return err('depth must be between 1 and 5.');
    const text = String(args.table).trim().replace(/^db:table:/i, '');
    const lc = text.toLowerCase();
    const hits = (await store.findNodes(text, LIMITS.FIND_MAX, scopeFor(args))).filter((n) => n.layer === 'Table');
    const exact = hits.filter((n) => [n.name, `${n.cls}.${n.name}`, n.id].some((v) => String(v).toLowerCase() === lc || String(v).toLowerCase().endsWith('.' + lc) || String(v).toLowerCase().endsWith(':' + lc)));
    const tables = exact.length ? exact : hits;
    if (!tables.length) return err(`Table was not found: ${text}`);
    const members = new Map(); // layer -> list
    const seen = new Set();
    let count = 0;
    const put = (n, d, access) => {
      const k = n.sourceId + '\u0000' + n.id;
      if (seen.has(k) || count >= 100) return;
      seen.add(k);
      count++;
      const m = { methodId: n.id, className: shortClass(n.cls), name: n.name, filePath: n.file, lineStart: n.line, depth: d };
      if (access) m.access = access;
      (members.get(n.layer) || members.set(n.layer, []).get(n.layer)).push(m);
    };
    for (const [sid, group] of bySource(tables)) {
      const direct = await store.getNeighbors(group.map((n) => n.id), 'callers', sid, DB_EDGES);
      direct.forEach((r) => put(r.node, 1, r.edgeType));
      if (depth > 1 && direct.length) {
        const up = await bfs(store, [...new Map(direct.map((r) => [r.node.id, r.node])).values()], 'callers', depth - 1, { cap: 100 });
        up.nodes.forEach((r) => put(r.node, r.depth + 1));
      }
    }
    return ok({ table: tables.map((t) => t.name).join(', '), count, layers: sortedGroups(members).map(([layer, list]) => ({ layer, members: list })) });
  }

  async function diff_since(args = {}) {
    if (isBlank(args.since)) return err('since is required.');
    const since = String(args.since).trim();
    const all = await store.getRecentCommits(scopeFor(args), LIMITS.MAX_COMMITS);
    const time = (c) => { const v = Date.parse(c.date); return Number.isNaN(v) ? 0 : v; };
    let cut;
    if (/^\d{4}-\d{2}-\d{2}/.test(since) && !Number.isNaN(Date.parse(since))) cut = Date.parse(since);
    else if (/^[0-9a-f]{7,40}$/i.test(since)) {
      const c = all.find((x) => x.sha.toLowerCase().startsWith(since.toLowerCase()));
      if (!c) return err(`Commit was not found in the recent commits: ${since}`);
      cut = time(c);
    } else return err('since must be an ISO date (yyyy-MM-dd) or a commit sha.');
    const later = all.filter((c) => time(c) > cut).sort((a, b) => time(b) - time(a));
    const shown = later.slice(0, 50);
    // Layer of each changed member: one batched lookup per source.
    const layers = new Map();
    for (const [sid, ids] of bySource(shown.flatMap((c) => c.methods.slice(0, 10).map((id) => ({ sourceId: c.sourceId, id }))))) {
      for (const n of await store.getNodesByIds([...new Set(ids.map((x) => x.id))], sid)) layers.set(sid + '\u0000' + n.id, n.layer);
    }
    return ok({
      since, count: later.length,
      commits: shown.map((c) => ({
        sha: c.sha.slice(0, 7), author: c.author, date: c.date, message: String(c.message).slice(0, 100), files: c.files.length,
        members: c.methods.slice(0, 10).map((id) => ({ methodId: id, layer: layers.get(c.sourceId + '\u0000' + id) || null })),
        moreMembers: Math.max(0, c.methods.length - 10),
      })),
    });
  }

  async function get_issue_impact(args = {}) {
    if (isBlank(args.issue_key)) return err('issue_key is required.');
    const key = String(args.issue_key).trim();
    if (!/^[A-Za-z][A-Za-z0-9_]+-\d+$/.test(key)) return err('issue_key must look like CG-1.');
    const impact = withTokens(await getIssueImpact(store, scopeFor(args), key));
    return ok(impact);
  }

  return { list_products, find_method, get_callers, get_callees, get_method_detail, get_layer_map, get_feature_stack, get_db_footprint, get_table_usage, diff_since, get_issue_impact };

}

module.exports = { createTools, definitions };
