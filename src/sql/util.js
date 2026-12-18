'use strict';
const crypto = require('crypto');

/** Key for a node id. Node ids can be longer than 255 characters, so rows use this hash. */
const hashId = (id) => crypto.createHash('sha1').update(String(id), 'utf8').digest('hex');

const clampInt = (n, lo, hi, dflt) => {
  const v = Math.floor(Number(n));
  if (!Number.isFinite(v)) return dflt;
  return Math.min(hi, Math.max(lo, v));
};

const trunc = (v, max) => {
  if (v === null || v === undefined) return null;
  const s = String(v);
  return s.length > max ? s.slice(0, max) : s;
};

const intOrNull = (v) => (Number.isInteger(v) && v >= 0 && v <= 2147483647 ? v : null);

/** Normalise one uploaded node to the stored shape. Cuts long fields. */
function normalizeNode(n) {
  return {
    id: String(n.id),
    name: trunc(n.name, 512) || '',
    cls: trunc(n.cls, 512) || '',
    ns: trunc(n.ns, 512) || '',
    layer: trunc(n.layer, 64) || 'Other',
    kind: trunc(n.kind, 64) || '',
    file: trunc(n.file, 4000) || '',
    line: intOrNull(n.line),
    lineEnd: intOrNull(n.lineEnd),
    route: trunc(n.route, 512),
    role: trunc(n.role, 128),
    summary: trunc(n.summary, 8000),
    hash: trunc(n.hash, 128) || '',
  };
}

/** Escape LIKE wildcards so a search text is a literal, case-insensitive substring. */
const likePattern = (text) => '%' + String(text).replace(/[\\%_]/g, (c) => '\\' + c) + '%';

/** Source languages. A source without meta.language is "csharp" (the .NET extractor does not send it). */
const LANGUAGES = ['csharp', 'java'];
const DEFAULT_LANGUAGE = 'csharp';
const languageOf = (meta) => (meta && typeof meta.language === 'string' && LANGUAGES.includes(meta.language) ? meta.language : DEFAULT_LANGUAGE);

module.exports = { LANGUAGES, DEFAULT_LANGUAGE, languageOf, hashId, clampInt, trunc, intOrNull, normalizeNode, likePattern };
