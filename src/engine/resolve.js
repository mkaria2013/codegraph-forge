'use strict';
const posix = require('path').posix;
const { SUPPORTED_EXTENSIONS } = require('../../contracts/graph-schema');

// A ".js" style spec can point to a TypeScript source file (TypeScript ESM style).
const TS_ALIASES = {
  '.js': ['.ts', '.tsx'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts'],
  '.cjs': ['.cts'],
};

function isRelative(spec) {
  return spec === '.' || spec === '..' || spec.startsWith('./') || spec.startsWith('../');
}

/** Package name of a non-relative spec, or null for node: builtins and other non-package specs. */
function packageName(spec) {
  if (!spec || spec.startsWith('node:') || spec.startsWith('/') || spec.startsWith('#') || spec.includes(':')) {
    return null;
  }
  const parts = spec.split('/');
  if (spec.startsWith('@')) return parts.length >= 2 && parts[1] ? `${parts[0]}/${parts[1]}` : null;
  return parts[0] || null;
}

function toSet(pathSet) {
  return pathSet instanceof Set ? pathSet : new Set(pathSet || []);
}

/**
 * Resolve a relative spec to a repository path.
 * Order: exact, then base + extension, then base/index + extension.
 * Return null for a non-relative spec or an unresolved spec.
 */
function resolveImport(fromPath, spec, pathSet) {
  if (typeof spec !== 'string' || !isRelative(spec)) return null;
  const paths = toSet(pathSet);
  let base = posix.normalize(posix.join(posix.dirname(fromPath), spec));
  base = base.replace(/\/+$/, '');
  if (base === '' || base === '.' || base === '..' || base.startsWith('../')) {
    if (base !== '' && base !== '.') return null;
    base = '';
  }
  const join = (a, b) => (a ? a + b : b);
  const candidates = [];
  if (base) {
    candidates.push(base);
    const ext = posix.extname(base);
    if (TS_ALIASES[ext]) {
      const stem = base.slice(0, -ext.length);
      for (const e of TS_ALIASES[ext]) candidates.push(stem + e);
    }
    for (const e of SUPPORTED_EXTENSIONS) candidates.push(base + e);
  }
  for (const e of SUPPORTED_EXTENSIONS) candidates.push(join(base, '/index' + e).replace(/^\//, ''));
  for (const c of candidates) {
    if (paths.has(c)) return c;
  }
  return null;
}

module.exports = { resolveImport, packageName, isRelative };
