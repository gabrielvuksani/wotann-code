import { describe, it, expect } from "vitest";

import {
  gateActionByMode,
  _readOnlyToolsForTesting,
  _writeToolsForTesting,
  type AgentMode,
} from "../../src/core/agent-mode.js";

describe("agent-mode", () => {
  it("plan mode allows read-only tools", () => {
    expect(gateActionByMode("Read", "plan")).toBe("allow");
    expect(gateActionByMode("Grep", "plan")).toBe("allow");
    expect(gateActionByMode("Glob", "plan")).toBe("allow");
  });

  it("plan mode blocks write tools", () => {
    expect(gateActionByMode("Edit", "plan")).toBe("block");
    expect(gateActionByMode("Bash", "plan")).toBe("block");
    expect(gateActionByMode("Write", "plan")).toBe("block");
    expect(gateActionByMode("Commit", "plan")).toBe("block");
  });

  it("plan mode blocks unknown tools (defensive default)", () => {
    expect(gateActionByMode("FrobnicateNorse", "plan")).toBe("block");
  });

  it("act mode allows everything", () => {
    expect(gateActionByMode("Read", "act")).toBe("allow");
    expect(gateActionByMode("Edit", "act")).toBe("allow");
    expect(gateActionByMode("Bash", "act")).toBe("allow");
    expect(gateActionByMode("RandomTool", "act")).toBe("allow");
  });

  it("auto mode allows reads, reviews writes, reviews unknown", () => {
    expect(gateActionByMode("Read", "auto")).toBe("allow");
    expect(gateActionByMode("Edit", "auto")).toBe("review");
    expect(gateActionByMode("Bash", "auto")).toBe("review");
    expect(gateActionByMode("WhoKnows", "auto")).toBe("review");
  });

  it("read-only and write tool sets are disjoint", () => {
    const reads = _readOnlyToolsForTesting();
    const writes = _writeToolsForTesting();
    for (const r of reads) {
      expect(writes.has(r)).toBe(false);
    }
  });

  it("handles all three modes for a write tool consistently", () => {
    const modes: AgentMode[] = ["plan", "act", "auto"];
    const decisions = modes.map((m) => gateActionByMode("Edit", m));
    expect(decisions).toEqual(["block", "allow", "review"]);
  });
});
