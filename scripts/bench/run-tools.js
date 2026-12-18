'use strict';
/**
 * Tool latency and size (T-120). Run: node scripts/bench/run-tools.js <repo> [--raw]
 * Loads the graph into the memory store (one chunk), picks 5 hubs and 5 endpoints, runs the tools, writes <repo>-tools.json.
 * Default: hash-indexed memory store. --raw: stock memory store (O(E) scan per node) for comparison.
 */
const fs = require('fs');
const { readGraph, loadStore, BENCH_DIR } = require('./lib');
const { pickTargets } = require('./targets');

const now = () => Number(process.hrtime.bigint()) / 1e6;

async function main() {
  const name = process.argv[2];
  const raw = process.argv.includes('--raw');
  const graph = readGraph(name);
  const t0 = now();
  const { tools } = await loadStore(graph, { indexed: !raw });
  const loadMs = now() - t0;
  const { hubs, endpoints } = pickTargets(graph, 5, 5);
  const rows = [];
  const run = async (tool, label, args, expectNonEmpty = true) => {
    const t = now();
    let r, thrown = null;
    try { r = await tools[tool](args); } catch (e) { thrown = e.message; }
    const ms = now() - t;
    const row = { tool, target: label, ms: Math.round(ms * 10) / 10 };
    if (thrown) { row.error = thrown; row.flag = 'THROWN'; }
    else {
      row.success = r.success; row.answerTokens = r.answerTokens;
      const d = r.data;
      const inLayers = (x) => x.layers.reduce((a, l) => a + (l.classes ? l.classes.reduce((b, c) => b + c.members.length, 0) : l.members.length), 0);
      row.items = Array.isArray(d) ? d.length : d && d.layers ? inLayers(d) : d && d.path ? d.path.reduce((a, l) => a + l.members.length, 0) : undefined;
      if (d && d.total !== undefined) { row.total = d.total; row.tests = d.tests; row.hubs = d.hubsTotal || 0; row.truncated = d.truncated; }
      if (!r.success) { row.error = r.error; row.flag = 'ERROR'; }
      else if (expectNonEmpty && row.items === 0) row.flag = 'EMPTY';
      if (r.answerTokens > 8000) row.flag = (row.flag ? row.flag + ',' : '') + 'OVER8000';
    }
    rows.push(row);
    return r;
  };
  for (const t of [...hubs, ...endpoints]) {
    const label = `${t.cls.split('.').pop()}.${t.name}`;
    await run('find_method', label, { name_or_partial: t.name });
    await run('get_callers', label, { method_id: t.id, depth: 3 }, t.directCallers !== undefined);
    await run('get_callees', label, { method_id: t.id, depth: 3 }, t.directCallees !== undefined);
  }
  // feature words from controller / page class names
  const ctrl = graph.nodes.filter((n) => ['Controller', 'Api', 'Page'].includes(n.layer) && n.kind === 'Type' && /(Controller|Model)$/.test(n.name) && !/Test/.test(n.file));
  const words = [];
  for (const c of ctrl) {
    const short = c.name.replace(/(Controller|Model|Page|Endpoint|Service)$/, '');
    if (short.length >= 4 && !words.includes(short)) words.push(short);
    if (words.length >= 3) break;
  }
  // choose words by popularity: most controller classes first is arbitrary; take the 3 words with most matching feature nodes
  const freq = new Map();
  for (const c of ctrl) { const w = c.name.replace(/(Controller|Model|Page|Endpoint|Service)$/, ''); if (w.length >= 4) freq.set(w, (freq.get(w) || 0) + 1); }
  const feat = [...new Set([...words])].slice(0, 3);
  for (const w of feat) {
    await run('get_feature_stack', w, { feature: w });
    await run('get_db_footprint', `feature:${w}`, { feature: w }, false);
  }
  for (const t of endpoints.slice(0, 3)) await run('get_db_footprint', `${t.cls.split('.').pop()}.${t.name}`, { method_id: t.id }, false);
  // issue impact
  const keys = [];
  for (const c of graph.commits) for (const k of c.issueKeys || []) if (!keys.includes(k)) keys.push(k);
  let issueNote = null;
  if (!keys.length) issueNote = 'no keys';
  for (const k of keys.slice(0, 3)) await run('get_issue_impact', k, { issue_key: k });
  const out = { repo: name, mode: raw ? 'raw-memory-store' : 'indexed-memory-store', loadMs: Math.round(loadMs), targets: { hubs, endpoints }, featureWords: feat, issueKeysSeen: keys.length, issueNote, rows };
  const file = `${BENCH_DIR}/${name}-tools${raw ? '-raw' : ''}.json`;
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  const byTool = {};
  for (const r of rows) (byTool[r.tool] = byTool[r.tool] || []).push(r);
  console.log(`${name} (${out.mode}) load ${out.loadMs} ms`);
  for (const [t, rs] of Object.entries(byTool)) {
    const ms = rs.map((r) => r.ms).sort((a, b) => a - b);
    const tk = rs.map((r) => r.answerTokens || 0).sort((a, b) => a - b);
    console.log(`  ${t.padEnd(18)} n=${rs.length} ms median ${ms[ms.length >> 1]} max ${ms[ms.length - 1]} | tokens median ${tk[tk.length >> 1]} max ${tk[tk.length - 1]}`);
  }
  const flags = rows.filter((r) => r.flag);
  console.log(`  flags: ${flags.length}`);
  for (const f of flags) console.log(`   ${f.flag} ${f.tool} ${f.target} ${f.error || ''} tokens=${f.answerTokens}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
