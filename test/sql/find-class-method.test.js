'use strict';
// find matches "Class.Method" on cls + name, also when the id does not contain it (closed generic nodes).
const { test } = require('node:test');
const assert = require('node:assert');
const { createMemoryStore } = require('../../src/sql/memoryStore');
const { PROTOCOL_VERSION } = require('../../contracts/graph-v2');

test('find_method style lookup: Class.Method matches cls + name and ranks the exact class first', async () => {
  const st = createMemoryStore();
  const node = (id, cls) => ({ id, name: 'GetByIdAsync', cls, ns: 'N', layer: 'Repository', kind: 'Method', file: 'f.cs', line: 1, lineEnd: 2, route: null, role: 'closed-generic', summary: null, hash: 'h' + id.length });
  await st.ingestChunk({
    protocol: PROTOCOL_VERSION, uploadId: 'u1', sourceId: 's', index: 0, total: 1,
    meta: { productId: 'p', sourceId: 's' },
    nodes: [
      node('N.Repository<N.ProviderOrganization, System.Guid>.GetByIdAsync(System.Guid)', 'N.ProviderOrganizationRepository'),
      node('N.Repository<N.Organization, System.Guid>.GetByIdAsync(System.Guid)', 'N.OrganizationRepository'),
    ],
    edges: [], commits: [],
  });
  const hits = await st.findNodes('OrganizationRepository.GetByIdAsync');
  assert.strictEqual(hits.length, 2);
  assert.strictEqual(hits[0].cls, 'N.OrganizationRepository');
});
