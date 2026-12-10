import postgres from "postgres";
import { GenericContainer, Wait } from "testcontainers";
import { Bench } from "tinybench";

const ROWS = 100_000;
const CHANNELS = 3;
const BINS = 100;
const DIMS = [0, 1, 2];

async function createSchemas(sql: postgres.Sql, channels: number): Promise<void> {
  // QuestDB has no CREATE SCHEMA; use bench_* naming convention.
  // TIMESTAMP(time) designates the time column; PARTITION BY DAY matches TSDB's chunk interval.
  const wideCols = Array.from({ length: channels }, (_, i) => `c_${i} DOUBLE`).join(", ");
  await sql.unsafe(`
    CREATE TABLE bench_wide (
      time TIMESTAMP,
      ${wideCols}
    ) TIMESTAMP(time) PARTITION BY DAY
  `);
  await sql.unsafe(`
    CREATE TABLE bench_narrow (
      time      TIMESTAMP,
      value     DOUBLE,
      series_id SHORT
    ) TIMESTAMP(time) PARTITION BY DAY
  `);
}

async function seed(sql: postgres.Sql, rows: number, channels: number): Promise<void> {
  // QuestDB idioms: timestamp_sequence(start, stepUs) produces consecutive timestamps;
  // rnd_double() gives uniform [0, 1); long_sequence(n) is the row-generator.
  const wideRandoms = Array.from({ length: channels }, () => "rnd_double() * 100").join(", ");
  await sql.unsafe(`
    INSERT INTO bench_wide
    SELECT
      timestamp_sequence('2026-01-01T00:00:00.000000Z', 1000000) AS ts,
      ${wideRandoms}
    FROM long_sequence(${rows})
  `);
  for (let s = 0; s < channels; s++) {
    await sql.unsafe(`
      INSERT INTO bench_narrow
      SELECT
        timestamp_sequence('2026-01-01T00:00:00.000000Z', 1000000) AS ts,
        rnd_double() * 100,
        cast(${s} AS SHORT)
      FROM long_sequence(${rows})
    `);
  }
}

// Query shapes matching the visualization types in server/docs/query-model.md:
//   dim=0 → statistic (single avg)
//   dim=1 → histogram (100 bins × avg of paired series)
//   dim=2 → 2D heatmap (100×100 bins × avg of a third paired series)
// QuestDB lacks width_bucket; FLOOR-based binning matches query-duckdb.ts.
function buildWideQuery(dim: number): string {
  if (dim === 0) {
    return `SELECT avg(c_0) FROM bench_wide`;
  }
  if (dim === 1) {
    return `
      SELECT cast(floor(c_0 * ${BINS} / 100) AS INT) b0, avg(c_1)
      FROM bench_wide
      GROUP BY b0
      ORDER BY b0
    `;
  }
  return `
    SELECT
      cast(floor(c_0 * ${BINS} / 100) AS INT) b0,
      cast(floor(c_1 * ${BINS} / 100) AS INT) b1,
      avg(c_2)
    FROM bench_wide
    GROUP BY b0, b1
    ORDER BY b0, b1
  `;
}

function buildNarrowQuery(dim: number): string {
  // QuestDB resolves `d0.value` ambiguously when multiple CTEs expose the same name;
  // rename each CTE's value to a unique alias so unqualified references work.
  // ASOF JOIN uses the designated timestamp automatically (no ON clause needed) and
  // is QuestDB's specialized time-align join operator — the intended shape for this pattern.
  if (dim === 0) {
    return `
      WITH
        d0 AS (SELECT time, value AS v0 FROM bench_narrow WHERE series_id = 0)
      SELECT avg(v0)
      FROM d0
    `;
  }
  if (dim === 1) {
    return `
      WITH
        d0 AS (SELECT time, value AS v0 FROM bench_narrow WHERE series_id = 0),
        d1 AS (SELECT time, value AS v1 FROM bench_narrow WHERE series_id = 1)
      SELECT cast(floor(v0 * ${BINS} / 100) AS INT) b0, avg(v1)
      FROM d0
      ASOF JOIN d1
      GROUP BY b0
      ORDER BY b0
    `;
  }
  return `
    WITH
      d0 AS (SELECT time, value AS v0 FROM bench_narrow WHERE series_id = 0),
      d1 AS (SELECT time, value AS v1 FROM bench_narrow WHERE series_id = 1),
      d2 AS (SELECT time, value AS v2 FROM bench_narrow WHERE series_id = 2)
    SELECT
      cast(floor(v0 * ${BINS} / 100) AS INT) b0,
      cast(floor(v1 * ${BINS} / 100) AS INT) b1,
      avg(v2)
    FROM d0
    ASOF JOIN d1
    ASOF JOIN d2
    GROUP BY b0, b1
    ORDER BY b0, b1
  `;
}

console.log("Starting QuestDB container…");
const container = await new GenericContainer("questdb/questdb:latest")
  .withExposedPorts(8812, 9000)
  .withWaitStrategy(Wait.forListeningPorts())
  .start();

// QuestDB speaks pg wire on 8812 with admin/quest credentials.
// prepare: false — use simple query protocol; QuestDB's extended protocol has quirks.
const sql = postgres({
  host: container.getHost(),
  port: container.getMappedPort(8812),
  database: "qdb",
  user: "admin",
  password: "quest",
  max: 1,
  prepare: false,
});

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
  await runBench("questdb");
} finally {
  await sql.end();
  await container.stop();
}
