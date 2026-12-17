const test = require('node:test');
const assert = require('node:assert');
const { KEYS } = require('../../contracts/graph-schema');

// Same pattern that Forge KVS uses to check keys.
const FORGE_KEY = /^(?!\s+$)[a-zA-Z0-9:._\s-#]+$/;

test('graph keys are valid Forge KVS keys for GitHub and Bitbucket repo ids', () => {
  for (const repo of ['github:expressjs/express', 'bitbucket:atlassian/atlassian-connect-js', 'github:a.b/c_d-e']) {
    assert.match(KEYS.graphMeta(repo), FORGE_KEY);
    assert.match(KEYS.graphChunk(repo, 3), FORGE_KEY);
  }
  assert.match(KEYS.config, FORGE_KEY);
  assert.match(KEYS.indexStatus, FORGE_KEY);
});

test('different repos get different keys', () => {
  assert.notStrictEqual(KEYS.graphMeta('github:a/bc'), KEYS.graphMeta('github:ab/c'));
});
