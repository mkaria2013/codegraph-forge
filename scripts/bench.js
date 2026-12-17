'use strict';
// Engine benchmark on public repos. Run: node scripts/bench.js [url ...]
const { fetchSources, fetchCommits, parseRepoUrl } = require('../src/source/repoSource');
const { init, buildGraph, blastRadius } = require('../src/engine');

const DEFAULT = [
  'https://github.com/expressjs/express',
  'https://github.com/axios/axios',
  'https://github.com/vitejs/vite',
];

async function bench(url) {
  const info = parseRepoUrl(url);
  const t0 = Date.now();
  let peak = process.memoryUsage().heapUsed;
  const sample = () => { peak = Math.max(peak, process.memoryUsage().heapUsed); };
  const timer = setInterval(sample, 50);
  const { sources, stats } = await fetchSources(url, undefined, fetch);
  sample();
  let commits = [];
  let commitNote = '';
  try {
    commits = await fetchCommits(url, stats.ref, fetch);
  } catch (e) {
    commitNote = e.status === 403 || e.status === 429 ? 'rate limited' : 'error ' + (e.status || e.message);
  }
  if (!commitNote && commits.length === 0) commitNote = 'none (maybe rate limited)';
  const graph = buildGraph({ repo: info.repo, ref: stats.ref, sources, commits });
  sample();
  const rev = new Map();
  for (const p of Object.keys(graph.files)) for (const t of graph.files[p].imports) rev.set(t, (rev.get(t) || 0) + 1);
  const top = Object.keys(graph.files)
    .map((p) => ({ p, r: blastRadius(graph, { files: [p] }) }))
    .sort((a, b) => b.r.dependents.length - a.r.dependents.length || (a.p < b.p ? -1 : 1))
    .slice(0, 3)
    .map(({ p, r }) => ({ path: p, dependents: r.dependents.length, score: r.risk.score, level: r.risk.level }));
  sample();
  clearInterval(timer);
  return {
    repo: info.repo,
    parsed: graph.stats.filesParsed,
    skipped: graph.stats.filesSkipped + (stats.filesSkipped || 0),
    truncated: !!(stats.truncated || graph.stats.truncated),
    commits: commits.length,
    commitNote,
    seconds: (Date.now() - t0) / 1000,
    peakMB: peak / 1048576,
    top,
  };
}

(async () => {
  await init();
  const urls = process.argv.length > 2 ? process.argv.slice(2) : DEFAULT;
  const rows = [];
  for (const u of urls) {
    try {
      rows.push(await bench(u));
    } catch (e) {
      rows.push({ repo: u, error: e.message });
    }
  }
  console.log(JSON.stringify(rows, null, 1));
})();
