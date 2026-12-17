'use strict';
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { PROTOCOL_VERSION, HEADERS } = require('../../contracts/graph-v2');

const fixture = () => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'mini-graph.json'), 'utf8'));

/** Split the fixture into `n` chunks. Chunk 0 has meta. Nodes, edges and commits are spread over the chunks. */
function makeChunks(graph, n, uploadId, sourceId = 'shop-web') {
  const chunks = [];
  for (let i = 0; i < n; i++) {
    const c = { protocol: PROTOCOL_VERSION, uploadId, sourceId, index: i, total: n, nodes: [], edges: [], commits: [] };
    if (i === 0) c.meta = { ...graph.meta, sourceId };
    chunks.push(c);
  }
  graph.nodes.forEach((x, i) => chunks[i % n].nodes.push(x));
  graph.edges.forEach((x, i) => chunks[i % n].edges.push(x));
  graph.commits.forEach((x, i) => chunks[i % n].commits.push(x));
  return chunks;
}

const sign = (secret, body) => 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');

function signedRequest(secret, chunk) {
  const body = JSON.stringify(chunk);
  return { body, headers: { [HEADERS.SIGNATURE]: [sign(secret, body)] } };
}

module.exports = { fixture, makeChunks, sign, signedRequest };
