'use strict';
/**
 * Rovo action handlers (10). createHandlers(tools, opts) -> { '<action-key>': async (payload) => result }.
 *   tools = src/tools object (snake_case tool names). opts.store (optional) has getAllActiveNodes(scope) for file sizes.
 * Rovo passes inputs as top-level payload fields (all strings) plus `context`.
 * Each result is the tool result plus `meter` {answerTokens, baselineTokens, ratio, files}.
 */
const { computeMeter, buildLineIndex } = require('./meter');

/** action key -> { tool, handler (exports name suffix), args: [input name, type] } */
const ACTIONS = {
  'find-method': { tool: 'find_method', handler: 'rovoFindMethod', args: [['name_or_partial', 's']] },
  'get-callers': { tool: 'get_callers', handler: 'rovoGetCallers', args: [['method_id', 's'], ['depth', 'n'], ['source_id', 's']] },
  'get-callees': { tool: 'get_callees', handler: 'rovoGetCallees', args: [['method_id', 's'], ['depth', 'n'], ['source_id', 's']] },
  'get-method-detail': { tool: 'get_method_detail', handler: 'rovoGetMethodDetail', args: [['method_id', 's'], ['source_id', 's']] },
  'get-layer-map': { tool: 'get_layer_map', handler: 'rovoGetLayerMap', args: [['layer', 's']] },
  'get-feature-stack': { tool: 'get_feature_stack', handler: 'rovoGetFeatureStack', args: [['name_or_partial', 's']] },
  'get-db-footprint': { tool: 'get_db_footprint', handler: 'rovoGetDbFootprint', args: [['method_id', 's'], ['depth', 'n'], ['source_id', 's']] },
  'get-table-usage': { tool: 'get_table_usage', handler: 'rovoGetTableUsage', args: [['table', 's'], ['depth', 'n']] },
  'diff-since': { tool: 'diff_since', handler: 'rovoDiffSince', args: [['date', 's']] },
  'get-issue-impact': { tool: 'get_issue_impact', handler: 'rovoGetIssueImpact', args: [['issue_key', 's']] },
};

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
    if (type === 'n') {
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
  const lineIndex = () => {
    if (!opts.store || typeof opts.store.getAllActiveNodes !== 'function') return Promise.resolve(null);
    if (!indexPromise) {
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
      const result = await tool(built.args);
      if (!result || typeof result !== 'object') return failure(`Tool ${spec.tool} returned no result.`);
      const meter = result.success ? computeMeter(result, await lineIndex()) : null;
      return { ...result, meter };
    };
  }
  return handlers;
}

module.exports = { createHandlers, ACTIONS, readIssueKey, buildArgs };
