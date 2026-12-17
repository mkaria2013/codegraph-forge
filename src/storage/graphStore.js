'use strict';
const { KEYS, LIMITS } = require('../../contracts/graph-schema');

/** Split a string into pieces whose UTF-8 size is at most maxBytes. Never cut inside a character. */
function splitByBytes(text, maxBytes) {
  const buf = Buffer.from(text, 'utf8');
  const parts = [];
  let start = 0;
  while (start < buf.length) {
    let end = Math.min(start + maxBytes, buf.length);
    if (end < buf.length) {
      // Move back while the byte at `end` is a continuation byte (10xxxxxx).
      while (end > start && (buf[end] & 0xc0) === 0x80) end--;
    }
    parts.push(buf.slice(start, end).toString('utf8'));
    start = end;
  }
  return parts;
}

/**
 * @param {{get:Function,set:Function,delete:Function}} kvs
 * @param {{chunkBytes?:number}} [options]  chunkBytes is for tests only.
 */
function createGraphStore(kvs, options = {}) {
  // Keep a margin below KVS_CHUNK_BYTES so that one stored value is always smaller than the limit.
  const chunkBytes = options.chunkBytes || LIMITS.KVS_CHUNK_BYTES - 1024;

  async function readJson(key, fallback) {
    const v = await kvs.get(key);
    return v === undefined || v === null ? fallback : v;
  }

  return {
    async saveGraph(graph) {
      const repo = graph.repo;
      const oldMeta = await kvs.get(KEYS.graphMeta(repo));
      const chunks = splitByBytes(JSON.stringify(graph), chunkBytes);
      if (chunks.length === 0) chunks.push('');
      for (let i = 0; i < chunks.length; i++) await kvs.set(KEYS.graphChunk(repo, i), chunks[i]);
      await kvs.set(KEYS.graphMeta(repo), {
        chunks: chunks.length,
        indexedAt: graph.indexedAt,
        stats: graph.stats,
        ref: graph.ref,
      });
      const oldCount = oldMeta && typeof oldMeta.chunks === 'number' ? oldMeta.chunks : 0;
      for (let i = chunks.length; i < oldCount; i++) await kvs.delete(KEYS.graphChunk(repo, i));
      return { chunks: chunks.length };
    },

    async loadGraph(repo) {
      const meta = await kvs.get(KEYS.graphMeta(repo));
      if (!meta) return null;
      const parts = [];
      for (let i = 0; i < meta.chunks; i++) {
        const part = await kvs.get(KEYS.graphChunk(repo, i));
        if (typeof part !== 'string') return null; // incomplete graph: treat as not indexed
        parts.push(part);
      }
      return JSON.parse(parts.join(''));
    },

    getConfig: () => readJson(KEYS.config, null),
    setConfig: (cfg) => kvs.set(KEYS.config, cfg),
    getStatus: () => readJson(KEYS.indexStatus, { state: 'idle' }),
    setStatus: (s) => kvs.set(KEYS.indexStatus, s),
    getMeta: (repo) => readJson(KEYS.graphMeta(repo), null),
  };
}

module.exports = { createGraphStore, splitByBytes };
