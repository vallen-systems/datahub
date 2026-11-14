import { configDefaults, defineConfig } from "vitest/config";

// One container (`global-setup.ts`). Not isolated, so a worker keeps its database across files.
const postgresProject = {
  globalSetup: ["src/storage/test-utils/global-setup.ts"],
  isolate: false,
  maxWorkers: 4,
  sequence: { groupOrder: 1 },
};

export default defineConfig({
  test: {
    testTimeout: 60_000,
    hookTimeout: 60_000,
    pool: "forks",
    silent: "passed-only",
    projects: [
      {
        extends: true,
        test: {
          name: "api",
          include: ["src/**/*.test.ts"],
          exclude: [...configDefaults.exclude, "src/storage/**"],
          setupFiles: ["src/http/test-utils/undocumented-setup.ts"],
          sequence: { groupOrder: 0 },
        },
      },
      {
        extends: true,
        test: {
          name: "storage",
          include: ["src/storage/**/*.test.ts"],
          ...postgresProject,
        },
      },
      {
        extends: true,
        test: {
          name: "e2e",
          include: ["e2e/**/*.test.ts"],
          setupFiles: ["src/http/test-utils/undocumented-setup.ts"],
          ...postgresProject,
        },
      },
    ],
  },
});
