'use strict';
// A large issue impact is made shorter until it is within the token budget. Counts stay true.
const { test } = require('node:test');
const assert = require('node:assert');
const { withTokens } = require('../../src/tools/issueImpact');

const member = (i, layer) => ({ name: 'method' + i, className: 'VeryLongClassNameForJavaProjects' + i, layer, filePath: 'module/src/main/java/org/example/project/some/deep/pkg/VeryLongClassNameForJavaProjects' + i + '.java', lineStart: i, depth: 1 });
const big = () => ({
  issueKey: 'BIG-1', state: 'ok',
  commits: Array.from({ length: 20 }, (_, i) => ({ sha: 'a'.repeat(40), author: 'Dev ' + i, date: '2026-01-01T00:00:00Z', message: 'm'.repeat(180), sourceId: 's' })),
  commitsTotal: 40,
  changed: Array.from({ length: 15 }, (_, i) => ({ ...member(i, 'Service'), methodId: 'org.example.project.some.deep.pkg.Cls' + i + '.method(' + 'java.lang.String,'.repeat(12) + 'int)', sourceId: 's' })),
  changedTotal: 80,
  path: ['Api', 'Service', 'Manager', 'Repository', 'Model', 'Other'].map((layer) => ({ layer, count: 50, more: 40, members: Array.from({ length: 10 }, (_, i) => member(i, layer)) })),
  tables: [], tablesTotal: 0, risk: { score: 90, level: 'high', reasons: [] }, reviewers: [],
  stats: { dependents: 300, directCallers: 50, layersCrossed: 6, testsCovering: 10 }, answerTokens: 0,
});

test('issue impact above the budget is shortened; counts and totals stay', () => {
  const before = withTokens({ ...big(), path: undefined, changed: [], commits: [] }); // no path: nothing to shorten, no crash
  assert.ok(before.answerTokens > 0);
  const out = withTokens(big());
  assert.ok(out.answerTokens <= 6500, String(out.answerTokens));
  for (const l of out.path) { assert.strictEqual(l.count, 50); assert.strictEqual(l.more, l.count - l.members.length); assert.ok(l.members.length >= 2); }
  assert.strictEqual(out.changedTotal, 80);
  assert.strictEqual(out.commitsTotal, 40);
});

test('issue impact within the budget is not changed', () => {
  const small = big(); small.path = small.path.slice(0, 1); small.commits = small.commits.slice(0, 2); small.changed = small.changed.slice(0, 2);
  const copy = JSON.parse(JSON.stringify(small));
  const out = withTokens(small);
  copy.answerTokens = out.answerTokens;
  assert.deepStrictEqual(out, copy);
});
