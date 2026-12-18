'use strict';
/**
 * REAL token baseline (T-120). Run: node scripts/bench/token-baseline.js <repo>
 * For 10 "who calls X" and 10 "what does X call" questions, compares what a grep-based agent reads in the REAL clone
 * with the answerTokens of the matching CodeGraph tool result. Tokens = characters / 4.
 *
 * who calls X (depth 3), baseline files = files containing X
 *     + files containing the names of the depth-1 callers (from the graph) + files containing the names of the depth-2 callers.
 *   strict    : substring grep (grep -l NAME), every hit file read in full.
 *   realistic : same files, first 400 lines of each file only.
 *   targeted  : files matching \bNAME\s*[(<] (a call-shaped grep), whole files. A careful agent. Smaller than strict.
 * what does X call (depth 3), baseline files = the file of X + the file of every callee definition at depth 1..3.
 *   strict = whole files; realistic = first 400 lines of each file; targeted = same as strict (no search involved).
 */
const fs = require('fs');
const path = require('path');
const { REPOS, readGraph, loadStore, median, mean, BENCH_DIR } = require('./lib');
const { pickTargets } = require('./targets');
const { FLOW_EDGES } = require('../../src/tools/walk');

/** The walk of the tools before T-121: breadth first, flow edges, 100 members, tests included. It defines which files the grep agent must read. */
async function oldWalk(store, root, depth, direction) {
  const out = [];
  const visited = new Set([root.id]);
  let frontier = [root.id];
  for (let level = 1; level <= depth && frontier.length && out.length < 100; level++) {
    const rows = await store.getNeighbors(frontier, direction, root.sourceId, FLOW_EDGES);
    const next = [];
    for (const r of rows) {
      if (r.edgeType === 'joins' || !FLOW_EDGES.includes(r.edgeType) || visited.has(r.node.id)) continue;
      visited.add(r.node.id);
      out.push({ name: r.node.name, filePath: r.node.file, depth: level });
      next.push(r.node.id);
      if (out.length >= 100) break;
    }
    frontier = next;
  }
  return out;
}

const EXT = /\.(cs|cshtml|razor)$/i;
const SKIP = new Set(['obj', 'bin', '.git', 'node_modules', '.vs', 'packages']);

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP.has(e.name)) walk(path.join(dir, e.name), out); }
    else if (EXT.test(e.name)) out.push(path.join(dir, e.name));
  }
  return out;
}

function buildIndex(root) {
  const files = new Map(); // rel path -> {text, full, head}
  for (const f of walk(root)) {
    let text; try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    const rel = path.relative(root, f).split(path.sep).join('/');
    const lines = text.split('\n');
    const head = lines.length > 400 ? lines.slice(0, 400).join('\n') : text;
    files.set(rel, { text, fullChars: text.length, headChars: head.length });
  }
  return files;
}

function makeSearch(files) {
  const strictCache = new Map(), tgtCache = new Map();
  const strict = (name) => {
    if (strictCache.has(name)) return strictCache.get(name);
    const hit = new Set();
    for (const [p, f] of files) if (f.text.includes(name)) hit.add(p);
    strictCache.set(name, hit); return hit;
  };
  const targeted = (name) => {
    if (tgtCache.has(name)) return tgtCache.get(name);
    const re = new RegExp('\\b' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*[(<]');
    const hit = new Set();
    for (const p of strict(name)) if (re.test(files.get(p).text)) hit.add(p);
    tgtCache.set(name, hit); return hit;
  };
  return { strict, targeted };
}

const sumChars = (files, set, key) => { let c = 0; for (const p of set) { const f = files.get(p); if (f) c += f[key]; } return c; };
const tok = (c) => Math.ceil(c / 4);

async function main() {
  const name = process.argv[2];
  const clone = REPOS[name].clone;
  const graph = readGraph(name);
  const { tools, store } = await loadStore(graph, { indexed: true });
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const t0 = Date.now();
  const files = buildIndex(clone);
  const search = makeSearch(files);
  const totalFiles = files.size;
  let repoChars = 0; for (const f of files.values()) repoChars += f.fullChars;
  console.log(`${name}: ${totalFiles} source files, ${tok(repoChars)} tokens in clone; indexed in ${Date.now() - t0} ms`);
  const { hubs, endpoints } = pickTargets(graph, 10, 10);
  const callerQs = [], calleeQs = [];

  for (const t of hubs) {
    const r = await tools.get_callers({ method_id: t.id, depth: 3 });
    const label = `${t.cls.split('.').pop()}.${t.name}`;
    if (!r.success) { callerQs.push({ q: label, error: r.error }); continue; }
    const byDepth = { 1: new Set(), 2: new Set() };
    const old = await oldWalk(store, (await store.getNode(t.id, {}))[0], 3, 'callers');
    for (const n of old) if (n.depth <= 2) byDepth[n.depth].add(n.name);
    const names1 = [...byDepth[1]], names2 = [...byDepth[2]];
    const setStrict = new Set(search.strict(t.name)), setTgt = new Set(search.targeted(t.name));
    for (const n of [...names1, ...names2]) {
      if (n.length < 3) continue;
      for (const p of search.strict(n)) setStrict.add(p);
      for (const p of search.targeted(n)) setTgt.add(p);
    }
    const cg = r.answerTokens;
    const strict = tok(sumChars(files, setStrict, 'fullChars'));
    const realistic = tok(sumChars(files, setStrict, 'headChars'));
    const targeted = tok(sumChars(files, setTgt, 'fullChars'));
    callerQs.push({ q: label, directCallers: t.directCallers, callersFound: old.length, callersTotal: r.data.total, callersShown: r.data.shown, filesStrict: setStrict.size, filesTargeted: setTgt.size, cg, strict, realistic, targeted, ratioStrict: strict / cg, ratioRealistic: realistic / cg, ratioTargeted: targeted / cg });
  }

  for (const t of endpoints) {
    const r = await tools.get_callees({ method_id: t.id, depth: 3 });
    const label = `${t.cls.split('.').pop()}.${t.name}`;
    if (!r.success) { calleeQs.push({ q: label, error: r.error }); continue; }
    const set = new Set([t.file]);
    const oldC = await oldWalk(store, (await store.getNode(t.id, {}))[0], 3, 'callees');
    for (const n of oldC) if (n.filePath) set.add(n.filePath);
    const missing = [...set].filter((p) => !files.has(p)).length;
    const cg = r.answerTokens;
    const strict = tok(sumChars(files, set, 'fullChars'));
    const realistic = tok(sumChars(files, set, 'headChars'));
    calleeQs.push({ q: label, calleesFound: oldC.length, calleesTotal: r.data.total, calleesShown: r.data.shown, filesStrict: set.size, filesNotInIndex: missing, cg, strict, realistic, targeted: strict, ratioStrict: strict / cg, ratioRealistic: realistic / cg, ratioTargeted: strict / cg });
  }

  const agg = (qs, key) => { const v = qs.filter((q) => !q.error).map((q) => q[key]); return { median: median(v), mean: mean(v), n: v.length }; };
  const summary = {};
  for (const [kind, qs] of [['callers', callerQs], ['callees', calleeQs], ['all', [...callerQs, ...calleeQs]]]) {
    summary[kind] = { strict: agg(qs, 'ratioStrict'), realistic: agg(qs, 'ratioRealistic'), targeted: agg(qs, 'ratioTargeted'), cgTokensMedian: agg(qs, 'cg').median };
  }
  const out = { repo: name, sourceFiles: totalFiles, cloneTokens: tok(repoChars), summary, callerQs, calleeQs };
  fs.writeFileSync(`${BENCH_DIR}/${name}-tokens.json`, JSON.stringify(out, null, 2));
  const f = (x) => (x >= 100 ? x.toFixed(0) : x.toFixed(1));
  for (const k of ['callers', 'callees', 'all']) {
    const s = summary[k];
    console.log(`  ${k.padEnd(8)} n=${s.strict.n} ratio strict median ${f(s.strict.median)} mean ${f(s.strict.mean)} | realistic median ${f(s.realistic.median)} mean ${f(s.realistic.mean)} | targeted median ${f(s.targeted.median)} mean ${f(s.targeted.mean)} | CG tokens median ${s.cgTokensMedian}`);
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
