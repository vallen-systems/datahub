import pino, { type Bindings, type LevelWithSilent, type Logger } from "pino";

export type { Bindings, Logger };

/** JSON on stdout; `pnpm run dev` pipes it through pino-pretty, which production never installs. */
export function createLogger(level: LevelWithSilent): Logger {
  return pino({
    level,
    // `"level":"info"` rather than pino's numeric 30: Grafana derives `detected_level` from it.
    formatters: { level: (label) => ({ level: label }) },
  });
}
