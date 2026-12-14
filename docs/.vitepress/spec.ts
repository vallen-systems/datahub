import source from "../../server/openapi.json" with { type: "json" };

// The server's spec targets its own Scalar docs; adapt it to this site.

export const REPO = "https://github.com/vallen-systems/datahub";
const SERVER_URL = "http://localhost:8000";
const METHODS = ["get", "put", "post", "delete", "patch", "head", "options", "trace"];

type Operation = { operationId: string; summary?: string; tags?: string[] };

export const OPERATIONS = Object.entries(
  source.paths as Record<string, Record<string, Operation>>,
).flatMap(([path, item]) =>
  Object.entries(item)
    .filter(([method]) => METHODS.includes(method))
    .map(([method, op]) => ({ path, method: method.toUpperCase(), ...op })),
);

// Links the server writes for Scalar. Throws on a dangling one: rendered links skip the dead-link check.
export function rewriteHref(href: string): string {
  const scalar = href.match(/^#tag\/([^/]+)(?:\/([A-Z]+)(\/.*))?$/);
  if (scalar) {
    const [, tag, method, path] = scalar;
    if (!source.tags.some((t) => t.name === tag)) throw new Error(`Unknown tag in link: ${href}`);
    if (!method) return `/api/tags/${tag}`;
    const op = OPERATIONS.find((o) => o.method === method && o.path === decodeURIComponent(path));
    if (!op) throw new Error(`Unknown operation in link: ${href}`);
    return `/api/${op.operationId}`;
  }
  // api/index.md includes the overview as markdown, so its headings have ids.
  if (href.startsWith("#description/")) return `/api/#${href.slice("#description/".length)}`;
  return href;
}

function transform(value: unknown, key?: string): unknown {
  if (typeof value === "string" && key === "description")
    return value.replace(/\]\(([^)\s]+)\)/g, (_, href: string) => `](${rewriteHref(href)})`);
  if (Array.isArray(value)) return value.map((v) => transform(v));
  if (value && typeof value === "object") {
    const object = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, transform(v, k)]));
    // vitepress-openapi ignores x-enumDescriptions; list them in the description.
    const values = object["x-enumDescriptions"] as Record<string, string> | undefined;
    if (values) {
      const list = Object.entries(values).map(([v, d]) => `- \`${v}\`: ${d}`);
      object.description = [object.description, list.join("\n")].filter(Boolean).join("\n\n");
    }
    return object;
  }
  return value;
}

export const spec = {
  ...(transform(source) as typeof source),
  servers: [{ url: SERVER_URL, description: "Local server (default port)" }],
};
// vitepress-openapi adds a "Default" tag to specs it's given; keep the declared ones.
export const TAGS = structuredClone(spec.tags);
export type Spec = typeof spec;
