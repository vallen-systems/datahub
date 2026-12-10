# Vallen DataHub plugin

## Get started

### Backend

The Go backend lives at the plugin root and serves the **nested data source** (`vallen-datahub-datasource`), not the app shell. It is what Grafana alerting talks to.

1. Update [Grafana plugin SDK for Go](https://grafana.com/developers/plugin-tools/key-concepts/backend-plugins/grafana-plugin-sdk-for-go) dependency to the latest minor version:

   ```bash
   go get -u github.com/grafana/grafana-plugin-sdk-go
   go mod tidy
   ```

2. Build plugin backend binaries for Linux, Windows and Darwin:

   ```bash
   mage -v
   ```

   The `Magefile.go` retargets mage at `src/datasource/plugin.json` (the nested data source) and emits binaries into `dist/datasource/gpx_vallen_datahub_datasource_*` so the `executable` field declared in the nested `plugin.json` resolves correctly.

3. List all available Mage targets for additional commands:

   ```bash
   mage -l
   ```

> **Heads-up — the `/build-plugin` skill won't auto-detect this backend.** The skill at [.config/AGENTS/skills/build-plugin.md](.config/AGENTS/skills/build-plugin.md) greps `src/plugin.json` (the _app_ shell) for `"backend": true` to decide whether to invoke mage. Since this plugin only sets `backend: true` on the nested data source at `src/datasource/plugin.json`, the auto-detection misses it. After `pnpm run build`, run `mage -v` manually. The same skill's `chmod 0755 dist/gpx_*` only globs the dist root — on Linux/macOS, also `chmod 0755 dist/datasource/gpx_*`. The `.config/` directory is managed by `@grafana/create-plugin` and must not be edited.

### Frontend

1. Install dependencies

   ```bash
   pnpm install
   ```

2. Build plugin in development mode and run in watch mode

   ```bash
   pnpm run dev
   ```

3. Build plugin in production mode

   ```bash
   pnpm run build
   ```

4. Run the tests (using Jest)

   ```bash
   # Runs the tests and watches for changes, requires git init first
   pnpm run test

   # Exits after running all the tests
   pnpm run test:ci
   ```

5. Spin up a Grafana instance and run the plugin inside it (using Docker)

   ```bash
   pnpm run server
   ```

   The dev stack logs everyone in anonymously as Admin. Give it a throwaway `DATAHUB_TOKEN` against a local DataHub server,
   never a production token.

6. Run the E2E tests (using Playwright)

   The tests run against the root stack under its own compose project per checkout (ports picked by Docker:
   `pnpm run e2e:compose port grafana 3000`, env from [`.env.e2e`](.env.e2e)), next to the dev stack and without
   touching its data.

   ```bash
   # Build and start the stack, then run the tests (cold: several minutes; reruns: seconds)
   pnpm run e2e

   # One test
   pnpm run e2e tests/api/x.test.ts
   pnpm run e2e --grep <name>

   # Only build and start the stack, e.g. for `pnpm exec playwright test --ui` or manual checks
   pnpm run e2e:up

   # Remove the stack, its volumes and built images
   pnpm run e2e:down

   # Service logs
   pnpm run e2e:compose logs --since 5m [server|grafana]
   ```

   - Rerun without the build check: `pnpm exec playwright test`.
   - Setup resets and reseeds database `e2e` and dashboard `e2e-panel` on every run.
   - Traces of failed tests are in `test-results/`.

7. Run the linter

   ```bash
   pnpm run lint

   # or

   pnpm run lint:fix
   ```

# Distributing your plugin

When distributing a Grafana plugin either within the community or privately the plugin must be signed so the Grafana application can verify its authenticity. This can be done with the `@grafana/sign-plugin` package.

_Note: It's not necessary to sign a plugin during development. The docker development environment that is scaffolded with `@grafana/create-plugin` caters for running the plugin without a signature._

## Initial steps

Before signing a plugin please read the Grafana [plugin publishing and signing criteria](https://grafana.com/legal/plugins/#plugin-publishing-and-signing-criteria) documentation carefully.

`@grafana/create-plugin` has added the necessary commands and workflows to make signing and distributing a plugin via the grafana plugins catalog as straightforward as possible.

Before signing a plugin for the first time please consult the Grafana [plugin signature levels](https://grafana.com/legal/plugins/#what-are-the-different-classifications-of-plugins) documentation to understand the differences between the types of signature level.

1. Create a [Grafana Cloud account](https://grafana.com/signup).
2. Make sure that the first part of the plugin ID matches the slug of your Grafana Cloud account.
   - _You can find the plugin ID in the `plugin.json` file inside your plugin directory. For example, if your account slug is `acmecorp`, you need to prefix the plugin ID with `acmecorp-`._
3. Create a Grafana Cloud API key with the `PluginPublisher` role.
4. Keep a record of this API key as it will be required for signing a plugin

## Signing a plugin

### Using the GitHub Actions release workflow

If the plugin is using the github actions supplied with `@grafana/create-plugin` signing a plugin is included out of the box. The [release workflow](./.github/workflows/release.yml) can prepare everything to make submitting your plugin to Grafana as easy as possible. Before being able to sign the plugin however a secret needs adding to the Github repository.

1. Please navigate to "settings > secrets > actions" within your repo to create secrets.
2. Click "New repository secret"
3. Name the secret "GRAFANA_API_KEY"
4. Paste your Grafana Cloud API key in the Secret field
5. Click "Add secret"

#### Push a version tag

To trigger the workflow we need to push a version tag to github. This can be achieved with the following steps:

1. Run `pnpm version <major|minor|patch>`
2. Run `git push origin main --follow-tags`

## Learn more

Below you can find source code for existing app plugins and other related documentation.

- [Basic app plugin example](https://github.com/grafana/grafana-plugin-examples/tree/master/examples/app-basic#readme)
- [`plugin.json` documentation](https://grafana.com/developers/plugin-tools/reference/plugin-jsonplugin-json)
- [Sign a plugin](https://grafana.com/developers/plugin-tools/publish-a-plugin/sign-a-plugin)

# License

[AGPL-3.0-only](LICENSE)
