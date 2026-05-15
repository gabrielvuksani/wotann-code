import { describe, it, expect } from "vitest";
import { SOP_TEMPLATE, renderSOPTemplate } from "../../src/skills/sop-template.js";

describe("SOP_TEMPLATE", () => {
  it("has all four canonical section headings", () => {
    expect(SOP_TEMPLATE).toContain("## Start");
    expect(SOP_TEMPLATE).toContain("## Choose");
    expect(SOP_TEMPLATE).toContain("## Execute");
    expect(SOP_TEMPLATE).toContain("## Finalize");
  });

  it("has placeholders for task/steps/outcome", () => {
    expect(SOP_TEMPLATE).toContain("{task}");
    expect(SOP_TEMPLATE).toContain("{steps}");
    expect(SOP_TEMPLATE).toContain("{outcome}");
  });
});

describe("renderSOPTemplate", () => {
  it("fills in task as the H1 heading", () => {
    const out = renderSOPTemplate({
      task: "Scan repository",
      steps: ["read file", "count lines"],
      outcome: "ok",
    });
    expect(out).toContain("# Scan repository");
    expect(out).not.toContain("{task}");
  });

  it("renders steps as markdown bullets", () => {
    const out = renderSOPTemplate({
      task: "T",
      steps: ["step one", "step two"],
      outcome: "ok",
    });
    expect(out).toContain("- step one\n- step two");
  });

  it("renders outcome verbatim", () => {
    const out = renderSOPTemplate({ task: "T", steps: ["s"], outcome: "wrote 3 files" });
    expect(out).toContain("wrote 3 files");
    expect(out).not.toContain("{outcome}");
  });

  it("substitutes empty task with 'Untitled task'", () => {
    const out = renderSOPTemplate({ task: "", steps: ["s"], outcome: "ok" });
    expect(out).toContain("# Untitled task");
  });

  it("substitutes empty steps array with placeholder bullet", () => {
    const out = renderSOPTemplate({ task: "T", steps: [], outcome: "ok" });
    expect(out).toContain("(no steps recorded)");
  });

  it("substitutes empty outcome with placeholder", () => {
    const out = renderSOPTemplate({ task: "T", steps: ["s"], outcome: "" });
    expect(out).toContain("(no outcome recorded)");
  });

  it("leaves no unfilled placeholders for normal input", () => {
    const out = renderSOPTemplate({
      task: "Real Task",
      steps: ["a", "b"],
      outcome: "done",
    });
    expect(out).not.toContain("{task}");
    expect(out).not.toContain("{steps}");
    expect(out).not.toContain("{outcome}");
  });
});
