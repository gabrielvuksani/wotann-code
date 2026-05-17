import { describe, it, expect } from "vitest";
import { buildAgentToolContext } from "../../src/core/agent-tool-context.js";
import type { StreamChunk } from "../../src/providers/types.js";

/** Minimal fake runtime: only query() + getStatus() are used. */
function fakeRuntime(scriptedText: string) {
  return {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    async *query(_o: unknown): AsyncGenerator<StreamChunk> {
      yield { type: "text", content: scriptedText };
      yield { type: "done", content: "" };
    },
    getStatus() {
      return {} as never;
    },
  };
}

describe("buildAgentToolContext", () => {
  it("carries the base workingDir + permissionMode through", () => {
    const ctx = buildAgentToolContext(fakeRuntime("") as never, {
      workingDir: "/tmp/x",
      permissionMode: "smart",
    });
    expect(ctx.workingDir).toBe("/tmp/x");
    expect(ctx.permissionMode).toBe("smart");
  });

  it("spawnTask delegates to runtime.query and returns accumulated text", async () => {
    const ctx = buildAgentToolContext(fakeRuntime("sub-agent answer") as never, {
      workingDir: "/tmp/x",
    });
    expect(ctx.spawnTask).toBeDefined();
    const out = await ctx.spawnTask!("do the thing");
    expect(out).toBe("sub-agent answer");
  });

  it("webSearch fails closed with an honest error when no search API key is configured", async () => {
    // Test env has no BRAVE_API_KEY/TAVILY_API_KEY → createDefaultWebSearchProvider() is null.
    const prior = { brave: process.env.BRAVE_API_KEY, tavily: process.env.TAVILY_API_KEY };
    delete process.env.BRAVE_API_KEY;
    delete process.env.TAVILY_API_KEY;
    try {
      const ctx = buildAgentToolContext(fakeRuntime("") as never, { workingDir: "/tmp/x" });
      expect(ctx.webSearch).toBeDefined();
      const out = await ctx.webSearch!("anything");
      expect(out).toMatch(/^\[Error\] WebSearch/);
      expect(out).toMatch(/API key/i);
    } finally {
      if (prior.brave !== undefined) process.env.BRAVE_API_KEY = prior.brave;
      if (prior.tavily !== undefined) process.env.TAVILY_API_KEY = prior.tavily;
    }
  });
});
