'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseRepoUrl, fetchSources, fetchCommits } = require('../../src/source/repoSource');
const { LIMITS } = require('../../contracts/graph-schema');
const { buildTarGz, res } = require('./tarHelper');

test('parseRepoUrl accepts Bitbucket and GitHub URLs', () => {
  assert.deepStrictEqual(parseRepoUrl('https://bitbucket.org/atlassian/atlassian-connect-js'), {
    provider: 'bitbucket', owner: 'atlassian', name: 'atlassian-connect-js', repo: 'bitbucket:atlassian/atlassian-connect-js',
  });
  assert.strictEqual(parseRepoUrl('https://github.com/expressjs/express.git').repo, 'github:expressjs/express');
  assert.strictEqual(parseRepoUrl('https://github.com/a/b/tree/main/src').repo, 'github:a/b');
  assert.strictEqual(parseRepoUrl('https://bitbucket.org/ws/rp/src/main/').name, 'rp');
});

test('parseRepoUrl rejects other URLs', () => {
  for (const u of ['', null, 'not a url', 'http://github.com/a/b', 'https://gitlab.com/a/b', 'https://github.com/a', 'https://github.com/']) {
    assert.throws(() => parseRepoUrl(u), /repository URL is not valid/);
  }
});

const entries = [
  { name: 'repo-abc/', type: '5' },
  { name: 'repo-abc/src/a.js', content: 'import b from "./b";\n' },
  { name: 'repo-abc/src/b.ts', content: 'export const b = 1;\n' },
  { name: 'repo-abc/README.md', content: '# hi' },
  { name: 'repo-abc/node_modules/x/index.js', content: 'x' },
  { name: 'repo-abc/dist/out.js', content: 'x' },
  { name: 'repo-abc/src/app.min.js', content: 'x' },
  { name: 'repo-abc/src/types.d.ts', content: 'x' },
  { name: 'repo-abc/src/link.js', type: '2' },
  { name: 'repo-abc/big.js', content: 'a'.repeat(LIMITS.MAX_FILE_BYTES + 1) },
  { name: 'pax_global_header', type: 'g', content: '' },
];

function archiveFetch(tgz, calls = []) {
  return async (url) => {
    calls.push(url);
    if (url.startsWith('https://api.')) return res({ mainbranch: { name: 'develop' }, default_branch: 'trunk' });
    return res(tgz);
  };
}

test('fetchSources reads, strips the root and filters', async () => {
  const calls = [];
  const out = await fetchSources('https://bitbucket.org/ws/repo', 'main', archiveFetch(buildTarGz(entries), calls));
  assert.deepStrictEqual(out.sources.map((s) => s.path).sort(), ['src/a.js', 'src/b.ts']);
  assert.strictEqual(out.sources[0].source.length > 0, true);
  assert.strictEqual(out.stats.ref, 'main');
  assert.strictEqual(out.stats.filesKept, 2);
  assert.strictEqual(out.stats.truncated, false);
  assert.strictEqual(out.stats.filesSeen, out.stats.filesKept + out.stats.filesSkipped);
  assert.deepStrictEqual(calls, ['https://bitbucket.org/ws/repo/get/main.tar.gz']);
});

test('fetchSources uses the GitHub URL and the default branch', async () => {
  const calls = [];
  const out = await fetchSources('https://github.com/o/r', '', archiveFetch(buildTarGz(entries), calls));
  assert.strictEqual(out.stats.ref, 'trunk');
  assert.strictEqual(calls[1], 'https://codeload.github.com/o/r/tar.gz/trunk');
});

test('fetchSources falls back to HEAD when the branch call fails', async () => {
  const calls = [];
  const tgz = buildTarGz(entries);
  const f = async (url) => { calls.push(url); return url.startsWith('https://api.') ? res({}, { status: 404 }) : res(tgz); };
  const out = await fetchSources('https://bitbucket.org/ws/repo', '', f);
  assert.strictEqual(out.stats.ref, 'HEAD');
  assert.strictEqual(calls[1], 'https://bitbucket.org/ws/repo/get/HEAD.tar.gz');
});

test('fetchSources reads ustar prefix, pax and GNU long paths', async () => {
  const long = 'repo-abc/' + 'deep/'.repeat(30) + 'file.js';
  const tgz = buildTarGz([
    { name: 'file.js', prefix: 'repo-abc/pre/fix', content: 'a' },
    { name: 'PaxTrunc', pax: long, content: 'b' },
    { name: 'GnuTrunc', gnu: long.replace('file.js', 'gnu.js'), content: 'c' },
  ]);
  const out = await fetchSources('https://github.com/o/r', 'm', archiveFetch(tgz));
  const paths = out.sources.map((s) => s.path);
  assert.ok(paths.includes('pre/fix/file.js'));
  assert.ok(paths.includes(long.slice(long.indexOf('/') + 1)));
  assert.ok(paths.includes(long.replace('file.js', 'gnu.js').slice(long.indexOf('/') + 1)));
  assert.strictEqual(out.sources.find((s) => s.path.endsWith('gnu.js')).source, 'c');
});

test('fetchSources stops at MAX_FILES and sets truncated', async () => {
  const many = [];
  for (let i = 0; i < LIMITS.MAX_FILES + 5; i++) many.push({ name: `r/f${i}.js`, content: 'x' });
  const out = await fetchSources('https://github.com/o/r', 'm', archiveFetch(buildTarGz(many)));
  assert.strictEqual(out.sources.length, LIMITS.MAX_FILES);
  assert.strictEqual(out.stats.truncated, true);
});

test('fetchSources refuses a large archive and a failed download', async () => {
  const big = async () => res(Buffer.alloc(10), { headers: { 'content-length': String(LIMITS.MAX_ARCHIVE_BYTES + 1) } });
  await assert.rejects(fetchSources('https://github.com/o/r', 'm', big), /larger than/);
  const nf = async () => res(null, { status: 404 });
  await assert.rejects(fetchSources('https://github.com/o/r', 'm', nf), /status 404/);
});

test('fetchCommits (Bitbucket) pages, picks Jira-key commits first, reads diffstat', async () => {
  const calls = [];
  const mk = (i, msg) => ({ hash: `h${i}`, date: '2026-12-01T00:00:00Z', message: msg, author: i % 2 ? { user: { display_name: 'Ann' } } : { raw: 'Bob Builder <b@x.io>' } });
  const page1 = { values: Array.from({ length: 50 }, (_, i) => mk(i, i === 49 ? 'SCRUM-12 fix' : 'work')), next: 'https://api.bitbucket.org/2.0/repositories/ws/rp/commits/main?pagelen=50&page=2' };
  const page2 = { values: [mk(50, 'last')] };
  const f = async (url) => {
    calls.push(url);
    if (url.includes('/diffstat/')) {
      return res({ values: [{ new: { path: `p-${url.split('/diffstat/')[1].split('?')[0]}.js` } }, { new: null, old: { path: 'gone.js' } }] });
    }
    return res(url.includes('page=2') ? page2 : page1);
  };
  const out = await fetchCommits('https://bitbucket.org/ws/rp', 'main', f);
  assert.strictEqual(out.length, 51);
  assert.strictEqual(out[0].author, 'Bob Builder');
  assert.strictEqual(out[1].author, 'Ann');
  assert.deepStrictEqual(out[49].files, ['p-h49.js', 'gone.js']);
  assert.strictEqual(calls.filter((u) => u.includes('/diffstat/')).length, 40);
  assert.strictEqual(out[50].files.length, 0); // not in the newest 40 after the keyed one
  assert.ok(calls[0].includes('/commits/main?pagelen=50'));
});

test('fetchCommits (Bitbucket) returns commits when detail calls are rate limited', async () => {
  const f = async (url) => {
    if (url.includes('/diffstat/')) return res({}, { status: 429 });
    return res({ values: [{ hash: 'a', message: 'x', date: 'd', author: { raw: 'Zed' } }] });
  };
  const out = await fetchCommits('https://bitbucket.org/ws/rp', 'main', f);
  assert.deepStrictEqual(out, [{ hash: 'a', author: 'Zed', date: 'd', message: 'x', files: [] }]);
});

test('fetchCommits (GitHub) reads the list and at most 20 details', async () => {
  const calls = [];
  const list = Array.from({ length: 30 }, (_, i) => ({ sha: `s${i}`, commit: { message: 'm' + i, author: { name: 'Cy', date: '2026-01-01T00:00:00Z' } } }));
  const f = async (url) => {
    calls.push(url);
    if (url.includes('/commits?')) return res(list);
    return res({ files: [{ filename: 'src/x.js' }] });
  };
  const out = await fetchCommits('https://github.com/o/r', 'main', f);
  assert.strictEqual(out.length, 30);
  assert.strictEqual(calls.length, 21);
  assert.deepStrictEqual(out[0].files, ['src/x.js']);
  assert.deepStrictEqual(out[25].files, []);
  assert.strictEqual(out[0].author, 'Cy');
});

test('fetchCommits (GitHub) returns an empty list on rate limit, does not throw on detail 403', async () => {
  const f403 = async () => res({}, { status: 403 });
  assert.deepStrictEqual(await fetchCommits('https://github.com/o/r', 'main', f403), []);
});

test('token: header is sent for GitHub and Bitbucket when a token is given', async () => {
  const tgz = buildTarGz(entries);
  const seen = [];
  const f = async (url, opts) => {
    seen.push({ url, auth: opts && opts.headers && opts.headers.Authorization });
    if (url.startsWith('https://api.github.com/repos/o/r/commits?')) return res([]);
    if (url.startsWith('https://api.')) return res({ default_branch: 'main', mainbranch: { name: 'main' } });
    return res(tgz);
  };
  await fetchSources('https://github.com/o/r', '', f, { token: 'TKN' });
  await fetchCommits('https://github.com/o/r', 'main', f, { token: 'TKN' });
  assert.ok(seen.length >= 3);
  for (const s of seen) assert.strictEqual(s.auth, 'Bearer TKN', s.url);

  seen.length = 0;
  const g = async (url, opts) => {
    seen.push({ url, auth: opts && opts.headers && opts.headers.Authorization });
    return url.includes('/get/') ? res(tgz) : res({ values: [] });
  };
  await fetchSources('https://bitbucket.org/ws/rp', 'main', g, { token: 'user:pw' });
  await fetchCommits('https://bitbucket.org/ws/rp', 'main', g, { token: 'user:pw' });
  for (const s of seen) assert.strictEqual(s.auth, `Basic ${Buffer.from('user:pw').toString('base64')}`);
  seen.length = 0;
  await fetchCommits('https://bitbucket.org/ws/rp', 'main', g, { token: 'abc' });
  assert.strictEqual(seen[0].auth, 'Bearer abc');
});

test('token: no header and no second argument when no token is given', async () => {
  const tgz = buildTarGz(entries);
  const args = [];
  const f = async (...a) => {
    args.push(a);
    if (a[0].includes('/commits')) return res([]);
    if (a[0].startsWith('https://api.')) return res({ default_branch: 'main' });
    return res(tgz);
  };
  await fetchSources('https://github.com/o/r', '', f);
  await fetchCommits('https://github.com/o/r', 'main', f, {});
  assert.ok(args.length >= 3);
  for (const a of args) assert.strictEqual(a.length, 1);
});
