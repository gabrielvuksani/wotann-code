import { describe, it, expect } from "vitest";
import { buildAgentToolContext } from "../../src/core/agent-tool-context.js";
import type { WotannQueryOptions } from "../../src/core/types.js";
import { resolveAgentModel, type SpawnConfig } from "../../src/orchestration/agent-registry.js";
import type { StreamChunk } from "../../src/providers/types.js";
import type { HookPayload } from "../../src/hooks/engine.js";

/** Minimal fake runtime: only query() + getStatus() are used. */
function fakeRuntime(
  scriptedText: string,
  spawnConfig?: SpawnConfig | undefined,
  hooks?: HookPayload[],
) {
  const seen: WotannQueryOptions[] = [];
  return {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    async *query(o: WotannQueryOptions): AsyncGenerator<StreamChunk> {
      seen.push(o);
      yield { type: "text", content: scriptedText };
      yield { type: "done", content: "" };
    },
    seen: () => seen,
    async getAgentSpawnConfigWithContext(
      agentId: string,
      task: string,
    ): Promise<SpawnConfig | undefined> {
      return spawnConfig ? { ...spawnConfig, agentId, task } : undefined;
    },
    getHookEngine:
      hooks !== undefined
        ? () => ({
            async fire(payload: HookPayload) {
              hooks.push(payload);
            },
          })
        : undefined,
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
    const out = await ctx.spawnTask!({ prompt: "do the thing", isolation: "none" });
    expect(out).toBe("sub-agent answer");
  });

  it("spawnTask fires SubagentStart and SubagentStop around the nested agent loop", async () => {
    const hooks: HookPayload[] = [];
    const ctx = buildAgentToolContext(fakeRuntime("sub-agent answer", undefined, hooks) as never, {
      workingDir: "/tmp/x",
    });

    await ctx.spawnTask!({ prompt: "do the thing", isolation: "none", maxIterations: 2 });

    expect(hooks.map((payload) => payload.event)).toEqual(["SubagentStart", "SubagentStop"]);
    expect(hooks[0]?.content).toBe("do the thing");
    expect(hooks[0]?.hookSpecificInput?.["maxIterations"]).toBe(2);
    expect(hooks[1]?.content).toBe("sub-agent answer");
  });

  it("spawnTask honors subagent_type plus provider/model overrides", async () => {
    const rt = fakeRuntime("review complete", {
      agentId: "reviewer",
      model: "strong",
      systemPrompt: "review agent prompt",
      allowedTools: ["Read", "Glob", "Grep", "Bash"],
      deniedTools: ["Write", "Edit"],
      availableSkills: [],
      maxTurns: 50,
      timeout: 900_000,
      task: "",
    });
    const ctx = buildAgentToolContext(rt as never, { workingDir: "/tmp/x" });

    const out = await ctx.spawnTask!({
      prompt: "inspect this change",
      subagentType: "reviewer",
      provider: "openai",
      model: "gpt-test",
      isolation: "none",
      maxIterations: 2,
    });

    expect(out).toBe("review complete");
    const firstQuery = rt.seen()[0]!;
    expect(firstQuery.systemPrompt).toContain("review agent prompt");
    expect(firstQuery.provider).toBe("openai");
    expect(firstQuery.model).toBe("gpt-test");
    expect(firstQuery.tools?.map((t) => t.name).sort()).toEqual(["Bash", "Glob", "Grep", "Read"]);
  });

  it("spawnTask maps a provider-only override through the subagent capability tier", async () => {
    const rt = fakeRuntime("planned", {
      agentId: "planner",
      model: "strong",
      systemPrompt: "planner prompt",
      allowedTools: ["Read", "Glob", "Grep", "WebSearch"],
      deniedTools: ["Write", "Edit", "Bash"],
      availableSkills: [],
      maxTurns: 50,
      timeout: 900_000,
      task: "",
    });
    const ctx = buildAgentToolContext(rt as never, { workingDir: "/tmp/x" });

    await ctx.spawnTask!({
      prompt: "plan this",
      subagentType: "planner",
      provider: "openai",
      isolation: "none",
    });

    expect(rt.seen()[0]?.provider).toBe("openai");
    expect(rt.seen()[0]?.model).toBe(resolveAgentModel("strong", { providerHint: "openai" }).model);
  });

  it("spawnTask fails closed when worktree isolation is requested outside a git repo", async () => {
    const ctx = buildAgentToolContext(fakeRuntime("unused") as never, {
      workingDir: "/tmp/definitely-not-a-wotann-git-repo",
    });

    const out = await ctx.spawnTask!({ prompt: "change files", isolation: "worktree" });

    expect(out).toMatch(/^\[Error\] Task isolation/);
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
