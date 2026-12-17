'use strict';
const { test, before } = require('node:test');
const assert = require('node:assert');
const { init, parseFile, resolveImport } = require('../../src/engine');

before(() => init());

test('parses JS imports, require and dynamic import', () => {
  const src = [
    "import a from './a';",
    "import React from 'react';",
    "import { x } from '@scope/pkg/deep';",
    "import fs from 'node:fs';",
    "const b = require('./b');",
    "const lazy = () => import('./lazy');",
    "const v = require(name);",
    'export function f() {}',
    'export const g = () => 1;',
    'class K {}',
    'export default K;',
  ].join('\n');
  const n = parseFile('src/m.js', src);
  assert.deepStrictEqual(n.imports.sort(), ['./a', './b', './lazy']);
  assert.deepStrictEqual(n.externals, ['@scope/pkg', 'react']);
  const by = Object.fromEntries(n.symbols.map((s) => [s.name, s]));
  assert.strictEqual(by.f.kind, 'function');
  assert.strictEqual(by.f.exported, true);
  assert.strictEqual(by.g.kind, 'function');
  assert.strictEqual(by.K.kind, 'class');
  assert.strictEqual(by.default.exported, true);
  assert.strictEqual(n.loc, 11);
  assert.strictEqual(n.isTest, false);
  assert.strictEqual(n.error, undefined);
});

test('parses export-from and export star', () => {
  const n = parseFile('src/i.js', "export { a } from './a';\nexport * from './b';\nexport * as c from './c';");
  assert.deepStrictEqual(n.imports.sort(), ['./a', './b', './c']);
});

test('parses TypeScript types and interfaces', () => {
  const src = "import type { T } from './t';\nexport interface I { a: number }\ntype Hidden = string;\nexport type P = Hidden;\nenum E { A }\nexport class C<T> { x: T }\nconst z: number = 1;\nexport { z };";
  const n = parseFile('src/x.ts', src);
  assert.deepStrictEqual(n.imports, ['./t']);
  const by = Object.fromEntries(n.symbols.map((s) => [s.name, s]));
  assert.deepStrictEqual([by.I.kind, by.I.exported], ['type', true]);
  assert.deepStrictEqual([by.Hidden.kind, by.Hidden.exported], ['type', false]);
  assert.strictEqual(by.E.exported, false);
  assert.strictEqual(by.z.exported, true);
  assert.strictEqual(by.C.kind, 'class');
});

test('parses JSX and TSX', () => {
  const jsx = parseFile('ui/App.jsx', "import B from './B';\nexport default function App() { return <B x={1} />; }");
  assert.deepStrictEqual(jsx.imports, ['./B']);
  assert.strictEqual(jsx.error, undefined);
  const tsx = parseFile('ui/App.tsx', "import B from './B';\nexport const App = (p: {a: number}) => <B x={p.a} />;");
  assert.strictEqual(tsx.error, undefined);
  assert.deepStrictEqual(tsx.imports, ['./B']);
  assert.strictEqual(tsx.symbols[0].exported, true);
});

test('parses CommonJS exports', () => {
  const n = parseFile('lib.cjs', "exports.a = 1;\nmodule.exports.b = 2;");
  assert.deepStrictEqual(n.symbols.map((s) => s.name).sort(), ['a', 'b']);
});

test('marks test files', () => {
  assert.strictEqual(parseFile('src/__tests__/a.js', '').isTest, true);
  assert.strictEqual(parseFile('src/a.test.ts', '').isTest, true);
  assert.strictEqual(parseFile('src/a.spec.js', '').isTest, true);
  assert.strictEqual(parseFile('src/contest.js', '').isTest, false);
});

test('returns an error node for a parse error and does not throw', () => {
  const n = parseFile('src/bad.js', 'function (((( {{{{');
  assert.ok(typeof n.error === 'string' && n.error.length > 0);
  assert.deepStrictEqual(n.imports, []);
  assert.deepStrictEqual(n.externals, []);
  assert.deepStrictEqual(n.symbols, []);
});

test('resolveImport: exact, extension, index, .js to .ts', () => {
  const set = new Set(['a/b.js', 'a/c.ts', 'a/d/index.ts', 'a/e.tsx', 'f.js', 'a/g.js', 'a/g.ts']);
  assert.strictEqual(resolveImport('a/x.js', './b.js', set), 'a/b.js');
  assert.strictEqual(resolveImport('a/x.js', './b', set), 'a/b.js');
  assert.strictEqual(resolveImport('a/x.ts', './c.js', set), 'a/c.ts');
  assert.strictEqual(resolveImport('a/x.ts', './d', set), 'a/d/index.ts');
  assert.strictEqual(resolveImport('a/x.ts', './e.js', set), 'a/e.tsx');
  assert.strictEqual(resolveImport('a/x.ts', '../f', set), 'f.js');
  assert.strictEqual(resolveImport('a/x.ts', './g.js', set), 'a/g.js');
  assert.strictEqual(resolveImport('a/x.ts', './missing', set), null);
  assert.strictEqual(resolveImport('a/x.ts', '../../outside', set), null);
  assert.strictEqual(resolveImport('a/x.ts', 'react', set), null);
});

test('parseFile resolves imports when it gets a path set', () => {
  const n = parseFile('a/x.ts', "import './c.js'; import './gone'; import 'lodash/fp';", new Set(['a/c.ts']));
  assert.deepStrictEqual(n.imports, ['a/c.ts']);
  assert.deepStrictEqual(n.externals, ['lodash']);
});
