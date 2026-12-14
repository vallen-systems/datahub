import { existsSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { MarkdownRenderer } from "vitepress";

// Relative links to files outside docs/ aren't on the site: link to GitHub.

const DOCS_DIR = fileURLToPath(new URL("..", import.meta.url));
const REPO_DIR = resolve(DOCS_DIR, "..");
const EXTERNAL_RE = /^([a-z][a-z\d+.-]*:|\/|#)/i;

const toPosix = (p: string) => p.replaceAll("\\", "/");

export function repoLinks(md: MarkdownRenderer, { repo }: { repo: string }) {
  md.core.ruler.push("repo-links", (state) => {
    const page: string = state.env.realPath ?? state.env.path;
    for (const token of state.tokens.flatMap((t) => t.children ?? [])) {
      const attr = token.type === "link_open" ? "href" : token.type === "image" ? "src" : undefined;
      const url = attr && token.attrGet(attr);
      if (!url || EXTERNAL_RE.test(url)) continue;
      const [path, hash = ""] = url.split(/(?=#)/);
      const target = resolve(dirname(page), path);
      if (relative(DOCS_DIR, target).startsWith("..")) {
        if (!existsSync(target)) throw new Error(`${page}: dead repo link ${url}`);
        token.attrSet(attr, repo + toPosix(relative(REPO_DIR, target)) + hash);
      }
    }
  });
}
