'use strict';
/**
 * Token meter. Compares the answer with the files that a code-search agent must read.
 * Forge has no file contents, so the baseline is an estimate:
 *   baselineTokens = sum over the distinct files in the answer of (lines in the file x TOKENS_PER_LINE).
 *   lines in a file = the largest lineEnd of any node in that file (from the graph).
 * The .NET eval of CodeGraph measured 41.1x fewer tokens on 50 prompts. That is a .NET number, not a live number of this app.
 */
const TOKENS_PER_LINE = 10;
const MIN_LINES = 50; // used only when the graph gives no size for a file

/** Collect the distinct file paths in a tool result (keys filePath, file, files, changedFiles). */
function collectFiles(data, out = new Set()) {
  if (Array.isArray(data)) {
    data.forEach((x) => collectFiles(x, out));
  } else if (data && typeof data === 'object') {
    for (const [k, v] of Object.entries(data)) {
      if ((k === 'filePath' || k === 'file') && typeof v === 'string' && v) out.add(v);
      else if ((k === 'files' || k === 'changedFiles') && Array.isArray(v)) v.forEach((f) => typeof f === 'string' && f && out.add(f));
      else collectFiles(v, out);
    }
  }
  return out;
}

/** Largest lineStart per file, found in the answer itself. Used when no line index exists. */
function answerLines(data, map = new Map()) {
  if (Array.isArray(data)) data.forEach((x) => answerLines(x, map));
  else if (data && typeof data === 'object') {
    const f = data.filePath || data.file;
    const l = data.lineEnd || data.lineStart || data.line;
    if (typeof f === 'string' && Number.isFinite(l)) map.set(f, Math.max(map.get(f) || 0, l));
    for (const v of Object.values(data)) if (v && typeof v === 'object') answerLines(v, map);
  }
  return map;
}

/**
 * computeMeter(result, lineIndex?) -> {answerTokens, baselineTokens, ratio, files}
 *   lineIndex: Map file -> lines (optional).
 */
function computeMeter(result, lineIndex) {
  const answerTokens = (result && result.answerTokens) || 0;
  const files = [...collectFiles(result && result.data)];
  const seen = answerLines(result && result.data);
  let baselineTokens = 0;
  for (const f of files) {
    const lines = Math.max((lineIndex && lineIndex.get(f)) || 0, seen.get(f) || 0, MIN_LINES);
    baselineTokens += lines * TOKENS_PER_LINE;
  }
  // No files in the answer means no honest baseline: report no ratio instead of 0.
  const ratio = answerTokens > 0 && baselineTokens > 0 ? Math.round((baselineTokens / answerTokens) * 10) / 10 : null;
  return { answerTokens, baselineTokens, ratio, files: files.length };
}

/** Build a Map file -> max lineEnd from a node list. */
function buildLineIndex(nodes) {
  const map = new Map();
  for (const n of nodes || []) {
    const l = n.lineEnd || n.line || 0;
    if (n.file && l > (map.get(n.file) || 0)) map.set(n.file, l);
  }
  return map;
}

module.exports = { computeMeter, buildLineIndex, collectFiles, TOKENS_PER_LINE, MIN_LINES };
