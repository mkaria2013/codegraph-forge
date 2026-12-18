'use strict';
/**
 * Synthetic graph generator for load tests (T-114).
 * Usage: node tools/synth-graph.js --out graph.json [--nodes 80000] [--seed 1]
 * Output: {meta, nodes, edges, commits} in the shape of contracts/graph-v2.js.
 * Layer proportions come from src/sample/eshop-graph.json. About 1.2 edges per node.
 * Flow edges (calls, implements, renders, references) go from a higher layer to the same or a lower layer.
 * A few services are hubs that 500 or more members call.
 */
const fs = require('fs');
const { LAYER_ORDER, LIMITS } = require('../contracts/graph-v2');

const PROPORTIONS = { Other: 336, Page: 99, Service: 163, Api: 49, Controller: 40, Manager: 8, Model: 265, Repository: 65, Test: 249, View: 36, Script: 6 };
const SUFFIX = { Other: 'Helper', Page: 'Model', Service: 'Service', Api: 'Endpoint', Controller: 'Controller', Manager: 'Manager', Model: 'Entity', Repository: 'Repository', Test: 'Tests', View: 'View', Script: 'Script' };
const EDGE_TYPE_BY_TARGET = { Repository: 'calls', Service: 'calls', Manager: 'calls', Model: 'references', Other: 'calls' };

/** Small seeded generator (mulberry32), so the same seed gives the same graph. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generate({ nodes: target = 80000, seed = 1, commits: commitCount = LIMITS.MAX_COMMITS, edgesPerNode = 1.2 } = {}) {
  const rand = rng(seed);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const total = Object.values(PROPORTIONS).reduce((a, b) => a + b, 0);
  const layers = Object.keys(PROPORTIONS);
  const rank = (l) => { const i = LAYER_ORDER.indexOf(l); return i < 0 ? LAYER_ORDER.length : i; };

  // 1. Classes per layer, about 8 members per class.
  const nodes = [];
  const byLayer = {};
  const edges = [];
  const MEMBERS_PER_CLASS = 8;
  let made = 0;
  for (const layer of layers) {
    const want = Math.max(1, Math.round((target * PROPORTIONS[layer]) / total));
    byLayer[layer] = [];
    let cls = 0;
    while (byLayer[layer].length < want && made < target) {
      const area = `Area${(cls >> 3) % 40}`;
      const ns = `Acme.Shop.${layer === 'Test' ? 'Tests' : 'Web'}.${area}.${layer}s`;
      const clsName = `${ns}.${area}${layer}${cls}${SUFFIX[layer]}`;
      const classNodeIdx = nodes.length;
      const file = `src/${area}/${layer}s/${area}${layer}${cls}${SUFFIX[layer]}.cs`;
      const members = Math.min(MEMBERS_PER_CLASS, want - byLayer[layer].length, target - made);
      for (let m = 0; m < members; m++) {
        const name = `Handle${m}Async`;
        const id = `${clsName}.${name}(System.Threading.CancellationToken,Acme.Shop.Core.Entities.Item${cls % 97}Spec)`;
        const n = {
          id, name, cls: clsName, ns, layer, kind: 'Method', file, line: 10 + m * 12, lineEnd: 20 + m * 12,
          route: layer === 'Page' || layer === 'Controller' || layer === 'Api' ? `/${area}/${layer}${cls}/${name}` : null,
          role: null,
          summary: rand() < 0.3 ? `Handles step ${m} of the ${area} ${layer.toLowerCase()} flow for item ${cls}.` : null,
          hash: Math.floor(rand() * 2 ** 52).toString(16).toUpperCase().padStart(13, '0').repeat(5).slice(0, 64),
        };
        nodes.push(n);
        byLayer[layer].push(n);
        made++;
        if (m > 0) edges.push({ from: byLayer[layer][byLayer[layer].length - 1 - m].id, to: id, type: 'contains' });
      }
      if (members === 0) break;
      cls++;
      void classNodeIdx;
    }
  }
  // Fill any rounding gap with Other nodes.
  while (nodes.length < target) {
    const i = nodes.length;
    const n = { id: `Acme.Shop.Misc.Extra${i}.Run()`, name: 'Run', cls: `Acme.Shop.Misc.Extra${i}`, ns: 'Acme.Shop.Misc', layer: 'Other', kind: 'Method', file: `src/Misc/Extra${i}.cs`, line: 1, lineEnd: 9, route: null, role: null, summary: null, hash: 'AB'.repeat(32) };
    nodes.push(n); byLayer.Other.push(n);
  }
  if (nodes.length > target) nodes.length = target;

  // 2. Hubs: a few services called by 500 or more members from higher layers.
  const hubs = (byLayer.Service || []).slice(0, Math.max(1, Math.min(5, Math.floor(target / 5000), (byLayer.Service || []).length)));
  const callers = nodes.filter((n) => rank(n.layer) < rank('Service'));
  const hubFan = Math.min(600, callers.length);
  for (const h of hubs) for (let i = 0; i < hubFan; i++) edges.push({ from: pick(callers).id, to: h.id, type: 'calls' });

  // 3. Flow edges, top-down by layer, until about edgesPerNode edges per node.
  const goal = Math.round(target * edgesPerNode);
  const flowLayers = layers.filter((l) => byLayer[l].length);
  const lower = (l) => flowLayers.filter((x) => rank(x) >= rank(l) && x !== 'Test' && x !== 'Script');
  let guard = 0;
  while (edges.length < goal && guard++ < goal * 4) {
    const src = pick(nodes);
    if (src.layer === 'Model') continue;
    const targets = src.layer === 'Test' ? flowLayers.filter((l) => l !== 'Test') : lower(src.layer);
    if (!targets.length) continue;
    const dstLayer = pick(targets);
    const dst = pick(byLayer[dstLayer]);
    if (!dst || dst === src) continue;
    let type = EDGE_TYPE_BY_TARGET[dstLayer] || 'calls';
    if (src.layer === 'View' || (src.layer === 'Page' && dstLayer === 'View')) type = 'renders';
    if (dstLayer === 'Repository' && src.layer === 'Repository') type = 'implements';
    edges.push({ from: src.id, to: dst.id, type });
  }

  // 4. Commits with issue keys.
  const authors = ['Marcus Webb', 'Priya Nair', 'Lena Fischer', 'Tomas Ruiz', 'Aiko Tanaka'];
  const commits = [];
  const base = Date.parse('2026-12-17T10:00:00Z');
  for (let i = 0; i < commitCount; i++) {
    const keys = rand() < 0.8 ? [`SHOP-${100 + Math.floor(i / 3)}`] : [];
    const ms = [];
    const mcount = 1 + Math.floor(rand() * 6);
    for (let k = 0; k < mcount; k++) ms.push(pick(nodes));
    commits.push({
      sha: (i + 1).toString(16).padStart(8, '0').repeat(5),
      author: pick(authors),
      date: new Date(base - i * 3600 * 1000).toISOString(),
      message: `${keys[0] || 'Chore'}: change ${ms[0].name} in ${ms[0].cls.split('.').pop()}`.slice(0, 200),
      issueKeys: keys,
      files: [...new Set(ms.map((m) => m.file))],
      methods: [...new Set(ms.map((m) => m.id))],
    });
  }

  return {
    meta: {
      productId: 'synth', sourceId: 'synth-web', solution: 'Synth.sln', ref: 'main', generatedAt: new Date(base).toISOString(),
      tool: 'CodeGraph synth', counts: { nodes: nodes.length, edges: edges.length, commits: commits.length },
    },
    nodes, edges, commits,
  };
}

module.exports = { generate };

if (require.main === module) {
  const args = process.argv.slice(2);
  const opt = (name, dflt) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] ? args[i + 1] : dflt; };
  const out = opt('out');
  if (!out) { console.error('Usage: node tools/synth-graph.js --out <file> [--nodes 80000] [--seed 1]'); process.exit(2); }
  const g = generate({ nodes: Number(opt('nodes', 80000)), seed: Number(opt('seed', 1)) });
  fs.writeFileSync(out, JSON.stringify(g));
  const mb = (fs.statSync(out).size / 1048576).toFixed(1);
  console.log(`wrote ${out}: ${g.nodes.length} nodes, ${g.edges.length} edges, ${g.commits.length} commits, ${mb} MiB`);
}
