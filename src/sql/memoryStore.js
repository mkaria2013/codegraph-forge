'use strict';
/**
 * In-memory graph store. Same interface as forgeSqlStore.js. Used by tests and by the bundled sample.
 *
 * STORE INTERFACE (all methods are async; `scope` is {productId?, sourceId?}):
 *   ingestChunk(chunk, nowMs?)            -> UploadResponse
 *   listSources()                         -> [{sourceId, productId, activeVersion, meta, updatedAt}]
 *   findNodes(text, limit, scope)         -> Node[]   (<= 50; match id/name/cls/route; exact name first)
 *   getNode(id, scope)                    -> Node[]   (0, 1 or more: the same id can exist in many sources)
 *   getNeighbors(ids, direction, sourceId)-> [{node, edgeType, viaId}]   direction: 'callers' | 'callees'
 *   getNodesByLayer(layer, limit, scope)  -> Node[]   (<= 200; ordered by class, name)
 *   getAllActiveNodes(scope)              -> Node[]
 *   getCommitsByIssue(issueKey, scope)    -> [{sha, author, date, message, issueKeys, files, sourceId, methods}]
 * Added in T-110:
 *   getNeighbors(ids, direction, sourceId, edgeTypes?)  edgeTypes (array) limits the direct edges. Interface resolution stays on.
 *   getNodesByIds(ids, sourceId)          -> Node[]   (batched lookup, one source)
 *   findFeatureNodes(text, limit, scope)  -> Node[]   (<= 200; text in name/cls/route/file; no Test layer; no Type/Field/Constant/Project/EnumMember)
 *   getRecentCommits(scope, limit)        -> same shape as getCommitsByIssue, all commits, newest first, <= 300
 * Node = GraphNode (contracts/graph-v2.js) + sourceId.
 */
const { LIMITS } = require('../../contracts/graph-v2');
const { clampInt, normalizeNode } = require('./util');

const lc = (s) => String(s || '').toLowerCase();
const cmp = (a, b) => (lc(a) < lc(b) ? -1 : lc(a) > lc(b) ? 1 : 0);

function createMemoryStore(opts = {}) {
  const clock = opts.now || (() => Date.now());
  const sources = new Map(); // sourceId -> {productId, version, meta, updatedAt, nodes: Map, edges: [], commits: []}
  const uploads = new Map(); // uploadId -> {sourceId, total, meta, startedAt, chunks: Map(idx -> {nodes, edges, commits})}

  const activeSources = (scope = {}) =>
    [...sources.entries()]
      .filter(([sid, s]) => (!scope.sourceId || sid === scope.sourceId) && (!scope.productId || s.productId === scope.productId))
      .map(([sid, s]) => ({ sid, s }));

  const withSource = (sid, n) => ({ ...n, sourceId: sid });

  function purgeExpired(nowMs) {
    const cutoff = nowMs - LIMITS.UPLOAD_TTL_MINUTES * 60 * 1000;
    for (const [id, u] of uploads) if (u.startedAt < cutoff) uploads.delete(id);
  }

  function activate(uploadId, u) {
    const nodes = new Map();
    const edgeKeys = new Set();
    const edges = [];
    const commits = new Map();
    for (const idx of [...u.chunks.keys()].sort((a, b) => a - b)) {
      const c = u.chunks.get(idx);
      for (const n of c.nodes) nodes.set(n.id, n);
      for (const e of c.edges) {
        const k = e.from + '\u0000' + e.to + '\u0000' + e.type;
        if (!edgeKeys.has(k)) { edgeKeys.add(k); edges.push(e); }
      }
      for (const cm of c.commits) commits.set(cm.sha, cm);
    }
    sources.set(u.sourceId, {
      productId: u.meta.productId,
      version: uploadId,
      meta: u.meta,
      updatedAt: new Date(clock()).toISOString(),
      nodes,
      edges,
      commits: [...commits.values()],
    });
    uploads.delete(uploadId);
  }

  async function ingestChunk(chunk, nowMs) {
    const now = nowMs === undefined ? clock() : nowMs;
    purgeExpired(now);
    const live = sources.get(chunk.sourceId);
    if (live && live.version === chunk.uploadId) {
      return { ok: true, received: chunk.total, total: chunk.total, activated: true };
    }
    let u = uploads.get(chunk.uploadId);
    if (!u) {
      u = { sourceId: chunk.sourceId, total: chunk.total, meta: null, startedAt: now, chunks: new Map() };
      uploads.set(chunk.uploadId, u);
    }
    if (u.total !== chunk.total || u.sourceId !== chunk.sourceId) {
      return { ok: false, received: u.chunks.size, total: u.total, activated: false, error: 'total or sourceId differs from earlier chunk' };
    }
    if (chunk.index === 0 && chunk.meta) u.meta = chunk.meta;
    u.chunks.set(chunk.index, {
      nodes: (chunk.nodes || []).map(normalizeNode),
      edges: (chunk.edges || []).map((e) => ({ from: String(e.from), to: String(e.to), type: e.type })),
      commits: (chunk.commits || []).map((c) => ({
        sha: c.sha, author: c.author || '', date: c.date || '', message: c.message || '',
        issueKeys: c.issueKeys || [], files: c.files || [], methods: c.methods || [],
      })),
    });
    if (u.chunks.size >= u.total) {
      if (!u.meta || !u.meta.productId) {
        return { ok: false, received: u.chunks.size, total: u.total, activated: false, error: 'meta with productId is missing' };
      }
      activate(chunk.uploadId, u);
      return { ok: true, received: chunk.total, total: chunk.total, activated: true };
    }
    return { ok: true, received: u.chunks.size, total: u.total, activated: false };
  }

  async function listSources() {
    return [...sources.entries()].map(([sourceId, s]) => ({
      sourceId, productId: s.productId, activeVersion: s.version, meta: s.meta, updatedAt: s.updatedAt,
    }));
  }

  async function getAllActiveNodes(scope = {}) {
    const out = [];
    for (const { sid, s } of activeSources(scope)) for (const n of s.nodes.values()) out.push(withSource(sid, n));
    return out;
  }

  /** 0: exact name, 1: Class.Method ends with the query, 2: other match. */
  const findRank = (n, q) => (lc(n.name) === q ? 0 : n.cls && (lc(`${n.cls}.${n.name}`) === q || lc(`${n.cls}.${n.name}`).endsWith('.' + q)) ? 1 : 2);
  async function findNodes(text, limit = LIMITS.FIND_MAX, scope = {}) {
    const q = lc(text);
    const max = clampInt(limit, 1, LIMITS.FIND_MAX, LIMITS.FIND_MAX);
    const all = await getAllActiveNodes(scope);
    return all
      .filter((n) => [n.id, n.name, n.cls, n.route, n.cls && `${n.cls}.${n.name}`].some((f) => f && lc(f).includes(q)))
      .sort((a, b) => findRank(a, q) - findRank(b, q) || cmp(a.cls, b.cls) || cmp(a.name, b.name))
      .slice(0, max);
  }

  async function getNode(id, scope = {}) {
    const out = [];
    for (const { sid, s } of activeSources(scope)) {
      const n = s.nodes.get(id);
      if (n) out.push(withSource(sid, n));
    }
    return out;
  }

  async function getNodesByLayer(layer, limit = LIMITS.LAYER_MAP_MAX, scope = {}) {
    const max = clampInt(limit, 1, LIMITS.LAYER_MAP_MAX, LIMITS.LAYER_MAP_MAX);
    const all = await getAllActiveNodes(scope);
    return all.filter((n) => lc(n.layer) === lc(layer)).sort((a, b) => cmp(a.cls, b.cls) || cmp(a.name, b.name)).slice(0, max);
  }

  async function getNeighbors(ids, direction, sourceId, edgeTypes) {
    const allowed = Array.isArray(edgeTypes) && edgeTypes.length ? new Set(edgeTypes) : null;
    const s = sources.get(sourceId);
    if (!s) return [];
    const callers = direction === 'callers';
    const out = [];
    const seen = new Set();
    const push = (viaId, nodeId, edgeType) => {
      const n = s.nodes.get(nodeId);
      if (!n) return;
      const k = viaId + '\u0000' + nodeId + '\u0000' + edgeType;
      if (seen.has(k)) return;
      seen.add(k);
      out.push({ node: withSource(sourceId, n), edgeType, viaId });
    };
    for (const id of ids) {
      for (const e of s.edges) {
        if (allowed && !allowed.has(e.type)) continue;
        if (callers && e.to === id) push(id, e.from, e.type);
        if (!callers && e.from === id) push(id, e.to, e.type);
      }
      // Interface resolution, as in the C# repository.
      if (callers) {
        for (const impl of s.edges) {
          if (impl.type !== 'implements' || impl.from !== id) continue;
          for (const c of s.edges) if (c.type === 'calls' && c.to === impl.to) push(id, c.from, 'calls');
        }
      } else {
        for (const c of s.edges) {
          if (c.type !== 'calls' || c.from !== id) continue;
          for (const impl of s.edges) if (impl.type === 'implements' && impl.to === c.to) push(id, impl.from, 'implements');
        }
      }
    }
    return out;
  }

  async function getCommitsByIssue(issueKey, scope = {}) {
    const out = [];
    for (const { sid, s } of activeSources(scope)) {
      for (const c of s.commits) if (c.issueKeys.includes(issueKey)) out.push({ ...c, sourceId: sid });
    }
    return out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)).slice(0, LIMITS.MAX_COMMITS);
  }

  async function getNodesByIds(ids, sourceId) {
    const s = sources.get(sourceId);
    if (!s) return [];
    return [...new Set(ids)].map((id) => s.nodes.get(id)).filter(Boolean).map((n) => withSource(sourceId, n));
  }

  const FEATURE_SKIP_KINDS = new Set(['Type', 'Field', 'Constant', 'Project', 'EnumMember']);
  async function findFeatureNodes(text, limit = LIMITS.LAYER_MAP_MAX, scope = {}) {
    const q = lc(text);
    const max = clampInt(limit, 1, LIMITS.LAYER_MAP_MAX, LIMITS.LAYER_MAP_MAX);
    const all = await getAllActiveNodes(scope);
    return all
      .filter((n) => n.layer !== 'Test' && !FEATURE_SKIP_KINDS.has(n.kind) && [n.name, n.cls, n.route, n.file].some((f) => f && lc(f).includes(q)))
      .sort((a, b) => cmp(a.cls, b.cls) || cmp(a.name, b.name))
      .slice(0, max);
  }

  async function getRecentCommits(scope = {}, limit = LIMITS.MAX_COMMITS) {
    const max = clampInt(limit, 1, LIMITS.MAX_COMMITS, LIMITS.MAX_COMMITS);
    const out = [];
    for (const { sid, s } of activeSources(scope)) for (const c of s.commits) out.push({ ...c, sourceId: sid });
    const t = (c) => { const v = Date.parse(c.date); return Number.isNaN(v) ? 0 : v; };
    return out.sort((a, b) => t(b) - t(a)).slice(0, max);
  }

  return { ingestChunk, listSources, findNodes, getNode, getNeighbors, getNodesByLayer, getAllActiveNodes, getCommitsByIssue, getNodesByIds, findFeatureNodes, getRecentCommits, _state: { sources, uploads } };
}

module.exports = { createMemoryStore };
