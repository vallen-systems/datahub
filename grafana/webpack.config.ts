import CopyWebpackPlugin from 'copy-webpack-plugin';
import type { Configuration } from 'webpack';
import WebpackLicensePlugin from 'webpack-license-plugin';

import grafanaConfig, { type Env } from './.config/webpack/webpack.config';

const NOTICES_HEADER = `Third-party software bundled in this plugin's frontend.

Notices for helper code inlined by the compiler are in LICENSE.txt.

The build configuration in .config/ is scaffolded by @grafana/create-plugin
and licensed under the Apache License 2.0.`;

// The base config in `.config/` only copies the app-level logo. Nested
// panel/datasource plugins reference their own `img/logo.svg` in their
// plugin.json, so we copy those too.
const config = async (env: Env): Promise<Configuration> => {
  const base = await grafanaConfig(env);
  return {
    ...base,
    plugins: [
      ...(base.plugins ?? []),
      new CopyWebpackPlugin({
        patterns: [
          { from: 'datasource/img/**/*', to: '.', noErrorOnMissing: true },
          { from: 'panels/*/img/**/*', to: '.', noErrorOnMissing: true },
        ],
      }),
      ...(env.production
        ? [
            new WebpackLicensePlugin({
              excludedPackageTest: (name) => name === 'datahub-plugin',
              unacceptableLicenseTest: (license) => /GPL|SSPL|BUSL/i.test(license),
              additionalFiles: {
                'THIRD_PARTY_NOTICES.txt': (packages) =>
                  [
                    NOTICES_HEADER,
                    ...packages.map((p) => [`${p.name}@${p.version}`, p.license, p.licenseText].join('\n')),
                  ].join('\n\n---\n\n') + '\n',
              },
            }),
          ]
        : []),
    ],
  };
};

export default config;
