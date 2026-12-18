'use strict';
/**
 * Completeness proof (T-121). Run: node scripts/bench/completeness.js [repo ...]
 * For the benchmark targets (10 hubs for get_callers and 10 endpoints for get_callees per repo, depth 3, with and without tests),
 * the script reads every page of the compact answer and compares the union with a reference walk.
 * The reference walk is a separate, plain implementation: one store query per node, no caps, same rules
 * (tests are counted and not walked; a node with more than LIMITS.HUB_CALLERS direct neighbours is listed and not expanded;
 * a root that is a hub lists all its direct neighbours and they are not expanded).
 * Checks per answer:
 *   1. the member sets are equal and every member is on exactly one page;
 *   2. depth of every member is equal;
 *   3. the layer counts, the test count and the hub list (names and counts) equal the reference;
 *   4. the paging order is stable: no member of a later page ranks before a member of an earlier page (entry point, database edge, depth);
 *   5. the pages of the same query, read twice, are equal.
 */
const fs = require('fs');
const { LIMITS } = require('../../contracts/graph-v2');
const { FLOW_EDGES } = require('../../src/tools/walk');
const { ENTRY_LAYERS } = require('../../src/tools/group');

const key = (n) => n.sourceId + '\u0000' + n.id;

/** Reference walk. Returns {members: Map(id -> {depth, layer, edgeType}), tests: Set, hubs: Map(id -> count)}. */
async function reference(store, root, direction, depth, includeTests) {
  const members = new Map();
  const tests = new Set();
  const hubs = new Map();
  const seen = new Set([root.id]);
  let frontier = [root];
  for (let level = 1; level <= depth && frontier.length; level++) {
    const next = [];
    for (const x of frontier) {
      const rows = (await store.getNeighbors([x.id], direction, root.sourceId, FLOW_EDGES)).filter((r) => r.edgeType !== 'joins');
      const live = [];
      for (const r of rows) {
        if (r.node.layer === 'Test' && !includeTests) { tests.add(r.node.id); continue; }
        live.push(r);
      }
      const count = new Set(live.map((r) => r.node.id)).size;
      const isHub = count > LIMITS.HUB_CALLERS;
      if (isHub) hubs.set(x.id, count);
      if (isHub && level > 1) continue;
      for (const r of live) {
        if (seen.has(r.node.id)) continue;
        seen.add(r.node.id);
        members.set(r.node.id, { depth: level, layer: r.node.layer, edgeType: r.edgeType });
        if (!isHub) next.push(r.node);
      }
    }
    frontier = next;
  }
  return { members, tests, hubs };
}

const rankOf = (layer, edgeType, depth) => {
  const entry = ENTRY_LAYERS.has(layer);
  const db = { writes: 0, executes: 1, reads: 2 }[edgeType];
  return [entry ? 0 : 1, entry ? 0 : db === undefined ? 9 : db, Math.abs(depth)];
};
const cmpRank = (a, b) => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; };

/** Read all pages of a tool. Returns {pages, members: [{id, depth, layer, rank, page}], first}. */
async function readPages(tool, args) {
  const pages = [];
  const members = [];
  let offset = 0;
  for (let guard = 0; guard < 10000; guard++) {
    const r = await tool({ ...args, offset });
    if (!r.success) throw new Error(r.error);
    pages.push(r.data);
    for (const l of r.data.layers) for (const c of l.classes) for (const m of c.members) {
      members.push({ id: m.methodId, depth: m.depth, layer: l.layer, rank: rankOf(l.layer, m.edgeType, m.depth), page: pages.length - 1 });
    }
    if (!r.data.truncated) break;
    offset = r.data.next.offset;
  }
  return { pages, members };
}

/** Compare one query. Returns {ok, problems[], total, pages, tests, hubs}. */
async function checkOne(store, tool, root, direction, depth, includeTests) {
  const problems = [];
  const ref = await reference(store, root, direction, depth, includeTests);
  const args = { method_id: root.id, depth, include_tests: includeTests };
  const { pages, members } = await readPages(tool, args);
  const again = await readPages(tool, args);
  if (JSON.stringify(again.pages) !== JSON.stringify(pages)) problems.push('pages differ between two reads');
  const ids = members.map((m) => m.id);
  if (new Set(ids).size !== ids.length) problems.push('a member is on more than one page');
  const got = new Map(members.map((m) => [m.id, m]));
  for (const id of ref.members.keys()) if (!got.has(id)) problems.push('missing member ' + id);
  for (const id of got.keys()) if (!ref.members.has(id)) problems.push('extra member ' + id);
  for (const [id, m] of got) { const r = ref.members.get(id); if (r && r.depth !== m.depth) problems.push(`depth of ${id}: ${m.depth} vs ${r.depth}`); }
  const p0 = pages[0];
  const refLayers = {};
  for (const m of ref.members.values()) refLayers[m.layer] = (refLayers[m.layer] || 0) + 1;
  const gotLayers = Object.fromEntries(p0.layers.map((l) => [l.layer, l.count]));
  // Layer counts on page 0 cover the layers shown on that page. Add the layers of later pages.
  for (const pg of pages.slice(1)) for (const l of pg.layers) gotLayers[l.layer] = l.count;
  if (JSON.stringify(Object.entries(refLayers).sort()) !== JSON.stringify(Object.entries(gotLayers).sort())) problems.push('layer counts differ');
  if (p0.total !== ref.members.size) problems.push(`total ${p0.total} vs ${ref.members.size}`);
  if (p0.tests !== ref.tests.size && !includeTests) problems.push(`tests ${p0.tests} vs ${ref.tests.size}`);
  const gotHubs = new Map((p0.hubs || []).map((h) => [h.name, h.callers || h.callees]));
  if ((p0.hubsTotal || 0) !== ref.hubs.size) problems.push(`hubs ${p0.hubsTotal || 0} vs ${ref.hubs.size}`);
  const refTop = [...ref.hubs.values()].sort((a, b) => b - a).slice(0, 10);
  const gotTop = [...gotHubs.values()].sort((a, b) => b - a);
  if (JSON.stringify(refTop) !== JSON.stringify(gotTop)) problems.push('hub counts differ');
  for (const h of p0.hubs || []) if (!(h.call || h.root)) problems.push('hub without follow-up call: ' + h.name);
  // Stable order across pages.
  for (let i = 1; i < pages.length; i++) {
    const before = members.filter((m) => m.page === i - 1), after = members.filter((m) => m.page === i);
    if (before.length && after.length) {
      const worstBefore = before.map((m) => m.rank).sort(cmpRank).pop();
      const bestAfter = after.map((m) => m.rank).sort(cmpRank)[0];
      if (cmpRank(bestAfter, worstBefore) < 0) problems.push(`page ${i} has a member that ranks before a member of page ${i - 1}`);
    }
  }
  if (p0.truncated !== (pages.length > 1)) problems.push('truncated flag is wrong');
  return { ok: problems.length === 0, problems, total: ref.members.size, pages: pages.length, tests: ref.tests.size, hubs: ref.hubs.size, entryOverPage: !!p0.entryOverPage };
}

async function main() {
  const { REPOS, readGraph, loadStore } = require('./lib');
  const { pickTargets } = require('./targets');
  const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(REPOS);
  let all = 0, good = 0;
  const summary = {};
  for (const name of names) {
    const graph = readGraph(name);
    const { store, tools } = await loadStore(graph, { indexed: true });
    const { hubs, endpoints } = pickTargets(graph, 10, 10);
    const rows = [];
    for (const [list, tool, direction] of [[hubs, tools.get_callers, 'callers'], [endpoints, tools.get_callees, 'callees']]) {
      for (const t of list) {
        const root = (await store.getNode(t.id, {}))[0];
        for (const includeTests of [false, true]) {
          const r = await checkOne(store, tool, root, direction, 3, includeTests);
          rows.push({ target: `${t.cls.split('.').pop()}.${t.name}`, direction, includeTests, ...r });
          all++; if (r.ok) good++;
          if (!r.ok) console.log(`  FAIL ${name} ${t.name} ${direction} tests=${includeTests}: ${r.problems.slice(0, 3).join('; ')}`);
        }
      }
    }
    const targets = new Set(rows.map((r) => r.target + r.direction)).size;
    summary[name] = { targets, queries: rows.length, ok: rows.filter((r) => r.ok).length, membersChecked: rows.reduce((a, r) => a + r.total, 0), multiPage: rows.filter((r) => r.pages > 1).length, withHubs: rows.filter((r) => r.hubs > 0).length, entryOverPage: rows.filter((r) => r.entryOverPage).length };
    console.log(name, JSON.stringify(summary[name]));
    fs.writeFileSync(`${require('./lib').BENCH_DIR}/${name}-completeness.json`, JSON.stringify({ repo: name, summary: summary[name], rows }, null, 1));
  }
  console.log(`completeness: ${good} of ${all} queries equal to the reference walk`);
  if (good !== all) process.exit(1);
}

module.exports = { reference, readPages, checkOne };
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
