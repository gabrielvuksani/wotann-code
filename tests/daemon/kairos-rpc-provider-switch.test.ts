import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RuntimeStatus, WotannRuntime } from "../../src/core/runtime.js";

function makeRPCRequest(
  method: string,
  params?: Record<string, unknown>,
  id: string | number = 1,
): string {
  return JSON.stringify({ jsonrpc: "2.0", method, params, id });
}

function makeRuntime(): WotannRuntime {
  const status: RuntimeStatus = {
    providers: ["ollama", "codex"],
    activeProvider: "ollama",
    activeModel: "gemma4:latest",
    hookCount: 0,
    middlewareLayers: 0,
    memoryEnabled: true,
    sessionId: "session-123",
    totalTokens: 0,
    totalCost: 0,
    currentMode: "default",
    traceEntries: 0,
    semanticIndexSize: 0,
    skillCount: 0,
    contextPercent: 0,
    messageCount: 0,
  };

  return {
    getStatus: vi.fn(() => status),
    setActiveProvider: vi.fn(),
  } as unknown as WotannRuntime;
}

describe("KairosRPCHandler providers.switch", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.doUnmock("../../src/providers/provider-service.js");
  });

  it("updates provider service and runtime with the same dynamic provider/model", async () => {
    const setActive = vi.fn();
    vi.doMock("../../src/providers/provider-service.js", () => ({
      getProviderService: () => ({ setActive }),
    }));

    const { KairosRPCHandler } = await import("../../src/daemon/kairos-rpc.js");
    const runtime = makeRuntime();
    const handler = new KairosRPCHandler();
    handler.setRuntime(runtime);

    const result = await handler.handleMessage(
      makeRPCRequest("providers.switch", {
        provider: "codex",
        model: "gpt-5.4",
      }),
    );

    expect(result).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: { success: true, provider: "codex", model: "gpt-5.4" },
    });
    expect(setActive).toHaveBeenCalledWith("codex", "gpt-5.4");
    expect(runtime.setActiveProvider).toHaveBeenCalledWith("codex", "gpt-5.4");
  });

  it("rejects a local provider before it reaches provider service", async () => {
    const setActive = vi.fn();
    vi.doMock("../../src/providers/provider-service.js", () => ({
      getProviderService: () => ({ setActive }),
    }));

    const { KairosRPCHandler } = await import("../../src/daemon/kairos-rpc.js");
    const runtime = makeRuntime();
    const handler = new KairosRPCHandler();
    handler.setRuntime(runtime);

    const result = await handler.handleMessage(
      makeRPCRequest("providers.switch", {
        provider: "ollama",
        model: "gemma4:latest",
      }),
    );

    expect(result).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      error: { message: expect.stringMatching(/disabled in the WOTANN trust layer/i) },
    });
    expect(setActive).not.toHaveBeenCalled();
    expect(runtime.setActiveProvider).not.toHaveBeenCalled();
  });
});
