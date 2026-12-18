'use strict';
/**
 * README: Forge SQL store for CodeGraph v2.
 *
 * Tables (see schema.js; created by migrationRunner):
 *   sources         One row per source (one solution). `active_version` = the uploadId that is live now.
 *   uploads         One row per upload in progress: sourceId, total chunks, meta (chunk 0), start time.
 *   upload_chunks   One row per chunk received: (upload_id, idx). A repeated chunk does not add a row.
 *   nodes           Code members. PK (version, id_hash). `id_hash` = SHA-1 of the node id; the full id is in `id` (TEXT).
 *   edges           Edges. PK (version, from_hash, to_hash, type). Index idx_edges_to gives the callers lookup.
 *                   The PK prefix (version, from_hash) gives the callees lookup.
 *   commits         Recent git commits. PK (version, sha). issue_keys and files are JSON text.
 *   commit_methods  Issue key -> node: (version, sha, issue_key, node_hash). Index idx_cm_issue.
 *
 * `version` = the uploadId. A new upload writes rows under a new version. Readers join sources.active_version,
 * so they never see a half-written upload. Activation is one statement (upsert of sources.active_version).
 * After it, the rows of the old version are deleted. Every row also has `chunk_idx`, so a retried chunk
 * deletes its own old rows and writes them again (safe retry).
 * All user data goes in bound parameters. SQL text holds only fixed words, `?` marks and clamped integers.
 * Rows are inserted in batches of at most `batchRows` rows (default 300) and `maxStatementChars` characters.
 *
 * The `sql` object is an argument (the real one is `require('@forge/sql').sql`), so tests can fake it.
 *
 * STORE INTERFACE: same as memoryStore.js.
 */
const { LIMITS } = require('../../contracts/graph-v2');
const { migrate } = require('./schema');
const { hashId, clampInt, normalizeNode, likePattern } = require('./util');

const NODE_COLS =
  'n.id AS id, n.source_id AS source_id, n.name AS name, n.cls AS cls, n.ns AS ns, n.layer AS layer, n.kind AS kind, ' +
  'n.file AS file, n.line AS line, n.line_end AS line_end, n.route AS route, n.role AS role, n.summary AS summary, n.hash AS hash';

const numOrNull = (v) => (v === null || v === undefined ? null : Number(v));
const mapNode = (r) => ({
  id: r.id, sourceId: r.source_id, name: r.name, cls: r.cls, ns: r.ns, layer: r.layer, kind: r.kind,
  file: r.file || '', line: numOrNull(r.line), lineEnd: numOrNull(r.line_end),
  route: r.route === undefined ? null : r.route, role: r.role === undefined ? null : r.role,
  summary: r.summary === undefined ? null : r.summary, hash: r.hash || '',
});
const parseJson = (t, dflt) => { try { return t ? JSON.parse(t) : dflt; } catch (e) { return dflt; } };
const marks = (n) => new Array(n).fill('?').join(',');
const chunkArray = (arr, size) => { const out = []; for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size)); return out; };

function createForgeSqlStore({ sql, migrationRunner, now, batchRows = 300, maxStatementChars = 500000 }) {
  const clock = now || (() => Date.now());
  let ready = null;

  /** Run the migrations one time per process. Public methods call it first. */
  const init = () => {
    if (!ready) {
      ready = (migrationRunner ? migrate(migrationRunner) : Promise.resolve()).catch((e) => { ready = null; throw e; });
    }
    return ready;
  };

  const run = async (text, params = []) => {
    const res = await sql.prepare(text).bindParams(...params).execute();
    return (res && res.rows) || [];
  };

  /** Insert rows in batches. `head` ends before VALUES. `tail` is fixed SQL after the value lists. */
  async function batchInsert(head, rows, tail = '') {
    let batch = [];
    let chars = 0;
    const flush = async () => {
      if (!batch.length) return;
      const text = `${head} VALUES ${batch.map((r) => `(${marks(r.length)})`).join(',')}${tail}`;
      await run(text, batch.flat());
      batch = [];
      chars = 0;
    };
    for (const r of rows) {
      const size = r.reduce((a, v) => a + (typeof v === 'string' ? v.length : 8), 0);
      if (batch.length && (batch.length >= batchRows || chars + size > maxStatementChars)) await flush();
      batch.push(r);
      chars += size;
    }
    await flush();
  }

  const DATA_TABLES = ['nodes', 'edges', 'commits', 'commit_methods'];
  const PURGE_BUDGET_MS = 8000; // keeps the web trigger well under its time limit
  /**
   * Delete one version, one upload chunk at a time (index version, chunk_idx). One DELETE for a large graph
   * (Bitwarden: 100k rows) hit the TiDB per-query memory limit. Stops at the deadline and returns false;
   * the next call continues. Returns true when the version is gone.
   */
  async function deleteVersion(version, deadline = Infinity) {
    for (const t of DATA_TABLES) {
      const parts = await run(`SELECT DISTINCT chunk_idx FROM ${t} WHERE version = ?`, [version]);
      for (const p of parts) {
        if (Date.now() > deadline) return false;
        await run(`DELETE FROM ${t} WHERE version = ? AND chunk_idx = ?`, [version, p.chunk_idx]);
      }
    }
    return true;
  }
  async function dropUpload(uploadId) {
    await run('DELETE FROM upload_chunks WHERE upload_id = ?', [uploadId]);
    await run('DELETE FROM uploads WHERE upload_id = ?', [uploadId]);
  }
  /** Mark a version for deletion: an uploads row with started_at 0 is expired, so purgeExpired deletes it. */
  async function markForPurge(version, sourceId) {
    await run('INSERT INTO uploads (upload_id, source_id, total, meta, started_at) VALUES (?, ?, 0, NULL, 0) ON DUPLICATE KEY UPDATE started_at = 0', [version, sourceId]);
  }
  /**
   * Delete expired uploads and versions marked for purge. A live version is never deleted: only its uploads row goes.
   * Errors are logged and do not fail the upload; the work continues on the next call.
   */
  async function purgeExpired(nowMs, budgetMs = PURGE_BUDGET_MS) {
    const deadline = Date.now() + budgetMs;
    try {
      const cutoff = nowMs - LIMITS.UPLOAD_TTL_MINUTES * 60 * 1000;
      const old = await run('SELECT upload_id FROM uploads WHERE started_at < ?', [cutoff]);
      for (const r of old) {
        const live = await run('SELECT source_id FROM sources WHERE active_version = ?', [r.upload_id]);
        if (live.length) { await dropUpload(r.upload_id); continue; }
        if (!(await deleteVersion(r.upload_id, deadline))) return;
        await dropUpload(r.upload_id);
      }
    } catch (e) {
      console.error('purge failed, retry on next upload:', e && (e.code || e.message));
    }
  }
  /** Mark versions that are neither live nor an upload in progress (left by an old failed delete). */
  async function markOrphans(sourceId) {
    try {
      // DISTINCT on the primary key prefix only; the filter runs here, not in a join over every row.
      const versions = await run('SELECT DISTINCT version FROM nodes');
      const keep = new Set([
        ...(await run('SELECT active_version FROM sources')).map((r) => r.active_version),
        ...(await run('SELECT upload_id FROM uploads')).map((r) => r.upload_id),
      ]);
      for (const r of versions) if (!keep.has(r.version)) await markForPurge(r.version, sourceId);
    } catch (e) {
      console.error('orphan scan failed:', e && (e.code || e.message));
    }
  }

  async function ingestChunk(chunk, nowMs) {
    await init();
    const t = nowMs === undefined ? clock() : nowMs;
    const { uploadId, sourceId, index, total } = chunk;
    await purgeExpired(t);

    // Retry of the last chunk after activation: report success, change nothing.
    const live = await run('SELECT active_version FROM sources WHERE source_id = ?', [sourceId]);
    if (live.length && live[0].active_version === uploadId) {
      await dropUpload(uploadId); // a retry after a failure that came after activation
      return { ok: true, received: total, total, activated: true };
    }

    await run('INSERT IGNORE INTO uploads (upload_id, source_id, total, meta, started_at) VALUES (?, ?, ?, NULL, ?)', [uploadId, sourceId, total, t]);
    const up = (await run('SELECT source_id, total FROM uploads WHERE upload_id = ?', [uploadId]))[0];
    if (!up || up.source_id !== sourceId || Number(up.total) !== total) {
      return { ok: false, received: 0, total: up ? Number(up.total) : total, activated: false, error: 'total or sourceId differs from earlier chunk' };
    }
    if (index === 0 && chunk.meta) await run('UPDATE uploads SET meta = ? WHERE upload_id = ?', [JSON.stringify(chunk.meta), uploadId]);

    // A repeated chunk replaces the old copy.
    const seen = await run('SELECT idx FROM upload_chunks WHERE upload_id = ? AND idx = ?', [uploadId, index]);
    if (seen.length) for (const tb of DATA_TABLES) await run(`DELETE FROM ${tb} WHERE version = ? AND chunk_idx = ?`, [uploadId, index]);

    const nodes = (chunk.nodes || []).map(normalizeNode);
    await batchInsert(
      'REPLACE INTO nodes (version, id_hash, chunk_idx, source_id, id, name, cls, ns, layer, kind, file, line, line_end, route, role, summary, hash)',
      nodes.map((n) => [uploadId, hashId(n.id), index, sourceId, n.id, n.name, n.cls, n.ns, n.layer, n.kind, n.file, n.line, n.lineEnd, n.route, n.role, n.summary, n.hash])
    );
    await batchInsert(
      'INSERT IGNORE INTO edges (version, from_hash, to_hash, type, chunk_idx, source_id)',
      (chunk.edges || []).map((e) => [uploadId, hashId(e.from), hashId(e.to), e.type, index, sourceId])
    );
    const commits = chunk.commits || [];
    await batchInsert(
      'REPLACE INTO commits (version, sha, chunk_idx, source_id, author, date, message, issue_keys, files)',
      commits.map((c) => [uploadId, c.sha, index, sourceId, c.author || '', c.date || '', c.message || '', JSON.stringify(c.issueKeys || []), JSON.stringify(c.files || [])])
    );
    const cm = [];
    // A commit without an issue key gets rows with issue_key '' so that diff_since and reviewers can read its members.
    for (const c of commits) for (const k of (c.issueKeys && c.issueKeys.length ? c.issueKeys : [''])) for (const m of c.methods || []) cm.push([uploadId, c.sha, k, hashId(m), index, sourceId]);
    await batchInsert('INSERT IGNORE INTO commit_methods (version, sha, issue_key, node_hash, chunk_idx, source_id)', cm);

    await run('INSERT IGNORE INTO upload_chunks (upload_id, idx, received_at) VALUES (?, ?, ?)', [uploadId, index, t]);
    const cnt = await run('SELECT COUNT(*) AS c FROM upload_chunks WHERE upload_id = ?', [uploadId]);
    const received = Number(cnt[0] && (cnt[0].c !== undefined ? cnt[0].c : cnt[0]['COUNT(*)'])) || 0;
    if (received < total) return { ok: true, received, total, activated: false };

    // All chunks are stored. Make the new version live in one statement, then delete the old version.
    const metaRow = (await run('SELECT meta FROM uploads WHERE upload_id = ?', [uploadId]))[0];
    const meta = parseJson(metaRow && metaRow.meta, null);
    if (!meta || !meta.productId) return { ok: false, received, total, activated: false, error: 'meta with productId is missing' };
    const oldVersion = live.length ? live[0].active_version : null;
    await run(
      'INSERT INTO sources (source_id, product_id, active_version, meta, updated_at) VALUES (?, ?, ?, ?, ?) ' +
        'ON DUPLICATE KEY UPDATE product_id = VALUES(product_id), active_version = VALUES(active_version), meta = VALUES(meta), updated_at = VALUES(updated_at)',
      [sourceId, meta.productId, uploadId, JSON.stringify(meta), new Date(t).toISOString()]
    );
    // The new version is live. Drop its uploads row first, so purgeExpired can never treat it as expired.
    await dropUpload(uploadId);
    if (oldVersion && oldVersion !== uploadId) await markForPurge(oldVersion, sourceId);
    await markOrphans(sourceId);
    await purgeExpired(t);
    return { ok: true, received, total, activated: true };
  }

  async function listSources() {
    await init();
    const rows = await run('SELECT source_id, product_id, active_version, meta, updated_at FROM sources ORDER BY source_id');
    return rows.map((r) => ({ sourceId: r.source_id, productId: r.product_id, activeVersion: r.active_version, meta: parseJson(r.meta, null), updatedAt: r.updated_at }));
  }

  /** Active-version join with optional scope. Adds bound parameters to `params`. */
  function scopeJoin(scope, params) {
    let s = ' JOIN sources s ON s.active_version = n.version';
    if (scope && scope.sourceId) { s += ' AND s.source_id = ?'; params.push(scope.sourceId); }
    if (scope && scope.productId) { s += ' AND s.product_id = ?'; params.push(scope.productId); }
    return s;
  }

  async function findNodes(text, limit = LIMITS.FIND_MAX, scope = {}) {
    await init();
    const max = clampInt(limit, 1, LIMITS.FIND_MAX, LIMITS.FIND_MAX);
    const params = [];
    const join = scopeJoin(scope, params);
    const pat = likePattern(String(text).toLowerCase());
    const like = (c) => `LOWER(${c}) LIKE ? ESCAPE '\\\\'`;
    const q = String(text).toLowerCase();
    params.push(pat, pat, pat, pat, pat, q, q, '%.' + q.replace(/[\\%_]/g, (c) => '\\' + c));
    const rows = await run(
      `SELECT ${NODE_COLS} FROM nodes n${join} WHERE (${like('n.id')} OR ${like('n.name')} OR ${like('n.cls')} OR ${like('n.route')} OR ${like("CONCAT(n.cls, '.', n.name)")}) ` +
        `ORDER BY CASE WHEN LOWER(n.name) = ? THEN 0 WHEN LOWER(CONCAT(n.cls, '.', n.name)) = ? OR LOWER(CONCAT(n.cls, '.', n.name)) LIKE ? ESCAPE '\\\\' THEN 1 ELSE 2 END, LOWER(n.cls), LOWER(n.name) LIMIT ${max}`,
      params
    );
    return rows.map(mapNode);
  }

  async function getNode(id, scope = {}) {
    await init();
    const params = [];
    const join = scopeJoin(scope, params);
    params.push(hashId(id));
    const rows = await run(`SELECT ${NODE_COLS} FROM nodes n${join} WHERE n.id_hash = ?`, params);
    return rows.map(mapNode);
  }

  async function getNodesByLayer(layer, limit = LIMITS.LAYER_MAP_MAX, scope = {}) {
    await init();
    const max = clampInt(limit, 1, LIMITS.LAYER_MAP_MAX, LIMITS.LAYER_MAP_MAX);
    const params = [];
    const join = scopeJoin(scope, params);
    params.push(String(layer).toLowerCase());
    const rows = await run(`SELECT ${NODE_COLS} FROM nodes n${join} WHERE LOWER(n.layer) = ? ORDER BY LOWER(n.cls), LOWER(n.name) LIMIT ${max}`, params);
    return rows.map(mapNode);
  }

  async function getAllActiveNodes(scope = {}) {
    await init();
    const out = [];
    const page = 2000;
    for (let offset = 0; ; offset += page) {
      const params = [];
      const join = scopeJoin(scope, params);
      const rows = await run(`SELECT ${NODE_COLS} FROM nodes n${join} ORDER BY n.version, n.id_hash LIMIT ${page} OFFSET ${offset}`, params);
      for (const r of rows) out.push(mapNode(r));
      if (rows.length < page) break;
    }
    return out;
  }

  /** One query per call for up to 300 ids. Includes interface resolution like the C# repository. */
  async function getNeighbors(ids, direction, sourceId, edgeTypes) {
    await init();
    if (!ids.length) return [];
    const callers = direction === 'callers';
    const byHash = new Map(ids.map((id) => [hashId(id), id]));
    const types = Array.isArray(edgeTypes) && edgeTypes.length ? edgeTypes.map(String) : null;
    const typeSql = types ? ` AND e.type IN (${marks(types.length)})` : '';
    const out = [];
    // Look up the live version first and pass it as a value. A JOIN on sources inside one UNION made TiDB plan
    // over all edges and hit the per-query memory limit on large graphs (Bitwarden, 66k edges).
    const live = await run('SELECT active_version FROM sources WHERE source_id = ?', [sourceId]);
    if (!live.length || !live[0].active_version) return [];
    const v = live[0].active_version;
    for (const part of chunkArray([...byHash.keys()], 200)) {
      const m = marks(part.length);
      const direct = callers
        ? `SELECT ${NODE_COLS}, e.type AS edge_type, e.to_hash AS via_hash FROM edges e ` +
          `JOIN nodes n ON n.version = ? AND n.id_hash = e.from_hash WHERE e.version = ? AND e.to_hash IN (${m})${typeSql}`
        : `SELECT ${NODE_COLS}, e.type AS edge_type, e.from_hash AS via_hash FROM edges e ` +
          `JOIN nodes n ON n.version = ? AND n.id_hash = e.to_hash WHERE e.version = ? AND e.from_hash IN (${m})${typeSql}`;
      const resolved = callers
        ? `SELECT ${NODE_COLS}, 'calls' AS edge_type, impl.from_hash AS via_hash FROM edges impl ` +
          "JOIN edges c ON c.version = ? AND c.to_hash = impl.to_hash AND c.type = 'calls' " +
          `JOIN nodes n ON n.version = ? AND n.id_hash = c.from_hash WHERE impl.version = ? AND impl.type = 'implements' AND impl.from_hash IN (${m})`
        : `SELECT ${NODE_COLS}, 'implements' AS edge_type, called.from_hash AS via_hash FROM edges called ` +
          "JOIN edges im ON im.version = ? AND im.to_hash = called.to_hash AND im.type = 'implements' " +
          `JOIN nodes n ON n.version = ? AND n.id_hash = im.from_hash WHERE called.version = ? AND called.type = 'calls' AND called.from_hash IN (${m})`;
      const rows = [
        ...(await run(direct, [v, v, ...part, ...(types || [])])),
        ...(await run(resolved, [v, v, v, ...part])),
      ];
      for (const r of rows) out.push({ node: mapNode(r), edgeType: r.edge_type, viaId: byHash.get(r.via_hash) });
    }
    // Remove duplicates and keep the order of the requested ids.
    const order = new Map(ids.map((id, i) => [id, i]));
    const seen = new Set();
    return out
      .filter((r) => { const k = r.viaId + '\u0000' + r.node.id + '\u0000' + r.edgeType; if (seen.has(k)) return false; seen.add(k); return true; })
      .sort((a, b) => order.get(a.viaId) - order.get(b.viaId));
  }

  async function getCommitsByIssue(issueKey, scope = {}) {
    await init();
    const params = [];
    let join = ' JOIN sources s ON s.active_version = c.version';
    if (scope.sourceId) { join += ' AND s.source_id = ?'; params.push(scope.sourceId); }
    if (scope.productId) { join += ' AND s.product_id = ?'; params.push(scope.productId); }
    // issue_keys holds a JSON array, so the key sits between double quotes.
    params.push('%"' + String(issueKey).replace(/[\\%_]/g, (ch) => '\\' + ch) + '"%');
    const commits = await run(
      `SELECT c.sha, c.author, c.date, c.message, c.issue_keys, c.files, c.source_id, c.version FROM commits c${join} ` +
        `WHERE c.issue_keys LIKE ? ESCAPE '\\\\' ORDER BY c.date DESC LIMIT ${LIMITS.MAX_COMMITS}`,
      params
    );
    if (!commits.length) return [];
    const methods = new Map();
    for (const part of chunkArray(commits, 200)) {
      const rows = await run(
        'SELECT cm.sha AS sha, cm.source_id AS source_id, n.id AS id FROM commit_methods cm ' +
          'JOIN sources s ON s.active_version = cm.version AND s.source_id = cm.source_id ' +
          'JOIN nodes n ON n.version = cm.version AND n.id_hash = cm.node_hash ' +
          `WHERE cm.issue_key = ? AND cm.sha IN (${marks(part.length)})`,
        [issueKey, ...part.map((c) => c.sha)]
      );
      for (const r of rows) { const k = r.source_id + '\u0000' + r.sha; (methods.get(k) || methods.set(k, []).get(k)).push(r.id); }
    }
    return commits.map((c) => ({
      sha: c.sha, author: c.author, date: c.date, message: c.message, issueKeys: parseJson(c.issue_keys, []),
      files: parseJson(c.files, []), sourceId: c.source_id, methods: methods.get(c.source_id + '\u0000' + c.sha) || [],
    }));
  }

  /** Nodes of one source by id list. One query per 300 ids. */
  async function getNodesByIds(ids, sourceId) {
    await init();
    const byHash = new Map([...new Set(ids)].map((id) => [hashId(id), id]));
    const out = [];
    for (const part of chunkArray([...byHash.keys()], 300)) {
      const rows = await run(
        `SELECT ${NODE_COLS} FROM nodes n JOIN sources s ON s.source_id = ? AND s.active_version = n.version WHERE n.id_hash IN (${marks(part.length)})`,
        [sourceId, ...part]
      );
      for (const r of rows) out.push(mapNode(r));
    }
    return out;
  }

  /** Members whose name, class, route or file contains the text. No Test layer; no Type, Field, Constant, Project, EnumMember. */
  async function findFeatureNodes(text, limit = LIMITS.LAYER_MAP_MAX, scope = {}) {
    await init();
    const max = clampInt(limit, 1, LIMITS.LAYER_MAP_MAX, LIMITS.LAYER_MAP_MAX);
    const params = [];
    const join = scopeJoin(scope, params);
    const pat = likePattern(String(text).toLowerCase());
    const like = (c) => `LOWER(${c}) LIKE ? ESCAPE '\\\\'`;
    params.push(pat, pat, pat, pat);
    const rows = await run(
      `SELECT ${NODE_COLS} FROM nodes n${join} WHERE n.layer <> 'Test' AND n.kind NOT IN ('Type','Field','Constant','Project','EnumMember') ` +
        `AND (${like('n.name')} OR ${like('n.cls')} OR ${like('n.route')} OR ${like('n.file')}) ORDER BY LOWER(n.cls), LOWER(n.name) LIMIT ${max}`,
      params
    );
    return rows.map(mapNode);
  }

  /** All commits (not only issue commits), newest first, with the ids of the members they changed. */
  async function getRecentCommits(scope = {}, limit = LIMITS.MAX_COMMITS) {
    await init();
    const max = clampInt(limit, 1, LIMITS.MAX_COMMITS, LIMITS.MAX_COMMITS);
    const params = [];
    let join = ' JOIN sources s ON s.active_version = c.version';
    if (scope.sourceId) { join += ' AND s.source_id = ?'; params.push(scope.sourceId); }
    if (scope.productId) { join += ' AND s.product_id = ?'; params.push(scope.productId); }
    const commits = await run(
      `SELECT c.sha, c.author, c.date, c.message, c.issue_keys, c.files, c.source_id, c.version FROM commits c${join} ORDER BY c.date DESC LIMIT ${max}`,
      params
    );
    if (!commits.length) return [];
    const methods = new Map();
    for (const part of chunkArray(commits, 200)) {
      const rows = await run(
        'SELECT DISTINCT cm.sha AS sha, cm.source_id AS source_id, n.id AS id FROM commit_methods cm ' +
          'JOIN sources s ON s.active_version = cm.version AND s.source_id = cm.source_id ' +
          'JOIN nodes n ON n.version = cm.version AND n.id_hash = cm.node_hash ' +
          `WHERE cm.sha IN (${marks(part.length)})`,
        part.map((c) => c.sha)
      );
      for (const r of rows) { const k = r.source_id + '\u0000' + r.sha; (methods.get(k) || methods.set(k, []).get(k)).push(r.id); }
    }
    return commits.map((c) => ({
      sha: c.sha, author: c.author, date: c.date, message: c.message, issueKeys: parseJson(c.issue_keys, []),
      files: parseJson(c.files, []), sourceId: c.source_id, methods: methods.get(c.source_id + '\u0000' + c.sha) || [],
    }));
  }

  return { init, ingestChunk, listSources, findNodes, getNode, getNeighbors, getNodesByLayer, getAllActiveNodes, getCommitsByIssue, getNodesByIds, findFeatureNodes, getRecentCommits };
}

module.exports = { createForgeSqlStore };
