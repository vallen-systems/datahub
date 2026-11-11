/**
 * Multi-tier CAGG rollup: prototype planner + benchmark.
 *
 * Explores whether stitching a query range across the raw hypertable and the 1min/1h/1d
 * continuous aggregates beats reading any single table. The planner below is a self-contained
 * prototype — nothing in `src/` imports it, and it is kept here for the design reasoning it
 * encodes rather than as shipping code.
 *
 * Run: node bench/caggs-rollup.ts
 */
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import postgres from "postgres";
import { Bench } from "tinybench";

// ---------------------------------------------------------------------------------------------
// Rollup planner
// ---------------------------------------------------------------------------------------------

export type RollupTable = "data" | "data_1min" | "data_1h" | "data_1d";

export type RollupSelect = {
  table: RollupTable;
  from: Date;
  to: Date;
};

export type RollupPlan = {
  selects: RollupSelect[];
};

/**
 * The aggregate functions expressible over rollup columns. `types.ts` additionally has
 * `first`/`last`, which have no rollup form — a CAGG row keeps no positional value.
 */
export type RollupAggregateFn = "count" | "min" | "max" | "sum" | "avg" | "stddev";

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

function ceilTo(t: Date, intervalMs: number): Date {
  const ms = t.getTime();
  const r = ms % intervalMs;
  return r === 0 ? new Date(ms) : new Date(ms + (intervalMs - r));
}
function floorTo(t: Date, intervalMs: number): Date {
  const ms = t.getTime();
  return new Date(ms - (ms % intervalMs));
}
const min = (a: Date, b: Date) => (a.getTime() <= b.getTime() ? a : b);
const max = (a: Date, b: Date) => (a.getTime() >= b.getTime() ? a : b);
const lt = (a: Date, b: Date) => a.getTime() < b.getTime();

type Boundaries = {
  minuteStart: Date;
  hourStart: Date;
  dayStart: Date;
  dayEnd: Date;
  hourEnd: Date;
  minuteEnd: Date;
};

/**
 * Compute the minute/hour/day boundaries for a multi-tier rollup range.
 *
 * The plan stitches the range as
 *
 *     raw → 1min → 1h → 1d → 1h → 1min → raw
 *
 * which requires the following ordering so subranges are contiguous and non-overlapping:
 *
 *     from ≤ minuteStart ≤ hourStart ≤ dayStart ≤ dayEnd ≤ hourEnd ≤ minuteEnd ≤ to
 *
 * Inside-out clamp: minute bounds use their natural ceil(from)/floor(to); hour bounds clamp
 * into the minute window; day bounds into the hour window. Tiers with no whole bucket to fit
 * collapse to a single point and contribute zero selects downstream.
 */
function boundaries(from: Date, to: Date): Boundaries {
  let minuteStart = ceilTo(from, MINUTE_MS);
  let hourStart = ceilTo(from, HOUR_MS);
  let dayStart = ceilTo(from, DAY_MS);
  let minuteEnd = floorTo(to, MINUTE_MS);
  let hourEnd = floorTo(to, HOUR_MS);
  let dayEnd = floorTo(to, DAY_MS);

  minuteStart = min(minuteStart, to);
  minuteEnd = max(minuteEnd, from);
  if (lt(minuteEnd, minuteStart)) {
    minuteStart = to;
    minuteEnd = to;
  }

  hourStart = max(min(hourStart, minuteEnd), minuteStart);
  hourEnd = max(min(hourEnd, minuteEnd), minuteStart);
  if (lt(hourEnd, hourStart)) {
    hourStart = minuteEnd;
    hourEnd = minuteEnd;
  }

  dayStart = max(min(dayStart, hourEnd), hourStart);
  dayEnd = max(min(dayEnd, hourEnd), hourStart);
  if (lt(dayEnd, dayStart)) {
    dayStart = hourEnd;
    dayEnd = hourEnd;
  }

  return { minuteStart, hourStart, dayStart, dayEnd, hourEnd, minuteEnd };
}

function singleTierSelect(from: Date, to: Date, intervalMs: number): RollupSelect {
  let table: RollupTable;
  if (intervalMs < MINUTE_MS) table = "data";
  else if (intervalMs % DAY_MS === 0) table = "data_1d";
  else if (intervalMs % HOUR_MS === 0) table = "data_1h";
  else table = "data_1min";
  return { table, from, to };
}

// Order: raw → 1min → 1h → 1d → 1h → 1min → raw. Empty branches are naturally omitted.
function multiTierSelects(from: Date, to: Date): RollupSelect[] {
  const b = boundaries(from, to);
  const selects: RollupSelect[] = [];
  if (lt(from, b.minuteStart)) {
    selects.push({ table: "data", from, to: b.minuteStart });
  }
  if (lt(b.minuteStart, b.hourStart)) {
    selects.push({ table: "data_1min", from: b.minuteStart, to: b.hourStart });
  }
  if (lt(b.hourStart, b.dayStart)) {
    selects.push({ table: "data_1h", from: b.hourStart, to: b.dayStart });
  }
  if (lt(b.dayStart, b.dayEnd)) {
    selects.push({ table: "data_1d", from: b.dayStart, to: b.dayEnd });
  }
  if (lt(b.dayEnd, b.hourEnd)) {
    selects.push({ table: "data_1h", from: b.dayEnd, to: b.hourEnd });
  }
  if (lt(b.hourEnd, b.minuteEnd)) {
    selects.push({ table: "data_1min", from: b.hourEnd, to: b.minuteEnd });
  }
  if (lt(b.minuteEnd, to)) {
    selects.push({ table: "data", from: b.minuteEnd, to });
  }
  return selects;
}

/**
 * Plan a rollup query over `[from, to)`.
 *
 * With `intervalMs`, emits a single-tier plan: the coarsest table whose bucket width divides
 * the interval (data_1d, data_1h, data_1min). Sub-minute intervals fall through to raw `data`.
 * Appropriate for time-series queries with uniform buckets.
 *
 * Without `intervalMs`, emits a multi-tier plan: up to seven subranges using the coarsest table
 * each position allows, with raw slivers at the ends and progressively coarser CAGGs toward the
 * middle. Appropriate for scalar reduction over a bounded range.
 */
export function rollupPlan(from: Date, to: Date, intervalMs?: number): RollupPlan {
  const selects =
    intervalMs === undefined
      ? multiTierSelects(from, to)
      : [singleTierSelect(from, to, intervalMs)];
  return { selects };
}

function rollupSubquerySingle(select: RollupSelect, seriesId: number): string {
  const where = `series_id = ${seriesId}
    AND time >= '${select.from.toISOString()}'::timestamptz
    AND time < '${select.to.toISOString()}'::timestamptz`;
  if (select.table === "data") {
    return `SELECT
      time,
      1::int8 AS value_cnt,
      value AS value_min, value AS value_max,
      value AS value_sum, value * value AS value_sum_sq
    FROM data WHERE ${where}`;
  }
  return `SELECT
    time,
    value_cnt::int8 AS value_cnt,
    value_min, value_max, value_sum, value_sum_sq
  FROM ${select.table} WHERE ${where}`;
}

/**
 * Generate SQL subquery from a `RollupPlan` for a given `seriesId`.
 *
 * The query consists of a UNION-ALL of each plan select, each emitting the common rollup
 * column shape: (time, value_cnt, value_min, value_max, value_sum, value_sum_sq).
 *
 * Empty plans render as a zero-row shape-matching SELECT (`WHERE FALSE`), so callers can
 * always wrap the result in a CTE without special-casing empty ranges.
 */
export function rollupSubquery(plan: RollupPlan, seriesId: number): string {
  if (plan.selects.length === 0) {
    return `SELECT
      NULL::timestamptz AS time,
      NULL::int8 AS value_cnt,
      NULL::float8 AS value_min,
      NULL::float8 AS value_max,
      NULL::float8 AS value_sum,
      NULL::float8 AS value_sum_sq
    WHERE FALSE`;
  }
  return plan.selects.map((s) => rollupSubquerySingle(s, seriesId)).join("\n  UNION ALL\n  ");
}

/**
 * Outer aggregation expression over the rollup columns of the CTE aliased as `cteAlias`.
 *
 * Each `RollupAggregateFn` composes from the rollup columns: count/sum/min/max directly, avg from
 * sum/cnt, stddev from sum/sum_sq/cnt using the sample formula to match PostgreSQL's default
 * `stddev()` = `stddev_samp()`.
 */
export function rollupAggExpr(fn: RollupAggregateFn, cteAlias: string): string {
  const cnt = `${cteAlias}.value_cnt`;
  const sum = `${cteAlias}.value_sum`;
  const sumSq = `${cteAlias}.value_sum_sq`;
  switch (fn) {
    case "count":
      return `sum(${cnt})::float8`;
    case "min":
      return `min(${cteAlias}.value_min)`;
    case "max":
      return `max(${cteAlias}.value_max)`;
    case "sum":
      return `sum(${sum})`;
    case "avg":
      return `sum(${sum})::float8 / NULLIF(sum(${cnt}), 0)`;
    case "stddev":
      // Sample stddev matching PG's stddev() = stddev_samp(): NULLIF on (n−1) → NULL for n ≤ 1.
      return `sqrt((sum(${sumSq}) - sum(${sum})^2 / NULLIF(sum(${cnt}), 0)) / NULLIF(sum(${cnt}) - 1, 0))`;
  }
}

// ---------------------------------------------------------------------------------------------
// Benchmark
// ---------------------------------------------------------------------------------------------

const DAYS = 30;
const SECONDS_PER_DAY = 86400;
const TOTAL_ROWS = DAYS * SECONDS_PER_DAY;
const LIVE_TAIL_MINUTES = 30;

async function setupSchema(sql: postgres.Sql): Promise<void> {
  await sql.unsafe(`
    CREATE TABLE data (
      time      timestamptz NOT NULL,
      value     float8      NOT NULL,
      series_id int4        NOT NULL,

      UNIQUE (series_id, time)
    ) WITH (
      tsdb.hypertable,
      tsdb.partition_column       = 'time',
      tsdb.chunk_interval         = '1 day',
      tsdb.segmentby              = 'series_id',
      tsdb.orderby                = 'time DESC',
      tsdb.sparse_index           = 'minmax(value)',
      tsdb.create_default_indexes = false
    );

    CREATE MATERIALIZED VIEW data_1min
    WITH (tsdb.continuous, tsdb.materialized_only = false) AS
    SELECT
      series_id,
      time_bucket(interval '1 minute', data.time) AS time,
      count(*)           AS value_cnt,
      min(value)         AS value_min,
      max(value)         AS value_max,
      sum(value)         AS value_sum,
      sum(value * value) AS value_sum_sq
    FROM data
    GROUP BY series_id, time_bucket(interval '1 minute', data.time)
    WITH NO DATA;

    CREATE MATERIALIZED VIEW data_1h
    WITH (tsdb.continuous) AS
    SELECT
      series_id,
      time_bucket(interval '1 hour', data_1min.time) AS time,
      sum(value_cnt)    AS value_cnt,
      min(value_min)    AS value_min,
      max(value_max)    AS value_max,
      sum(value_sum)    AS value_sum,
      sum(value_sum_sq) AS value_sum_sq
    FROM data_1min
    GROUP BY series_id, time_bucket(interval '1 hour', data_1min.time)
    WITH NO DATA;

    CREATE MATERIALIZED VIEW data_1d
    WITH (tsdb.continuous) AS
    SELECT
      series_id,
      time_bucket(interval '1 day', data_1h.time) AS time,
      sum(value_cnt)    AS value_cnt,
      min(value_min)    AS value_min,
      max(value_max)    AS value_max,
      sum(value_sum)    AS value_sum,
      sum(value_sum_sq) AS value_sum_sq
    FROM data_1h
    GROUP BY series_id, time_bucket(interval '1 day', data_1h.time)
    WITH NO DATA;
  `);
}

async function seed(sql: postgres.Sql): Promise<void> {
  await sql.unsafe(`
    INSERT INTO data (time, value, series_id)
    SELECT '2026-01-01 UTC'::timestamptz + g * interval '1 second', random() * 100, 1
    FROM generate_series(0, ${TOTAL_ROWS - 1}) g;
  `);
}

async function seedLiveTail(sql: postgres.Sql): Promise<void> {
  await sql.unsafe(`
    INSERT INTO data (time, value, series_id)
    SELECT '2026-01-01 UTC'::timestamptz + (${TOTAL_ROWS} + g) * interval '1 second',
           random() * 100, 1
    FROM generate_series(0, ${LIVE_TAIL_MINUTES * 60 - 1}) g;
  `);
}

async function refreshCaggs(sql: postgres.Sql): Promise<void> {
  await sql.unsafe(`CALL refresh_continuous_aggregate('data_1min', NULL, NULL);`);
  await sql.unsafe(`CALL refresh_continuous_aggregate('data_1h',   NULL, NULL);`);
  await sql.unsafe(`CALL refresh_continuous_aggregate('data_1d',   NULL, NULL);`);
}

async function analyzeAll(sql: postgres.Sql): Promise<void> {
  await sql.unsafe(`ANALYZE data;`);
}

type Range = { label: string; start: string; end: string };
const ranges: Range[] = [
  { label: "30d aligned", start: "2026-01-01 00:00:00 UTC", end: "2026-01-31 00:00:00 UTC" },
  { label: "7d with tails", start: "2026-01-15 14:37:23 UTC", end: "2026-01-22 08:21:34 UTC" },
  { label: "3d + 5m tail", start: "2026-01-15 00:00:00 UTC", end: "2026-01-18 00:05:00 UTC" },
];

// Inlined literals (not parameters) match renderSql in src/storage/query/render.ts and
// preserve startup chunk exclusion on the raw hypertable.
type PathRunner = (sql: postgres.Sql, r: Range) => Promise<unknown>;
const paths: Record<string, PathRunner> = {
  raw: (sql, { start, end }) =>
    sql.unsafe(`
      SELECT avg(value) FROM data
      WHERE series_id = 1
        AND time >= '${start}'::timestamptz AND time < '${end}'::timestamptz
    `),
  data_1min: (sql, { start, end }) =>
    sql.unsafe(`
      SELECT sum(value_sum)::float8 / nullif(sum(value_cnt), 0) FROM data_1min
      WHERE series_id = 1
        AND time >= '${start}'::timestamptz AND time < '${end}'::timestamptz
    `),
  data_1h: (sql, { start, end }) =>
    sql.unsafe(`
      SELECT sum(value_sum)::float8 / nullif(sum(value_cnt), 0) FROM data_1h
      WHERE series_id = 1
        AND time >= '${start}'::timestamptz AND time < '${end}'::timestamptz
    `),
  data_1d: (sql, { start, end }) =>
    sql.unsafe(`
      SELECT sum(value_sum)::float8 / nullif(sum(value_cnt), 0) FROM data_1d
      WHERE series_id = 1
        AND time >= '${start}'::timestamptz AND time < '${end}'::timestamptz
    `),
  rollup_scalar: (sql, { start, end }) => {
    const plan = rollupPlan(new Date(start), new Date(end));
    return sql.unsafe(`
      WITH d0 AS (${rollupSubquery(plan, 1)})
      SELECT ${rollupAggExpr("avg", "d0")} AS avg FROM d0
    `);
  },
};

async function runBench(sql: postgres.Sql): Promise<void> {
  const bench = new Bench({ time: 1000, warmupTime: 100, iterations: 3 });
  for (const r of ranges) {
    for (const [name, run] of Object.entries(paths)) {
      bench.add(`[${r.label}] ${name}`, async () => {
        await run(sql, r);
      });
    }
  }
  console.log("Running benchmarks…");
  await bench.run();
  console.table(bench.table());
}

console.log("Starting TimescaleDB container…");
const container = await new PostgreSqlContainer("timescale/timescaledb:latest-pg18")
  .withSharedMemorySize(1024 * 1024 * 1024)
  .start();
const sql = postgres(container.getConnectionUri(), { max: 1 });

try {
  console.log("Setting up schema…");
  await setupSchema(sql);
  console.log(`Seeding ${TOTAL_ROWS.toLocaleString()} rows (1 Hz × ${DAYS} days)…`);
  await seed(sql);
  console.log("Materializing CAGGs (1min → 1h → 1d)…");
  await refreshCaggs(sql);
  console.log(`Seeding ${LIVE_TAIL_MINUTES}-minute live tail…`);
  await seedLiveTail(sql);
  await analyzeAll(sql);
  await runBench(sql);
} finally {
  await sql.end();
  await container.stop();
}
