/**
 * CodeGraph contract. Owner: Coordinator (C). Workers read this file. Workers do not change it.
 * Send a BLOCKED message to the coordinator if the contract must change.
 *
 * All data here is plain JSON, so it can go into Forge KVS and into Rovo action results.
 */

/** File extensions that the engine parses. */
const SUPPORTED_EXTENSIONS = ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts'];

/** Hard limits. They keep one index inside the Forge function limits. */
const LIMITS = {
  MAX_FILES: 800, // files parsed in one repository
  MAX_FILE_BYTES: 200 * 1024, // larger files are skipped, not parsed
  MAX_ARCHIVE_BYTES: 40 * 1024 * 1024, // larger repository archives are refused
  BLAST_DEPTH: 3, // levels of reverse imports in a blast radius
  MAX_COMMITS: 200, // recent commits read for owners and issue links
  KVS_CHUNK_BYTES: 200 * 1024, // one stored value is smaller than this
};

/** Risk levels. score is 0..100. */
const RISK_LEVELS = { LOW: 'low', MEDIUM: 'medium', HIGH: 'high' }; // low < 35 <= medium < 70 <= high

/**
 * @typedef {Object} SymbolInfo
 * @property {string} name      Symbol name, or "default".
 * @property {'function'|'class'|'variable'|'type'|'other'} kind
 * @property {boolean} exported
 */

/**
 * @typedef {Object} FileNode
 * @property {string}   path       Repository-relative path with "/" separators, no leading "./".
 * @property {string[]} imports    Resolved repository paths that this file imports (internal only).
 * @property {string[]} externals  Package names that this file imports (for example "react").
 * @property {SymbolInfo[]} symbols
 * @property {number}   loc        Line count.
 * @property {boolean}  isTest     True for test and spec files.
 * @property {string}   [error]    Parse error message, if the file did not parse.
 */

/**
 * @typedef {Object} Commit
 * @property {string}   hash
 * @property {string}   author   Display name.
 * @property {string}   date     ISO 8601.
 * @property {string}   message
 * @property {string[]} files    Repository paths changed by the commit.
 */

/**
 * The stored graph of one repository.
 * @typedef {Object} RepoGraph
 * @property {1}        version
 * @property {string}   repo       "bitbucket:workspace/slug" or "github:owner/name".
 * @property {string}   ref        Branch or commit that was indexed.
 * @property {string}   indexedAt  ISO 8601.
 * @property {Object<string, FileNode>} files   Keyed by path.
 * @property {Object<string, {author:string,count:number}[]>} owners  Keyed by path, most changes first.
 * @property {Object<string, string[]>} issueFiles  Jira issue key -> paths changed by commits that name the key.
 * @property {{filesSeen:number, filesParsed:number, filesSkipped:number, truncated:boolean}} stats
 */

/**
 * Result of a blast-radius query. Same shape for the UI and for Rovo actions.
 * @typedef {Object} BlastRadius
 * @property {string[]} changed      Input paths that exist in the graph.
 * @property {string[]} unknown      Input paths that are not in the graph.
 * @property {{path:string, depth:number, via:string}[]} dependents  depth 1 = imports a changed file directly. via = the file it imports on the path.
 * @property {{score:number, level:'low'|'medium'|'high', factors:{name:string, value:number, points:number}[]}} risk
 * @property {{author:string, count:number}[]} reviewers  Suggested reviewers, best first, at most 3.
 * @property {string[]} testsToRun   Test files in changed + dependents.
 */

/**
 * Forge KVS keys allow only a-z A-Z 0-9 : . _ - # and spaces. A repo id such as
 * "github:owner/name" has a "/", so we change "/" to "#" and any other bad char to "_".
 */
const safeKeyPart = (s) => String(s).replace(/\//g, '#').replace(/[^a-zA-Z0-9:._#-]/g, '_');

/** KVS keys. One place, so that all workers use the same names. */
const KEYS = {
  config: 'config', // {repoUrl, ref}
  graphMeta: (repo) => `graph:${safeKeyPart(repo)}:meta`, // {chunks:number, indexedAt, stats}
  graphChunk: (repo, i) => `graph:${safeKeyPart(repo)}:chunk:${i}`,
  indexStatus: 'index-status', // {state:'idle'|'running'|'done'|'error', message, startedAt, finishedAt}
};

module.exports = { SUPPORTED_EXTENSIONS, LIMITS, RISK_LEVELS, KEYS, safeKeyPart };
