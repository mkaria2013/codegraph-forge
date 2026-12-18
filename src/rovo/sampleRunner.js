'use strict';
/** Helper for scripts: load the sample graph in the memory store and run routed questions through the handlers. */
const path = require('path');
const { createMemoryStore } = require('../sql/memoryStore');
const { createTools } = require('../tools');
const { createHandlers } = require('./handlers');

async function load() {
  const g = require(path.join(__dirname, '..', 'sample', 'eshop-graph.json'));
  const store = createMemoryStore();
  await store.ingestChunk({ protocol: 1, uploadId: 'meter', sourceId: g.meta.sourceId, index: 0, total: 1, meta: g.meta, nodes: g.nodes, edges: g.edges, commits: g.commits });
  const tools = createTools(store, {});
  return { store, tools, handlers: createHandlers(tools, { store }) };
}

/** Find the methodId whose "Class.Method" matches. Same step as the agent: find-method first. */
async function resolveId(handlers, dotted) {
  const name = dotted.split('.').pop();
  const cls = dotted.split('.').slice(-2, -1)[0];
  const r = await handlers['find-method']({ name_or_partial: dotted });
  const hits = (r.data || []).filter((h) => h.methodId.includes(`.${cls}.${name}`) && !h.methodId.includes('Tests'));
  const pick = hits.find((h) => h.layer !== 'Test') || hits[0];
  return pick ? pick.methodId : null;
}

module.exports = { load, resolveId };
