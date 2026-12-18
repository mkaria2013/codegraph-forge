'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { computeMeter } = require('../../src/rovo/meter');

test('meter gives no ratio when the answer names no files (no honest baseline)', () => {
  const m = computeMeter({ answerTokens: 49, data: { procedures: [{ procedure: 'dbo.Group_ReadById' }], tables: [] } }, new Map());
  assert.strictEqual(m.baselineTokens, 0);
  assert.strictEqual(m.ratio, null);
});
