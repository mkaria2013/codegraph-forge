const test = require('node:test');
const assert = require('node:assert/strict');
const { createActions, readIssueKey, splitPaths } = require('../../src/rovo/actions');

const graph = { files: { 'src/a.js': {}, 'src/b.js': {} }, issueFiles: { 'CG-1': ['src/a.js'] } };
const fakeEngine = {
  blastRadius: (g, { issueKey, files }) => {
    const changed = [...(g.issueFiles[issueKey] || []), ...files].filter((p) => g.files[p]);
    const unknown = files.filter((p) => !g.files[p]);
    return {
      changed,
      unknown,
      dependents: changed.length ? [{ path: 'src/b.js', depth: 1, via: 'src/a.js' }] : [],
      risk: { score: 42, level: 'medium', factors: [] },
      reviewers: changed.length ? [{ author: 'Asha', count: 3 }] : [],
      testsToRun: [],
    };
  },
  dependentsOf: () => [{ path: 'src/b.js', depth: 1, via: 'src/a.js' }],
  ownersOf: (g, p) => (p.startsWith('src') ? [{ author: 'Asha', count: 3 }] : []),
};
const loaded = async () => ({ graph, repo: 'bitbucket:acme/shop' });
const actions = createActions({ loadGraph: loaded, engine: fakeEngine });

test('readIssueKey reads the input, then the Jira context', () => {
  assert.equal(readIssueKey({ issueKey: ' cg-1 ' }), 'CG-1');
  assert.equal(readIssueKey({ context: { jira: { issueKey: 'CG-2' } } }), 'CG-2');
  assert.equal(readIssueKey({}), '');
});

test('splitPaths removes ./ and blanks', () => {
  assert.deepEqual(splitPaths('./src/a.js, src/b.js,,'), ['src/a.js', 'src/b.js']);
});

test('getBlastRadius by issue key gives risk and reviewers', async () => {
  const r = await actions.getBlastRadius({ issueKey: 'CG-1' });
  assert.equal(r.ok, true);
  assert.match(r.message, /Risk MEDIUM \(42\/100\)/);
  assert.match(r.message, /Asha/);
  assert.deepEqual(r.changedFiles, ['src/a.js']);
});

test('getBlastRadius with no input asks for input', async () => {
  const r = await actions.getBlastRadius({});
  assert.equal(r.ok, false);
});

test('getBlastRadius with an unknown issue says so, not a guess', async () => {
  const r = await actions.getBlastRadius({ issueKey: 'CG-99' });
  assert.equal(r.ok, true);
  assert.match(r.message, /No indexed commit names CG-99/);
  assert.equal(r.risk, undefined);
});

test('findDependents rejects a file that is not in the graph', async () => {
  const r = await actions.findDependents({ file: 'nope.js' });
  assert.equal(r.ok, false);
  const ok = await actions.findDependents({ file: 'src/a.js' });
  assert.equal(ok.dependents.length, 1);
});

test('findOwners lists owners', async () => {
  const r = await actions.findOwners({ path: 'src/' });
  assert.match(r.message, /Asha \(3\)/);
});

test('all actions say how to index when there is no graph', async () => {
  const empty = createActions({ loadGraph: async () => null, engine: fakeEngine });
  for (const fn of [empty.getBlastRadius, empty.findDependents, empty.findOwners]) {
    const r = await fn({ issueKey: 'CG-1', file: 'src/a.js', path: 'src' });
    assert.equal(r.ok, false);
    assert.match(r.message, /Index now/);
  }
});
