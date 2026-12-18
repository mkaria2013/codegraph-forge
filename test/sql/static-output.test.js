'use strict';
// The upload web trigger is static (Runs on Atlassian): every reply maps to one fixed output key in manifest.yml.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('yaml');
const { toOutputKey, OUTPUT_KEYS } = require('../../src/sql/ingest');

const body = (o) => JSON.stringify(o);

test('toOutputKey maps each handleUpload reply to a fixed output', () => {
  assert.strictEqual(toOutputKey({ statusCode: 200, body: body({ ok: true, activated: false }) }), 'accepted');
  assert.strictEqual(toOutputKey({ statusCode: 200, body: body({ ok: true, activated: true }) }), 'activated');
  assert.strictEqual(toOutputKey({ statusCode: 400, body: body({ ok: false }) }), 'invalid-chunk');
  assert.strictEqual(toOutputKey({ statusCode: 401, body: '' }), 'unauthorized');
  assert.strictEqual(toOutputKey({ statusCode: 413, body: '' }), 'too-large');
  assert.strictEqual(toOutputKey({ statusCode: 500, body: '' }), 'server-error');
  assert.strictEqual(toOutputKey(undefined), 'server-error');
});

test('manifest defines a static output for every key, with the expected status codes', () => {
  const m = yaml.parse(fs.readFileSync(path.join(__dirname, '../../manifest.yml'), 'utf8'));
  const wt = m.modules.webtrigger.find((w) => w.key === 'codegraph-upload');
  assert.strictEqual(wt.response.type, 'static');
  const byKey = Object.fromEntries(wt.response.outputs.map((o) => [o.key, o]));
  for (const k of Object.values(OUTPUT_KEYS)) assert.ok(byKey[k], `missing output ${k}`);
  assert.deepStrictEqual(Object.fromEntries(Object.values(OUTPUT_KEYS).map((k) => [k, byKey[k].statusCode])),
    { accepted: 200, activated: 200, 'invalid-chunk': 400, unauthorized: 401, 'too-large': 413, 'server-error': 500 });
  for (const o of wt.response.outputs) JSON.parse(o.body); // every body is valid JSON for the client log
});
