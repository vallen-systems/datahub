import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { resolveBinary } from "dbmate";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Single source of truth for the Postgres image is compose.yaml.
const COMPOSE_FILE = resolve(import.meta.dirname, "../../../../compose.yaml");
const IMAGE = /image:\s*(timescale\/timescaledb:\S+)/.exec(
  readFileSync(COMPOSE_FILE, "utf-8"),
)![1]!;
const MIGRATIONS_DIR = resolve(import.meta.dirname, "../../../db/migrations");

export function migrate(databaseUrl: string): void {
  execFileSync(
    resolveBinary(),
    ["--migrations-dir", MIGRATIONS_DIR, "--no-dump-schema", "migrate"],
    {
      stdio: "pipe",
      env: { ...process.env, DATABASE_URL: databaseUrl, PGSSLMODE: "disable" },
    },
  );
}

/** A throwaway Postgres. Free of vitest, so plain node can import it (`fuzz/run.ts`). */
export async function startPostgres(): Promise<
  { url: string; stop: () => Promise<void> } & AsyncDisposable
> {
  // Throwaway, so no durability.
  const container = await new PostgreSqlContainer(IMAGE)
    .withCommand([
      "postgres",
      "-c",
      "fsync=off",
      "-c",
      "synchronous_commit=off",
      "-c",
      "full_page_writes=off",
    ])
    .start();
  const stop = async () => {
    await container.stop();
  };
  return { url: container.getConnectionUri(), stop, [Symbol.asyncDispose]: stop };
}
