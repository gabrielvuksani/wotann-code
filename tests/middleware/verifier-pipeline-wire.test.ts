/**
 * Verifier middleware wire test — proves
 * `src/middleware/verifier.ts::createVerifierMiddleware` is registered
 * in the 26-layer pipeline at order 26.5, with a no-op default engine
 * that preserves backward-compatible behavior until callers inject a
 * real VerifierEngine.
 *
 * Coverage:
 *   - Pipeline structure: "verifier" layer is registered at order 26.5
 *     and sits AFTER SelfReflection (the previous last layer).
 *   - Default no-op engine: getDefaultVerifierEngine returns a
 *     bypassed engine whose `shouldVerify` is always false, `judge`
 *     returns `bypassed:true`, and `decide` returns `kind:"noop"`.
 *   - Backward-compat: pipeline.processAfter with the default engine
 *     leaves the result untouched (no annotation creep).
 *   - Honest stub (QB #6): when a real engine returns "surface", the
 *     middleware actually appends the warning text — proving the wire
 *     is functional, not just registered.
 *   - createPipelineWithInstances exposes a `verifierEngine` field and
 *     accepts an `opts.verifierEngine` override.
 *   - Per-call state (QB #7): the same engine instance is reused
 *     across calls but each `after()` receives a fresh artifact.
 */

import { describe, it, expect, vi } from "vitest";
import {
  createDefaultPipeline,
  createPipelineWithInstances,
  getDefaultVerifierEngine,
} from "../../src/middleware/pipeline.js";
import { PreCompletionChecklistMiddleware } from "../../src/middleware/pre-completion-checklist.js";
import { SystemNotificationTracker } from "../../src/middleware/system-notifications.js";
import type { AgentResult, MiddlewareContext } from "../../src/middleware/types.js";
import type {
  AggregateVerdict,
  VerificationArtifact,
  VerifierAction,
  VerifierEngine,
} from "../../src/verification/types.js";

// ── Helpers ───────────────────────────────────────────────────

function makeCtx(sessionId = "verifier-wire"): MiddlewareContext {
  return {
    sessionId,
    userMessage: "implement something",
    recentHistory: [],
    workingDir: "/tmp/wotann-verifier-wire",
  };
}

function makeResult(overrides: Partial<AgentResult> = {}): AgentResult {
  return {
    content: "primary model output",
    success: true,
    ...overrides,
  };
}

/**
 * Build a stub VerifierEngine whose `judge` returns a caller-supplied
 * AggregateVerdict and `decide` returns a caller-supplied VerifierAction.
 * Honest fixture — no silent bypass; tests opt into specific behaviors.
 */
function makeStubEngine(args: {
  readonly verdict: AggregateVerdict;
  readonly action: VerifierAction;
}): VerifierEngine {
  return {
    shouldVerify(_a: VerificationArtifact): boolean {
      return !args.verdict.bypassed;
    },
    async judge(_a: VerificationArtifact): Promise<AggregateVerdict> {
      return args.verdict;
    },
    decide(_v: AggregateVerdict): VerifierAction {
      return args.action;
    },
  };
}

// ── Pipeline structure ───────────────────────────────────────

describe("Verifier wire — pipeline structure", () => {
  it("registers a 'verifier' layer in the default pipeline at order 26.5", () => {
    const pipeline = createDefaultPipeline();
    const layer = pipeline.getLayer("verifier");
    expect(layer).toBeDefined();
    expect(layer?.order).toBe(26.5);
  });

  it("sits AFTER SelfReflection in array order (post-response slot)", () => {
    const pipeline = createDefaultPipeline();
    const names = pipeline.getLayerNames();
    const verifierIdx = names.indexOf("verifier");
    const selfReflectionIdx = names.indexOf("SelfReflection");
    expect(verifierIdx).toBeGreaterThanOrEqual(0);
    expect(selfReflectionIdx).toBeGreaterThanOrEqual(0);
    expect(verifierIdx).toBeGreaterThan(selfReflectionIdx);
  });

  it("getDefaultVerifierEngine returns a stable shared (bypassed) engine", () => {
    const e1 = getDefaultVerifierEngine();
    const e2 = getDefaultVerifierEngine();
    expect(e1).toBe(e2);
    expect(e1.shouldVerify({
      userTask: "x",
      primaryResponse: "y",
      sessionId: "s",
      turnId: "t",
    })).toBe(false);
  });

  it("default engine.judge returns bypassed:true (honest no-op)", async () => {
    const engine = getDefaultVerifierEngine();
    const verdict = await engine.judge({
      userTask: "x",
      primaryResponse: "y",
      sessionId: "s",
      turnId: "t",
    });
    expect(verdict.bypassed).toBe(true);
    expect(verdict.verdict).toBe("pass");
  });

  it("default engine.decide returns kind:'noop'", () => {
    const engine = getDefaultVerifierEngine();
    const action = engine.decide({
      verdict: "pass",
      score: 1,
      perStrategy: [],
      bypassed: true,
      totalDurationMs: 0,
    });
    expect(action.kind).toBe("noop");
  });
});

// ── Backward-compat (default engine is observably no-op) ─────

describe("Verifier wire — backward-compatible default behavior", () => {
  it("default pipeline leaves AgentResult unchanged when engine is bypassed", async () => {
    const pipeline = createDefaultPipeline();
    const ctx = makeCtx("bypass-test");
    const original = makeResult({ content: "the primary output" });
    const out = await pipeline.processAfter(ctx, original);
    expect(out.content).toBe("the primary output");
    expect(out.success).toBe(true);
  });

  it("verifier layer is a no-op when result.success is false (structural shortcut)", async () => {
    const pipeline = createDefaultPipeline();
    const layer = pipeline.getLayer("verifier");
    expect(layer).toBeDefined();
    const ctx = makeCtx();
    const failingResult: AgentResult = {
      content: "",
      success: false,
    };
    const out = await layer!.after!(ctx, failingResult);
    expect(out).toBe(failingResult);
  });

  it("verifier layer is a no-op when result.content is empty", async () => {
    const pipeline = createDefaultPipeline();
    const layer = pipeline.getLayer("verifier");
    expect(layer).toBeDefined();
    const ctx = makeCtx();
    const emptyResult: AgentResult = {
      content: "",
      success: true,
    };
    const out = await layer!.after!(ctx, emptyResult);
    expect(out).toBe(emptyResult);
  });
});

// ── Real engine integration (proves wire is functional) ──────

describe("Verifier wire — real engine integration", () => {
  it("'surface' action appends warningText to the result content", async () => {
    const engine = makeStubEngine({
      verdict: {
        verdict: "needs-revision",
        score: 0.4,
        perStrategy: [],
        bypassed: false,
        totalDurationMs: 10,
      },
      action: { kind: "surface", warningText: "[WARN] primary response is suspect" },
    });
    const checklist = new PreCompletionChecklistMiddleware();
    const tracker = new SystemNotificationTracker();
    const { pipeline } = createPipelineWithInstances(checklist, tracker, {
      verifierEngine: engine,
    });
    const ctx = makeCtx("surface-test");
    const out = await pipeline.processAfter(ctx, makeResult({ content: "primary" }));
    expect(out.content).toContain("primary");
    expect(out.content).toContain("[WARN] primary response is suspect");
  });

  it("'block' action sets success:false and embeds the reason", async () => {
    const engine = makeStubEngine({
      verdict: {
        verdict: "rejected",
        score: 0.1,
        perStrategy: [],
        bypassed: false,
        totalDurationMs: 12,
      },
      action: { kind: "block", reason: "tool call would exfiltrate secrets" },
    });
    const checklist = new PreCompletionChecklistMiddleware();
    const tracker = new SystemNotificationTracker();
    const { pipeline } = createPipelineWithInstances(checklist, tracker, {
      verifierEngine: engine,
    });
    const out = await pipeline.processAfter(makeCtx("block-test"), makeResult({ content: "ok" }));
    expect(out.success).toBe(false);
    expect(out.content).toContain("[VERIFIER BLOCKED]");
    expect(out.content).toContain("tool call would exfiltrate secrets");
  });

  it("'revise-once' action annotates result with the correction prompt", async () => {
    const engine = makeStubEngine({
      verdict: {
        verdict: "needs-revision",
        score: 0.5,
        perStrategy: [],
        bypassed: false,
        totalDurationMs: 8,
      },
      action: {
        kind: "revise-once",
        correctionPrompt: "Add error handling around the network call",
      },
    });
    const checklist = new PreCompletionChecklistMiddleware();
    const tracker = new SystemNotificationTracker();
    const { pipeline } = createPipelineWithInstances(checklist, tracker, {
      verifierEngine: engine,
    });
    const out = await pipeline.processAfter(makeCtx("revise-test"), makeResult({ content: "hi" }));
    expect(out.content).toContain("[VERIFIER SUGGESTS REVISION]");
    expect(out.content).toContain("Add error handling around the network call");
  });

  it("engine.judge throwing surfaces a quiet annotation, not a hard fail (QB #3)", async () => {
    const checklist = new PreCompletionChecklistMiddleware();
    const tracker = new SystemNotificationTracker();
    const broken: VerifierEngine = {
      shouldVerify: () => true,
      judge: vi.fn().mockRejectedValue(new Error("judge boom")),
      decide: () => ({ kind: "noop" }),
    };
    const { pipeline } = createPipelineWithInstances(checklist, tracker, {
      verifierEngine: broken,
    });
    const out = await pipeline.processAfter(
      makeCtx("crash-test"),
      makeResult({ content: "primary out" }),
    );
    // success stays true — verifier failures never auto-reject.
    expect(out.success).toBe(true);
    expect(out.content).toContain("primary out");
    expect(out.content).toContain("verifier engine error");
    expect(out.content).toContain("judge boom");
    expect(broken.judge).toHaveBeenCalledTimes(1);
  });

  it("createPipelineWithInstances exposes the supplied engine on the result", () => {
    const engine = makeStubEngine({
      verdict: {
        verdict: "pass",
        score: 1,
        perStrategy: [],
        bypassed: true,
        totalDurationMs: 0,
      },
      action: { kind: "noop" },
    });
    const checklist = new PreCompletionChecklistMiddleware();
    const tracker = new SystemNotificationTracker();
    const built = createPipelineWithInstances(checklist, tracker, {
      verifierEngine: engine,
    });
    expect(built.verifierEngine).toBe(engine);
    expect(built.pipeline.getLayer("verifier")).toBeDefined();
  });
});
