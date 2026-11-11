import type { TestProject } from "vitest/node";
import { startPostgres } from "./postgres.ts";

declare module "vitest" {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- a `type` breaks the merge
  export interface ProvidedContext {
    postgresUrl?: string;
  }
}

/** One container for all projects. Vitest runs their setups in turn, so the first starts it. */
export default async function setup(project: TestProject) {
  const root = project.vitest.getRootProject();
  if (root.getProvidedContext().postgresUrl) return;
  const postgres = await startPostgres();
  root.provide("postgresUrl", postgres.url);
  return postgres.stop;
}
