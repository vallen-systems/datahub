import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';

/** `docker compose` args for this checkout's E2E stack. `dir` is the plugin directory. */
export function composeArgs(dir: string) {
  // One stack per checkout: worktrees can't rebuild or `down -v` each other's. The hash keeps
  // same-named checkouts apart; lowercased because shells differ in drive and folder case.
  // Paths keep their case: Compose's build rejects a Dockerfile path that differs in case from the real one.
  const root = path.resolve(dir, '..');
  const id = root.toLowerCase();
  const name = path.basename(id).replace(/[^a-z0-9_-]/g, '-');
  const hash = createHash('sha256').update(id).digest('hex').slice(0, 6);
  return [
    'compose',
    '-p',
    `datahub-e2e-${name}-${hash}`,
    '--env-file',
    path.join(root, '.env.example'),
    '--env-file',
    path.join(dir, '.env.e2e'),
    '-f',
    path.join(root, 'compose.yaml'),
    '-f',
    path.join(root, 'compose.build.yaml'),
    '-f',
    path.join(dir, 'compose.e2e.yaml'),
  ];
}

/** Host port of `service:port`; '' when the stack is down (docker says so on stderr). */
export function hostPort(dir: string, service: string, port: number) {
  const { stdout } = spawnSync('docker', [...composeArgs(dir), 'port', service, String(port)], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  return stdout?.trim().split(':').pop() ?? '';
}
