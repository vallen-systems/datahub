import type { EpochMicroseconds } from "#types.ts";
import { gridEdge } from "./grid.ts";
import type { ResolvedQuery } from "./resolve.ts";
import type { AggregationResult, DimensionResult, QueryResult } from "./types.ts";

/** Turn the statement's rows, as `.values()` yields them, into the columnar result. */
export function decodeResult(resolved: ResolvedQuery, rows: unknown[][]): QueryResult {
  const column = (i: number): unknown[] => rows.map((row) => row[i]);

  const dimensions = resolved.dimensions.map((dim, i): DimensionResult => {
    const values = column(i);
    switch (dim.kind) {
      case "time":
        return { kind: "time", grid: dim.grid, values: values as EpochMicroseconds[] };
      case "tag":
        return {
          kind: "tag",
          column: dim.column,
          values: values.map((index) => dim.groups[index as number]!.value),
        };
      case "field": {
        const { grid, column: field } = dim;
        if (grid === null) return { kind: "field", column: field, grid, values: [] };
        // width_bucket indices are 1-based; each maps to its bucket's lower edge.
        const edges = values.map((index) => gridEdge(grid, (index as number) - 1));
        return { kind: "field", column: field, grid, values: edges };
      }
    }
  });

  const aggregations = resolved.aggregations.map((agg, i): AggregationResult => {
    const values = column(resolved.dimensions.length + i) as (number | null)[];
    // A count answers 0 where other functions answer a gap: SQL's `count` already does, and the
    // `sum` a stored count derives must match it. Buckets the result omits stay omitted.
    return {
      column: agg.column,
      fn: agg.fn,
      values: agg.fn === "count" ? values.map((v) => v ?? 0) : values,
    };
  });

  const n = resolved.dimensions.length + resolved.aggregations.length;
  const points = rows.reduce((sum, row) => sum + (row[n] as number), 0);

  return { dimensions, aggregations, stats: { points } };
}
