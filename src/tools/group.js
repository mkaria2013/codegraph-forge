'use strict';
/**
 * Group traversal results by layer, then class, and page them (T-121). One answer shape for get_callers, get_callees,
 * get_method_detail, get_table_usage and get_feature_stack.
 *
 * groupResults(items, opts) -> page
 *   items: [{node, depth, edgeType?, access?}]  (all members of the walk, not only one page)
 *   opts: {limit (page size, default LIMITS.TRAVERSE_SHOW_MAX), offset (default 0), includeTests, tests (count of hidden test members)}
 *
 * Page fields:
 *   total        all listable members (tests excluded unless includeTests)
 *   offset, shown, truncated, next: {offset}  (next only when more members remain)
 *   tests        number of test members found. They are listed only when includeTests is true.
 *   showTests    {include_tests: true}, only when tests are hidden and there are some
 *   omittedByLayer  members not yet listed (after this page) per layer, and hidden tests under "Test"
 *   entryPoints  number of entry-point members (Controller, Api, Page, View, Route, Script); entryOverPage is true when they alone fill more than one page
 *   layers       [{layer, count (all members of the layer), classes: [{className, filePath, members}]}]
 *   A member: {methodId, name, lineStart, depth, edgeType? (not "calls"), access?, routePath?, sourceId? (when several sources)}
 *
 * Order (same for every page, so the pages of one query hold every member exactly once):
 *   1. entry points, 2. members reached by a database edge (writes, then executes, then reads), 3. nearest depth, 4. name, 5. id.
 */
const { LIMITS } = require('../../contracts/graph-v2');
const { shortClass, layerRank } = require('./walk');

const ENTRY_LAYERS = new Set(['Controller', 'Api', 'Page', 'View', 'Route', 'Script']);
const DB_RANK = { writes: 0, executes: 1, reads: 2 };

/** True for true and "true" (Rovo sends strings). */
const asBool = (v) => v === true || (typeof v === 'string' && v.trim().toLowerCase() === 'true');

function member(n, it, multiSource) {
  const m = { methodId: n.id, name: n.name, lineStart: n.line === undefined ? null : n.line, depth: it.depth };
  if (it.edgeType && it.edgeType !== 'calls') m.edgeType = it.edgeType;
  if (it.access) m.access = it.access;
  if (n.route) m.routePath = n.route;
  if (multiSource) m.sourceId = n.sourceId;
  return m;
}

/** Sort key parts of one item. */
function rankOf(it) {
  const dbEdge = it.access || it.edgeType;
  const db = Object.prototype.hasOwnProperty.call(DB_RANK, dbEdge) ? DB_RANK[dbEdge] : 9;
  return [ENTRY_LAYERS.has(it.node.layer) ? 0 : 1, ENTRY_LAYERS.has(it.node.layer) ? 0 : db, Math.abs(it.depth)];
}
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
function order(a, b) {
  const ra = rankOf(a), rb = rankOf(b);
  for (let i = 0; i < 3; i++) if (ra[i] !== rb[i]) return ra[i] - rb[i];
  return cmp(String(a.node.name), String(b.node.name)) || cmpId(a, b);
}
const cmpId = (a, b) => cmp(String(a.node.sourceId) + '\u0000' + String(a.node.id), String(b.node.sourceId) + '\u0000' + String(b.node.id));

function groupResults(items, opts = {}) {
  const limit = opts.limit || LIMITS.TRAVERSE_SHOW_MAX;
  const offset = Math.max(0, opts.offset || 0);
  const includeTests = !!opts.includeTests;
  const hiddenTests = new Set(opts.tests || []);
  const keep = [];
  const testIds = new Set();
  for (const it of items) {
    if (it.node.layer === 'Test') {
      testIds.add(it.node.sourceId + '\u0000' + it.node.id);
      if (!includeTests) continue;
    }
    keep.push(it);
  }
  for (const id of hiddenTests) testIds.add(id);
  const multi = new Set(keep.map((i) => i.node.sourceId)).size > 1;
  const layerCount = new Map();
  for (const it of keep) layerCount.set(it.node.layer, (layerCount.get(it.node.layer) || 0) + 1);
  const sorted = [...keep].sort(order);
  const page = sorted.slice(offset, offset + limit);
  const rest = sorted.slice(offset + limit);
  const layers = new Map();
  for (const it of page) {
    const n = it.node;
    const byClass = layers.get(n.layer) || layers.set(n.layer, new Map()).get(n.layer);
    const k = n.sourceId + '\u0000' + n.cls + '\u0000' + n.file;
    const g = byClass.get(k) || byClass.set(k, { className: shortClass(n.cls), filePath: n.file, firstIndex: byClass.size, members: [] }).get(k);
    g.members.push(member(n, it, multi));
  }
  const res = {
    total: keep.length, offset, shown: page.length, truncated: rest.length > 0,
  };
  if (rest.length) res.next = { offset: offset + page.length };
  res.tests = testIds.size;
  if (testIds.size && !includeTests) res.showTests = { include_tests: true };
  const omitted = {};
  for (const it of rest) omitted[it.node.layer] = (omitted[it.node.layer] || 0) + 1;
  if (testIds.size && !includeTests) omitted.Test = testIds.size;
  if (Object.keys(omitted).length) res.omittedByLayer = omitted;
  const entries = keep.filter((it) => ENTRY_LAYERS.has(it.node.layer)).length;
  res.entryPoints = entries;
  if (entries > limit) res.entryOverPage = true;
  res.layers = [...layers.entries()].sort((a, b) => layerRank(a[0]) - layerRank(b[0])).map(([layer, byClass]) => ({
    layer,
    count: layerCount.get(layer),
    classes: [...byClass.values()].sort((a, b) => a.firstIndex - b.firstIndex).map(({ firstIndex, ...g }) => g),
  }));
  return res;
}

module.exports = { groupResults, asBool, ENTRY_LAYERS };
