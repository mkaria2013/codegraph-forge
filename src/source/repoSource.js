'use strict';
/**
 * Repo source (W3). Downloads a public repository as a tar.gz archive and reads commits.
 * fetchFn has the fetch API shape: fetchFn(url) -> {ok, status, headers, arrayBuffer(), json()}.
 */
const zlib = require('zlib');
const { SUPPORTED_EXTENSIONS, LIMITS } = require('../../contracts/graph-schema');

const JIRA_KEY = /\b[A-Z][A-Z0-9_]+-\d+\b/;
const SKIP_DIRS = ['node_modules', 'dist', 'build', 'vendor', 'coverage'];
const BB_DETAIL_MAX = 40;
const GH_DETAIL_MAX = 20;
const DETAIL_CONCURRENCY = 5;

/** Parse a public repository URL. Throws an Error with an STE message for other URLs. */
function parseRepoUrl(url) {
  const bad = () =>
    new Error('The repository URL is not valid. Use https://bitbucket.org/{workspace}/{repo} or https://github.com/{owner}/{repo}.');
  if (typeof url !== 'string') throw bad();
  let u;
  try {
    u = new URL(url.trim());
  } catch (e) {
    throw bad();
  }
  if (u.protocol !== 'https:') throw bad();
  const host = u.hostname.toLowerCase();
  const provider = host === 'bitbucket.org' ? 'bitbucket' : host === 'github.com' ? 'github' : null;
  if (!provider) throw bad();
  const parts = u.pathname.split('/').filter(Boolean);
  if (parts.length < 2) throw bad();
  const owner = parts[0];
  const name = parts[1].replace(/\.git$/i, '');
  const ok = /^[A-Za-z0-9_.-]+$/;
  if (!name || !ok.test(owner) || !ok.test(name)) throw bad();
  return { provider, owner, name, repo: `${provider}:${owner}/${name}` };
}

function enc(s) {
  return encodeURIComponent(s);
}

function refPath(ref) {
  return String(ref).split('/').map(enc).join('/');
}

/**
 * Request options for the optional token. No token: return undefined, so the call has no second argument.
 * GitHub: Bearer token. Bitbucket: "user:app-password" uses Basic, any other token uses Bearer.
 */
function authOptions(token, provider) {
  if (!token) return undefined;
  const value =
    provider === 'bitbucket' && token.includes(':')
      ? `Basic ${Buffer.from(token).toString('base64')}`
      : `Bearer ${token}`;
  return { headers: { Authorization: value } };
}

async function getJson(fetchFn, url, opts) {
  const res = opts ? await fetchFn(url, opts) : await fetchFn(url);
  if (!res.ok) {
    const err = new Error(`The request to ${url} failed with status ${res.status}.`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

async function resolveRef(info, ref, fetchFn, opts) {
  if (ref) return ref;
  try {
    if (info.provider === 'bitbucket') {
      const j = await getJson(fetchFn, `https://api.bitbucket.org/2.0/repositories/${info.owner}/${info.name}`, opts);
      if (j && j.mainbranch && j.mainbranch.name) return j.mainbranch.name;
    } else {
      const j = await getJson(fetchFn, `https://api.github.com/repos/${info.owner}/${info.name}`, opts);
      if (j && j.default_branch) return j.default_branch;
    }
  } catch (e) {
    // fall through to HEAD (both archive hosts accept HEAD)
  }
  return 'HEAD';
}

// ---------- tar reader ----------

function readStr(buf, start, len) {
  const slice = buf.subarray(start, start + len);
  const z = slice.indexOf(0);
  return slice.toString('utf8', 0, z === -1 ? slice.length : z);
}

function readOctal(buf, start, len) {
  const s = readStr(buf, start, len).trim();
  return s ? parseInt(s, 8) : 0;
}

function parsePax(data) {
  const out = {};
  let i = 0;
  while (i < data.length) {
    const sp = data.indexOf(0x20, i);
    if (sp === -1) break;
    const recLen = parseInt(data.toString('utf8', i, sp), 10);
    if (!(recLen > 0)) break;
    const rec = data.toString('utf8', sp + 1, i + recLen - 1); // drop trailing newline
    const eq = rec.indexOf('=');
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    i += recLen;
  }
  return out;
}

/**
 * Read a tar buffer. Calls onFile(path, dataBuffer) for each regular file.
 * onFile may return false to stop. Directories, links and pax "g" headers are skipped.
 */
function readTar(buf, onFile) {
  let pos = 0;
  let nextPath = null; // from pax "x" or GNU "L"
  while (pos + 512 <= buf.length) {
    if (buf.subarray(pos, pos + 512).every((b) => b === 0)) break;
    const type = String.fromCharCode(buf[pos + 156] || 0x30);
    const size = readOctal(buf, pos + 124, 12);
    let path = readStr(buf, pos, 100);
    const magic = readStr(buf, pos + 257, 5);
    if (magic === 'ustar') {
      const prefix = readStr(buf, pos + 345, 155);
      if (prefix) path = `${prefix}/${path}`;
    }
    const dataStart = pos + 512;
    const dataEnd = dataStart + size;
    pos = dataStart + Math.ceil(size / 512) * 512;
    if (dataEnd > buf.length) break;
    const data = buf.subarray(dataStart, dataEnd);
    if (type === 'x') {
      const pax = parsePax(data);
      if (pax.path) nextPath = pax.path;
    } else if (type === 'L') {
      nextPath = readStr(data, 0, data.length);
    } else if (type === 'g') {
      // global pax header: skip
    } else if (type === '0' || type === '\0') {
      if (nextPath) path = nextPath;
      nextPath = null;
      if (onFile(path, data) === false) return;
    } else {
      nextPath = null; // directory or link: skip
    }
  }
}

function keepPath(path) {
  const segs = path.split('/');
  for (let i = 0; i < segs.length - 1; i++) if (SKIP_DIRS.includes(segs[i])) return false;
  const base = segs[segs.length - 1];
  if (base.endsWith('.min.js') || base.endsWith('.d.ts')) return false;
  const dot = base.lastIndexOf('.');
  return dot !== -1 && SUPPORTED_EXTENSIONS.includes(base.slice(dot).toLowerCase());
}

async function fetchSources(repoUrl, ref, fetchFn, options) {
  const info = parseRepoUrl(repoUrl);
  const opts = authOptions(options && options.token, info.provider);
  const usedRef = await resolveRef(info, ref, fetchFn, opts);
  const url =
    info.provider === 'bitbucket'
      ? `https://bitbucket.org/${info.owner}/${info.name}/get/${refPath(usedRef)}.tar.gz`
      : `https://codeload.github.com/${info.owner}/${info.name}/tar.gz/${refPath(usedRef)}`;
  const res = opts ? await fetchFn(url, opts) : await fetchFn(url);
  if (!res.ok) throw new Error(`The archive download failed with status ${res.status}. Check that the repository is public and the branch exists.`);
  const len = res.headers && res.headers.get ? Number(res.headers.get('content-length')) : 0;
  if (len > LIMITS.MAX_ARCHIVE_BYTES) {
    throw new Error(`The archive is larger than ${LIMITS.MAX_ARCHIVE_BYTES} bytes. CodeGraph cannot index it.`);
  }
  const gz = Buffer.from(await res.arrayBuffer());
  if (gz.length > LIMITS.MAX_ARCHIVE_BYTES) {
    throw new Error(`The archive is larger than ${LIMITS.MAX_ARCHIVE_BYTES} bytes. CodeGraph cannot index it.`);
  }
  const tar = zlib.gunzipSync(gz);

  const sources = [];
  const stats = { filesSeen: 0, filesKept: 0, filesSkipped: 0, truncated: false, ref: usedRef };
  readTar(tar, (rawPath, data) => {
    const i = rawPath.indexOf('/');
    const path = i === -1 ? rawPath : rawPath.slice(i + 1); // strip the archive root folder
    if (!path) return true;
    stats.filesSeen++;
    if (!keepPath(path) || data.length > LIMITS.MAX_FILE_BYTES) {
      stats.filesSkipped++;
      return true;
    }
    if (sources.length >= LIMITS.MAX_FILES) {
      stats.truncated = true;
      stats.filesSkipped++;
      return false;
    }
    sources.push({ path, source: data.toString('utf8') });
    stats.filesKept++;
    return true;
  });
  return { sources, stats };
}

// ---------- commits ----------

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

function isRateLimit(e) {
  return e && (e.status === 403 || e.status === 429);
}

function nameFromRaw(raw) {
  if (!raw) return 'unknown';
  const m = /^(.*?)\s*<[^>]*>\s*$/.exec(raw);
  return (m ? m[1] : raw).trim() || 'unknown';
}

/** Choose commits for detail calls: Jira-key commits first, then the newest. */
function pickDetail(commits, max) {
  const keyed = commits.filter((c) => JIRA_KEY.test(c.message));
  const rest = commits.filter((c) => !JIRA_KEY.test(c.message));
  return keyed.concat(rest).slice(0, max);
}

async function fetchDetails(commits, max, loadFiles) {
  const picked = pickDetail(commits, max);
  let limited = false;
  await mapLimit(picked, DETAIL_CONCURRENCY, async (c) => {
    if (limited) return;
    try {
      c.files = await loadFiles(c);
    } catch (e) {
      if (isRateLimit(e)) limited = true;
      c.files = [];
    }
  });
}

async function fetchBitbucketCommits(info, ref, fetchFn, opts) {
  const base = `https://api.bitbucket.org/2.0/repositories/${info.owner}/${info.name}`;
  const commits = [];
  let url = ref === 'HEAD' ? `${base}/commits?pagelen=50` : `${base}/commits/${refPath(ref)}?pagelen=50`;
  try {
    while (url && commits.length < LIMITS.MAX_COMMITS) {
      const j = await getJson(fetchFn, url, opts);
      for (const v of j.values || []) {
        if (commits.length >= LIMITS.MAX_COMMITS) break;
        const a = v.author || {};
        commits.push({
          hash: v.hash,
          author: (a.user && a.user.display_name) || nameFromRaw(a.raw),
          date: v.date,
          message: (v.message || '').trim(),
          files: [],
        });
      }
      url = j.next;
    }
  } catch (e) {
    if (!isRateLimit(e) && commits.length === 0) throw e;
    return commits;
  }
  await fetchDetails(commits, BB_DETAIL_MAX, async (c) => {
    const files = [];
    let next = `${base}/diffstat/${enc(c.hash)}?pagelen=100`;
    let pages = 0;
    while (next && pages++ < 3) {
      const j = await getJson(fetchFn, next, opts);
      for (const d of j.values || []) {
        const p = (d.new && d.new.path) || (d.old && d.old.path);
        if (p) files.push(p);
      }
      next = j.next;
    }
    return files;
  });
  return commits;
}

async function fetchGithubCommits(info, ref, fetchFn, opts) {
  const base = `https://api.github.com/repos/${info.owner}/${info.name}`;
  const commits = [];
  try {
    const list = await getJson(fetchFn, `${base}/commits?sha=${enc(ref)}&per_page=100`, opts);
    for (const v of list) {
      if (commits.length >= LIMITS.MAX_COMMITS) break;
      const c = v.commit || {};
      commits.push({
        hash: v.sha,
        author: (c.author && c.author.name) || (v.author && v.author.login) || 'unknown',
        date: (c.author && c.author.date) || '',
        message: (c.message || '').trim(),
        files: [],
      });
    }
  } catch (e) {
    if (!isRateLimit(e) && commits.length === 0) throw e;
    return commits;
  }
  await fetchDetails(commits, GH_DETAIL_MAX, async (c) => {
    const j = await getJson(fetchFn, `${base}/commits/${enc(c.hash)}`, opts);
    return (j.files || []).map((f) => f.filename).filter(Boolean);
  });
  return commits;
}

async function fetchCommits(repoUrl, ref, fetchFn, options) {
  const info = parseRepoUrl(repoUrl);
  const opts = authOptions(options && options.token, info.provider);
  const usedRef = await resolveRef(info, ref, fetchFn, opts);
  return info.provider === 'bitbucket'
    ? fetchBitbucketCommits(info, usedRef, fetchFn, opts)
    : fetchGithubCommits(info, usedRef, fetchFn, opts);
}

module.exports = { parseRepoUrl, fetchSources, fetchCommits, readTar };
