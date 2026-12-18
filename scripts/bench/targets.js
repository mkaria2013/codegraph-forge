'use strict';
/** Pick benchmark targets from a graph, automatically. */
const { GENERIC } = require('./lib');

const isCode = (n) => n.layer !== 'Test' && /\.(cs|cshtml|razor)$/i.test(n.file || '');

/**
 * hubs: the methods with most direct callers (calls edges, plus callers through interfaces). Excludes Test layer and generic names.
 * endpoints: Controller/Api/Page methods (not Test) with the most direct callees (>= 3).
 */
function pickTargets(graph, nHubs = 10, nEndpoints = 10) {
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const callerCount = new Map(), calleeCount = new Map();
  const callers = new Map(), callees = new Map();
  for (const e of graph.edges) {
    if (e.type !== 'calls') continue;
    if (!nodes.has(e.from) || !nodes.has(e.to)) continue;
    (callers.get(e.to) || callers.set(e.to, new Set()).get(e.to)).add(e.from);
    (callees.get(e.from) || callees.set(e.from, new Set()).get(e.from)).add(e.to);
  }
  for (const [k, v] of callers) callerCount.set(k, v.size);
  for (const [k, v] of callees) calleeCount.set(k, v.size);
  const methods = graph.nodes.filter((n) => n.kind === 'Method' && isCode(n));
  const hubs = methods
    .filter((n) => !GENERIC.has(n.name) && n.name.length >= 4 && (callerCount.get(n.id) || 0) >= 2)
    .sort((a, b) => (callerCount.get(b.id) || 0) - (callerCount.get(a.id) || 0))
    .slice(0, nHubs)
    .map((n) => ({ id: n.id, name: n.name, cls: n.cls, layer: n.layer, file: n.file, directCallers: callerCount.get(n.id) }));
  const endpoints = methods
    .filter((n) => (n.route || (['Controller', 'Api', 'Page'].includes(n.layer) && /(Controller|Endpoint|Model)s?\.cs$|\.cshtml\.cs$/.test(n.file))) && (calleeCount.get(n.id) || 0) >= 3)
    .sort((a, b) => (calleeCount.get(b.id) || 0) - (calleeCount.get(a.id) || 0))
    .slice(0, nEndpoints)
    .map((n) => ({ id: n.id, name: n.name, cls: n.cls, layer: n.layer, file: n.file, directCallees: calleeCount.get(n.id) }));
  // Plain fallback if a repo has no controller-like layer with callees: take the largest-callee non-test methods.
  if (endpoints.length < nEndpoints) {
    const have = new Set(endpoints.map((e) => e.id));
    const extra = methods.filter((n) => !have.has(n.id) && (calleeCount.get(n.id) || 0) >= 3)
      .sort((a, b) => (calleeCount.get(b.id) || 0) - (calleeCount.get(a.id) || 0)).slice(0, nEndpoints - endpoints.length)
      .map((n) => ({ id: n.id, name: n.name, cls: n.cls, layer: n.layer, file: n.file, directCallees: calleeCount.get(n.id), fallback: true }));
    endpoints.push(...extra);
  }
  return { hubs, endpoints };
}
module.exports = { pickTargets };
