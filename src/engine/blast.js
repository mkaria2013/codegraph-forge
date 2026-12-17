'use strict';
const { LIMITS, RISK_LEVELS } = require('../../contracts/graph-schema');
const { normalizePath, sortedCounts } = require('./graph');

// Reverse import index per graph object: path -> sorted list of files that import it.
const reverseCache = new WeakMap();

function reverseIndex(graph) {
  let idx = reverseCache.get(graph);
  if (idx) return idx;
  idx = new Map();
  for (const path of Object.keys(graph.files)) {
    for (const target of graph.files[path].imports) {
      if (!idx.has(target)) idx.set(target, []);
      idx.get(target).push(path);
    }
  }
  for (const list of idx.values()) list.sort();
  reverseCache.set(graph, idx);
  return idx;
}

/** BFS over reverse imports from all start paths. Nearest first. The start paths are not in the result. */
function bfs(graph, starts, depth) {
  const idx = reverseIndex(graph);
  const seen = new Set(starts);
  const out = [];
  let level = Array.from(starts).sort();
  for (let d = 1; d <= depth && level.length > 0; d++) {
    const next = [];
    for (const node of level) {
      for (const importer of idx.get(node) || []) {
        if (seen.has(importer)) continue;
        seen.add(importer);
        out.push({ path: importer, depth: d, via: node });
        next.push(importer);
      }
    }
    level = next.sort();
  }
  return out;
}

/** Files that import `path`, directly or through other files, up to `depth` levels. */
function dependentsOf(graph, path, depth = LIMITS.BLAST_DEPTH) {
  return bfs(graph, [normalizePath(path)], depth);
}

/** Authors of the files under a path or a folder, merged, most changes first. */
function ownersOf(graph, pathOrFolder) {
  const p = normalizePath(pathOrFolder || '').replace(/\/+$/, '');
  if (graph.owners[p]) return graph.owners[p].map((o) => ({ ...o }));
  const prefix = p === '' || p === '.' ? '' : p + '/';
  const counts = new Map();
  for (const file of Object.keys(graph.owners)) {
    if (prefix !== '' && !file.startsWith(prefix)) continue;
    for (const o of graph.owners[file]) counts.set(o.author, (counts.get(o.author) || 0) + o.count);
  }
  return sortedCounts(counts);
}

function levelFor(score) {
  if (score >= 70) return RISK_LEVELS.HIGH;
  if (score >= 35) return RISK_LEVELS.MEDIUM;
  return RISK_LEVELS.LOW;
}

/**
 * Risk score formula (simple sum, capped at 100). Each factor is {name, value, points}.
 *   total dependents          log scale: 45 * log10(1 + n) / log10(101), max 45
 *                             (all files that import the changed files, directly or through other files;
 *                              n=1 gives 7 points, n=10 gives 23, n=100 or more gives 45)
 *   direct dependents         4 points each, max 25
 *   changed files             3 points each, max 15
 *   changed files, no test    8 points each, max 25  (a non-test changed file is "tested" if a test file
 *                                                     is in the changed files or in its own dependents)
 *   changed files, 1 owner    3 points each, max 10  (bus factor: a file with exactly one owner)
 * The factors add up to more than 100, so the total is capped at 100.
 * Floor rule: 100 or more dependents give a score of at least 70 (high). Core hub files often have
 * few direct dependents, so the sum alone can stay in medium (lib/express.js in expressjs/express: 68).
 * Level: low < 35 <= medium < 70 <= high.
 */
function riskFor(graph, changed, dependents, depth) {
  const direct = dependents.filter((d) => d.depth === 1).length;
  const changedHasTest = changed.some((p) => graph.files[p].isTest);
  let untested = 0;
  let singleOwner = 0;
  for (const p of changed) {
    if (!graph.files[p].isTest && !changedHasTest) {
      const own = bfs(graph, [p], depth);
      if (!own.some((d) => graph.files[d.path] && graph.files[d.path].isTest)) untested++;
    }
    const o = graph.owners[p];
    if (o && o.length === 1) singleOwner++;
  }
  const mk = (name, value, per, max) => ({ name, value, points: Math.min(value * per, max) });
  const logPoints = Math.min(45, (45 * Math.log10(1 + dependents.length)) / Math.log10(101));
  const factors = [
    { name: 'total dependents', value: dependents.length, points: Math.round(logPoints * 10) / 10 },
    mk('direct dependents', direct, 4, 25),
    mk('changed files', changed.length, 3, 15),
    mk('changed files without a test', untested, 8, 25),
    mk('changed files with one owner', singleOwner, 3, 10),
  ];
  let score = Math.min(100, Math.round(factors.reduce((s, f) => s + f.points, 0)));
  if (dependents.length >= 100) score = Math.max(score, 70);
  return { score, level: levelFor(score), factors };
}

/**
 * Blast radius of a change: files and/or the files of a Jira issue.
 * @returns {import('../../contracts/graph-schema').BlastRadius}
 */
function blastRadius(graph, { files, issueKey } = {}, depth = LIMITS.BLAST_DEPTH) {
  const input = [];
  if (issueKey && graph.issueFiles[issueKey]) input.push(...graph.issueFiles[issueKey]);
  if (Array.isArray(files)) input.push(...files);
  const unique = Array.from(new Set(input.map(normalizePath)));
  const changed = unique.filter((p) => graph.files[p]);
  const unknown = unique.filter((p) => !graph.files[p]);
  const dependents = bfs(graph, changed, depth);
  const risk = riskFor(graph, changed, dependents, depth);

  const merged = new Map();
  for (const p of changed) {
    for (const o of graph.owners[p] || []) merged.set(o.author, (merged.get(o.author) || 0) + o.count);
  }
  const reviewers = sortedCounts(merged).slice(0, 3);
  const testsToRun = Array.from(
    new Set([...changed, ...dependents.map((d) => d.path)].filter((p) => graph.files[p].isTest))
  ).sort();
  return { changed, unknown, dependents, risk, reviewers, testsToRun };
}

module.exports = { dependentsOf, blastRadius, ownersOf };
