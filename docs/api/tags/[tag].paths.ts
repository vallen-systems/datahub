import { OPERATIONS, TAGS } from "../../.vitepress/spec";

export default {
  paths() {
    return TAGS.map((tag) => {
      const title = tag["x-displayName"] ?? tag.name;
      const operations = OPERATIONS.filter((op) => op.tags?.includes(tag.name))
        .map(
          (op) =>
            `- [${op.summary ?? op.operationId}](/api/${op.operationId}): \`${op.method} ${op.path}\``,
        )
        .join("\n");
      return {
        params: { tag: tag.name },
        content: `# ${title}\n\n${tag.description ?? ""}\n\n## Operations\n\n${operations}\n`,
      };
    });
  },
};
