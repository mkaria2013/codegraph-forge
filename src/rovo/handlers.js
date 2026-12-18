'use strict';
/**
 * Rovo action handlers (11). createHandlers(tools, opts) -> { '<action-key>': async (payload) => result }.
 *   tools = src/tools object (snake_case tool names). opts.store (optional) has getAllActiveNodes(scope) for file sizes.
 * Rovo passes inputs as top-level payload fields (all strings) plus `context`.
 * Each result is the tool result plus `meter` {answerTokens, baselineTokens, ratio, files}.
 */
const { computeMeter, buildLineIndex } = require('./meter');

/** action key -> { tool, handler (exports name suffix), args: [input name, type] } */
const ACTIONS = {
  'list-products': { tool: 'list_products', handler: 'rovoListProducts', args: [['product_id', 's']] },
  'find-method': { tool: 'find_method', handler: 'rovoFindMethod', args: [['name_or_partial', 's'], ['product_id', 's']] },
  'get-callers': { tool: 'get_callers', handler: 'rovoGetCallers', args: [['method_id', 's'], ['depth', 'n'], ['source_id', 's'], ['product_id', 's'], ['include_tests', 'b'], ['offset', 'n']] },
  'get-callees': { tool: 'get_callees', handler: 'rovoGetCallees', args: [['method_id', 's'], ['depth', 'n'], ['source_id', 's'], ['product_id', 's'], ['include_tests', 'b'], ['offset', 'n']] },
  'get-method-detail': { tool: 'get_method_detail', handler: 'rovoGetMethodDetail', args: [['method_id', 's'], ['source_id', 's'], ['product_id', 's'], ['include_tests', 'b']] },
  'get-layer-map': { tool: 'get_layer_map', handler: 'rovoGetLayerMap', args: [['layer', 's'], ['product_id', 's'], ['offset', 'n']] },
  'get-feature-stack': { tool: 'get_feature_stack', handler: 'rovoGetFeatureStack', args: [['feature', 's'], ['product_id', 's'], ['include_tests', 'b'], ['offset', 'n']] },
  'get-db-footprint': { tool: 'get_db_footprint', handler: 'rovoGetDbFootprint', args: [['method_id', 's'], ['feature', 's'], ['depth', 'n'], ['source_id', 's'], ['product_id', 's']] },
  'get-table-usage': { tool: 'get_table_usage', handler: 'rovoGetTableUsage', args: [['table', 's'], ['depth', 'n'], ['source_id', 's'], ['product_id', 's'], ['include_tests', 'b'], ['offset', 'n']] },
  'diff-since': { tool: 'diff_since', handler: 'rovoDiffSince', args: [['since', 's'], ['source_id', 's'], ['product_id', 's']] },
  'get-issue-impact': { tool: 'get_issue_impact', handler: 'rovoGetIssueImpact', args: [['issue_key', 's'], ['product_id', 's']] },
};

const COMPACT_PER_LAYER = 6;
const COMPACT_CHANGED = 8;
const COMPACT_COMMITS = 5;

/**
 * Rovo gets a short impact. Nothing is lost silently: every cut is counted in "omitted" and a follow-up call is given.
 * Tests become a count. Each layer shows at most 6 members, grouped by class (file path once per class). The Jira panel keeps the full result.
 */
function compactImpact(result) {
  if (!result || !result.success || !result.data || !Array.isArray(result.data.path)) return result;
  const d = result.data;
  const omittedLayers = {};
  const path = d.path.map((p) => {
    const count = p.count === undefined ? p.members.length : p.count;
    if (p.layer === 'Test') return { layer: 'Test', count, members: [], listWith: 'get-callers with include_tests=true' };
    const shown = p.members.slice(0, COMPACT_PER_LAYER);
    if (count > shown.length) omittedLayers[p.layer] = count - shown.length;
    const classes = new Map();
    for (const m of shown) {
      const k = m.className + '\u0000' + m.filePath;
      const g = classes.get(k) || classes.set(k, { className: m.className, filePath: m.filePath, members: [] }).get(k);
      g.members.push({ name: m.name, lineStart: m.lineStart, depth: m.depth });
    }
    return { layer: p.layer, count, more: count - shown.length, classes: [...classes.values()] };
  });
  const changedAll = d.changed || [];
  const changed = changedAll.slice(0, COMPACT_CHANGED).map((m) => ({ name: m.name, className: m.className, layer: m.layer, filePath: m.filePath, lineStart: m.lineStart }));
  const commits = (d.commits || []).slice(0, COMPACT_COMMITS);
  const changedTotal = d.changedTotal === undefined ? changedAll.length : d.changedTotal;
  const commitsTotal = d.commitsTotal === undefined ? (d.commits || []).length : d.commitsTotal;
  const tablesTotal = d.tablesTotal === undefined ? (d.tables || []).length : d.tablesTotal;
  const omitted = {};
  if (changedTotal > changed.length) omitted.changed = changedTotal - changed.length;
  if (commitsTotal > commits.length) omitted.commits = commitsTotal - commits.length;
  if (tablesTotal > (d.tables || []).length) omitted.tables = tablesTotal - d.tables.length;
  if (Object.keys(omittedLayers).length) omitted.byLayer = omittedLayers;
  const testLayer = path.find((p) => p.layer === 'Test');
  if (testLayer && testLayer.count) omitted.tests = testLayer.count;
  const data = {
    issueKey: d.issueKey, state: d.state, risk: d.risk, stats: d.stats, reviewers: d.reviewers,
    commits, commitsTotal, changed, changedTotal, path, tables: d.tables, tablesTotal,
  };
  if (Object.keys(omitted).length) {
    data.omitted = omitted;
    const first = changedAll[0];
    if (first) data.next = { tool: 'get-callers', method_id: first.methodId, depth: 3, hint: 'Lists all callers of the first changed member, 40 per page.' };
  }
  const answerTokens = Math.ceil(JSON.stringify({ success: true, data, error: null }).length / 4);
  return { ...result, data, answerTokens };
}

const failure = (error) => ({ success: false, data: null, error, answerTokens: Math.ceil(error.length / 4), meter: null });

/** Issue key: payload.issue_key, then payload.issueKey, then Jira context. */
function readIssueKey(payload) {
  const p = payload || {};
  const ctx = p.context || {};
  const cand = [p.issue_key, p.issueKey, ctx.jira && ctx.jira.issueKey, ctx.jira && ctx.jira.issue && ctx.jira.issue.key, ctx.issueKey];
  for (const c of cand) if (typeof c === 'string' && c.trim()) return c.trim().toUpperCase();
  return '';
}

/** Build tool args from the payload. Returns {args} or {error}. */
function buildArgs(spec, payload) {
  const p = payload || {};
  const args = {};
  for (const [name, type] of spec.args) {
    if (name === 'issue_key') {
      const k = readIssueKey(p);
      if (k) args.issue_key = k;
      continue;
    }
    const raw = p[name];
    if (raw === undefined || raw === null || String(raw).trim() === '') continue;
    if (type === 'b') {
      const t = String(raw).trim().toLowerCase();
      if (t !== 'true' && t !== 'false') return { error: `${name} must be true or false. Got: ${raw}` };
      args[name] = t === 'true';
    } else if (type === 'n') {
      const num = Number(raw);
      if (!Number.isFinite(num) || !Number.isInteger(num)) return { error: `${name} must be a whole number. Got: ${raw}` };
      args[name] = num;
    } else {
      args[name] = String(raw).trim();
    }
  }
  return { args };
}

function createHandlers(tools, opts = {}) {
  let indexPromise = null;
  let indexAt = 0;
  const lineIndex = () => {
    if (!opts.store || typeof opts.store.getAllActiveNodes !== 'function') return Promise.resolve(null);
    // Rebuild the file index every 10 minutes, so a new upload is measured too.
    if (indexPromise && Date.now() - indexAt > 10 * 60 * 1000) indexPromise = null;
    if (!indexPromise) {
      indexAt = Date.now();
      indexPromise = Promise.resolve(opts.store.getAllActiveNodes(opts.scope || {}))
        .then(buildLineIndex)
        .catch(() => null);
    }
    return indexPromise;
  };

  const handlers = {};
  for (const [key, spec] of Object.entries(ACTIONS)) {
    handlers[key] = async (payload) => {
      const tool = tools && tools[spec.tool];
      if (typeof tool !== 'function') return failure(`Tool ${spec.tool} is not available in this app version.`);
      const built = buildArgs(spec, payload);
      if (built.error) return failure(built.error);
      let result = await tool(built.args);
      if (spec.tool === 'get_issue_impact') result = compactImpact(result);
      if (!result || typeof result !== 'object') return failure(`Tool ${spec.tool} returned no result.`);
      const meter = result.success && spec.tool !== 'list_products' ? computeMeter(result, await lineIndex()) : null;
      return { ...result, meter };
    };
  }
  return handlers;
}

module.exports = { createHandlers, ACTIONS, readIssueKey, buildArgs, compactImpact };
