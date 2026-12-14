Clients write time series over HTTP → server (Hono, postgres.js) → TimescaleDB ← Grafana plugin (Go data source proxies queries and admin calls to the server).

- Server: `server/`
- Grafana plugin: `grafana/`
- Docs and website (VitePress): `docs/`

## Code
- Comment only when necessary; brief, never restating the code.
- Test through real boundaries, not internals. No tautological tests.
- After adding tests, merge or simplify redundant ones.

## Done when
- Lint, typecheck and tests pass for every area touched: server and plugin frontend `pnpm run lint:fix`, then `pnpm run check`; plugin backend the Go commands below.
- Server ↔ plugin contract or UI flow changed: plugin E2E (Playwright) passes too.
- Docs changed: `pnpm run lint:fix`; docs or server API changed: site build passes.
- Report skipped or failing checks; don't claim done.

## Commands
Server (`server/`):
- All checks (no fixes): `pnpm run check`
- Test: `pnpm test`; one project: `pnpm test --project api|storage|e2e`
- Fix lint/format: `pnpm run lint:fix`
- Typecheck: `pnpm run typecheck`
- Regenerate `openapi.json`: `pnpm run openapi`
- Fuzz (Docker): `pnpm run fuzz [--max-time <s>] [--seed <n>]`. Arguments go to Schemathesis.

Plugin frontend (`grafana/`):
- All checks (no fixes): `pnpm run check`
- Test: `pnpm run test:ci`
- Fix lint/format: `pnpm run lint:fix`
- Typecheck: `pnpm run typecheck`

Plugin backend (`grafana/`):
- Test: `go test ./pkg/...`
- Lint: `golangci-lint run ./pkg/...`; fix: `golangci-lint run --fix ./pkg/...`
- Format check: `gofmt -l pkg` (must print nothing)

Website (`docs/`):
- Dev server: `pnpm run dev`
- Build: `pnpm run build`; fails on dead links
- Check format: `pnpm run lint`; fix: `pnpm run lint:fix`

Plugin E2E (`grafana/`):
- First time: `pnpm exec playwright install chromium`
- Test: `pnpm run e2e [<file> | --grep <name> | --last-failed]`. Rebuilds the stack from source (cached when unchanged); bare `pnpm exec playwright test` may hit a stale stack, local `pnpm run build` is unused.
- Stack only: `pnpm run e2e:up`; when done, and before removing a worktree: `pnpm run e2e:down`

E2E failure, cheapest first:
1. `test-results/<test>/error-context.md`: error and page snapshot.
2. Trace: `pnpm exec playwright trace open test-results/<test>/trace.zip`, then `pnpm exec playwright trace [errors | console --errors-only | requests --failed]`.
3. Service logs: `pnpm run e2e:compose logs --since 5m [server|grafana]`
4. Timeout: `pnpm run e2e --grep <name>`. Passes alone = load: add `--workers=1`, don't raise timeouts. Intermittent: add `--repeat-each 3`.

Live page (after `pnpm run e2e:up`), instead of probe tests or screenshot scripts:
1. `pnpm exec playwright test --project auth` (login only; saved sessions expire)
2. `pnpm exec playwright cli open --browser=chromium` (Chrome isn't installed)
3. `pnpm exec playwright cli state-load playwright/.auth/admin.json`
4. `pnpm exec playwright cli goto http://<addr>/<path>`, `<addr>` from `pnpm run e2e:compose port grafana 3000`. Look it up again after every `e2e:up`.
5. `pnpm exec playwright cli <cmd>` with `snapshot`, `click <ref>`, `fill <ref> <text>`, `console`, `requests`, `screenshot`, `close`. Output files land in `.playwright-cli/`.

Guides: `node_modules/.pnpm/node_modules/playwright-core/lib/tools/skills/playwright-trace/SKILL.md`, `node_modules/.pnpm/node_modules/playwright-core/lib/tools/skills/playwright-cli/SKILL.md` (its `playwright-cli` is `pnpm exec playwright cli` here).

## Gotchas
- Server `storage`/`e2e` test projects (so `pnpm test` and `pnpm run check`) and plugin E2E need Docker; server `api` doesn't.
- Each checkout gets its own plugin E2E stack on ports Docker picks; never hard-code them. Cold `pnpm run e2e` takes several minutes; use a long timeout or run in background.
- Never put `--` after `pnpm run`/`pnpm test`: pnpm forwards it literally; tools then error or silently drop the args (vitest runs the full suite).
- Server API change or version bump: `pnpm run openapi`, else the `api` tests fail on the committed `server/openapi.json`.
- Use `pnpm exec`, not `npx`: only pnpm commands install missing deps first.
- New dependency with a build script: install fails until it's added to `allowBuilds` in `pnpm-workspace.yaml`.
- Lockfile entries under a day old pass locally but fail Docker builds and fresh clones (`ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`). After bumping deps, run `pnpm install --frozen-lockfile --config.cache-dir=$(mktemp -d)`.
- `golangci-lint` comes from neither pnpm nor Go: install it separately, at the version pinned in `.github/workflows/ci.yml`.
