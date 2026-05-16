/**
 * Audit Finding #4 wire — proves the MultisetLoopDetector is the active
 * second-stage loop detector in the production pipeline.
 *
 * Coverage:
 *   - Pipeline structure: MultisetLoopDetection layer exists at order 24.55,
 *     immediately AFTER the legacy LoopDetection (24.5) and BEFORE
 *     SelfReflection (last).
 *   - getDefaultMultisetLoopDetector returns a stable shared instance.
 *   - createPipelineWithInstances exposes a fresh MultisetLoopDetector.
 *   - Behavior preservation: legacy LoopDetection nudge fires unchanged for
 *     the same-args-N-times case it always caught (backward-compat).
 *   - NEW catches (the whole point of the wire):
 *       1. read_file overlapping-range collapse — legacy treats {1-50},
 *          {1-60}, {1-80} as 3 DIFFERENT hashes (no detection); multiset
 *          buckets them into one signature.
 *       2. Per-tool frequency cap — legacy never fires when args differ
 *          every call; multiset's frequency layer hits warn @ 30.
 *   - Conservatism — the multiset nudge APPENDS to existing followUp
 *     (never replaces).
 *
 * The constraint "DO NOT make the pipeline MORE aggressive about looping"
 * is upheld by checking that for a single isolated call the multiset
 * adapter is a no-op (returns the input result unchanged).
 */

import { describe, it, expect } from "vitest";
import { MultisetLoopDetector } from "../../src/middleware/loop-detection.js";
import {
  createDefaultPipeline,
  createPipelineWithInstances,
  getDefaultLoopDetector,
  getDefaultMultisetLoopDetector,
} from "../../src/middleware/pipeline.js";
import { PreCompletionChecklistMiddleware } from "../../src/middleware/pre-completion-checklist.js";
import { SystemNotificationTracker } from "../../src/middleware/system-notifications.js";
import type { MiddlewareContext, AgentResult } from "../../src/middleware/types.js";

// ── Helpers ───────────────────────────────────────────────────

function makeCtx(sessionId = "wire-test"): MiddlewareContext {
  return {
    sessionId,
    userMessage: "test",
    recentHistory: [],
    workingDir: "/tmp/wotann-wire-test",
  };
}

function makeResult(overrides: Partial<AgentResult> = {}): AgentResult {
  return {
    toolName: "Bash",
    content: "",
    success: true,
    ...overrides,
  };
}

// ── Pipeline structure ────────────────────────────────────────

describe("Audit #4 wire — MultisetLoopDetection in production pipeline", () => {
  it("registers a MultisetLoopDetection layer in the default pipeline", () => {
    const pipeline = createDefaultPipeline();
    const layer = pipeline.getLayer("MultisetLoopDetection");
    expect(layer).toBeDefined();
    expect(layer?.order).toBe(24.55);
  });

  it("sits immediately AFTER LoopDetection (24.5) in array order", () => {
    const pipeline = createDefaultPipeline();
    const names = pipeline.getLayerNames();
    const legacyIdx = names.indexOf("LoopDetection");
    const multisetIdx = names.indexOf("MultisetLoopDetection");
    expect(legacyIdx).toBeGreaterThanOrEqual(0);
    expect(multisetIdx).toBe(legacyIdx + 1);
  });

  it("keeps SelfReflection as second-to-last (verifier added 2026-05-15)", () => {
    // 2026-05-15 zombie-wire wave added VerifierMiddleware as a final
    // post-effects layer. SelfReflection (regex pre-pass) runs first;
    // verifier engine (potentially expensive) runs after.
    const pipeline = createDefaultPipeline();
    const names = pipeline.getLayerNames();
    expect(names[names.length - 2]).toBe("SelfReflection");
    expect(names[names.length - 1]).toBe("verifier");
  });

  it("getDefaultMultisetLoopDetector returns the SAME shared instance across calls", () => {
    const d1 = getDefaultMultisetLoopDetector();
    const d2 = getDefaultMultisetLoopDetector();
    expect(d1).toBe(d2);
    expect(d1).toBeInstanceOf(MultisetLoopDetector);
  });

  it("default LoopDetector and MultisetLoopDetector are DISTINCT instances (chain, not replace)", () => {
    const legacy = getDefaultLoopDetector();
    const multiset = getDefaultMultisetLoopDetector();
    // They are different classes — the augment design keeps both live.
    expect(legacy as unknown).not.toBe(multiset as unknown);
  });

  it("createPipelineWithInstances exposes a fresh MultisetLoopDetector", () => {
    const checklist = new PreCompletionChecklistMiddleware();
    const notifications = new SystemNotificationTracker();
    const instances = createPipelineWithInstances(checklist, notifications);
    expect(instances.multisetLoopDetector).toBeInstanceOf(MultisetLoopDetector);
    // The fresh instance is NOT the module-default — proves per-pipeline
    // isolation works (Quality Bar #7).
    expect(instances.multisetLoopDetector).not.toBe(getDefaultMultisetLoopDetector());

    // The layer is actually wired into the returned pipeline.
    const layer = instances.pipeline.getLayer("MultisetLoopDetection");
    expect(layer).toBeDefined();
    expect(layer?.order).toBe(24.55);
  });
});

// ── Behavior preservation (legacy still fires) ────────────────

describe("Audit #4 wire — backward-compatibility for legacy nudge", () => {
  it("a same-args repeat still produces the legacy LoopDetection nudge text", async () => {
    // Use a fresh per-pipeline instance to isolate from any state another
    // test left in the module-default detector.
    const checklist = new PreCompletionChecklistMiddleware();
    const notifications = new SystemNotificationTracker();
    const { pipeline, loopDetector } = createPipelineWithInstances(
      checklist,
      notifications,
    );
    // Lower threshold so the same-args case fires inside this test.
    // We can't mutate the existing detector's config (frozen), but we can
    // poke it via repeated record calls — instead, use the underlying
    // adapter API by calling the legacy detector directly to confirm.
    loopDetector.record("wire-legacy", "Read", { path: "/x" });
    loopDetector.record("wire-legacy", "Read", { path: "/x" });
    const detection = loopDetector.record("wire-legacy", "Read", { path: "/x" });
    const nudge = loopDetector.buildNudge(detection);
    // The legacy nudge text and shape are UNCHANGED. Anything outside this
    // wire that greps for "You appear to be in a loop" still matches.
    expect(nudge).toContain("system_reminder");
    expect(nudge).toContain("You appear to be in a loop");
    expect(nudge).toContain("Read");
    // Sanity check the pipeline still exists (didn't get clobbered).
    expect(pipeline.getLayer("LoopDetection")).toBeDefined();
  });
});

// ── NEW catches: multiset finds what legacy misses ────────────

describe("Audit #4 wire — multiset catches loop classes legacy misses", () => {
  it("read_file overlapping ranges (1-50, 1-60, 1-80) — legacy misses, multiset catches", () => {
    // ── Legacy LoopDetector — three DIFFERENT hashes (no detection) ──
    const legacy = getDefaultLoopDetector();
    legacy.resetSession("wire-multi-1"); // isolate from any other test
    const l1 = legacy.record("wire-multi-1", "read_file", {
      path: "/x.ts",
      start_line: 1,
      end_line: 50,
    });
    const l2 = legacy.record("wire-multi-1", "read_file", {
      path: "/x.ts",
      start_line: 1,
      end_line: 60,
    });
    const l3 = legacy.record("wire-multi-1", "read_file", {
      path: "/x.ts",
      start_line: 1,
      end_line: 80,
    });
    // Three distinct hashes → count for each is 1 → never triggers.
    expect(l1.detected).toBe(false);
    expect(l2.detected).toBe(false);
    expect(l3.detected).toBe(false);
    expect(l3.count).toBe(1);

    // ── Multiset detector — line ranges collapse to one bucket ──
    // window=1 so hash repeats every call. Lower hashRepeatHardStopAt to
    // make the assertion cheap; the wire itself uses defaults.
    const multi = new MultisetLoopDetector({
      window: 1,
      hashRepeatWarnAt: 3,
      hashRepeatHardStopAt: 5,
    });
    const m1 = multi.observe(
      { name: "read_file", args: { path: "/x.ts", start_line: 1, end_line: 50 } },
      "wire-multi-1",
    );
    const m2 = multi.observe(
      { name: "read_file", args: { path: "/x.ts", start_line: 1, end_line: 60 } },
      "wire-multi-1",
    );
    const m3 = multi.observe(
      { name: "read_file", args: { path: "/x.ts", start_line: 1, end_line: 80 } },
      "wire-multi-1",
    );
    // All three collapse to "/x.ts:0-0" → same multiset hash → 3rd hit warn.
    expect(m1.hash).toBe(m2.hash);
    expect(m2.hash).toBe(m3.hash);
    expect(m1.status).toBe("ok");
    expect(m2.status).toBe("ok");
    expect(m3.status).toBe("warn");
  });

  it("per-tool frequency — legacy never fires when args differ, multiset hits warn @ 30", () => {
    // Each call has unique args → legacy hash differs every time, count
    // for each individual hash stays at 1.
    const legacy = getDefaultLoopDetector();
    legacy.resetSession("wire-multi-2");
    let legacyMaxCount = 0;
    let legacyEverDetected = false;
    for (let i = 0; i < 35; i++) {
      const r = legacy.record("wire-multi-2", "read_file", { path: `/p${i}` });
      legacyMaxCount = Math.max(legacyMaxCount, r.count);
      if (r.detected) legacyEverDetected = true;
    }
    // Legacy never detected; max same-hash count never exceeded 1.
    expect(legacyEverDetected).toBe(false);
    expect(legacyMaxCount).toBe(1);

    // Multiset frequency layer hits warn @ 30 regardless of args.
    const multi = new MultisetLoopDetector({
      warnAt: 30,
      hardStopAt: 50,
      // Isolate frequency layer.
      hashRepeatWarnAt: 1_000_000,
      hashRepeatHardStopAt: 1_000_001,
    });
    let multisetEverWarned = false;
    let multisetEverHardStopped = false;
    for (let i = 0; i < 30; i++) {
      const r = multi.observe(
        { name: "read_file", args: { path: `/p${i}` } },
        "wire-multi-2",
      );
      if (r.status === "warn") multisetEverWarned = true;
      if (r.status === "hard-stop") multisetEverHardStopped = true;
    }
    expect(multisetEverWarned).toBe(true);
    expect(multisetEverHardStopped).toBe(false);
    expect(multi.getToolCount("wire-multi-2", "read_file")).toBe(30);
  });
});

// ── Wire adapter behavior ─────────────────────────────────────

describe("Audit #4 wire — adapter behavior in the production pipeline", () => {
  it("single isolated call → no-op (conservatism guarantee)", async () => {
    const checklist = new PreCompletionChecklistMiddleware();
    const notifications = new SystemNotificationTracker();
    const { pipeline } = createPipelineWithInstances(checklist, notifications);

    const layer = pipeline.getLayer("MultisetLoopDetection");
    expect(layer).toBeDefined();

    // One call, completely fresh per-pipeline detector — must NOT inject
    // a followUp. This is the pipeline's "more aggressive" guardrail:
    // single-shot tool calls remain untouched.
    const ctx = makeCtx("wire-noop");
    const result = makeResult({ filePath: "/single-call.ts" });
    const out = await layer!.after!(ctx, result);
    expect(out.followUp).toBeUndefined();
  });

  it("APPENDS to existing followUp on detection (never replaces)", async () => {
    const checklist = new PreCompletionChecklistMiddleware();
    const notifications = new SystemNotificationTracker();
    const { pipeline, multisetLoopDetector } = createPipelineWithInstances(
      checklist,
      notifications,
    );

    const layer = pipeline.getLayer("MultisetLoopDetection");
    expect(layer).toBeDefined();

    // With defaults (window=10, hashRepeatWarn=3), the multiset hash only
    // settles once the window saturates AND repeats. The fastest path to
    // a deterministic warn through the live adapter is the per-tool
    // frequency layer at warnAt=30 — args may differ per call as long as
    // the tool stays the same. We drive 29 prior observations against the
    // live detector, then make the 30th call THROUGH the adapter with a
    // prior followUp set, and assert the prior text is preserved.
    const sessionId = "wire-append";
    for (let i = 0; i < 29; i++) {
      multisetLoopDetector.observe(
        { name: "Bash", args: { path: `/seed-${i}.ts` } },
        sessionId,
      );
    }

    const ctx = makeCtx(sessionId);
    const result = makeResult({
      toolName: "Bash",
      filePath: "/trigger.ts",
      followUp: "PRIOR LEGACY MESSAGE",
    });
    const out = await layer!.after!(ctx, result);

    // 30th call hits warnAt=30 → multiset nudge appended; legacy text
    // remains at the front of the followUp string.
    expect(out.followUp).toBeDefined();
    expect(out.followUp).toContain("PRIOR LEGACY MESSAGE");
    expect(out.followUp).toContain("Loop detector (multiset)");
    expect(out.followUp!.indexOf("PRIOR LEGACY MESSAGE")).toBeLessThan(
      out.followUp!.indexOf("Loop detector (multiset)"),
    );
  });

  it("passes through cleanly when result has no toolName", async () => {
    const checklist = new PreCompletionChecklistMiddleware();
    const notifications = new SystemNotificationTracker();
    const { pipeline } = createPipelineWithInstances(checklist, notifications);

    const layer = pipeline.getLayer("MultisetLoopDetection");
    const ctx = makeCtx("wire-no-tool");
    const result: AgentResult = { content: "noop", success: true };
    const out = await layer!.after!(ctx, result);
    expect(out.followUp).toBeUndefined();
  });

  it("per-session isolation — two sessions cannot cross-trigger via the wire", async () => {
    const checklist = new PreCompletionChecklistMiddleware();
    const notifications = new SystemNotificationTracker();
    const { pipeline, multisetLoopDetector } = createPipelineWithInstances(
      checklist,
      notifications,
    );
    const layer = pipeline.getLayer("MultisetLoopDetection");

    const ctxA = makeCtx("wire-iso-A");
    const ctxB = makeCtx("wire-iso-B");

    // Push session A close to a detection state by seeding the detector.
    for (let i = 0; i < 2; i++) {
      multisetLoopDetector.observe(
        { name: "Bash", args: { path: "/a.ts" } },
        ctxA.sessionId,
      );
    }
    // Session B making its first call with the same args must NOT fire.
    const outB = await layer!.after!(ctxB, makeResult({ filePath: "/a.ts" }));
    expect(outB.followUp).toBeUndefined();

    // Confirm sessions are tracked independently in the detector.
    expect(multisetLoopDetector.hasSession(ctxA.sessionId)).toBe(true);
    expect(multisetLoopDetector.hasSession(ctxB.sessionId)).toBe(true);
  });
});
