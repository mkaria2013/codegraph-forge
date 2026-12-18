'use strict';
/**
 * get_issue_impact (T-110). Output: IssueImpact in contracts/graph-v2.js.
 * Steps: commits of the issue -> changed members -> callers and callees (3 levels, flow edges)
 * -> path by layer -> tables -> risk -> reviewers -> stats.
 */
const { ISSUE_KEY } = require('../../contracts/graph-v2');
const { tokens } = require('./tokens');
const { FLOW_EDGES, DB_EDGES, shortClass, layerRank, bfs, bySource } = require('./walk');

const DEPTH = 3;
const REVIEWER_WINDOW_DAYS = 90;
const MAX_COMMITS = 20;
const MAX_CHANGED = 15;
const MAX_PER_LAYER = 10;
const MAX_TABLES = 20;
const DROP_KINDS = new Set(['Type', 'Project', 'Field']);

const toMember = (n, depth) => ({
  methodId: n.id, sourceId: n.sourceId, name: n.name, className: shortClass(n.cls), layer: n.layer,
  filePath: n.file, lineStart: n.line === null || n.line === undefined ? 0 : n.line, depth,
});

function emptyImpact(issueKey, state, commits = []) {
  return {
    issueKey, state, commits, commitsTotal: commits.length, changed: [], changedTotal: 0, path: [], tables: [], tablesTotal: 0,
    risk: { score: 0, level: 'low', reasons: [] },
    reviewers: [], stats: { dependents: 0, directCallers: 0, layersCrossed: 0, testsCovering: 0 }, answerTokens: 0,
  };
}

/** Drop Type, Project and Field members when a method of the same class is also changed. */
function pruneChanged(nodes) {
  const classesWithMethod = new Set(nodes.filter((n) => !DROP_KINDS.has(n.kind)).map((n) => n.sourceId + '\u0000' + n.cls));
  return nodes.filter((n) => !(DROP_KINDS.has(n.kind) && classesWithMethod.has(n.sourceId + '\u0000' + n.cls)));
}

/** Risk score 0..100. Each part is listed in reasons. */
function computeRisk({ dependents, directCallers, layersCrossed, writes, tests }) {
  const reasons = [];
  const add = (label, points) => { if (points > 0) reasons.push({ label, points }); };
  add(`${dependents} dependent${dependents === 1 ? '' : 's'} up to ${DEPTH} levels (log scale, max 40)`, Math.min(40, Math.round(10 * Math.log2(1 + dependents))));
  add(`${directCallers} direct caller${directCallers === 1 ? '' : 's'} (4 each, max 20)`, Math.min(20, 4 * directCallers));
  add(`${layersCrossed} layer${layersCrossed === 1 ? '' : 's'} crossed (5 each, max 20)`, Math.min(20, 5 * layersCrossed));
  if (writes) add('touches a database write', 10);
  if (tests === 0) add('no test covers this', 10);
  const score = Math.min(100, reasons.reduce((a, r) => a + r.points, 0));
  return { score, level: score >= 60 ? 'high' : score >= 30 ? 'medium' : 'low', reasons };
}

async function getIssueImpact(store, scope, issueKey, sourceId) {
  const key = String(issueKey || '').trim().toUpperCase();
  ISSUE_KEY.lastIndex = 0;
  const sc = { ...scope };
  if (sourceId) sc.sourceId = String(sourceId);
  const sources = await store.listSources();
  const live = sources.filter((s) => (!sc.sourceId || s.sourceId === sc.sourceId) && (!sc.productId || s.productId === sc.productId));
  if (!live.length) return emptyImpact(key, 'no-source');

  const commits = await store.getCommitsByIssue(key, sc);
  const commitsOut = commits.slice(0, MAX_COMMITS).map((c) => ({ sha: c.sha, author: c.author, date: c.date, message: c.message, sourceId: c.sourceId }));
  if (!commits.length) return emptyImpact(key, 'no-commits');

  // Changed members, per source.
  let changed = [];
  for (const sid of new Set(commits.map((c) => c.sourceId))) {
    const ids = [...new Set(commits.filter((c) => c.sourceId === sid).flatMap((c) => c.methods))];
    if (ids.length) changed.push(...(await store.getNodesByIds(ids, sid)));
  }
  changed = pruneChanged(changed);
  if (!changed.length) {
    // Try the changed files: match View and Page nodes by file path.
    const files = new Set(commits.flatMap((c) => c.files));
    for (const layer of ['View', 'Page']) {
      for (const n of await store.getNodesByLayer(layer, 200, sc)) {
        if ((n.kind === 'View' || n.kind === 'Page') && files.has(n.file)) changed.push(n);
      }
    }
  }
  if (!changed.length) return emptyImpact(key, 'no-methods', commitsOut);

  const changedIds = new Set(changed.map((n) => n.sourceId + '\u0000' + n.id));
  const members = new Map(); // sourceId\0id -> ImpactMember (min |depth|)
  const put = (n, depth) => {
    const k = n.sourceId + '\u0000' + n.id;
    const old = members.get(k);
    if (!old || Math.abs(depth) < Math.abs(old.depth)) members.set(k, toMember(n, depth));
  };
  changed.forEach((n) => put(n, 0));
  const callers = []; // {node, depth}
  const tableEdges = new Map(); // name\0access -> {name, access}
  for (const [sid, roots] of bySource(changed)) {
    const up = await bfs(store, roots, 'callers', DEPTH);
    const down = await bfs(store, roots, 'callees', DEPTH);
    for (const r of up.nodes) { if (!changedIds.has(sid + '\u0000' + r.node.id)) { callers.push({ node: r.node, depth: r.depth }); put(r.node, -r.depth); } }
    for (const r of down.nodes) if (!changedIds.has(sid + '\u0000' + r.node.id)) put(r.node, r.depth);
    const dbEdges = down.edges.filter((e) => DB_EDGES.includes(e.edgeType));
    // Procedures at the last level: read one more level for their tables.
    const edge = down.nodes.filter((r) => r.depth === DEPTH && r.node.layer === 'Procedure').map((r) => r.node.id);
    if (edge.length) for (const r of await store.getNeighbors(edge, 'callees', sid, ['reads', 'writes'])) dbEdges.push({ node: r.node, edgeType: r.edgeType });
    for (const e of dbEdges) tableEdges.set(e.node.name + '\u0000' + e.edgeType, { name: e.node.name, access: e.edgeType });
  }

  // Path, grouped by layer.
  const byLayer = new Map();
  for (const m of members.values()) (byLayer.get(m.layer) || byLayer.set(m.layer, []).get(m.layer)).push(m);
  const path = [...byLayer.entries()]
    .sort((a, b) => layerRank(a[0]) - layerRank(b[0]))
    .map(([layer, list]) => {
      const sorted = list.sort((a, b) => Math.abs(a.depth) - Math.abs(b.depth) || a.depth - b.depth || a.name.localeCompare(b.name) || String(a.methodId).localeCompare(String(b.methodId)));
      // Test members are not listed, only counted. get_callers with include_tests lists them.
      const shown = layer === 'Test' ? [] : sorted.slice(0, MAX_PER_LAYER);
      // Path members are short: no methodId and no sourceId (the changed list has them). find_method gives the id of any name.
      const slim = shown.map(({ methodId, sourceId, ...m }) => m);
      return { layer, count: sorted.length, more: sorted.length - shown.length, members: slim };
    });

  // Stats and risk.
  const nonTest = new Map();
  for (const c of callers) if (c.node.layer !== 'Test') nonTest.set(c.node.sourceId + '\u0000' + c.node.id, c.depth);
  const dependents = nonTest.size;
  const directCallers = [...nonTest.values()].filter((d) => d === 1).length;
  const testsCovering = new Set(callers.filter((c) => c.node.layer === 'Test').map((c) => c.node.sourceId + '\u0000' + c.node.id)).size;
  const layersSeen = new Set([...members.values()].filter((m) => m.layer !== 'Test').map((m) => m.layer));
  const layersCrossed = Math.max(0, layersSeen.size - 1);
  const tables = [...tableEdges.values()].sort((a, b) => a.name.localeCompare(b.name) || a.access.localeCompare(b.access)).slice(0, MAX_TABLES);
  const risk = computeRisk({ dependents, directCallers, layersCrossed, writes: tables.some((t) => t.access === 'writes'), tests: testsCovering });

  // Reviewers: authors of other commits that changed the same members or their direct callers.
  const issueShas = new Set(commits.map((c) => c.sourceId + '\u0000' + c.sha));
  const authors = new Set(commits.map((c) => c.author));
  const newest = Math.max(...commits.map((c) => Date.parse(c.date)).filter(Number.isFinite));
  const since = Number.isFinite(newest) ? newest - REVIEWER_WINDOW_DAYS * 86400000 : -Infinity;
  const recent = (await store.getRecentCommits(sc)).filter((c) => !/\[bot\]$/i.test(c.author) && !issueShas.has(c.sourceId + '\u0000' + c.sha) && !(c.issueKeys || []).includes(key) && !(Date.parse(c.date) < since));
  const near = new Set([...changedIds, ...callers.filter((c) => c.depth === 1).map((c) => c.node.sourceId + '\u0000' + c.node.id)]);
  const tally = (list) => {
    const m = new Map();
    for (const c of list) {
      const t = m.get(c.author) || m.set(c.author, { name: c.author, commits: 0, lastDate: '' }).get(c.author);
      t.commits++;
      if (!t.lastDate || Date.parse(c.date) > Date.parse(t.lastDate)) t.lastDate = c.date;
    }
    return [...m.values()];
  };
  let cand = tally(recent.filter((c) => c.methods.some((id) => near.has(c.sourceId + '\u0000' + id))));
  if (!cand.length) {
    const files = new Set(changed.map((n) => n.file));
    cand = tally(recent.filter((c) => c.files.some((f) => files.has(f))));
  }
  const others = cand.filter((r) => !authors.has(r.name));
  const reviewers = (others.length ? others : cand)
    .sort((a, b) => b.commits - a.commits || Date.parse(b.lastDate) - Date.parse(a.lastDate)).slice(0, 3);

  const impact = {
    issueKey: key, state: 'ok', commits: commitsOut, commitsTotal: commits.length,
    changed: changed.map((n) => members.get(n.sourceId + '\u0000' + n.id)).slice(0, MAX_CHANGED), changedTotal: changed.length,
    path, tables, tablesTotal: tableEdges.size, risk, reviewers,
    stats: { dependents, directCallers, layersCrossed, testsCovering },
    answerTokens: 0,
  };
  return impact;
}

/**
 * Set impact.answerTokens to the token count of the wrapped answer. An answer above TOKEN_BUDGET is made shorter first:
 * fewer listed members per layer (the counts stay; "more" grows), then fewer changed members and commits.
 * Long member ids (Java signatures with full package names) made large issues go above 8000 tokens.
 */
const TOKEN_BUDGET = 6500;
function withTokens(impact) {
  const size = () => tokens({ success: true, data: impact, error: null });
  if (Array.isArray(impact.path)) {
    for (const keep of [8, 6, 4, 3, 2]) {
      if (size() <= TOKEN_BUDGET) break;
      for (const l of impact.path) if (l.members.length > keep) { l.members = l.members.slice(0, keep); l.more = l.count - l.members.length; }
    }
    for (const keep of [10, 6, 4]) {
      if (size() <= TOKEN_BUDGET) break;
      if (impact.changed.length > keep) impact.changed = impact.changed.slice(0, keep);
      if (impact.commits.length > keep) impact.commits = impact.commits.slice(0, keep);
    }
  }
  for (let i = 0; i < 3; i++) impact.answerTokens = size();
  return impact;
}

module.exports = { getIssueImpact, withTokens, computeRisk, FLOW_EDGES };
