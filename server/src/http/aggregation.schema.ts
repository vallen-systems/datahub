import { z } from "@hono/zod-openapi";
import { AGGREGATE_FNS } from "#aggregation.ts";

export const AggregateFnSchema = z.enum(AGGREGATE_FNS);
