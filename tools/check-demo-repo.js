#!/usr/bin/env node
'use strict';
/**
 * Check a demo repository with the CodeGraph engine. No network.
 * Usage: node tools/check-demo-repo.js <repo-folder> [JIRA_KEY]
 * It reads the files from disk and the commits from git log, builds the graph,
 * and prints the blast radius risk for each issue key that the commits name.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { SUPPORTED_EXTENSIONS } = require('../contracts/graph-schema');
const { buildGraph, blastRadius } = require('../src/engine');

const root = path.resolve(process.argv[2] || '');
const key = (process.argv[3] || 'SHOP').toUpperCase();
if (!process.argv[2] || !fs.existsSync(path.join(root, '.git'))) {
  console.error('Usage: node tools/check-demo-repo.js <repo-folder> [JIRA_KEY]');
  process.exit(2);
}

const git = (args) => execFileSync('git', args, { cwd: root, maxBuffer: 64 * 1024 * 1024 }).toString('utf8');

const tracked = git(['ls-files']).split('\n').filter(Boolean);
const sources = tracked
  .filter((p) => SUPPORTED_EXTENSIONS.some((e) => p.toLowerCase().endsWith(e)))
  .map((p) => ({ path: p, source: fs.readFileSync(path.join(root, p), 'utf8') }));

const log = git(['log', '--no-renames', '--name-only', '--format=%x1e%H%x1f%an%x1f%aI%x1f%s%x1f']);
const commits = log
  .split('\x1e')
  .filter((r) => r.trim())
  .map((r) => {
    const [hash, author, date, message, rest] = r.split('\x1f');
    return { hash, author, date, message, files: (rest || '').split('\n').map((s) => s.trim()).filter(Boolean) };
  });

const graph = buildGraph({ repo: 'github:acme/acme-shop', ref: 'main', sources, commits });
console.log(`Files parsed: ${graph.stats.filesParsed}. Commits: ${commits.length}. Issue keys: ${Object.keys(graph.issueFiles).sort().join(', ')}.`);

const keys = Object.keys(graph.issueFiles)
  .filter((k) => k.startsWith(key + '-'))
  .sort((a, b) => Number(a.split('-')[1]) - Number(b.split('-')[1]));
for (const k of keys) {
  const b = blastRadius(graph, { issueKey: k });
  const direct = b.dependents.filter((d) => d.depth === 1).length;
  console.log(
    `${k}: score ${b.risk.score}, level ${b.risk.level}, changed ${b.changed.length}, direct dependents ${direct}, ` +
      `all dependents ${b.dependents.length}, tests ${b.testsToRun.length}, reviewers ${b.reviewers.map((r) => r.author).join('/')}`
  );
  console.log('   changed: ' + b.changed.join(', '));
  console.log('   factors: ' + b.risk.factors.map((f) => `${f.name}=${f.value}(${f.points})`).join('; '));
}
