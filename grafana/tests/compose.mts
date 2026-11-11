// `pnpm run e2e:compose <args>`: docker compose on this checkout's E2E stack.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { composeArgs } from './stack.mts';

const args = [...composeArgs(path.join(import.meta.dirname, '..')), ...process.argv.slice(2)];
const { status, error } = spawnSync('docker', args, { stdio: 'inherit' });
if (error) {
  console.error(error.message);
}
process.exitCode = status ?? 1;
