import { describe, expect, it } from "vitest";
import { RuntimeToolPluginRegistry } from "../../src/tools/runtime-tool-plugin-registry.js";
import { registerDefaultRuntimeToolPlugins } from "../../src/tools/default-runtime-tool-plugins.js";
import { runtimeToolPluginRegistry } from "../../src/tools/runtime-tool-plugin-registry.js";

describe("RuntimeToolPluginRegistry", () => {
  it("exposes only available plugin tool definitions", () => {
    const registry = new RuntimeToolPluginRegistry();
    registry.register({
      name: "ready_tool",
      definition: { name: "ready_tool", description: "ready", inputSchema: {} },
      isAvailable: () => true,
      dispatch: async () => ({ content: "ready" }),
    });
    registry.register({
      name: "missing_tool",
      definition: { name: "missing_tool", description: "missing", inputSchema: {} },
      isAvailable: () => false,
      dispatch: async () => ({ content: "missing" }),
    });

    expect(registry.availableDefinitions().map((tool) => tool.name)).toEqual(["ready_tool"]);
  });

  it("returns an honest not-configured result for unavailable plugin dispatch", async () => {
    const registry = new RuntimeToolPluginRegistry();
    registry.register({
      name: "missing_tool",
      definition: { name: "missing_tool", description: "missing", inputSchema: {} },
      isAvailable: () => false,
      dispatch: async () => ({ content: "missing" }),
    });

    await expect(
      registry.dispatch("missing_tool", {}, { responseProvider: "openai", responseModel: "gpt" }),
    ).resolves.toMatchObject({
      content: expect.stringContaining("not configured"),
    });
  });

  it("rejects mismatched plugin names", () => {
    const registry = new RuntimeToolPluginRegistry();
    expect(() =>
      registry.register({
        name: "one",
        definition: { name: "two", description: "bad", inputSchema: {} },
        dispatch: async () => ({ content: "bad" }),
      }),
    ).toThrow("definition name mismatch");
  });

  it("registers web_fetch through the default uniform runtime plugin registry", async () => {
    registerDefaultRuntimeToolPlugins();

    expect(runtimeToolPluginRegistry.availableDefinitions().map((tool) => tool.name)).toContain(
      "web_fetch",
    );
    await expect(
      runtimeToolPluginRegistry.dispatch(
        "web_fetch",
        { url: "https://example.com", maxLength: 5 },
        {
          responseProvider: "openai",
          responseModel: "gpt",
          webFetch: {
            fetch: async () => ({
              title: "Example",
              status: 200,
              markdown: "hello world",
            }),
          },
        },
      ),
    ).resolves.toEqual({
      content: "\n[web_fetch] Example (200): hello...\n",
    });
  });
});
