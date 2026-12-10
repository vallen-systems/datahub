import { DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { Bench } from "tinybench";

const DB_PATH = "duckdb-bench.db";
const ROWS = 100_000;
const CHANNELS = 3;
const BINS = 100;
const DIMS = [0, 1, 2];

function cleanupDb(path: string): void {
  for (const p of [path, `${path}.wal`, `${path}.tmp`]) {
    try {
      rmSync(p, { force: true, recursive: true });
    } catch {
      // ignore
    }
  }
}

async function createSchemas(conn: DuckDBConnection, channels: number): Promise<void> {
  const wideCols = Array.from({ length: channels }, (_, i) => `c_${i} double NOT NULL`).join(", ");
  await conn.run(`
    CREATE SCHEMA bench;

    CREATE TABLE bench.wide (
      time timestamptz NOT NULL,
      ${wideCols}
    );

    CREATE TABLE bench.narrow (
      time      timestamptz NOT NULL,
      value     double NOT NULL,
      series_id smallint NOT NULL
    );
    CREATE INDEX narrow_series_time_idx ON bench.narrow (series_id, time);
  `);
}

async function seed(conn: DuckDBConnection, rows: number, channels: number): Promise<void> {
  const wideRandoms = Array.from({ length: channels }, () => "random() * 100").join(", ");
  await conn.run(`
    INSERT INTO bench.wide
    SELECT '2026-01-01 00:00:00+00'::timestamptz + g * interval '1 second', ${wideRandoms}
    FROM generate_series(0, ${rows - 1}) AS t(g);

    INSERT INTO bench.narrow (time, value, series_id)
    SELECT '2026-01-01 00:00:00+00'::timestamptz + g * interval '1 second',
           random() * 100,
           s::smallint
    FROM generate_series(0, ${rows - 1}) AS tg(g),
         generate_series(0, ${channels - 1}) AS ts(s);
  `);
}

async function checkpointAll(conn: DuckDBConnection): Promise<void> {
  // Flush the WAL and write data to the main DB file in DuckDB's compressed block format.
  // Parallels the compress_chunk() step in the TimescaleDB benchmark.
  await conn.run(`CHECKPOINT;`);
}

async function analyzeAll(conn: DuckDBConnection): Promise<void> {
  await conn.run(`ANALYZE;`);
}

// Query shapes matching the visualization types in server/docs/query-model.md:
//   dim=0 → statistic (single avg)
//   dim=1 → histogram (100 bins × avg of paired series)
//   dim=2 → 2D heatmap (100×100 bins × avg of a third paired series)
// DuckDB 1.5 lacks width_bucket; FLOOR(value * BINS / 100)::INT is the direct equivalent
// since our data is uniform random over [0, 100].
function buildWideQuery(dim: number): string {
  if (dim === 0) {
    return `SELECT avg(c_0) FROM bench.wide`;
  }
  if (dim === 1) {
    return `
      SELECT FLOOR(c_0 * ${BINS} / 100)::INT AS b0, avg(c_1)
      FROM bench.wide
      GROUP BY b0
      ORDER BY b0
    `;
  }
  return `
    SELECT
      FLOOR(c_0 * ${BINS} / 100)::INT AS b0,
      FLOOR(c_1 * ${BINS} / 100)::INT AS b1,
      avg(c_2)
    FROM bench.wide
    GROUP BY b0, b1
    ORDER BY b0, b1
  `;
}

function buildNarrowQuery(dim: number): string {
  // Pivot via GROUP BY time + `max(value) FILTER` is ~1.9× faster than the K-CTE LEFT JOIN
  // shape on DuckDB at 1M rows. Semantically equivalent: each (time, series_id) is unique,
  // so max() over a single-row filter picks that row's value — joint distribution preserved
  // for 2D heatmaps.
  //
  // DuckDB-specific: the same rewrite catastrophically regresses on TimescaleDB because
  // the row-mode HashAggregate over K·N rows loses to parallel hash joins.
  if (dim === 0) {
    return `SELECT avg(value) FROM bench.narrow WHERE series_id = 0`;
  }
  if (dim === 1) {
    return `
      WITH pivoted AS (
        SELECT time,
               max(value) FILTER (WHERE series_id = 0) AS v0,
               max(value) FILTER (WHERE series_id = 1) AS v1
        FROM bench.narrow
        WHERE series_id IN (0, 1)
        GROUP BY time
      )
      SELECT FLOOR(v0 * ${BINS} / 100)::INT AS b0, avg(v1)
      FROM pivoted
      GROUP BY b0
      ORDER BY b0
    `;
  }
  return `
    WITH pivoted AS (
      SELECT time,
             max(value) FILTER (WHERE series_id = 0) AS v0,
             max(value) FILTER (WHERE series_id = 1) AS v1,
             max(value) FILTER (WHERE series_id = 2) AS v2
      FROM bench.narrow
      WHERE series_id IN (0, 1, 2)
      GROUP BY time
    )
    SELECT
      FLOOR(v0 * ${BINS} / 100)::INT AS b0,
      FLOOR(v1 * ${BINS} / 100)::INT AS b1,
      avg(v2)
    FROM pivoted
    GROUP BY b0, b1
    ORDER BY b0, b1
  `;
}

async function runBench(conn: DuckDBConnection, label: string): Promise<void> {
  const bench = new Bench({ time: 1000, warmupTime: 100, iterations: 3 });
  // Prepare once per variant so each iteration pays only execution cost, not SQL parse + plan.
  //
  // run() alone materializes into DuckDB's native memory without decoding to JS; getRowObjectsJS()
  // forces that decode so every bench in this directory measures the same thing — end-to-end query
  // latency including client-side row materialization. postgres.js and the InfluxDB HTTP path both
  // hand back plain JS objects, so without this DuckDB would be scored on a shorter pipeline.
  for (const dim of DIMS) {
    const wideStmt = await conn.prepare(buildWideQuery(dim));
    const narrowStmt = await conn.prepare(buildNarrowQuery(dim));
    bench.add(`dim=${String(dim)} wide`, async () => {
      await (await wideStmt.run()).getRowObjectsJS();
    });
    bench.add(`dim=${String(dim)} narrow`, async () => {
      await (await narrowStmt.run()).getRowObjectsJS();
    });
  }
  console.log(`Running benchmarks (${label})…`);
  await bench.run();
  console.log(`\n=== ${label} ===`);
  console.table(bench.table());
}

console.log(`Opening DuckDB at ${DB_PATH}…`);
cleanupDb(DB_PATH);
mkdirSync(dirname(DB_PATH), { recursive: true });

const instance = await DuckDBInstance.create(DB_PATH);
const conn = await DuckDBConnection.create(instance);

// preserve_insertion_order=false lets DuckDB reorder blocks internally for better locality.
// Increase threads if you want more parallelism per query.
await conn.run(`
  SET preserve_insertion_order = false;
`);

try {
  console.log(`Seeding ${ROWS.toLocaleString()} rows × ${CHANNELS} channels…`);
  await createSchemas(conn, CHANNELS);
  await seed(conn, ROWS, CHANNELS);
  await analyzeAll(conn);

  await runBench(conn, "pre-checkpoint");

  console.log("Checkpointing…");
  await checkpointAll(conn);
  await analyzeAll(conn);

  await runBench(conn, "post-checkpoint");
} finally {
  conn.closeSync();
  instance.closeSync();
  cleanupDb(DB_PATH);
}
