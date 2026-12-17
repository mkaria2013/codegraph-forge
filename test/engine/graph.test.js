'use strict';
const { test, before } = require('node:test');
const assert = require('node:assert');
const { LIMITS } = require('../../contracts/graph-schema');
const { init, buildGraph, dependentsOf, blastRadius, ownersOf } = require('../../src/engine');

before(() => init());

const src = (path, source) => ({ path, source });
const commit = (author, message, files) => ({ hash: 'h', author, date: '2026-12-01T00:00:00Z', message, files });

// chain: d -> c -> b -> a (d imports c, and so on). t.test.js imports b. e imports a and d.
function chainSources() {
  return [
    src('src/a.js', 'export const a = 1;'),
    src('src/b.js', "import { a } from './a'; export const b = a;"),
    src('src/c.js', "import { b } from './b'; export const c = b;"),
    src('src/d.js', "import { c } from './c'; export const d = c;"),
    src('src/e.js', "import './a'; import './d'; export const e = 1;"),
    src('src/__tests__/b.test.js', "import { b } from '../b';"),
    src('README.md', '# not code'),
  ];
}

test('buildGraph makes a version 1 graph with resolved imports', () => {
  const g = buildGraph({ repo: 'github:o/n', ref: 'main', sources: chainSources(), commits: [] });
  assert.strictEqual(g.version, 1);
  assert.strictEqual(g.repo, 'github:o/n');
  assert.deepStrictEqual(g.files['src/b.js'].imports, ['src/a.js']);
  assert.deepStrictEqual(g.files['src/__tests__/b.test.js'].imports, ['src/b.js']);
  assert.strictEqual(g.stats.filesSeen, 7);
  assert.strictEqual(g.stats.filesParsed, 6);
  assert.strictEqual(g.stats.filesSkipped, 1);
  assert.strictEqual(g.stats.truncated, false);
});

test('buildGraph respects MAX_FILE_BYTES and MAX_FILES', () => {
  const big = 'x'.repeat(LIMITS.MAX_FILE_BYTES + 1);
  const g1 = buildGraph({ repo: 'r', ref: 'm', sources: [src('a.js', 'let a;'), src('big.js', '//' + big)], commits: [] });
  assert.deepStrictEqual(Object.keys(g1.files), ['a.js']);
  assert.strictEqual(g1.stats.filesSkipped, 1);
  assert.strictEqual(g1.stats.truncated, true);

  const many = [];
  for (let i = 0; i < LIMITS.MAX_FILES + 5; i++) many.push(src(`f${i}.js`, 'let a;'));
  const g2 = buildGraph({ repo: 'r', ref: 'm', sources: many, commits: [] });
  assert.strictEqual(Object.keys(g2.files).length, LIMITS.MAX_FILES);
  assert.strictEqual(g2.stats.filesSkipped, 5);
  assert.strictEqual(g2.stats.truncated, true);
});

test('buildGraph builds owners and issueFiles from commits', () => {
  const commits = [
    commit('Ann', 'PROJ-12 fix a', ['src/a.js', 'src/b.js']),
    commit('Bob', 'PROJ-12 and ABC_1-7 more', ['src/a.js', 'src/a.js', 'gone.js']),
    commit('Bob', 'no key', ['src/a.js']),
    commit('Ann', 'lowercase proj-1 and X-1', ['src/b.js']),
  ];
  const g = buildGraph({ repo: 'r', ref: 'm', sources: chainSources(), commits });
  assert.deepStrictEqual(g.owners['src/a.js'], [{ author: 'Bob', count: 2 }, { author: 'Ann', count: 1 }]);
  assert.strictEqual(g.owners['gone.js'], undefined);
  assert.deepStrictEqual(g.issueFiles['PROJ-12'].sort(), ['gone.js', 'src/a.js', 'src/b.js']);
  assert.deepStrictEqual(g.issueFiles['ABC_1-7'].sort(), ['gone.js', 'src/a.js']);
  assert.strictEqual(g.issueFiles['proj-1'], undefined);
});

test('dependentsOf: nearest first, depth limit, via, no duplicates', () => {
  const g = buildGraph({ repo: 'r', ref: 'm', sources: chainSources(), commits: [] });
  const deps = dependentsOf(g, 'src/a.js');
  assert.deepStrictEqual(deps.map((d) => [d.path, d.depth, d.via]), [
    ['src/b.js', 1, 'src/a.js'],
    ['src/e.js', 1, 'src/a.js'],
    ['src/__tests__/b.test.js', 2, 'src/b.js'],
    ['src/c.js', 2, 'src/b.js'],
    ['src/d.js', 3, 'src/c.js'],
  ]);
  assert.deepStrictEqual(dependentsOf(g, 'src/a.js', 1).map((d) => d.path), ['src/b.js', 'src/e.js']);
  assert.deepStrictEqual(dependentsOf(g, 'nope.js'), []);
});

test('dependentsOf handles import cycles', () => {
  const g = buildGraph({
    repo: 'r', ref: 'm',
    sources: [src('x.js', "import './y';"), src('y.js', "import './x';")],
    commits: [],
  });
  assert.deepStrictEqual(dependentsOf(g, 'x.js').map((d) => d.path), ['y.js']);
});

test('blastRadius: min depth wins across several changed files', () => {
  const g = buildGraph({ repo: 'r', ref: 'm', sources: chainSources(), commits: [] });
  const r = blastRadius(g, { files: ['src/a.js', 'src/c.js', 'missing.js'] });
  assert.deepStrictEqual(r.changed, ['src/a.js', 'src/c.js']);
  assert.deepStrictEqual(r.unknown, ['missing.js']);
  const byPath = Object.fromEntries(r.dependents.map((d) => [d.path, d]));
  assert.strictEqual(byPath['src/d.js'].depth, 1); // direct import of c, not depth 3 from a
  assert.strictEqual(byPath['src/d.js'].via, 'src/c.js');
  assert.strictEqual(byPath['src/c.js'], undefined); // c is a changed file, so it is not a dependent
  assert.deepStrictEqual(r.testsToRun, ['src/__tests__/b.test.js']);
  assert.ok(!r.dependents.some((d) => d.path === 'src/a.js'));
});

test('blastRadius: issueKey uses issueFiles', () => {
  const commits = [commit('Ann', 'PROJ-5 change b', ['src/b.js'])];
  const g = buildGraph({ repo: 'r', ref: 'm', sources: chainSources(), commits });
  const r = blastRadius(g, { issueKey: 'PROJ-5' });
  assert.deepStrictEqual(r.changed, ['src/b.js']);
  assert.deepStrictEqual(r.dependents.map((d) => d.path), ['src/__tests__/b.test.js', 'src/c.js', 'src/d.js', 'src/e.js']);
  assert.deepStrictEqual(r.reviewers, [{ author: 'Ann', count: 1 }]);
  const none = blastRadius(g, { issueKey: 'PROJ-99' });
  assert.deepStrictEqual(none.changed, []);
  assert.strictEqual(none.risk.score, 0);
  assert.strictEqual(none.risk.level, 'low');
});

test('blastRadius: risk levels low, medium, high', () => {
  // low: a leaf file with a test in its dependents and two owners
  const commits = [commit('Ann', 'x', ['leaf.js']), commit('Bob', 'x', ['leaf.js'])];
  const low = buildGraph({
    repo: 'r', ref: 'm', commits,
    sources: [src('leaf.js', 'let a;'), src('leaf.test.js', "import './leaf';")],
  });
  const rl = blastRadius(low, { files: ['leaf.js'] });
  assert.strictEqual(rl.risk.level, 'low');
  assert.ok(rl.risk.score < 35);
  assert.deepStrictEqual(rl.risk.factors.map((f) => f.name).length, 5);
  assert.deepStrictEqual(rl.reviewers.map((r) => r.author), ['Ann', 'Bob']);

  // medium: core file, 5 direct dependents, no test, one owner
  const core = [src('core.js', 'let a;')];
  for (let i = 0; i < 5; i++) core.push(src(`u${i}.js`, "import './core';"));
  const med = buildGraph({ repo: 'r', ref: 'm', sources: core, commits: [commit('Ann', 'x', ['core.js'])] });
  const rm = blastRadius(med, { files: ['core.js'] });
  assert.strictEqual(rm.risk.level, 'medium');
  assert.ok(rm.risk.score >= 35 && rm.risk.score < 70, `score ${rm.risk.score}`);

  // high: many files, many dependents, no tests
  const hs = [];
  for (let i = 0; i < 4; i++) hs.push(src(`c${i}.js`, 'let a;'));
  for (let i = 0; i < 12; i++) hs.push(src(`u${i}.js`, `import './c${i % 4}';`));
  const hi = buildGraph({ repo: 'r', ref: 'm', sources: hs, commits: [] });
  const rh = blastRadius(hi, { files: ['c0.js', 'c1.js', 'c2.js', 'c3.js'] });
  assert.strictEqual(rh.risk.level, 'high');
  assert.ok(rh.risk.score >= 70 && rh.risk.score <= 100, `score ${rh.risk.score}`);
});

test('risk: leaf file with 0 dependents and a test is low', () => {
  const g = buildGraph({
    repo: 'r', ref: 'm', commits: [commit('Ann', 'x', ['leaf.js'])],
    sources: [src('leaf.js', 'let a;'), src('leaf.test.js', 'let t;')],
  });
  const r = blastRadius(g, { files: ['leaf.js', 'leaf.test.js'] });
  assert.strictEqual(r.dependents.length, 0);
  assert.strictEqual(r.risk.level, 'low');
  assert.ok(r.risk.score < 35, `score ${r.risk.score}`);
});

test('risk: core file with 100 dependents, some indirect, is high', () => {
  const s = [src('core.js', 'let a;')];
  for (let i = 0; i < 60; i++) s.push(src(`d${i}.js`, "import './core';"));
  for (let i = 0; i < 45; i++) s.push(src(`i${i}.js`, `import './d${i}';`));
  s.push(src('core.test.js', "import './core';"));
  const g = buildGraph({ repo: 'r', ref: 'm', sources: s, commits: [commit('Ann', 'x', ['core.js'])] });
  const r = blastRadius(g, { files: ['core.js'] });
  assert.ok(r.dependents.length >= 100);
  assert.strictEqual(r.risk.level, 'high');
  assert.ok(r.risk.score >= 70 && r.risk.score <= 100, `score ${r.risk.score}`);
});

test('risk: about 10 dependents is medium', () => {
  const s = [src('core.js', 'let a;'), src('core.test.js', "import './core';")];
  for (let i = 0; i < 4; i++) s.push(src(`d${i}.js`, "import './core';"));
  for (let i = 0; i < 5; i++) s.push(src(`i${i}.js`, `import './d${i % 4}';`));
  const g = buildGraph({ repo: 'r', ref: 'm', sources: s, commits: [commit('Ann', 'x', ['core.js'])] });
  const r = blastRadius(g, { files: ['core.js'] });
  assert.strictEqual(r.dependents.length, 10);
  assert.strictEqual(r.risk.level, 'medium');
  assert.ok(r.risk.score >= 35 && r.risk.score < 70, `score ${r.risk.score}`);
});

test('ownersOf: file and folder', () => {
  const commits = [
    commit('Ann', 'm', ['src/a.js', 'lib/z.js']),
    commit('Ann', 'm', ['src/b.js']),
    commit('Bob', 'm', ['src/b.js', 'src/a.js']),
    commit('Bob', 'm', ['src/b.js']),
  ];
  const g = buildGraph({
    repo: 'r', ref: 'm', commits,
    sources: [src('src/a.js', 'let a;'), src('src/b.js', 'let b;'), src('lib/z.js', 'let z;'), src('srcx/q.js', 'let q;')],
  });
  assert.deepStrictEqual(ownersOf(g, 'src/a.js'), [{ author: 'Ann', count: 1 }, { author: 'Bob', count: 1 }]);
  assert.deepStrictEqual(ownersOf(g, 'src'), [{ author: 'Bob', count: 3 }, { author: 'Ann', count: 2 }]);
  assert.deepStrictEqual(ownersOf(g, 'src/'), ownersOf(g, 'src'));
  assert.deepStrictEqual(ownersOf(g, 'nothing'), []);
});
