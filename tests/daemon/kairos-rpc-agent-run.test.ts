/**
 * agent.run RPC handler — Hermes Gap 6 (Subagent RPC for scriptable
 * pipelines).
 *
 * Validates the one-shot agent invocation surface:
 *   1. Happy path: runtime produces text chunks → handler aggregates
 *      them into `{ ok: true, output, tokensUsed, durationMs }`.
 *   2. Error chunk: runtime emits `type: "error"` → handler returns
 *      `{ ok: false, error }` (no silent success).
 *   3. Runtime throws: handler catches and returns
 *      `{ ok: false, error }` — never propagates.
 *   4. Empty / missing prompt: handler rejects with a clear error
 *      before touching the runtime.
 *   5. No runtime configured: handler returns
 *      `{ ok: false, error: "Runtime not initialized" }`.
 *   6. Options pass-through: `options.model` and `options.provider`
 *      reach the runtime's `query` call.
 *   7. Local-only enforcement: a companion-auth call to `agent.run`
 *      is rejected with the local-only error.
 *
 * The runtime is mocked structurally (vi.fn for query / getStatus /
 * getWorkingDir / getPermissionMode) so the test stays deterministic
 * without spinning up a real provider.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { KairosRPCHandler, type RPCResponse } from "../../src/daemon/kairos-rpc.js";
import type { WotannRuntime, RuntimeStatus } from "../../src/core/runtime.js";
import type { StreamChunk } from "../../src/providers/types.js";

interface MockRuntimeOptions {
  readonly chunks?: readonly StreamChunk[];
  readonly queryThrows?: Error;
  readonly statusOverrides?: Partial<RuntimeStatus>;
}

function makeMockRuntime(opts: MockRuntimeOptions = {}): {
  runtime: WotannRuntime;
  queryFn: ReturnType<typeof vi.fn>;
  registerUserTaintSource: ReturnType<typeof vi.fn>;
  registerInboundTaintSource: ReturnType<typeof vi.fn>;
} {
  const status: RuntimeStatus = {
    providers: ["anthropic"],
    activeProvider: "anthropic",
    activeModel: "claude-sonnet-4",
    hookCount: 0,
    middlewareLayers: 0,
    memoryEnabled: false,
    sessionId: "agent-run-test",
    totalTokens: 0,
    totalCost: 0,
    currentMode: "default",
    traceEntries: 0,
    semanticIndexSize: 0,
    skillCount: 0,
    contextPercent: 0,
    messageCount: 0,
    ...opts.statusOverrides,
  };

  const chunks: readonly StreamChunk[] = opts.chunks ?? [
    {
      type: "text",
      content: "hello from the agent",
      provider: "anthropic",
      model: "claude-sonnet-4",
      tokensUsed: 42,
    },
    {
      type: "done",
      content: "",
      provider: "anthropic",
      model: "claude-sonnet-4",
      stopReason: "stop",
    },
  ];

  const queryFn = vi.fn(async function* (_opts: unknown): AsyncGenerator<StreamChunk> {
    if (opts.queryThrows) throw opts.queryThrows;
    for (const c of chunks) yield c;
  });
  const registerUserTaintSource = vi.fn();
  const registerInboundTaintSource = vi.fn();

  const runtime = {
    getStatus: vi.fn(() => status),
    query: queryFn,
    getWorkingDir: vi.fn(() => tmpdir()),
    getPermissionMode: vi.fn(() => "smart"),
    registerUserTaintSource,
    registerInboundTaintSource,
  } as unknown as WotannRuntime;

  return { runtime, queryFn, registerUserTaintSource, registerInboundTaintSource };
}

function makeRPCRequest(
  method: string,
  params?: Record<string, unknown>,
  id: string | number = 1,
): string {
  return JSON.stringify({ jsonrpc: "2.0", method, params, id });
}

describe("agent.run RPC — Hermes Gap 6 (scriptable subagent)", () => {
  let handler: KairosRPCHandler;
  let previousWotannHome: string | undefined;
  let testWotannHome: string;

  beforeEach(() => {
    previousWotannHome = process.env["WOTANN_HOME"];
    testWotannHome = mkdtempSync(join(tmpdir(), "wotann-agent-run-test-"));
    process.env["WOTANN_HOME"] = testWotannHome;
    handler = new KairosRPCHandler();
  });

  afterEach(() => {
    if (previousWotannHome === undefined) {
      delete process.env["WOTANN_HOME"];
    } else {
      process.env["WOTANN_HOME"] = previousWotannHome;
    }
    rmSync(testWotannHome, { recursive: true, force: true });
  });

  it("returns ok:true with output, tokens, and durationMs on happy path", async () => {
    const { runtime, registerUserTaintSource } = makeMockRuntime();
    handler.setRuntime(runtime);

    const result = await handler.handleMessage(
      makeRPCRequest("agent.run", { prompt: "summarize the README" }),
    );

    const resp = result as RPCResponse;
    expect(resp.error).toBeUndefined();
    const payload = resp.result as {
      ok: boolean;
      output: string;
      tokensUsed: number;
      durationMs: number;
    };
    expect(payload.ok).toBe(true);
    expect(payload.output).toBe("hello from the agent");
    expect(payload.tokensUsed).toBe(42);
    expect(payload.durationMs).toBeGreaterThanOrEqual(0);
    expect(typeof payload.durationMs).toBe("number");
    expect(registerUserTaintSource).toHaveBeenCalledWith("summarize the README");
  });

  it("returns ok:false with error when runtime emits an error chunk", async () => {
    const { runtime } = makeMockRuntime({
      chunks: [
        {
          type: "error",
          content: "provider returned 503",
          stopReason: "error",
        },
      ],
    });
    handler.setRuntime(runtime);

    const result = await handler.handleMessage(
      makeRPCRequest("agent.run", { prompt: "do a thing" }),
    );

    const resp = result as RPCResponse;
    expect(resp.error).toBeUndefined();
    const payload = resp.result as { ok: boolean; error: string };
    expect(payload.ok).toBe(false);
    expect(payload.error).toContain("provider returned 503");
  });

  it("returns ok:false with error when runAgent throws", async () => {
    const { runtime } = makeMockRuntime({
      queryThrows: new Error("network unreachable"),
    });
    handler.setRuntime(runtime);

    const result = await handler.handleMessage(makeRPCRequest("agent.run", { prompt: "x" }));

    const resp = result as RPCResponse;
    expect(resp.error).toBeUndefined();
    const payload = resp.result as { ok: boolean; error: string };
    expect(payload.ok).toBe(false);
    expect(payload.error).toBe("network unreachable");
  });

  it("rejects empty/missing prompt with a clear error", async () => {
    const { runtime, queryFn } = makeMockRuntime();
    handler.setRuntime(runtime);

    // missing prompt
    const noPrompt = (await handler.handleMessage(makeRPCRequest("agent.run", {}))) as RPCResponse;
    expect(noPrompt.error).toBeUndefined();
    const noPromptPayload = noPrompt.result as { ok: boolean; error: string };
    expect(noPromptPayload.ok).toBe(false);
    expect(noPromptPayload.error).toContain("prompt is required");

    // whitespace-only prompt
    const whitespacePrompt = (await handler.handleMessage(
      makeRPCRequest("agent.run", { prompt: "   \n\t  " }),
    )) as RPCResponse;
    const whitespacePayload = whitespacePrompt.result as { ok: boolean; error: string };
    expect(whitespacePayload.ok).toBe(false);
    expect(whitespacePayload.error).toContain("prompt is required");

    // runtime should never have been called
    expect(queryFn).not.toHaveBeenCalled();
  });

  it("returns ok:false when runtime is not initialized", async () => {
    // no setRuntime call — handler should refuse honestly
    const result = await handler.handleMessage(makeRPCRequest("agent.run", { prompt: "hi" }));

    const resp = result as RPCResponse;
    expect(resp.error).toBeUndefined();
    const payload = resp.result as { ok: boolean; error: string };
    expect(payload.ok).toBe(false);
    expect(payload.error).toContain("Runtime not initialized");
  });

  it("passes model and provider options through to the runtime query", async () => {
    const { runtime, queryFn } = makeMockRuntime();
    handler.setRuntime(runtime);

    await handler.handleMessage(
      makeRPCRequest("agent.run", {
        prompt: "explain monads",
        options: { model: "gpt-4o", provider: "openai", maxIterations: 3 },
      }),
    );

    // The runtime's query() should have been invoked with the requested
    // model and provider on the first iteration.
    expect(queryFn).toHaveBeenCalled();
    const firstCall = queryFn.mock.calls[0]?.[0] as {
      model?: string;
      provider?: string;
    };
    expect(firstCall?.model).toBe("gpt-4o");
    expect(firstCall?.provider).toBe("openai");
  });

  it("accumulates tokensUsed across multiple text chunks", async () => {
    const { runtime } = makeMockRuntime({
      chunks: [
        { type: "text", content: "part one ", tokensUsed: 10 },
        { type: "text", content: "part two", tokensUsed: 7 },
        { type: "done", content: "", stopReason: "stop", tokensUsed: 3 },
      ],
    });
    handler.setRuntime(runtime);

    const result = await handler.handleMessage(
      makeRPCRequest("agent.run", { prompt: "split it up" }),
    );

    const resp = result as RPCResponse;
    const payload = resp.result as { ok: boolean; output: string; tokensUsed: number };
    expect(payload.ok).toBe(true);
    expect(payload.output).toBe("part one part two");
    // 10 + 7 + 3 = 20 across all chunks
    expect(payload.tokensUsed).toBe(20);
  });

  it("rejects agent.run from companion-authenticated callers (local-only)", async () => {
    const { runtime } = makeMockRuntime();
    handler.setRuntime(runtime);

    const result = await handler.handleMessage(
      makeRPCRequest("agent.run", { prompt: "should be rejected" }),
      {
        companionAuth: { sessionId: "session-x", deviceId: "phone-1" },
      },
    );

    const resp = result as RPCResponse;
    expect(resp.error).toBeDefined();
    expect(resp.error?.message).toContain("local-only");
  });

  it("registers paired chat.send prompts as untrusted inbound messages", async () => {
    const { runtime, registerInboundTaintSource } = makeMockRuntime();
    handler.setRuntime(runtime);

    const result = (await handler.handleMessage(
      makeRPCRequest("chat.send", { content: "remote-user-prompt", stream: false }),
    )) as RPCResponse;

    expect(result.error).toBeUndefined();
    expect(registerInboundTaintSource).toHaveBeenCalledWith("remote-user-prompt");
  });
});
