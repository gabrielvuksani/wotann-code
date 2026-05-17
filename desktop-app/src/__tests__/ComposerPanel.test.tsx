/**
 * ComposerPanel.test.tsx — unit tests for the Desktop Composer
 * surface (ComposerPanel + lib/rpc/composer).
 *
 * Following the desktop-app convention — no JSDOM. We exercise the
 * pure helpers and the RPC client logic directly; the component is
 * not rendered.
 *
 * Coverage matrix (≥10 tests):
 *   - stepId stability
 *   - toggleStep immutability + correctness
 *   - applyPreviewToSteps preserves order + matches paths
 *   - parsePromptToSteps: empty, single block, separator-only,
 *     `===` separated, malformed (no path)
 *   - stepsToEdits filtering on accepted vs all
 *   - composerPlan: empty edits guard, happy path, ok:false,
 *     malformed reply, plan ordering preserved
 *   - composerApply: happy path with failures partial, validation
 *     guard, daemon error.
 *   - parsePlanEntry / parseApplyFailure internals.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { rpcCallMock } = vi.hoisted(() => ({ rpcCallMock: vi.fn() }));
vi.mock("../hooks/useTauriCommand", () => ({
  commands: { rpcCall: rpcCallMock },
}));

import {
  __internal__ as rpcInternals,
  composerApply,
  composerPlan,
  type ComposerEdit,
} from "../lib/rpc/composer";
import {
  __internal__ as panelInternals,
  applyPreviewToSteps,
  parsePromptToSteps,
  stepId,
  stepsToEdits,
  toggleStep,
  type ComposerStep,
} from "../components/composer/ComposerPanel";

beforeEach(() => rpcCallMock.mockReset());
afterEach(() => rpcCallMock.mockReset());

// ── Pure helpers ─────────────────────────────────────────────────

describe("stepId", () => {
  it("returns a stable, prefixed id", () => {
    expect(stepId("src/a.ts", 0)).toBe("step:src/a.ts:0");
    expect(stepId("src/a.ts", 1)).toBe("step:src/a.ts:1");
  });

  it("differs between different paths at the same index", () => {
    expect(stepId("a.ts", 0)).not.toBe(stepId("b.ts", 0));
  });
});

describe("toggleStep", () => {
  const base: readonly ComposerStep[] = Object.freeze([
    { id: "a", path: "a.ts", newContent: "x", accepted: true },
    { id: "b", path: "b.ts", newContent: "y", accepted: false },
  ]);

  it("returns a NEW array — never mutates the input (QB#1)", () => {
    const out = toggleStep(base, "a");
    expect(out).not.toBe(base);
    expect(base[0]!.accepted).toBe(true); // input untouched
  });

  it("flips the matching step's accepted flag", () => {
    const out = toggleStep(base, "a");
    expect(out[0]!.accepted).toBe(false);
    expect(out[1]!.accepted).toBe(false);
  });

  it("leaves unmatched ids alone", () => {
    const out = toggleStep(base, "zzz");
    expect(out).toEqual(base);
  });
});

describe("applyPreviewToSteps", () => {
  it("attaches previews by matching path", () => {
    const steps: ComposerStep[] = [
      { id: "a", path: "a.ts", newContent: "x", accepted: true },
      { id: "b", path: "b.ts", newContent: "y", accepted: true },
    ];
    const out = applyPreviewToSteps(steps, [
      {
        path: "a.ts",
        resolved: "/ws/a.ts",
        inWorkspace: true,
        isNew: false,
        previewBytes: 5,
        oldBytes: 0,
        diff: "+ x",
        additions: 1,
        deletions: 0,
      },
    ]);
    expect(out[0]!.preview).toBeDefined();
    expect(out[1]!.preview).toBeUndefined();
  });

  it("preserves step order", () => {
    const steps: ComposerStep[] = [
      { id: "1", path: "z.ts", newContent: "", accepted: true },
      { id: "2", path: "a.ts", newContent: "", accepted: true },
    ];
    const out = applyPreviewToSteps(steps, []);
    expect(out.map((s) => s.path)).toEqual(["z.ts", "a.ts"]);
  });
});

describe("parsePromptToSteps", () => {
  it("returns an empty array for blank prompts", () => {
    expect(parsePromptToSteps("")).toEqual([]);
    expect(parsePromptToSteps("   \n   ")).toEqual([]);
  });

  it("parses a single path---body block", () => {
    const out = parsePromptToSteps("src/a.ts\n---\nconsole.log(1)");
    expect(out.length).toBe(1);
    expect(out[0]!.path).toBe("src/a.ts");
    expect(out[0]!.newContent).toBe("console.log(1)");
    expect(out[0]!.accepted).toBe(true);
  });

  it("parses multiple === separated blocks", () => {
    const prompt =
      "src/a.ts\n---\nbody A\n===\nsrc/b.ts\n---\nbody B";
    const out = parsePromptToSteps(prompt);
    expect(out.length).toBe(2);
    expect(out[0]!.path).toBe("src/a.ts");
    expect(out[1]!.path).toBe("src/b.ts");
    expect(out[1]!.newContent).toBe("body B");
  });

  it("falls back to placeholder path when format is malformed", () => {
    const out = parsePromptToSteps("just freeform text");
    expect(out.length).toBe(1);
    expect(out[0]!.path).toBe("composer-step.txt");
    expect(out[0]!.newContent).toBe("just freeform text");
  });
});

describe("stepsToEdits", () => {
  const steps: readonly ComposerStep[] = Object.freeze([
    { id: "a", path: "a.ts", newContent: "x", accepted: true },
    { id: "b", path: "b.ts", newContent: "y", accepted: false },
  ]);

  it("filters to accepted by default", () => {
    const out = stepsToEdits(steps);
    expect(out.length).toBe(1);
    expect(out[0]!.path).toBe("a.ts");
  });

  it("returns all steps when onlyAccepted=false", () => {
    const out = stepsToEdits(steps, false);
    expect(out.length).toBe(2);
  });
});

// ── RPC: composerPlan ────────────────────────────────────────────

describe("composerPlan RPC client", () => {
  it("rejects empty edits array without calling rpc", async () => {
    const r = await composerPlan([]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("must not be empty");
    expect(rpcCallMock).not.toHaveBeenCalled();
  });

  it("rejects edits with non-string newContent", async () => {
    const r = await composerPlan([
      { path: "a", newContent: 42 as unknown as string },
    ]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("newContent");
  });

  it("returns parsed plan on happy path", async () => {
    rpcCallMock.mockResolvedValueOnce({
      ok: true,
      plan: [
        {
          path: "a.ts",
          resolved: "/ws/a.ts",
          inWorkspace: true,
          isNew: false,
          previewBytes: 10,
          oldBytes: 5,
          diff: "+ new line\n- old line",
          additions: 1,
          deletions: 1,
        },
      ],
      total: 1,
    });
    const r = await composerPlan([{ path: "a.ts", newContent: "new" }]);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.plan.length).toBe(1);
      expect(r.value.plan[0]!.additions).toBe(1);
      expect(r.value.total).toBe(1);
    }
  });

  it("surfaces ok:false honestly (QB#6)", async () => {
    rpcCallMock.mockResolvedValueOnce({ ok: false, error: "bad input" });
    const r = await composerPlan([{ path: "a.ts", newContent: "" }]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("bad input");
  });

  it("returns malformed error when plan is not an array", async () => {
    rpcCallMock.mockResolvedValueOnce({ ok: true, plan: "not-array" });
    const r = await composerPlan([{ path: "a.ts", newContent: "" }]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("plan not array");
  });

  it("only sends path + newContent to daemon (drops UI-only fields)", async () => {
    rpcCallMock.mockResolvedValueOnce({ ok: true, plan: [], total: 0 });
    const edits: ComposerEdit[] = [
      {
        path: "a.ts",
        newContent: "x",
        acceptedHunkIds: ["should-be-ignored"],
      },
    ];
    await composerPlan(edits);
    expect(rpcCallMock).toHaveBeenCalledWith("composer.plan", {
      edits: [{ path: "a.ts", newContent: "x" }],
    });
  });
});

// ── RPC: composerApply ──────────────────────────────────────────

describe("composerApply RPC client", () => {
  it("parses a partial-success reply", async () => {
    rpcCallMock.mockResolvedValueOnce({
      ok: false,
      applied: 1,
      failures: [{ path: "b.ts", error: "path outside workspace: /etc" }],
      total: 2,
    });
    const r = await composerApply([
      { path: "a.ts", newContent: "x" },
      { path: "b.ts", newContent: "y" },
    ]);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.applied).toBe(1);
      expect(r.value.failures.length).toBe(1);
      expect(r.value.failures[0]!.path).toBe("b.ts");
    }
  });

  it("returns ok:false when daemon rejects every edit", async () => {
    rpcCallMock.mockResolvedValueOnce({
      ok: false,
      error: "Refusing composer.apply with degenerate workspace root",
    });
    const r = await composerApply([{ path: "a.ts", newContent: "x" }]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("degenerate workspace root");
  });

  it("propagates a thrown error as an honest error chip", async () => {
    rpcCallMock.mockRejectedValueOnce(new Error("ipc broken"));
    const r = await composerApply([{ path: "a.ts", newContent: "x" }]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("ipc broken");
  });

  it("forwards acceptedHunkIds when present", async () => {
    rpcCallMock.mockResolvedValueOnce({
      ok: true,
      applied: 1,
      failures: [],
      total: 1,
    });
    await composerApply([
      { path: "a.ts", newContent: "x", acceptedHunkIds: ["h1", "h2"] },
    ]);
    expect(rpcCallMock).toHaveBeenCalledWith("composer.apply", {
      edits: [
        { path: "a.ts", newContent: "x", acceptedHunkIds: ["h1", "h2"] },
      ],
    });
  });
});

// ── Internal validators ─────────────────────────────────────────

describe("rpc internal validators", () => {
  it("parsePlanEntry rejects entries without a path", () => {
    expect(rpcInternals.parsePlanEntry({ diff: "" })).toBeNull();
  });

  it("parsePlanEntry fills numeric fields with safe defaults", () => {
    const out = rpcInternals.parsePlanEntry({
      path: "a.ts",
      diff: "x",
    });
    expect(out).not.toBeNull();
    expect(out!.additions).toBe(0);
    expect(out!.deletions).toBe(0);
    expect(out!.inWorkspace).toBe(false);
  });

  it("parseApplyFailure backfills missing fields", () => {
    const out = rpcInternals.parseApplyFailure({});
    expect(out!.path).toBe("<unknown>");
    expect(out!.error).toBe("unspecified failure");
  });

  it("validateEdits rejects edits without a path", () => {
    expect(
      rpcInternals.validateEdits([{ path: "", newContent: "" } as ComposerEdit]),
    ).toContain("path required");
  });
});

// ── Panel internals visible to consumers ───────────────────────

describe("panel internals", () => {
  it("re-exports the same helpers via __internal__ (test seam)", () => {
    expect(panelInternals.stepId).toBe(stepId);
    expect(panelInternals.toggleStep).toBe(toggleStep);
    expect(panelInternals.stepsToEdits).toBe(stepsToEdits);
  });
});
