'use strict';
/**
 * Upload handler logic for the web trigger `codegraph-upload`. See docs/PROTOCOL.md.
 * handleUpload(request, {store, getSecret}) -> {statusCode, headers, body}
 *   request   Forge web trigger request: {body: string, headers: {name: string|string[]}, isBase64Encoded?}
 *   store     A store from forgeSqlStore.js or memoryStore.js
 *   getSecret async () -> string | null/undefined. The upload secret.
 * The secret and the signature are never logged and never put in a response.
 */
const crypto = require('crypto');
const { PROTOCOL_VERSION, EDGE_TYPES, LIMITS, HEADERS } = require('../../contracts/graph-v2');
const { LANGUAGES } = require('./util');

const JSON_HEADERS = { 'Content-Type': ['application/json'] };
const reply = (statusCode, obj) => ({ statusCode, headers: JSON_HEADERS, body: JSON.stringify(obj) });
const fail = (statusCode, error) => reply(statusCode, { ok: false, received: 0, total: 0, activated: false, error });

function header(headers, name) {
  if (!headers) return undefined;
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === name) {
      const v = headers[k];
      return Array.isArray(v) ? v[0] : v;
    }
  }
  return undefined;
}

/** True when the signature header matches "sha256=" + hex(HMAC-SHA256(secret, rawBody)). Constant-time compare. */
function verifySignature(secret, rawBody, headerValue) {
  if (!secret || typeof headerValue !== 'string') return false;
  const expected = Buffer.from(crypto.createHmac('sha256', secret).update(rawBody).digest('hex'), 'utf8');
  const given = Buffer.from(headerValue.trim().replace(/^sha256=/i, '').toLowerCase(), 'utf8');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

const isStr = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/** Returns an error text, or null when the chunk shape is valid. */
function validateChunk(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return 'body must be a JSON object';
  if (c.protocol !== PROTOCOL_VERSION) return `protocol must be ${PROTOCOL_VERSION}`;
  if (typeof c.uploadId !== 'string' || !ID_RE.test(c.uploadId)) return 'uploadId must be 8 to 64 characters of A-Z a-z 0-9 _ -';
  if (!isStr(c.sourceId, 190)) return 'sourceId is required (at most 190 characters)';
  if (!Number.isInteger(c.total) || c.total < 1 || c.total > LIMITS.MAX_CHUNKS) return `total must be an integer from 1 to ${LIMITS.MAX_CHUNKS}`;
  if (!Number.isInteger(c.index) || c.index < 0 || c.index >= c.total) return 'index must be an integer from 0 to total-1';
  if (c.index === 0) {
    const m = c.meta;
    if (!m || typeof m !== 'object') return 'chunk 0 needs meta';
    if (!isStr(m.productId, 190)) return 'meta.productId is required (at most 190 characters)';
    if (m.sourceId !== undefined && m.sourceId !== c.sourceId) return 'meta.sourceId must equal sourceId';
    if (m.language !== undefined && m.language !== null && !LANGUAGES.includes(m.language)) return `meta.language must be one of: ${LANGUAGES.join(', ')}`;
  }
  for (const key of ['nodes', 'edges', 'commits']) if (c[key] !== undefined && !Array.isArray(c[key])) return `${key} must be an array`;
  for (const n of c.nodes || []) {
    if (!n || typeof n !== 'object' || !isStr(n.id, 20000)) return 'every node needs a string id';
    if (typeof n.name !== 'string' || typeof n.layer !== 'string') return 'every node needs name and layer';
  }
  for (const e of c.edges || []) {
    if (!e || !isStr(e.from, 20000) || !isStr(e.to, 20000)) return 'every edge needs from and to';
    if (!EDGE_TYPES.includes(e.type)) return 'unknown edge type';
  }
  for (const m of c.commits || []) {
    if (!m || !isStr(m.sha, 64)) return 'every commit needs a sha';
    for (const f of ['issueKeys', 'files', 'methods']) if (m[f] !== undefined && !Array.isArray(m[f])) return `commit ${f} must be an array`;
  }
  return null;
}

async function handleUpload(request, { store, getSecret }) {
  try {
    const raw = request && typeof request.body === 'string' ? request.body : '';
    const bytes = request && request.isBase64Encoded ? Buffer.from(raw, 'base64') : Buffer.from(raw, 'utf8');
    if (bytes.length > LIMITS.MAX_CHUNK_BYTES) return fail(413, 'body too large');

    const secret = await getSecret();
    if (!verifySignature(secret, bytes, header(request && request.headers, HEADERS.SIGNATURE))) return fail(401, 'unauthorized');

    let chunk;
    try { chunk = JSON.parse(bytes.toString('utf8')); } catch (e) { return fail(400, 'body is not valid JSON'); }
    const problem = validateChunk(chunk);
    if (problem) return fail(400, problem);

    const res = await store.ingestChunk(chunk);
    return reply(res.ok ? 200 : 400, res);
  } catch (e) {
    console.error('upload failed:', e && (e.code || e.name), e && e.message ? String(e.message).slice(0, 300) : '');
    return fail(500, 'server error'); // The message is not returned, so no internal detail leaks.
  }
}

/**
 * Static web trigger outputs (Runs on Atlassian: no data egress). The manifest defines each key with a fixed body.
 * toOutputKey(reply) maps a handleUpload reply to one key. The client checks only the status and "activated".
 */
const OUTPUT_KEYS = { accepted: 'accepted', activated: 'activated', invalid: 'invalid-chunk', unauthorized: 'unauthorized', tooLarge: 'too-large', error: 'server-error' };
function toOutputKey(reply) {
  const code = reply && reply.statusCode;
  if (code === 200) {
    let activated = false;
    try { activated = JSON.parse(reply.body).activated === true; } catch (e) { activated = false; }
    return activated ? OUTPUT_KEYS.activated : OUTPUT_KEYS.accepted;
  }
  if (code === 401) return OUTPUT_KEYS.unauthorized;
  if (code === 413) return OUTPUT_KEYS.tooLarge;
  if (code === 400) return OUTPUT_KEYS.invalid;
  return OUTPUT_KEYS.error;
}

module.exports = { handleUpload, verifySignature, validateChunk, toOutputKey, OUTPUT_KEYS };
