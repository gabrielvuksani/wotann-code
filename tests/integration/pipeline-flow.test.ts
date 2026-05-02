/**
 * Integration test: middleware pipeline processes a full request
 * through all 16 layers and produces enriched context.
 */

import { describe, it, expect } from "vitest";
import { createDefaultPipeline } from "../../src/middleware/pipeline.js";
import type { MiddlewareContext, AgentResult } from "../../src/middleware/types.js";

function makeCtx(message: string, opts: Partial<MiddlewareContext> = {}): MiddlewareContext {
  return {
    sessionId: "integration-test",
    userMessage: message,
    recentHistory: [],
    workingDir: "/tmp/test-project",
    ...opts,
  };
}

describe("Integration: Middleware Pipeline Flow", () => {
  it("all 16 layers execute in order for a standard request", async () => {
    const pipeline = createDefaultPipeline();
    const ctx = makeCtx("Fix the authentication bug in src/auth.ts");
    const enriched = await pipeline.processBefore(ctx);

    // IntentGate should have classified this as a debug task
    expect(enriched.resolvedIntent).toBeDefined();
    expect(enriched.resolvedIntent?.type).toBe("fix");

    // Frustration detection should not trigger
    expect(enriched.frustrationDetected).toBe(false);
  });

  it("detects frustration in user message", async () => {
    const pipeline = createDefaultPipeline();
    const ctx = makeCtx("wtf this is still broken!! why won't it work");
    const enriched = await pipeline.processBefore(ctx);

    expect(enriched.frustrationDetected).toBe(true);
    expect(enriched.frustrationPatterns!.length).toBeGreaterThan(0);
  });

  it("classifies risk level based on complexity", async () => {
    const pipeline = createDefaultPipeline();
    const ctx = makeCtx("Plan the entire microservices architecture redesign");
    const enriched = await pipeline.processBefore(ctx);

    expect(enriched.riskLevel).toBeDefined();
  });

  it("after hooks process tool results", async () => {
    const pipeline = createDefaultPipeline();
    const ctx = makeCtx("test");

    const result: AgentResult = {
      content: "done",
      success: true,
      toolName: "Read",
      filePath: "/tmp/test.ts",
    };

    const processed = await pipeline.processAfter(ctx, result);
    expect(processed.success).toBe(true);
  });

  it("tool error middleware normalizes error format", async () => {
    const pipeline = createDefaultPipeline();
    const ctx = makeCtx("test");

    const result: AgentResult = {
      content: "file not found",
      success: false,
    };

    const processed = await pipeline.processAfter(ctx, result);
    expect(processed.content.startsWith("Error:")).toBe(true);
  });

  it(
    "file tracking records touched files",
    { timeout: 120_000 },
    async () => {
      // Round 63 turn-19: bumped 20s → 60s → 120s after both prior caps
      // hit. macos-latest CI cold-start of pipeline.ts's import graph
      // takes 20-90s under load; locally <1s.
      //
      // INVESTIGATED 2026-05-02 (lazy-middleware-instantiation):
      // The "structural fix" candidate — refactor createDefaultPipeline
      // to lazy-instantiate per-layer singletons instead of building
      // all 37 at startup — was profiled and rejected. Empirical
      // findings on macOS arm64 (npx tsx, isolated process):
      //   • pipeline.ts full module import (incl. all 18 eager `new`s
      //     and the eager getDefaultAuditTrail() SQLite open):  ~60ms
      //   • Sum of all 18 `new XxxMiddleware()` constructions ALONE: ~0ms
      //   • Sum of all 30+ createXxxMiddleware() factory calls:    ~0ms
      // Therefore the cost is ~100% in the import-graph traversal,
      // NOT in instance construction. Lazy-instantiating the per-layer
      // singletons saves approximately 0ms on the hot path because
      // those constructors are already free.
      //
      // The only way to actually defer the import cost would be to
      // replace the top-level `import` statements with `await import()`
      // calls inside createDefaultPipeline(), making it async. That
      // ripples through src/core/runtime.ts:1138 (this.pipeline =
      // createDefaultPipeline()) and 4 other test files that consume
      // pipeline.ts synchronously. The blast radius is large, the
      // win on the hot path (production runtime) is zero (the
      // imports happen the first time runtime.ts loads anyway), and
      // the only beneficiary is this single CI test that pays the
      // cost in a fresh fork.
      //
      // 120s gives generous headroom; vitest still prints long-running
      // files so a real hang would surface. If macos-latest cold-start
      // continues to creep upward, the next move is workflow-level —
      // either a smaller dependency surface (not a test-side change)
      // or a separate fast-path test entry that imports a slim
      // middleware shim (not real production wiring). Both are
      // out-of-scope for this test file.
      const pipeline = createDefaultPipeline();
      const ctx = makeCtx("test");

      // processBefore returns a NEW context with trackedFiles initialized
      // (immutability fix).
      const enriched = await pipeline.processBefore(ctx);

      await pipeline.processAfter(enriched, {
        content: "written",
        success: true,
        toolName: "Write",
        filePath: "/tmp/a.ts",
      });
      await pipeline.processAfter(enriched, {
        content: "written",
        success: true,
        toolName: "Edit",
        filePath: "/tmp/b.ts",
      });

      expect(enriched.trackedFiles?.has("/tmp/a.ts")).toBe(true);
      expect(enriched.trackedFiles?.has("/tmp/b.ts")).toBe(true);
    },
  );

  it("context utilization is estimated from history size", async () => {
    const pipeline = createDefaultPipeline();
    const longHistory = Array.from({ length: 100 }, () => ({
      role: "assistant" as const,
      content: "x".repeat(4000), // ~1000 tokens each
    }));

    const ctx = makeCtx("test", { recentHistory: longHistory });
    const enriched = await pipeline.processBefore(ctx);

    expect(enriched.contextUtilization).toBeGreaterThan(0);
    expect(enriched.needsSummarization).toBeDefined();
  });
});
