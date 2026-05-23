import { buildXSearchToolDefinition, isXSearchConfigured, parseXSearchToolInput, xSearch } from "./x-search.js";
import { runtimeToolPluginRegistry } from "./runtime-tool-plugin-registry.js";

let registered = false;

export function registerDefaultRuntimeToolPlugins(): void {
  if (registered) return;
  registered = true;
  runtimeToolPluginRegistry.register({
    name: "web_fetch",
    definition: {
      name: "web_fetch",
      description:
        "Fetch a URL and return its text content (HTML stripped). Use for documentation, APIs, or web research. " +
        "Output is truncated to `maxLength` characters (default 10000); truncated responses end with a `[...truncated]` marker — do not treat such output as the complete page.",
      inputSchema: {
        type: "object",
        properties: {
          url: { type: "string", description: "The URL to fetch" },
          maxLength: { type: "number", description: "Max characters to return (default 10000)" },
        },
        required: ["url"],
      },
    },
    dispatch: async (input, context) => {
      if (!context.webFetch) {
        return {
          content: "\n[web_fetch] Error: web_fetch service is not configured\n",
        };
      }
      const url = String(input["url"] ?? "");
      const maxLength =
        typeof input["maxLength"] === "number" ? (input["maxLength"] as number) : undefined;
      try {
        const result = await context.webFetch.fetch(url);
        const text = maxLength ? result.markdown.slice(0, maxLength) : result.markdown;
        return {
          content: `\n[web_fetch] ${result.title ?? url} (${result.status}): ${text.slice(0, 200)}...\n`,
        };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { content: `\n[web_fetch] Error: ${msg}\n` };
      }
    },
  });
  runtimeToolPluginRegistry.register({
    name: "x_search",
    definition: buildXSearchToolDefinition(),
    isAvailable: () => isXSearchConfigured(),
    dispatch: async (input) => ({
      content: JSON.stringify(await xSearch(parseXSearchToolInput(input))),
    }),
  });
}
