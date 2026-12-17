'use strict';
/**
 * Forge SQL schema for CodeGraph v2. Each entry is one migration (one DDL statement).
 * Migration names never change after a deploy. To change a table, add a new migration.
 * Rows of nodes, edges, commits and commit_methods carry a `version` column. It holds the uploadId.
 * `sources.active_version` selects the live version. Readers always join on it.
 */
const MIGRATIONS = [
  {
    name: 'v100_sources',
    ddl: `CREATE TABLE IF NOT EXISTS sources (
      source_id VARCHAR(190) NOT NULL,
      product_id VARCHAR(190) NOT NULL,
      active_version VARCHAR(64) NOT NULL,
      meta TEXT,
      updated_at VARCHAR(40),
      PRIMARY KEY (source_id),
      KEY idx_sources_product (product_id)
    )`,
  },
  {
    name: 'v101_uploads',
    ddl: `CREATE TABLE IF NOT EXISTS uploads (
      upload_id VARCHAR(64) NOT NULL,
      source_id VARCHAR(190) NOT NULL,
      total INT NOT NULL,
      meta TEXT,
      started_at BIGINT NOT NULL,
      PRIMARY KEY (upload_id),
      KEY idx_uploads_started (started_at)
    )`,
  },
  {
    name: 'v102_upload_chunks',
    ddl: `CREATE TABLE IF NOT EXISTS upload_chunks (
      upload_id VARCHAR(64) NOT NULL,
      idx INT NOT NULL,
      received_at BIGINT NOT NULL,
      PRIMARY KEY (upload_id, idx)
    )`,
  },
  {
    name: 'v103_nodes',
    ddl: `CREATE TABLE IF NOT EXISTS nodes (
      version VARCHAR(64) NOT NULL,
      id_hash CHAR(40) NOT NULL,
      chunk_idx INT NOT NULL,
      source_id VARCHAR(190) NOT NULL,
      id TEXT NOT NULL,
      name VARCHAR(512) NOT NULL,
      cls VARCHAR(512) NOT NULL,
      ns VARCHAR(512) NOT NULL,
      layer VARCHAR(64) NOT NULL,
      kind VARCHAR(64) NOT NULL,
      file TEXT,
      line INT NULL,
      line_end INT NULL,
      route VARCHAR(512) NULL,
      role VARCHAR(128) NULL,
      summary TEXT,
      hash VARCHAR(128),
      PRIMARY KEY (version, id_hash),
      KEY idx_nodes_layer (version, layer),
      KEY idx_nodes_chunk (version, chunk_idx)
    )`,
  },
  {
    name: 'v104_edges',
    ddl: `CREATE TABLE IF NOT EXISTS edges (
      version VARCHAR(64) NOT NULL,
      from_hash CHAR(40) NOT NULL,
      to_hash CHAR(40) NOT NULL,
      type VARCHAR(16) NOT NULL,
      chunk_idx INT NOT NULL,
      source_id VARCHAR(190) NOT NULL,
      PRIMARY KEY (version, from_hash, to_hash, type),
      KEY idx_edges_to (version, to_hash, type),
      KEY idx_edges_chunk (version, chunk_idx)
    )`,
  },
  {
    name: 'v105_commits',
    ddl: `CREATE TABLE IF NOT EXISTS commits (
      version VARCHAR(64) NOT NULL,
      sha VARCHAR(64) NOT NULL,
      chunk_idx INT NOT NULL,
      source_id VARCHAR(190) NOT NULL,
      author VARCHAR(256),
      date VARCHAR(40),
      message TEXT,
      issue_keys TEXT,
      files MEDIUMTEXT,
      PRIMARY KEY (version, sha),
      KEY idx_commits_chunk (version, chunk_idx)
    )`,
  },
  {
    name: 'v106_commit_methods',
    ddl: `CREATE TABLE IF NOT EXISTS commit_methods (
      version VARCHAR(64) NOT NULL,
      sha VARCHAR(64) NOT NULL,
      issue_key VARCHAR(64) NOT NULL,
      node_hash CHAR(40) NOT NULL,
      chunk_idx INT NOT NULL,
      source_id VARCHAR(190) NOT NULL,
      PRIMARY KEY (version, sha, issue_key, node_hash),
      KEY idx_cm_issue (version, issue_key),
      KEY idx_cm_chunk (version, chunk_idx)
    )`,
  },
];

/** Enqueue all migrations and run them. `migrationRunner` comes from @forge/sql. */
async function migrate(migrationRunner) {
  let runner = migrationRunner;
  for (const m of MIGRATIONS) runner = runner.enqueue(m.name, m.ddl);
  return runner.run();
}

module.exports = { MIGRATIONS, migrate };
