'use strict';
/**
 * CONTRACT v2. Owner: Coordinator. Workers read it and do not change it.
 * The graph comes from CodeGraph.exe (.NET, Roslyn) through the upload web trigger.
 * The shapes match CodeGraph.Shared CodeNode / CodeEdge, with short JSON names.
 * Full protocol text: docs/PROTOCOL.md.
 */

const PROTOCOL_VERSION = 1;

/** Edge types that CodeGraph.exe writes. "joins" is table-to-table, not call flow. */
const EDGE_TYPES = ['calls', 'implements', 'http', 'route', 'renders', 'contains', 'references', 'executes', 'reads', 'writes', 'joins'];

/** Layer order for a feature stack, top (UI) to bottom (data). Unknown layers sort last. */
const LAYER_ORDER = ['Script', 'Route', 'View', 'Page', 'Controller', 'Api', 'Service', 'Manager', 'Repository', 'Procedure', 'Table', 'Model', 'Other', 'Test'];

/** Limits. Same caps as the C# MCP tools, so answers match CodeGraph in Cursor. */
const LIMITS = {
  MAX_CHUNK_BYTES: 2 * 1024 * 1024, // one upload request; the web trigger fails at 8 MB
  MAX_CHUNKS: 500,
  FIND_MAX: 50,
  TRAVERSE_MAX_DEPTH: 5,
  TRAVERSE_WALK_MAX: 3000, // a walk stops after this many members and says so (walkLimit)
  TRAVERSE_SHOW_MAX: 40, // members listed in one answer (one page); the answer gives total and next offset
  HUB_CALLERS: 50, // a member with more direct callers (or callees) than this is listed, not expanded, and reported in hubs
  FEATURE_SEED_MAX: 100, // feature words: seed members read from the store
  FEATURE_STACK_MAX: 80,
  LAYER_MAP_MAX: 200,
  MAX_COMMITS: 300,
  UPLOAD_TTL_MINUTES: 60, // an unfinished upload older than this is dropped
};

/** HTTP header names for an upload request. */
const HEADERS = {
  SIGNATURE: 'x-codegraph-signature', // "sha256=" + hex(HMAC-SHA256(secret, raw body))
};

/** KVS / secret keys. */
const KEYS = {
  uploadSecret: 'upload-secret', // kvs.setSecret; never returned to a UI
};

/**
 * @typedef {Object} GraphNode            One code member (CodeNode).
 * @property {string} id                  MethodId from CodeGraph (can be long, for example a full signature).
 * @property {string} name
 * @property {string} cls                 ClassName
 * @property {string} ns                  Namespace
 * @property {string} layer               See LAYER_ORDER.
 * @property {string} kind                MemberKind: Method, Property, Type, View, Script, Route, Procedure, Table, ...
 * @property {string} file                Path relative to the solution folder, forward slashes.
 * @property {number|null} line
 * @property {number|null} lineEnd
 * @property {string|null} route          RoutePath, for example /Basket/Index
 * @property {string|null} role
 * @property {string|null} summary        XML doc summary. Never the method body.
 * @property {string} hash                BodyHash (detects changes; not the body).
 */

/**
 * @typedef {Object} GraphEdge
 * @property {string} from                Caller id
 * @property {string} to                  Callee id
 * @property {string} type                See EDGE_TYPES.
 */

/**
 * @typedef {Object} GraphCommit          One recent git commit.
 * @property {string} sha
 * @property {string} author              Display name only. No email.
 * @property {string} date                ISO 8601
 * @property {string} message             First line, at most 200 characters.
 * @property {string[]} issueKeys         Jira keys found by /\b[A-Z][A-Z0-9_]+-\d+\b/
 * @property {string[]} files             Changed files, relative paths.
 * @property {string[]} methods           Ids of nodes whose [line, lineEnd] overlaps a changed hunk.
 */

/**
 * @typedef {Object} UploadMeta           Sent in chunk 0 only.
 * @property {string} productId           For example "eshop". Tools read all sources of one product.
 * @property {string} sourceId            For example "eshop-web". One solution.
 * @property {string} solution            Solution file name only, for example eShopOnWeb.sln
 * @property {string} ref                 Branch or commit sha that was indexed.
 * @property {string} generatedAt         ISO 8601
 * @property {string} tool                For example "CodeGraph 1.4.0"
 * @property {string} [language]          "csharp" or "java". Optional. A missing value means "csharp" (.NET uploads do not send it).
 * @property {{nodes:number, edges:number, commits:number}} counts   Totals for the whole upload.
 */

/**
 * @typedef {Object} UploadChunk          The JSON body of one upload request.
 * @property {number} protocol            PROTOCOL_VERSION
 * @property {string} uploadId            Random id, same for all chunks of one upload.
 * @property {string} sourceId
 * @property {number} index               0 .. total-1. Chunks can arrive in any order.
 * @property {number} total
 * @property {UploadMeta} [meta]          Chunk 0 only.
 * @property {GraphNode[]} [nodes]
 * @property {GraphEdge[]} [edges]
 * @property {GraphCommit[]} [commits]
 */

/**
 * @typedef {Object} UploadResponse
 * @property {boolean} ok
 * @property {number} received            Distinct chunks stored for this uploadId.
 * @property {number} total
 * @property {boolean} activated          True when the last chunk arrived and the new version is live.
 * @property {string} [error]
 */

/** Jira issue key pattern (same as CodeGraph and the v1 engine). */
const ISSUE_KEY = /\b[A-Z][A-Z0-9_]+-\d+\b/g;

module.exports = { PROTOCOL_VERSION, EDGE_TYPES, LAYER_ORDER, LIMITS, HEADERS, KEYS, ISSUE_KEY };

/**
 * Output of the get_issue_impact tool (T-110). Used by the issue panel (T-111) and Rovo (T-112).
 * @typedef {Object} ImpactMember
 * @property {string} methodId
 * @property {string} sourceId
 * @property {string} name
 * @property {string} className   short class name (last part)
 * @property {string} layer       one of LAYER_ORDER
 * @property {string} filePath
 * @property {number} lineStart
 * @property {number} depth       0 = changed by the issue, -n = n levels up (callers), +n = n levels down (callees)
 *
 * @typedef {Object} IssueImpact
 * @property {string} issueKey
 * @property {'ok'|'no-source'|'no-commits'|'no-methods'} state
 * @property {{sha:string, author:string, date:string, message:string, sourceId:string}[]} commits  newest first, max 20
 * @property {number} commitsTotal
 * @property {ImpactMember[]} changed        members the commits changed (depth 0), max 15; changedTotal is the full count
 * @property {number} changedTotal
 * @property {{layer:string, count:number, more:number, members:ImpactMember[]}[]} path  callers (depth -3..-1) + changed + callees (1..3), grouped by layer in LAYER_ORDER; Test layer last; max 10 members per layer, without methodId and sourceId; count is all members of the layer, more = count - listed; the Test layer lists no members, only count
 * @property {{name:string, access:'reads'|'writes'|'executes'}[]} tables  database objects reached, max 20
 * @property {number} tablesTotal
 * @property {{score:number, level:'low'|'medium'|'high', reasons:{label:string, points:number}[]}} risk  score 0..100
 * @property {{name:string, commits:number, lastDate:string}[]} reviewers  max 3, people who changed the same members or their direct callers before, excluding authors of this issue's commits when others exist
 * @property {{dependents:number, directCallers:number, layersCrossed:number, testsCovering:number}} stats
 * @property {number} answerTokens
 */
