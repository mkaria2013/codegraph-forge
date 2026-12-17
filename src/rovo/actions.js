/**
 * Rovo action handlers. Owner: C until Day 3, then W4.
 * Each handler gets the action payload and returns plain JSON for the agent.
 * The agent prompt tells Rovo to use only these facts.
 */

const MAX_LIST = 10;

const NOT_INDEXED = {
  ok: false,
  message:
    'No repository is indexed. A Jira admin must open Jira settings, Apps, CodeGraph, enter a public repository URL and select Index now.',
};

/** Rovo puts inputs at the top level of the payload. Jira context can hold the issue key. */
function readIssueKey(payload) {
  const direct = payload && typeof payload.issueKey === 'string' ? payload.issueKey.trim() : '';
  if (direct) return direct.toUpperCase();
  const ctx = (payload && payload.context) || {};
  const fromCtx = ctx.jira?.issueKey || ctx.jira?.issue?.key || ctx.issueKey || '';
  return typeof fromCtx === 'string' ? fromCtx.trim().toUpperCase() : '';
}

function splitPaths(value) {
  if (!value) return [];
  const list = Array.isArray(value) ? value : String(value).split(/[,\n]/);
  return list.map((p) => p.trim().replace(/^\.?\//, '')).filter(Boolean);
}

function summarize(result) {
  const level = result.risk.level.toUpperCase();
  const parts = [
    `Risk ${level} (${result.risk.score}/100).`,
    `${result.changed.length} changed file(s), ${result.dependents.length} dependent file(s).`,
  ];
  if (result.reviewers.length) parts.push(`Suggested reviewers: ${result.reviewers.map((r) => r.author).join(', ')}.`);
  return parts.join(' ');
}

function createActions({ loadGraph, engine }) {
  async function withGraph(fn) {
    const loaded = await loadGraph();
    if (!loaded) return NOT_INDEXED;
    return fn(loaded.graph, loaded.repo);
  }

  async function getBlastRadius(payload) {
    const issueKey = readIssueKey(payload);
    const files = splitPaths(payload && payload.files);
    if (!issueKey && files.length === 0) {
      return { ok: false, message: 'Give a Jira issue key or one or more file paths.' };
    }
    return withGraph((graph, repo) => {
      const result = engine.blastRadius(graph, { issueKey: issueKey || undefined, files });
      if (result.changed.length === 0) {
        return {
          ok: true,
          repo,
          issueKey: issueKey || null,
          message: issueKey
            ? `No indexed commit names ${issueKey}, and no given file is in the repository. So CodeGraph cannot calculate a blast radius.`
            : 'None of the given files is in the indexed repository.',
          unknownFiles: result.unknown,
        };
      }
      return {
        ok: true,
        repo,
        issueKey: issueKey || null,
        message: summarize(result),
        risk: result.risk,
        changedFiles: result.changed.slice(0, MAX_LIST),
        dependents: result.dependents.slice(0, MAX_LIST),
        moreDependents: Math.max(0, result.dependents.length - MAX_LIST),
        reviewers: result.reviewers,
        testsToRun: result.testsToRun.slice(0, MAX_LIST),
        unknownFiles: result.unknown,
      };
    });
  }

  async function findDependents(payload) {
    const file = splitPaths(payload && payload.file)[0];
    if (!file) return { ok: false, message: 'Give one file path.' };
    return withGraph((graph, repo) => {
      if (!graph.files[file]) {
        return { ok: false, repo, message: `The file ${file} is not in the indexed repository. Give the path from the repository root.` };
      }
      const deps = engine.dependentsOf(graph, file);
      return {
        ok: true,
        repo,
        file,
        message: `${deps.length} file(s) depend on ${file}.`,
        dependents: deps.slice(0, MAX_LIST * 2),
        moreDependents: Math.max(0, deps.length - MAX_LIST * 2),
      };
    });
  }

  async function findOwners(payload) {
    const path = splitPaths(payload && payload.path)[0];
    if (!path) return { ok: false, message: 'Give one file path or folder path.' };
    return withGraph((graph, repo) => {
      const owners = engine.ownersOf(graph, path).slice(0, 5);
      return {
        ok: true,
        repo,
        path,
        message: owners.length
          ? `People who changed ${path} most often: ${owners.map((o) => `${o.author} (${o.count})`).join(', ')}.`
          : `No indexed commit changed ${path}.`,
        owners,
      };
    });
  }

  return { getBlastRadius, findDependents, findOwners };
}

module.exports = { createActions, readIssueKey, splitPaths };
