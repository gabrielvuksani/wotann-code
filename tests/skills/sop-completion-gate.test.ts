import { describe, it, expect } from "vitest";
import {
  SOPCompletionGate,
  SOP_CLOSEOUT_SEQUENCE,
} from "../../src/skills/sop-completion-gate.js";

describe("SOP_CLOSEOUT_SEQUENCE", () => {
  it("declares the three closeout steps in canonical order", () => {
    expect(SOP_CLOSEOUT_SEQUENCE).toEqual([
      "update_working_checkpoint",
      "complete_task",
      "set_todo",
    ]);
  });
});

describe("SOPCompletionGate", () => {
  it("starts with progress=0 and isComplete=false", () => {
    const gate = new SOPCompletionGate();
    expect(gate.progress()).toBe(0);
    expect(gate.isComplete()).toBe(false);
    expect(gate.nextExpected()).toBe("update_working_checkpoint");
  });

  it("advances on the correct first step", () => {
    const gate = new SOPCompletionGate();
    expect(gate.recordStep("update_working_checkpoint")).toBe(true);
    expect(gate.progress()).toBe(1);
    expect(gate.nextExpected()).toBe("complete_task");
    expect(gate.isComplete()).toBe(false);
  });

  it("completes the full canonical sequence", () => {
    const gate = new SOPCompletionGate();
    expect(gate.recordStep("update_working_checkpoint")).toBe(true);
    expect(gate.recordStep("complete_task")).toBe(true);
    expect(gate.recordStep("set_todo")).toBe(true);
    expect(gate.progress()).toBe(3);
    expect(gate.isComplete()).toBe(true);
    expect(gate.nextExpected()).toBeNull();
  });

  it("rejects an out-of-order step and resets progress", () => {
    const gate = new SOPCompletionGate();
    expect(gate.recordStep("update_working_checkpoint")).toBe(true);
    // Skip complete_task; set_todo arrives next.
    expect(gate.recordStep("set_todo")).toBe(false);
    expect(gate.progress()).toBe(0);
    expect(gate.nextExpected()).toBe("update_working_checkpoint");
  });

  it("rejects a duplicate of the most recent step", () => {
    const gate = new SOPCompletionGate();
    gate.recordStep("update_working_checkpoint");
    // Repeat the same step — out-of-order per the SOP "once per task" rule.
    expect(gate.recordStep("update_working_checkpoint")).toBe(false);
    expect(gate.progress()).toBe(0);
  });

  it("counts every recordStep call in observed()", () => {
    const gate = new SOPCompletionGate();
    gate.recordStep("update_working_checkpoint");
    gate.recordStep("set_todo"); // wrong step
    gate.recordStep("update_working_checkpoint");
    expect(gate.observed()).toBe(3);
    // progress moved 0 → 1 → 0 → 1
    expect(gate.progress()).toBe(1);
  });

  it("isComplete stays true once reached (idempotent)", () => {
    const gate = new SOPCompletionGate();
    gate.recordStep("update_working_checkpoint");
    gate.recordStep("complete_task");
    gate.recordStep("set_todo");
    expect(gate.isComplete()).toBe(true);
    // calling isComplete a second time is still true and doesn't mutate state
    expect(gate.isComplete()).toBe(true);
    expect(gate.progress()).toBe(3);
  });

  it("does not bleed state between instances", () => {
    const a = new SOPCompletionGate();
    const b = new SOPCompletionGate();
    a.recordStep("update_working_checkpoint");
    a.recordStep("complete_task");
    expect(b.progress()).toBe(0);
    expect(b.isComplete()).toBe(false);
  });
});
