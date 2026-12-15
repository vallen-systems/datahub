import { copyFile } from "node:fs/promises";
import { defineConfig } from "vitepress";
import llmstxt from "vitepress-plugin-llms";
import { pagefindPlugin } from "vitepress-plugin-pagefind";
import { useSidebar } from "vitepress-openapi";
import type { Plugin } from "vite";
import { repoLinks } from "./repo-links";
import { REPO, rewriteHref, spec, TAGS } from "./spec";

const SITE_URL = "https://datahub.vallen.de";

// vitepress-openapi ignores x-displayName and labels groups by tag name; "Default" holds untagged ops.
const TAG_NAMES = new Map([
  ["Default", "Health"],
  ...TAGS.map((t) => [t.name, t["x-displayName"]] as const),
]);
const API_SIDEBAR = useSidebar({ spec, linkPrefix: "/api/" })
  .generateSidebarGroups()
  .map(({ text = "", ...group }) => ({
    ...group,
    text: TAG_NAMES.get(text) ?? text,
    // Group headers link to the tag pages; untagged ops have none.
    link: TAGS.some((t) => t.name === text) ? `/api/tags/${text}` : undefined,
  }));

// Hand the theme the derived spec as data, so the client bundle carries neither the source spec nor the transform.
const SPEC_MODULE = "virtual:api-spec";
const RESOLVED_SPEC_MODULE = "\0" + SPEC_MODULE;
const specModule: Plugin = {
  name: "api-spec",
  resolveId: (id) => (id === SPEC_MODULE ? RESOLVED_SPEC_MODULE : undefined),
  load: (id) =>
    id === RESOLVED_SPEC_MODULE ? `export default ${JSON.stringify(spec)}` : undefined,
};

const LLMS_TEXT_TEMPLATE = `# {title}

{description}

{details}

## API

- [OpenAPI spec](${SITE_URL}/openapi.json): all endpoints and schemas, with authentication, errors and limits

## Table of Contents

{toc}`;

export default defineConfig({
  title: "Vallen DataHub",
  description:
    "Collect acoustic emission and other sensor data in one place. Live Grafana dashboards and alerts without SQL.",
  head: [
    ["link", { rel: "icon", href: "/favicon.ico", sizes: "48x48" }],
    ["link", { rel: "icon", href: "/icon.svg", type: "image/svg+xml" }],
  ],
  cleanUrls: true,
  lastUpdated: true,
  sitemap: { hostname: SITE_URL },
  // Install links Grafana and the server at http://localhost.
  ignoreDeadLinks: "localhostLinks",
  // Install links compose.yaml and env.example for download; openapi.json serves API clients and agents.
  // Static servers and the Pages artifact skip dotfiles, hence `env.example`.
  buildEnd: async ({ outDir }) => {
    for (const [source, target] of [
      ["compose.yaml", "compose.yaml"],
      [".env.example", "env.example"],
      ["server/openapi.json", "openapi.json"],
    ]) {
      await copyFile(new URL(`../../${source}`, import.meta.url), `${outDir}/${target}`);
    }
  },
  markdown: {
    config: (md) => {
      md.use(repoLinks, { repo: `${REPO}/blob/main/` });
      // api/index.md includes the server's overview, whose links target Scalar.
      md.core.ruler.push("api-links", (state) => {
        for (const token of state.tokens.flatMap((t) => t.children ?? [])) {
          const href = token.type === "link_open" && token.attrGet("href");
          if (href) token.attrSet("href", rewriteHref(href));
        }
      });
    },
  },
  // Operation pages have no heading to take the title from.
  transformPageData(page) {
    if (page.params?.pageTitle) page.title = page.params.pageTitle;
    // API pages render the OpenAPI spec, not their source file.
    if (page.relativePath.startsWith("api/")) {
      page.frontmatter.editLink = false;
      page.lastUpdated = undefined;
    }
  },
  vite: {
    // The plugin's default `npx pagefind` is slow (registry lookups); same flags, local binary.
    plugins: [
      specModule,
      llmstxt({
        domain: SITE_URL,
        // Agents get the spec itself; the API pages only render it.
        ignoreFiles: ["api/**", "legal-notice.md", "privacy-policy.md"],
        customLLMsTxtTemplate: LLMS_TEXT_TEMPLATE,
      }),
      pagefindPlugin({
        indexingCommand:
          'pnpm exec pagefind --site .vitepress/dist --exclude-selectors "div.aside, a.header-anchor"',
      }),
    ],
  },
  themeConfig: {
    nav: [
      { text: "Docs", link: "/introduction", activeMatch: "^/(?!api/|$)" },
      { text: "API", link: "/api/", activeMatch: "^/api/" },
      { text: "Releases", link: `${REPO}/releases` },
    ],
    sidebar: {
      "/api/": [{ text: "Overview", link: "/api/" }, ...API_SIDEBAR],
      "/": [
        {
          text: "Introduction",
          items: [
            { text: "What is DataHub?", link: "/introduction" },
            { text: "Getting started", link: "/getting-started" },
          ],
        },
        {
          text: "Concepts",
          items: [
            { text: "Data model", link: "/concepts/data-model" },
            { text: "Tokens", link: "/concepts/tokens" },
          ],
        },
        {
          text: "Guides",
          items: [
            {
              text: "Write data",
              link: "/guides/write/",
              items: [
                { text: "Vallen AE Suite", link: "/guides/write/vallen" },
                { text: "Telegraf", link: "/guides/write/telegraf" },
              ],
            },
            {
              text: "Grafana",
              link: "/guides/grafana/",
              items: [
                { text: "Query", link: "/guides/grafana/query" },
                { text: "Alerts", link: "/guides/grafana/alerts" },
                { text: "Administration", link: "/guides/grafana/databases-and-tokens" },
              ],
            },
            { text: "Export data", link: "/guides/export" },
            { text: "AI agents (MCP)", link: "/guides/mcp" },
          ],
        },
        {
          text: "Self-hosting",
          items: [
            { text: "Install", link: "/self-hosting/install" },
            { text: "Expose to the network", link: "/self-hosting/expose" },
            { text: "Configuration", link: "/self-hosting/configuration" },
            { text: "Security", link: "/self-hosting/security" },
            { text: "Backup & restore", link: "/self-hosting/backup" },
            { text: "Upgrade & roll back", link: "/self-hosting/upgrade" },
            { text: "Monitoring", link: "/self-hosting/monitoring" },
          ],
        },
      ],
    },
    outline: [2, 3],
    editLink: {
      pattern: `${REPO}/edit/main/docs/:path`,
      text: "Edit this page on GitHub",
    },
    socialLinks: [{ icon: "github", link: REPO }],
    footer: {
      message:
        '<a href="/legal-notice">Legal notice</a> | <a href="/privacy-policy">Privacy policy</a> | Released under the AGPL-3.0-only license.',
    },
  },
});
