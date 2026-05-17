/**
 * Tests for the model.size.classify + amplifier.config.recommend RPC
 * handlers — cross-surface ladders for iOS / desktop to query the
 * small-model amplifier surface without re-importing the TypeScript
 * modules.
 */

import { describe, it, expect } from "vitest";
import { KairosRPCHandler } from "../../../src/daemon/kairos-rpc.js";

type AsyncRpcResult = Record<string, unknown>;

async function call(
  handler: KairosRPCHandler,
  method: string,
  params: Record<string, unknown>,
): Promise<AsyncRpcResult> {
  const handlers = (handler as unknown as {
    handlers: Map<string, (p: Record<string, unknown>) => Promise<AsyncRpcResult>>;
  }).handlers;
  const fn = handlers.get(method);
  if (!fn) throw new Error(`no handler: ${method}`);
  return fn(params);
}

describe("model.size.classify", () => {
  let h: KairosRPCHandler;
  beforeEach(() => {
    h = new KairosRPCHandler();
  });

  it("returns classification + amplifier profile for a small model id", async () => {
    const r = await call(h, "model.size.classify", { modelId: "qwen2.5-coder:7b" });
    expect(r["ok"]).toBe(true);
    const cls = r["classification"] as { tier: string; paramsB: number };
    expect(cls.tier).toBe("small");
    expect(cls.paramsB).toBe(7);
    const prof = r["amplifierProfile"] as {
      tier: string;
      verifierSamplingRate: number;
      eagerInputSanitize: boolean;
    };
    expect(prof.tier).toBe("small");
    expect(prof.verifierSamplingRate).toBe(0.75);
    expect(prof.eagerInputSanitize).toBe(true);
  });

  it("classifies large frontier model names correctly", async () => {
    const r = await call(h, "model.size.classify", { modelId: "claude-opus-4-7" });
    expect(r["ok"]).toBe(true);
    const cls = r["classification"] as { tier: string };
    expect(cls.tier).toBe("large");
  });

  it("returns structured error for missing modelId", async () => {
    const r = await call(h, "model.size.classify", {});
    expect(r["ok"]).toBe(false);
    expect(r["error"]).toMatch(/modelId required/);
  });

  it("falls back to unknown tier for unrecognised names", async () => {
    const r = await call(h, "model.size.classify", { modelId: "custom-finetune-2026" });
    expect(r["ok"]).toBe(true);
    const cls = r["classification"] as { tier: string };
    expect(cls.tier).toBe("unknown");
  });
});

describe("amplifier.config.recommend", () => {
  let h: KairosRPCHandler;
  beforeEach(() => {
    h = new KairosRPCHandler();
  });

  it("returns the tiny-tier config for a 2B model", async () => {
    const r = await call(h, "amplifier.config.recommend", { modelId: "gemma-2b" });
    expect(r["ok"]).toBe(true);
    const config = r["config"] as {
      mandatoryRetrieval: boolean;
      reasoningBudgetMultiplier: number;
    };
    expect(config.mandatoryRetrieval).toBe(true);
    expect(config.reasoningBudgetMultiplier).toBe(1.5);
  });

  it("returns the small-tier config for a 7B model", async () => {
    const r = await call(h, "amplifier.config.recommend", {
      modelId: "qwen2.5-coder:7b",
    });
    expect(r["ok"]).toBe(true);
    const config = r["config"] as {
      mandatoryRetrieval: boolean;
      reasoningBudgetMultiplier: number;
    };
    expect(config.mandatoryRetrieval).toBe(true);
    expect(config.reasoningBudgetMultiplier).toBe(1.25);
  });

  it("returns the large-tier config for claude-opus", async () => {
    const r = await call(h, "amplifier.config.recommend", {
      modelId: "claude-opus-4-7",
    });
    expect(r["ok"]).toBe(true);
    const config = r["config"] as {
      mandatoryRetrieval: boolean;
      reasoningBudgetMultiplier: number;
    };
    expect(config.mandatoryRetrieval).toBe(false);
    expect(config.reasoningBudgetMultiplier).toBe(1.0);
  });

  it("returns structured failure for missing modelId", async () => {
    const r = await call(h, "amplifier.config.recommend", {});
    expect(r["ok"]).toBe(false);
    expect(r["error"]).toMatch(/modelId required/);
  });
});

// Re-import beforeEach since vitest's globals may not be on by default
// here without the `globals: true` config flag.
import { beforeEach } from "vitest";
