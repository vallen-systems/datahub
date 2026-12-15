import { setTimeout as sleep } from "node:timers/promises";
import { GenericContainer, Wait } from "testcontainers";
import { Bench } from "tinybench";

const ROWS = 100_000;
const CHANNELS = 3;
const BINS = 100;
const DIMS = [0, 1, 2];
const DB = "bench";
// 2026-01-01T00:00:00Z in seconds since epoch — matches the other benches.
const START_S = 1_767_225_600;
// Each line of LP is ~60 bytes, so 50_000 lines ≈ 3 MB per POST. Well under defaults.
const LP_CHUNK = 50_000;
// A snapshot needs one WAL flush (100ms) plus the snapshot itself; wait out several
// intervals after seeding so the phase below queries Parquet, not the write buffer.
const SETTLE_MS = 1000;

console.log("Starting InfluxDB 3 Core container…");
const container = await new GenericContainer("influxdb:3-core")
  .withCommand([
    "influxdb3",
    "serve",
    "--node-id",
    "bench-node",
    // Caveat when reading the numbers: Parquet lives in RAM here, while query-duckdb.ts
    // writes a real file and query.ts uses a disk-backed container. Fine for comparing
    // query shapes, not a like-for-like storage comparison.
    "--object-store",
    "memory",
    "--without-auth",
    // Force a Parquet snapshot after every WAL flush so the "persisted" phase below
    // hits Parquet, not the in-memory WAL buffer. Defaults are 1s / 600 files — way
    // too slow for a benchmark that finishes in seconds.
    "--wal-flush-interval",
    "100ms",
    "--wal-snapshot-size",
    "1",
  ])
  .withExposedPorts(8181)
  .withWaitStrategy(Wait.forHttp("/health", 8181))
  .start();

const baseUrl = `http://${container.getHost()}:${container.getMappedPort(8181)}`;

// Tried @influxdata/influxdb3-client (FlightSQL/gRPC + Arrow): slower than this HTTP path
// at dim=2 because the JS client decodes Arrow row-by-row into JS objects. Until a client
// exposes raw RecordBatch, HTTP+JSON is faster from Node.
async function http(path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(`${baseUrl}${path}`, init);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} on ${path}: ${await res.text()}`);
  }
  return res;
}

async function createDatabase(): Promise<void> {
  await http(`/api/v3/configure/database`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ db: DB }),
  });
}

async function writeLp(lines: string): Promise<void> {
  await http(`/api/v3/write_lp?db=${DB}&precision=second&accept_partial=false`, {
    method: "POST",
    headers: { "Content-Type": "text/plain; charset=utf-8" },
    body: lines,
  });
}

async function flushChunks(chunks: string[]): Promise<void> {
  if (chunks.length === 0) return;
  await writeLp(chunks.join("\n"));
  chunks.length = 0;
}

async function seed(rows: number, channels: number): Promise<void> {
  // Schema-on-write: first LP line defines the schema.
  //   bench_wide: no tags, channels float fields (c_0 … c_{channels-1})
  //   bench_narrow: series_id as tag (dict-encoded, partition-prunable), value as float field
  const chunks: string[] = [];
  for (let g = 0; g < rows; g++) {
    const ts = START_S + g;
    const fields = Array.from(
      { length: channels },
      (_, i) => `c_${String(i)}=${(Math.random() * 100).toFixed(4)}`,
    ).join(",");
    chunks.push(`bench_wide ${fields} ${String(ts)}`);
    if (chunks.length >= LP_CHUNK) await flushChunks(chunks);
  }
  await flushChunks(chunks);

  for (let g = 0; g < rows; g++) {
    const ts = START_S + g;
    for (let s = 0; s < channels; s++) {
      chunks.push(
        `bench_narrow,series_id=${String(s)} value=${(Math.random() * 100).toFixed(4)} ${String(ts)}`,
      );
    }
    if (chunks.length >= LP_CHUNK) await flushChunks(chunks);
  }
  await flushChunks(chunks);
}

async function querySql(q: string): Promise<void> {
  const res = await http(`/api/v3/query_sql`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ db: DB, q, format: "json" }),
  });
  // Parse to JS objects so the bench measures full end-to-end query latency, matching the
  // other benches — postgres.js returns parsed rows, and query-duckdb.ts calls
  // getRowObjectsJS() for the same reason. At dim=2 that is 10_000 rows of decode cost,
  // the same cost that made the Arrow client lose above; it is charged to every engine.
  await res.json();
}

// Query shapes matching the visualization types in server/docs/query-model.md:
//   dim=0 → statistic (single avg)
//   dim=1 → histogram (100 bins × avg of paired series)
//   dim=2 → 2D heatmap (100×100 bins × avg of a third paired series)
// DataFusion lacks width_bucket; CAST(FLOOR(value * BINS / 100) AS INT) matches query-duckdb.ts.
function buildWideQuery(dim: number): string {
  if (dim === 0) {
    return `SELECT avg(c_0) FROM bench_wide`;
  }
  if (dim === 1) {
    return `
      SELECT CAST(FLOOR(c_0 * ${BINS} / 100) AS INT) AS b0, avg(c_1)
      FROM bench_wide
      GROUP BY b0
      ORDER BY b0
    `;
  }
  return `
    SELECT
      CAST(FLOOR(c_0 * ${BINS} / 100) AS INT) AS b0,
      CAST(FLOOR(c_1 * ${BINS} / 100) AS INT) AS b1,
      avg(c_2)
    FROM bench_wide
    GROUP BY b0, b1
    ORDER BY b0, b1
  `;
}

function buildNarrowQuery(dim: number): string {
  // series_id is a tag → string in DataFusion. Pivot via GROUP BY time + max(value) FILTER,
  // matching the DuckDB shape (which beat the K-CTE LEFT JOIN on every engine tested so far).
  if (dim === 0) {
    return `SELECT avg(value) FROM bench_narrow WHERE series_id = '0'`;
  }
  if (dim === 1) {
    return `
      WITH pivoted AS (
        SELECT time,
               max(value) FILTER (WHERE series_id = '0') AS v0,
               max(value) FILTER (WHERE series_id = '1') AS v1
        FROM bench_narrow
        WHERE series_id IN ('0', '1')
        GROUP BY time
      )
      SELECT CAST(FLOOR(v0 * ${BINS} / 100) AS INT) AS b0, avg(v1)
      FROM pivoted
      GROUP BY b0
      ORDER BY b0
    `;
  }
  return `
    WITH pivoted AS (
      SELECT time,
             max(value) FILTER (WHERE series_id = '0') AS v0,
             max(value) FILTER (WHERE series_id = '1') AS v1,
             max(value) FILTER (WHERE series_id = '2') AS v2
      FROM bench_narrow
      WHERE series_id IN ('0', '1', '2')
      GROUP BY time
    )
    SELECT
      CAST(FLOOR(v0 * ${BINS} / 100) AS INT) AS b0,
      CAST(FLOOR(v1 * ${BINS} / 100) AS INT) AS b1,
      avg(v2)
    FROM pivoted
    GROUP BY b0, b1
    ORDER BY b0, b1
  `;
}

async function runBench(label: string): Promise<void> {
  const bench = new Bench({ time: 1000, warmupTime: 100, iterations: 3 });
  for (const dim of DIMS) {
    const wideSql = buildWideQuery(dim);
    const narrowSql = buildNarrowQuery(dim);
    bench.add(`dim=${String(dim)} wide`, async () => {
      await querySql(wideSql);
    });
    bench.add(`dim=${String(dim)} narrow`, async () => {
      await querySql(narrowSql);
    });
  }
  console.log(`Running benchmarks (${label})…`);
  await bench.run();
  console.log(`\n=== ${label} ===`);
  console.table(bench.table());
}

try {
  console.log(`Seeding ${ROWS.toLocaleString()} rows × ${CHANNELS} channels…`);
  await createDatabase();
  await seed(ROWS, CHANNELS);
  // Snapshots trigger during seeding with the wal-* flags above, but the final write is
  // still in the WAL when seed() returns — hence the settle. Parallels the "compressed"
  // phase of query.ts: steady-state historical query.
  // Re-run with the defaults (--wal-snapshot-size 600) to measure the WAL-only path.
  await sleep(SETTLE_MS);
  await runBench("parquet-persisted");
} finally {
  await container.stop();
}
