/**
 * SPIKE (Day 0). Proves 3 platform facts before the plan is final:
 * 1. Forge SQL works: create tables, insert, and run a recursive CTE (callers, depth 3).
 * 2. A web trigger can receive a POST body (the CodeGraph.exe upload path).
 * 3. The rovo:mcp module deploys (see manifest).
 * This file is removed after the spike.
 */
const { sql, migrationRunner } = require('@forge/sql');

const migrate = () =>
  migrationRunner
    .enqueue('v001_spike_nodes', 'CREATE TABLE IF NOT EXISTS spike_nodes (id VARCHAR(255) PRIMARY KEY, name VARCHAR(255))')
    .enqueue('v002_spike_edges', 'CREATE TABLE IF NOT EXISTS spike_edges (caller VARCHAR(255), callee VARCHAR(255), PRIMARY KEY (caller, callee))')
    .run();

exports.spikeTrigger = async (request) => {
  const out = { bodyBytes: (request.body || '').length };
  try {
    out.migrations = await migrate();
    await sql.executeRaw("DELETE FROM spike_edges");
    await sql.executeRaw("REPLACE INTO spike_nodes VALUES ('Ctrl.A','A'),('Svc.B','B'),('Repo.C','C'),('Sp.D','D')");
    await sql.executeRaw("INSERT INTO spike_edges VALUES ('Ctrl.A','Svc.B'),('Svc.B','Repo.C'),('Repo.C','Sp.D')");
    const r = await sql
      .prepare(
        `WITH RECURSIVE up (id, depth) AS (
           SELECT caller, 1 FROM spike_edges WHERE callee = ?
           UNION ALL
           SELECT e.caller, up.depth + 1 FROM spike_edges e JOIN up ON e.callee = up.id WHERE up.depth < 3
         ) SELECT id, depth FROM up ORDER BY depth`
      )
      .bindParams('Sp.D')
      .execute();
    out.callersOfSpD = r.rows;
    out.ok = true;
  } catch (e) {
    out.ok = false;
    out.error = String(e && e.message ? e.message : e);
  }
  return { statusCode: 200, headers: { 'Content-Type': ['application/json'] }, body: JSON.stringify(out) };
};
