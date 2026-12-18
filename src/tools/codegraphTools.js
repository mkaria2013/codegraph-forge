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
const { languageOf } = require('../sql/util');
const { FLOW_EDGES, DB_EDGES, shortClass, layerRank, bfs, bySource } = require('./walk');
const { groupResults, asBool } = require('./group');
const { getIssueImpact, withTokens } = require('./issueImpact');

const isBlank = (v) => v === undefined || v === null || String(v).trim() === '';

/** find_method hit. Same fields as the C# anonymous object. */
const toHit = (n) => ({
  methodId: n.id, sourceId: n.sourceId, layer: n.layer, memberKind: n.kind, routePath: n.route, filePath: n.file, lineStart: n.line,
});

/** Full node record (CodeNode in C#). */
const toRecord = (n) => ({
  methodId: n.id, sourceId: n.sourceId, name: n.name, className: n.cls, namespace: n.ns, layer: n.layer, memberKind: n.kind,
  filePath: n.file, lineStart: n.line, lineEnd: n.lineEnd, routePath: n.route, role: n.role, summary: n.summary, bodyHash: n.hash,
});

const INCLUDE_TESTS_PROP = { type: 'boolean', description: 'List Test-layer members. Default false: the answer gives only the count in "tests".' };
const OFFSET_PROP = { type: 'integer', minimum: 0, description: `Page start. Default 0. A page lists at most ${LIMITS.TRAVERSE_SHOW_MAX} members; use next.offset from the answer for the next page.` };

const PRODUCT_PROP = { type: 'string', description: 'Product id from list_products, such as eshop or jellyfin. Limits the answer to that product. Omit to search all products.' };

const definitions = [
  {
    name: 'list_products',
    description: 'List the products (codebases) in the graph with their language (csharp or java), sources, member counts and last upload time. Use it to get a product_id.',
    inputSchema: { type: 'object', properties: { product_id: PRODUCT_PROP } },
  },
  {
    name: 'find_method',
    description: `Find active members in the configured product or source by name, class, or partial signature. Each hit includes sourceId. Returns at most ${LIMITS.FIND_MAX} targeted matches.`,
    inputSchema: { type: 'object', properties: { name_or_partial: { type: 'string', description: 'Member name, type name, class name, or partial fully-qualified signature.' }, product_id: PRODUCT_PROP }, required: ['name_or_partial'] },
  },
  {
    name: 'get_callers',
    description: `Get recursive active callers of an exact method_id, grouped by layer and class. Depth is capped at ${LIMITS.TRAVERSE_MAX_DEPTH}. A page lists ${LIMITS.TRAVERSE_SHOW_MAX} members (entry points and database writers first); the answer gives total, tests, hubs and next.offset. A member with more than ${LIMITS.HUB_CALLERS} direct callers is listed but not expanded; it is named in hubs.`,
    inputSchema: {
      type: 'object',
      properties: {
        product_id: PRODUCT_PROP,
        method_id: { type: 'string', description: 'Exact MethodId returned by find_method.' },
        depth: { type: 'integer', minimum: 1, maximum: 5, description: 'Traversal depth from 1 through 5.' },
        source_id: { type: 'string', description: 'Source id from find_method. Required when the same method id exists in more than one source.' },
        include_tests: INCLUDE_TESTS_PROP,
        offset: OFFSET_PROP,
      },
      required: ['method_id'],
    },
  },
  {
    name: 'get_callees',
    description: `Get recursive active callees of an exact method_id, resolving interface calls to implementations, grouped by layer and class. A page lists ${LIMITS.TRAVERSE_SHOW_MAX} members; the answer gives total, tests, hubs and next.offset.`,
    inputSchema: {
      type: 'object',
      properties: {
        product_id: PRODUCT_PROP,
        method_id: { type: 'string', description: 'Exact MethodId returned by find_method.' },
        depth: { type: 'integer', minimum: 1, maximum: 5, description: 'Traversal depth from 1 through 5.' },
        source_id: { type: 'string', description: 'Source id from find_method. Required when the same method id exists in more than one source.' },
        include_tests: INCLUDE_TESTS_PROP,
        offset: OFFSET_PROP,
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
        include_tests: INCLUDE_TESTS_PROP,
      },
      required: ['method_id'],
    },
  },
  {
    name: 'get_layer_map',
    description: `Get active members of one layer (Controller, Api, Service, Manager, Repository, Model, Test, Page, View, Script, Route, Procedure, Table, Other), grouped by class. A page lists at most ${LIMITS.LAYER_MAP_MAX} members; the answer gives truncated and next.offset.`,
    inputSchema: {
      type: 'object',
      properties: {
        product_id: PRODUCT_PROP,
        layer: { type: 'string', description: 'Layer name.' },
        limit: { type: 'integer', minimum: 1, maximum: LIMITS.LAYER_MAP_MAX, description: `Page size. Default and cap: ${LIMITS.LAYER_MAP_MAX}.` },
        offset: OFFSET_PROP,
      },
      required: ['layer'],
    },
  },
  {
    name: 'get_feature_stack',
    description: `Find a feature across layers. Matches members by name, class, route or file, expands callees down to Procedure and Table and callers up to Page, View and Script, and groups the result by layer, then class. A page lists ${LIMITS.TRAVERSE_SHOW_MAX} members (entry points and database writers first); the answer gives total, tests, hubs and next.offset.`,
    inputSchema: {
      type: 'object',
      properties: {
        product_id: PRODUCT_PROP,
        feature: { type: 'string', description: 'Feature or page name, such as Checkout or Basket.' },
        limit: { type: 'integer', minimum: 1, maximum: LIMITS.FEATURE_STACK_MAX, description: `Page size. Default ${LIMITS.TRAVERSE_SHOW_MAX}, cap ${LIMITS.FEATURE_STACK_MAX}.` },
        include_tests: INCLUDE_TESTS_PROP,
        offset: OFFSET_PROP,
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
    description: 'List the members that read, write or execute a table, and the callers above them, grouped by layer and class. A page lists ' + LIMITS.TRAVERSE_SHOW_MAX + ' members; the answer gives total, tests, hubs and next.offset.',
    inputSchema: {
      type: 'object',
      properties: {
        product_id: PRODUCT_PROP,
        table: { type: 'string', description: 'Table name, such as BasketItem or dbo.BasketItem.' },
        depth: { type: 'integer', minimum: 1, maximum: 5, description: 'Levels of callers above the table. Default 3.' },
        source_id: { type: 'string', description: 'Source id. Optional.' },
        include_tests: INCLUDE_TESTS_PROP,
        offset: OFFSET_PROP,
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
      p.sources.push({ sourceId: s.sourceId, language: languageOf(s.meta), nodes: c.nodes, edges: c.edges, commits: c.commits, updatedAt: s.updatedAt });
    }
    for (const p of products.values()) {
      const langs = [...new Set(p.sources.map((s) => s.language))].sort();
      p.language = langs.length === 1 ? langs[0] : 'mixed';
      p.languages = langs;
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

  /** Name of a node for hubs: Class.Member. */
  const label = (n) => shortClass(n.cls) + '.' + n.name;
  const pageArgs = (args) => {
    const offset = args.offset === undefined || args.offset === null || args.offset === '' ? 0 : args.offset;
    if (!Number.isInteger(offset) || offset < 0) return { error: 'offset must be a whole number, 0 or more.' };
    return { offset, includeTests: asBool(args.include_tests) };
  };
  /** hubs entries with the exact follow-up call. At most 10 are listed; hubsTotal gives all. */
  async function hubList(hubs, direction, productId, extra = {}) {
    if (!hubs.length) return {};
    const key = direction === 'callers' ? 'callers' : 'callees';
    const list = [...hubs].sort((x, y) => y.count - x.count || String(x.node.id).localeCompare(String(y.node.id))).slice(0, 10).map((h) => {
      const e = { name: label(h.node), [key]: h.count };
      if (h.root && extra.rootCall === false) e.root = true;
      else {
        const call = { tool: direction === 'callers' ? 'get_callers' : 'get_callees', method_id: h.node.id };
        if (productId) call.product_id = productId;
        e.call = call;
      }
      return e;
    });
    return { hubs: list, hubsTotal: hubs.length };
  }

  /** Walk from one node. Returns a page. */
  async function walkPage(root, depth, direction, { offset = 0, includeTests = false, limit, hub = true } = {}) {
    const res = await bfs(store, [root], direction, depth, {
      skipLayers: includeTests ? undefined : new Set(['Test']), hubMax: hub ? LIMITS.HUB_CALLERS : 0,
    });
    const items = res.nodes.map((r) => ({ node: r.node, depth: r.depth, edgeType: r.edgeType }));
    const productId = (await productMap()).get(root.sourceId) || null;
    const page = groupResults(items, { offset, includeTests, limit, tests: [...res.skipped].map((id) => root.sourceId + '\u0000' + id) });
    const out = { root: root.id, sourceId: root.sourceId, productId, ...page };
    // A hub root lists its direct members only: say so.
    const rootHub = res.hubs.find((h) => h.root);
    Object.assign(out, await hubList(res.hubs.map((h) => (h.root ? { ...h, root: true } : h)), direction, productId, { rootCall: false }));
    if (rootHub && out.hubs) out.hubNote = 'The root has more than ' + LIMITS.HUB_CALLERS + ' direct members. They are listed, and their own ' + (direction === 'callers' ? 'callers' : 'callees') + ' are not expanded. Call the tool on one listed member for more.';
    if (res.limited) out.walkLimit = { reached: true, limit: LIMITS.TRAVERSE_WALK_MAX, hint: 'The walk stopped early. Use a smaller depth.' };
    return out;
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
    const p = pageArgs(args);
    if (p.error) return err(p.error);
    return ok(await walkPage(r.node, depth, direction, p));
  }

  const get_callers = (args = {}) => walk(args, 'callers');
  const get_callees = (args = {}) => walk(args, 'callees');

  async function get_method_detail(args = {}) {
    const r = await resolve(args);
    if (!r.node) return err(r.error);
    const includeTests = asBool(args.include_tests);
    const side = async (direction) => {
      const res = await bfs(store, [r.node], direction, 1, { skipLayers: includeTests ? undefined : new Set(['Test']) });
      const page = groupResults(res.nodes.map((x) => ({ node: x.node, depth: x.depth, edgeType: x.edgeType })), { includeTests, tests: [...res.skipped].map((id) => r.node.sourceId + '\u0000' + id) });
      if (page.next) page.next = { tool: direction === 'callers' ? 'get_callers' : 'get_callees', method_id: r.node.id, offset: page.next.offset };
      return page;
    };
    const [callers, callees] = await Promise.all([side('callers'), side('callees')]);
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
    const offset = args.offset === undefined || args.offset === null ? 0 : args.offset;
    if (!Number.isInteger(offset) || offset < 0) return err('offset must be a whole number, 0 or more.');
    const fetched = await store.getNodesByLayer(layer, offset + limit + 1, scopeFor(args));
    const nodes = fetched.slice(offset, offset + limit);
    const more = fetched.length > offset + limit;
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
    const out = { layer, count: nodes.length, offset, truncated: more };
    if (more) out.next = { offset: offset + nodes.length };
    return ok({ ...out, classes: [...groups.values()] });
  }

  async function get_feature_stack(args = {}) {
    if (isBlank(args.feature)) return err('feature is required.');
    const limit = limitOf(args.limit, LIMITS.TRAVERSE_SHOW_MAX);
    if (limit === null || limit > LIMITS.FEATURE_STACK_MAX) return err(`limit must be between 1 and ${LIMITS.FEATURE_STACK_MAX}.`);
    const p = pageArgs(args);
    if (p.error) return err(p.error);
    const bad = await unknownProduct(args);
    if (bad) return err(bad);
    const seeds = await store.findFeatureNodes(String(args.feature).trim(), LIMITS.FEATURE_SEED_MAX, scopeFor(args));
    const found = new Map(); // sourceId\0id -> {node, depth}
    const testIds = new Set();
    const hubs = [];
    let limited = false;
    const add = (n, depth) => {
      const k = n.sourceId + '\u0000' + n.id;
      if (!found.has(k)) found.set(k, { node: n, depth });
    };
    seeds.forEach((n) => add(n, 0));
    const skip = p.includeTests ? undefined : new Set(['Test']);
    for (const [sid, roots] of bySource(seeds.filter((n) => p.includeTests || n.layer !== 'Test'))) {
      const opt = { skipLayers: skip, hubMax: LIMITS.HUB_CALLERS };
      const down = await bfs(store, roots, 'callees', 4, { ...opt, stopLayers: new Set(['Procedure', 'Table']) });
      const up = await bfs(store, roots, 'callers', 4, { ...opt, stopLayers: new Set(['Page', 'View', 'Script']) });
      down.nodes.forEach((r) => add(r.node, r.depth));
      up.nodes.forEach((r) => add(r.node, -r.depth));
      for (const id of [...down.skipped, ...up.skipped]) testIds.add(sid + '\u0000' + id);
      down.hubs.forEach((h) => hubs.push({ ...h, direction: 'callees' }));
      up.hubs.forEach((h) => hubs.push({ ...h, direction: 'callers' }));
      limited = limited || down.limited || up.limited;
    }
    const pm = await productMap();
    const page = groupResults([...found.values()], { limit, offset: p.offset, includeTests: p.includeTests, tests: [...testIds] });
    const out = { feature: String(args.feature).trim(), ...page };
    if (seeds.length >= LIMITS.FEATURE_SEED_MAX) out.seedsCapped = { limit: LIMITS.FEATURE_SEED_MAX, hint: 'More members match this word. Use a longer, more specific feature text.' };
    // Hubs: one list, with the follow-up call of each.
    const seen = new Set();
    const hubItems = hubs.filter((h) => { const k = h.node.id + h.direction; if (seen.has(k)) return false; seen.add(k); return true; });
    if (hubItems.length) {
      const list = [...hubItems].sort((x, y) => y.count - x.count || String(x.node.id).localeCompare(String(y.node.id))).slice(0, 10).map((h) => {
        const call = { tool: h.direction === 'callers' ? 'get_callers' : 'get_callees', method_id: h.node.id };
        const pid = pm.get(h.node.sourceId);
        if (pid) call.product_id = pid;
        return { name: label(h.node), [h.direction]: h.count, call };
      });
      out.hubs = list;
      out.hubsTotal = hubItems.length;
    }
    if (limited) out.walkLimit = { reached: true, limit: LIMITS.TRAVERSE_WALK_MAX, hint: 'The walk stopped early. Use a more specific feature text.' };
    return ok(out);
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
    const p = pageArgs(args);
    if (p.error) return err(p.error);
    const text = String(args.table).trim().replace(/^db:table:/i, '');
    const lc = text.toLowerCase();
    const hits = (await store.findNodes(text, LIMITS.FIND_MAX, scopeFor(args))).filter((n) => n.layer === 'Table');
    const exact = hits.filter((n) => [n.name, `${n.cls}.${n.name}`, n.id].some((v) => String(v).toLowerCase() === lc || String(v).toLowerCase().endsWith('.' + lc) || String(v).toLowerCase().endsWith(':' + lc)));
    const tables = exact.length ? exact : hits;
    if (!tables.length) return err(`Table was not found: ${text}`);
    const items = new Map(); // sourceId\0id -> item (nearest first)
    const testIds = new Set();
    const hubs = [];
    let limited = false;
    const put = (n, d, access) => {
      const k = n.sourceId + '\u0000' + n.id;
      if (!items.has(k)) items.set(k, { node: n, depth: d, edgeType: access, access });
    };
    const pm = await productMap();
    for (const [sid, group] of bySource(tables)) {
      const direct = await store.getNeighbors(group.map((n) => n.id), 'callers', sid, DB_EDGES);
      direct.forEach((r) => put(r.node, 1, r.edgeType));
      const live = [...new Map(direct.filter((r) => p.includeTests || r.node.layer !== 'Test').map((r) => [r.node.id, r.node])).values()];
      if (depth > 1 && live.length) {
        const up = await bfs(store, live, 'callers', depth - 1, { skipLayers: p.includeTests ? undefined : new Set(['Test']), hubMax: LIMITS.HUB_CALLERS });
        up.nodes.forEach((r) => put(r.node, r.depth + 1));
        for (const id of up.skipped) testIds.add(sid + '\u0000' + id);
        up.hubs.forEach((h) => hubs.push(h));
        limited = limited || up.limited;
      }
    }
    // Direct accessors of the table were put with access; deeper members have no access field.
    const page = groupResults([...items.values()].map((i) => (i.depth === 1 ? i : { ...i, access: undefined, edgeType: undefined })), { limit: undefined, offset: p.offset, includeTests: p.includeTests, tests: [...testIds] });
    const out = { table: tables.map((t) => t.name).join(', '), ...page };
    if (hubs.length) {
      const seen = new Set();
      const uniq = hubs.filter((h) => (seen.has(h.node.id) ? false : seen.add(h.node.id)));
      out.hubs = [...uniq].sort((x, y) => y.count - x.count || String(x.node.id).localeCompare(String(y.node.id))).slice(0, 10).map((h) => {
        const call = { tool: 'get_callers', method_id: h.node.id };
        const pid = pm.get(h.node.sourceId);
        if (pid) call.product_id = pid;
        return { name: label(h.node), callers: h.count, call };
      });
      out.hubsTotal = uniq.length;
    }
    if (limited) out.walkLimit = { reached: true, limit: LIMITS.TRAVERSE_WALK_MAX, hint: 'The walk stopped early. Use a smaller depth.' };
    return ok(out);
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
