'use strict';
/** Builds the generated tables of docs/BENCHMARK.md from the bench JSON files. Run: node scripts/bench/make-report.js > tables.md */
const fs = require('fs');
const { BENCH_DIR, median, mean } = require('./lib');
const R = ['eshop', 'jellyfin', 'bitwarden', 'nopcommerce'];
const J = (f) => JSON.parse(fs.readFileSync(`${BENCH_DIR}/${f}`, 'utf8'));
const f1 = (x) => (x >= 100 ? x.toFixed(0) : x.toFixed(1));
const mb = (b) => (b / 1048576).toFixed(1);
const time = (r) => { try { return /seconds=(\d+)/.exec(fs.readFileSync(`${BENCH_DIR}/${r}-extract.time`, 'utf8'))[1]; } catch { return 'n/a'; } };
const out = [];
const p = (s = '') => out.push(s);

p('### Size and extraction');
p('| Repo | Nodes | Edges | Commits | Members | JSON MiB | 1 MiB chunks | Extract s | Tables | Procedures | Routes |');
p('|---|---|---|---|---|---|---|---|---|---|---|');
for (const r of R) { const s = J(`${r}-stats.json`); p(`| ${r} | ${s.nodes} | ${s.edges} | ${s.commits} | ${s.members} | ${mb(s.jsonBytes)} | ${s.chunks1MiB} | ${r === 'eshop' ? 'n/a' : time(r)} | ${s.tableNodes} | ${s.procedureNodes} | ${s.routes} |`); }
p(); p('### Nodes by layer');
const layers = ['Script', 'Route', 'View', 'Page', 'Controller', 'Api', 'Service', 'Manager', 'Repository', 'Procedure', 'Table', 'Model', 'Other', 'Test'];
p(`| Layer | ${R.join(' | ')} |`); p(`|---|${R.map(() => '---').join('|')}|`);
for (const l of layers) { const row = R.map((r) => { const s = J(`${r}-stats.json`); const n = s.byLayer[l] || 0; return n ? `${n} (${Math.round((100 * n) / s.nodes)}%)` : '0'; }); if (row.some((x) => x !== '0')) p(`| ${l} | ${row.join(' | ')} |`); }
p(); p('### Nodes by kind');
const kinds = [...new Set(R.flatMap((r) => Object.keys(J(`${r}-stats.json`).byKind)))];
p(`| Kind | ${R.join(' | ')} |`); p(`|---|${R.map(() => '---').join('|')}|`);
for (const k of kinds) p(`| ${k} | ${R.map((r) => J(`${r}-stats.json`).byKind[k] || 0).join(' | ')} |`);
p(); p('### Edges by type');
const et = [...new Set(R.flatMap((r) => Object.keys(J(`${r}-stats.json`).edgesByType)))];
p(`| Type | ${R.join(' | ')} |`); p(`|---|${R.map(() => '---').join('|')}|`);
for (const k of et) p(`| ${k} | ${R.map((r) => J(`${r}-stats.json`).edgesByType[k] || 0).join(' | ')} |`);

p(); p('### Token baseline (ratio = grep-agent tokens / CodeGraph answerTokens; higher = more saving)');
p('Strict = every file that contains the name, read in full. Realistic = same files, first 400 lines only. Targeted = only files with a call-shaped match (`Name(` or `Name<`).');
p();
p('| Repo | Question set | n | CodeGraph tokens (median) | Strict median | Strict mean | Realistic median | Realistic mean | Targeted median | Targeted mean |');
p('|---|---|---|---|---|---|---|---|---|---|');
const all = { callers: [], callees: [] };
for (const r of R) {
  const t = J(`${r}-tokens.json`);
  for (const k of ['callers', 'callees', 'all']) { const s = t.summary[k]; p(`| ${r} | ${k === 'callers' ? 'who calls X (depth 3)' : k === 'callees' ? 'what does X call (depth 3)' : 'all 20'} | ${s.strict.n} | ${s.cgTokensMedian} | ${f1(s.strict.median)} | ${f1(s.strict.mean)} | ${f1(s.realistic.median)} | ${f1(s.realistic.mean)} | ${f1(s.targeted.median)} | ${f1(s.targeted.mean)} |`); }
  if (r !== 'eshop') { all.callers.push(...t.callerQs.filter((q) => !q.error)); all.callees.push(...t.calleeQs.filter((q) => !q.error)); }
}
const both = [...all.callers, ...all.callees];
const agg = (qs, k) => `${f1(median(qs.map((q) => q[k])))} / ${f1(mean(qs.map((q) => q[k])))}`;
p(); p('Overall for the three large repos (median / mean ratio, 60 questions):');
p('| Set | n | Strict | Realistic | Targeted |'); p('|---|---|---|---|---|');
p(`| who calls X | ${all.callers.length} | ${agg(all.callers, 'ratioStrict')} | ${agg(all.callers, 'ratioRealistic')} | ${agg(all.callers, 'ratioTargeted')} |`);
p(`| what does X call | ${all.callees.length} | ${agg(all.callees, 'ratioStrict')} | ${agg(all.callees, 'ratioRealistic')} | ${agg(all.callees, 'ratioTargeted')} |`);
p(`| all | ${both.length} | ${agg(both, 'ratioStrict')} | ${agg(both, 'ratioRealistic')} | ${agg(both, 'ratioTargeted')} |`);
p(); p('### Token baseline, every question');
for (const r of R) {
  const t = J(`${r}-tokens.json`);
  p(`#### ${r} (${t.sourceFiles} source files, ${t.cloneTokens} tokens in the clone)`);
  p('| Question | Found | Files (strict) | CodeGraph | Strict | Realistic | Targeted | Ratio strict | Ratio realistic |'); p('|---|---|---|---|---|---|---|---|---|');
  for (const q of t.callerQs) if (!q.error) p(`| who calls ${q.q} | ${q.callersFound} | ${q.filesStrict} | ${q.cg} | ${q.strict} | ${q.realistic} | ${q.targeted} | ${f1(q.ratioStrict)} | ${f1(q.ratioRealistic)} |`);
  for (const q of t.calleeQs) if (!q.error) p(`| what does ${q.q} call | ${q.calleesFound} | ${q.filesStrict} | ${q.cg} | ${q.strict} | ${q.realistic} | ${q.targeted} | ${f1(q.ratioStrict)} | ${f1(q.ratioRealistic)} |`);
  p();
}
p('### Tool latency and size (hash-indexed memory store, one process, 10 targets: 5 hubs + 5 endpoints)');
p('| Repo | Tool | Calls | ms median | ms max | answerTokens median | answerTokens max | Over 8000 |'); p('|---|---|---|---|---|---|---|---|');
for (const r of R) {
  const t = J(`${r}-tools.json`); const by = {};
  for (const x of t.rows) (by[x.tool] = by[x.tool] || []).push(x);
  for (const [tool, rs] of Object.entries(by)) { const ms = rs.map((x) => x.ms); const tk = rs.map((x) => x.answerTokens || 0); p(`| ${r} | ${tool} | ${rs.length} | ${f1(median(ms))} | ${f1(Math.max(...ms))} | ${Math.round(median(tk))} | ${Math.max(...tk)} | ${rs.filter((x) => x.answerTokens > 8000).length} |`); }
  if (t.issueNote) p(`| ${r} | get_issue_impact | 0 | - | - | - | - | ${t.issueNote} |`);
}
p(); p('Stock (unindexed) memory store, jellyfin only: get_callers median 6.7 ms (max 174), get_callees median 76 ms (max 216), get_feature_stack median 215 ms, get_db_footprint median 362 ms (max 540). Source: jellyfin-tools-raw.json.');
p(); p('### Flags from the tool run');
for (const r of R) { const t = J(`${r}-tools.json`); for (const x of t.rows.filter((y) => y.flag)) p(`- ${r}: ${x.flag} ${x.tool} ${x.target}${x.answerTokens ? ' (' + x.answerTokens + ' tokens)' : ''}${x.error ? ' ' + x.error : ''}`); }
p(); p('### Targets');
for (const r of R) { const t = J(`${r}-tools.json`); p(`- ${r} hubs: ${t.targets.hubs.map((h) => `${h.cls.split('.').pop()}.${h.name} (${h.directCallers})`).join(', ')}`); p(`- ${r} endpoints: ${t.targets.endpoints.map((h) => `${h.cls.split('.').pop()}.${h.name} (${h.directCallees} callees)`).join(', ')}`); p(`- ${r} feature words: ${t.featureWords.join(', ')}`); }
console.log(out.join('\n'));
