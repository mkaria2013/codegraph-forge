'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHandlers, ACTIONS, readIssueKey } = require('../../src/rovo/handlers');
const { computeMeter, buildLineIndex, TOKENS_PER_LINE, MIN_LINES } = require('../../src/rovo/meter');

const calls = [];
const fake = (name) => async (args) => {
  calls.push([name, args]);
  return { success: true, data: [{ filePath: 'a.cs', lineStart: 10 }, { filePath: 'a.cs', lineStart: 20 }, { filePath: 'b.cs', lineStart: 5 }], error: null, answerTokens: 100 };
};
const tools = Object.fromEntries(Object.values(ACTIONS).map((s) => [s.tool, fake(s.tool)]));
const h = createHandlers(tools);

test('there are 11 handlers with unique export names', () => {
  assert.equal(Object.keys(h).length, 11);
  assert.equal(new Set(Object.values(ACTIONS).map((s) => s.handler)).size, 11);
  for (const s of Object.values(ACTIONS)) assert.ok(s.args.some(([n]) => n === 'product_id'), s.tool);
});

test('depth string becomes a number; blanks are dropped', async () => {
  calls.length = 0;
  await h['get-callers']({ method_id: ' M ', depth: '3', source_id: '', context: { x: 1 } });
  assert.deepEqual(calls[0], ['get_callers', { method_id: 'M', depth: 3 }]);
});

test('a bad depth gives a clear error and no tool call', async () => {
  calls.length = 0;
  const r = await h['get-callees']({ method_id: 'M', depth: 'deep' });
  assert.equal(r.success, false);
  assert.match(r.error, /depth must be a whole number/);
  assert.equal(calls.length, 0);
});

test('issue key: payload, then context', async () => {
  assert.equal(readIssueKey({ issue_key: 'cg-1' }), 'CG-1');
  assert.equal(readIssueKey({ context: { jira: { issueKey: 'cg-2' } } }), 'CG-2');
  assert.equal(readIssueKey({ context: { issueKey: 'cg-3' } }), 'CG-3');
  calls.length = 0;
  await h['get-issue-impact']({ context: { jira: { issueKey: 'CG-4' } } });
  assert.deepEqual(calls[0], ['get_issue_impact', { issue_key: 'CG-4' }]);
});

test('unknown tool gives a clear error', async () => {
  const r = await createHandlers({})['find-method']({ name_or_partial: 'x' });
  assert.equal(r.success, false);
  assert.match(r.error, /find_method is not available/);
});

test('meter math: distinct files, 10 tokens per line, ratio with 1 decimal', () => {
  const m = computeMeter({ success: true, answerTokens: 100, data: [{ filePath: 'a.cs', lineStart: 10 }, { filePath: 'a.cs', lineStart: 20 }, { filePath: 'b.cs', lineStart: 5 }] }, new Map([['a.cs', 200]]));
  assert.equal(m.files, 2);
  assert.equal(m.baselineTokens, 200 * TOKENS_PER_LINE + MIN_LINES * TOKENS_PER_LINE);
  assert.equal(m.ratio, 25);
  assert.equal(computeMeter({ answerTokens: 3, data: [{ file: 'x' }] }).ratio, Math.round(((MIN_LINES * 10) / 3) * 10) / 10);
});

test('handler adds meter, uses the line index from the store', async () => {
  const store = { getAllActiveNodes: async () => [{ file: 'a.cs', line: 1, lineEnd: 300 }] };
  const r = await createHandlers(tools, { store })['find-method']({ name_or_partial: 'x' });
  assert.equal(r.meter.answerTokens, 100);
  assert.equal(r.meter.baselineTokens, 3000 + 500);
  assert.equal(r.meter.ratio, 35);
  assert.deepEqual([...buildLineIndex([{ file: 'f', lineEnd: 4 }, { file: 'f', line: 9 }])], [['f', 9]]);
});
