import { operationToMarkdown, useOpenapi, usePaths } from "vitepress-openapi";
import { spec } from "../.vitepress/spec";

// Clone: useOpenapi annotates the spec it's given.
const OPENAPI = useOpenapi({ spec: structuredClone(spec) });

const FENCE = "```";

// The library's cURL sample, as static markdown.
async function samples(operationId: string): Promise<string> {
  const markdown = await operationToMarkdown(OPENAPI, operationId, { codeSamples: ["curl"] });
  const curl = markdown.match(/```bash\n([\s\S]*?)\n```/)?.[1];
  return curl ? `## Samples\n\n${FENCE}bash\n${curl}\n${FENCE}\n` : "";
}

export default {
  async paths() {
    return Promise.all(
      usePaths({ spec })
        .getPathsByVerbs()
        .map(async ({ operationId, summary }) => ({
          params: { operationId, pageTitle: summary },
          content: await samples(operationId),
        })),
    );
  },
};
