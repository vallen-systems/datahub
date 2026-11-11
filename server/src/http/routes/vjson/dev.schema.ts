import { z } from "@hono/zod-openapi";

export const RecreateDatabaseResponseSchema = z.object({ message: z.literal("recreated") });
