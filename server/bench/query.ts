import { PostgreSqlContainer } from "@testcontainers/postgresql";
import postgres from "postgres";
import { Bench } from "tinybench";

const ROWS = 100_000;
const CHANNELS = 3;
const BINS = 100;
const DIMS = [0, 1, 2];

async function createSchemas(sql: postgres.Sql, channels: number): Promise<void> {
  const wideCols = Array.from({ length: channels }, (_, i) => `c_${i} float8 NOT NULL`).join(", ");
  await sql.unsafe(`
    CREATE SCHEMA bench;

    CREATE TABLE bench.wide (
      time timestamptz NOT NULL,
      ${wideCols}
    ) WITH (
      tsdb.hypertable,
      tsdb.partition_column       = 'time',
      tsdb.chunk_interval         = '1 day',
      tsdb.orderby                = 'time DESC',
      tsdb.create_default_indexes = false
    );

    CREATE TABLE bench.narrow (
      time      timestamptz NOT NULL,
      value     float8 NOT NULL,
      series_id int2 NOT NULL,

      UNIQUE (series_id, time)
    ) WITH (
      tsdb.hypertable,
      tsdb.partition_column       = 'time',
      tsdb.chunk_interval         = '1 day',
      tsdb.segmentby              = 'series_id',
      tsdb.orderby                = 'time DESC',
      tsdb.create_default_indexes = false
    );
  `);
}

async function seed(sql: postgres.Sql, rows: number, channels: number): Promise<void> {
  const wideRandoms = Array.from({ length: channels }, () => "random() * 100").join(", ");
  await sql.unsafe(`
    INSERT INTO bench.wide
    SELECT '2026-01-01 UTC'::timestamptz + g * interval '1 second', ${wideRandoms}
    FROM generate_series(0, ${rows - 1}) g;

    INSERT INTO bench.narrow (time, value, series_id)
    SELECT '2026-01-01 UTC'::timestamptz + g * interval '1 second', random() * 100, s
    FROM generate_series(0, ${rows - 1}) g, generate_series(0, ${channels - 1}) s;
  `);
}

async function compressAll(sql: postgres.Sql): Promise<void> {
  // compress_chunk(chunk, if_not_compressed => true) is idempotent.
  await sql.unsafe(`
    SELECT compress_chunk(c, true) FROM show_chunks('bench.wide') c;
    SELECT compress_chunk(c, true) FROM show_chunks('bench.narrow') c;
  `);
}

async function analyzeAll(sql: postgres.Sql): Promise<void> {
  // Refresh planner stats so benches measure storage tradeoffs, not plan misfires.
  await sql.unsafe(`ANALYZE bench.wide; ANALYZE bench.narrow;`);
}

// Query shapes matching the visualization types in server/docs/query-model.md:
//   dim=0 → statistic (single avg)
//   dim=1 → histogram (100 bins × avg of paired series)
//   dim=2 → 2D heatmap (100×100 bins × avg of a third paired series)
function buildWideQuery(dim: number): string {
  if (dim === 0) {
    return `SELECT avg(c_0) FROM bench.wide`;
  }
  if (dim === 1) {
    return `
      SELECT width_bucket(c_0, 0, 100, ${BINS}) AS b0, avg(c_1)
      FROM bench.wide
      GROUP BY b0
      ORDER BY b0
    `;
  }
  return `
    SELECT
      width_bucket(c_0, 0, 100, ${BINS}) AS b0,
      width_bucket(c_1, 0, 100, ${BINS}) AS b1,
      avg(c_2)
    FROM bench.wide
    GROUP BY b0, b1
    ORDER BY b0, b1
  `;
}

function buildNarrowQuery(dim: number): string {
  if (dim === 0) {
    return `
      WITH
        d0 AS (SELECT time, value FROM bench.narrow WHERE series_id = 0)
      SELECT avg(d0.value)
      FROM d0`;
  }
  if (dim === 1) {
    return `
      WITH
        d0 AS (SELECT time, value FROM bench.narrow WHERE series_id = 0),
        d1 AS (SELECT time, value FROM bench.narrow WHERE series_id = 1)
      SELECT width_bucket(d0.value, 0, 100, ${BINS}) AS b0, avg(d1.value)
      FROM d0
      LEFT JOIN d1 USING (time)
      GROUP BY b0
      ORDER BY b0
    `;
  }
  return `
    WITH
      d0 AS (SELECT time, value FROM bench.narrow WHERE series_id = 0),
      d1 AS (SELECT time, value FROM bench.narrow WHERE series_id = 1),
      d2 AS (SELECT time, value FROM bench.narrow WHERE series_id = 2)
    SELECT
      width_bucket(d0.value, 0, 100, ${BINS}) AS b0,
      width_bucket(d1.value, 0, 100, ${BINS}) AS b1,
      avg(d2.value)
    FROM d0
    LEFT JOIN d1 USING (time)
    LEFT JOIN d2 USING (time)
    GROUP BY b0, b1
    ORDER BY b0, b1
  `;
}

console.log("Starting TimescaleDB container…");
const container = await new PostgreSqlContainer("timescale/timescaledb:latest-pg18")
  .withSharedMemorySize(1024 * 1024 * 1024)
  .start();

const sql = postgres(container.getConnectionUri(), { max: 1 });

async function runBench(label: string): Promise<void> {
  const bench = new Bench({ time: 1000, warmupTime: 100, iterations: 3 });
  for (const dim of DIMS) {
    const wideSql = buildWideQuery(dim);
    const narrowSql = buildNarrowQuery(dim);
    bench.add(`dim=${String(dim)} wide`, async () => {
      await sql.unsafe(wideSql);
    });
    bench.add(`dim=${String(dim)} narrow`, async () => {
      await sql.unsafe(narrowSql);
    });
  }
  console.log(`Running benchmarks (${label})…`);
  await bench.run();
  console.log(`\n=== ${label} ===`);
  console.table(bench.table());
}

try {
  console.log(`Seeding ${ROWS.toLocaleString()} rows × ${CHANNELS} channels…`);
  await createSchemas(sql, CHANNELS);
  await seed(sql, ROWS, CHANNELS);
  await analyzeAll(sql);

  await runBench("uncompressed");

  console.log("Compressing chunks…");
  await compressAll(sql);
  await analyzeAll(sql);

  await runBench("compressed");
} finally {
  await sql.end();
  await container.stop();
}
