'use strict';
const { SUPPORTED_EXTENSIONS, LIMITS } = require('../../contracts/graph-schema');
const { parseFile } = require('./parse');

const JIRA_KEY = /\b[A-Z][A-Z0-9_]+-\d+\b/g;

function normalizePath(p) {
  return String(p).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

function isSupported(path) {
  const lower = path.toLowerCase();
  return SUPPORTED_EXTENSIONS.some((e) => lower.endsWith(e));
}

function sortedCounts(counts) {
  return Array.from(counts, ([author, count]) => ({ author, count })).sort(
    (a, b) => b.count - a.count || (a.author < b.author ? -1 : a.author > b.author ? 1 : 0)
  );
}

/**
 * Build a RepoGraph.
 * Skipped files: unsupported extension, larger than LIMITS.MAX_FILE_BYTES, or over LIMITS.MAX_FILES.
 * stats.truncated is true if a file was skipped for size or for the file count limit.
 */
function buildGraph({ repo, ref, sources, commits }) {
  const list = Array.isArray(sources) ? sources : [];
  const commitList = Array.isArray(commits) ? commits : [];
  const eligible = [];
  let truncated = false;
  const seenPaths = new Set();
  for (const s of list) {
    const path = normalizePath(s.path);
    const source = typeof s.source === 'string' ? s.source : '';
    if (!isSupported(path) || seenPaths.has(path)) continue;
    if (Buffer.byteLength(source, 'utf8') > LIMITS.MAX_FILE_BYTES) {
      truncated = true;
      continue;
    }
    if (eligible.length >= LIMITS.MAX_FILES) {
      truncated = true;
      continue;
    }
    seenPaths.add(path);
    eligible.push({ path, source });
  }

  const pathSet = new Set(eligible.map((e) => e.path));
  const files = {};
  for (const e of eligible) files[e.path] = parseFile(e.path, e.source, pathSet);

  // owners: commits per author for each file in the graph.
  const ownerCounts = new Map();
  // issueFiles: Jira key -> unique changed paths.
  const issueSets = new Map();
  for (const c of commitList) {
    const changed = Array.from(new Set((c.files || []).map(normalizePath)));
    for (const p of changed) {
      if (!files[p]) continue;
      if (!ownerCounts.has(p)) ownerCounts.set(p, new Map());
      const m = ownerCounts.get(p);
      m.set(c.author, (m.get(c.author) || 0) + 1);
    }
    const keys = new Set(String(c.message || '').match(JIRA_KEY) || []);
    for (const k of keys) {
      if (!issueSets.has(k)) issueSets.set(k, new Set());
      for (const p of changed) issueSets.get(k).add(p);
    }
  }
  const owners = {};
  for (const [p, m] of ownerCounts) owners[p] = sortedCounts(m);
  const issueFiles = {};
  for (const [k, set] of issueSets) issueFiles[k] = Array.from(set);

  return {
    version: 1,
    repo,
    ref,
    indexedAt: new Date().toISOString(),
    files,
    owners,
    issueFiles,
    stats: {
      filesSeen: list.length,
      filesParsed: eligible.length,
      filesSkipped: list.length - eligible.length,
      truncated,
    },
  };
}

module.exports = { buildGraph, normalizePath, sortedCounts };
