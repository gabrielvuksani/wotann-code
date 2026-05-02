import { describe, it, expect } from "vitest";
import {
  validateCanvas,
  listKnownNodeTypes,
  type FlowiseCanvas,
} from "../../../src/orchestration/flowise-canvas/canvas.js";

function baseCanvas(): FlowiseCanvas {
  return {
    id: "c1",
    nodes: [
      { id: "in", type: "ChatInput", label: "Chat Input", data: {} },
      { id: "chain", type: "LLMChain", label: "Chain", data: {} },
      { id: "out", type: "ChatOutput", label: "Chat Output", data: {} },
    ],
    edges: [
      { id: "e1", source: "in", target: "chain" },
      { id: "e2", source: "chain", target: "out" },
    ],
    viewport: { x: 0, y: 0, zoom: 1 },
  };
}

describe("flowise-canvas/canvas", () => {
  it("accepts valid canvas", () => {
    const r = validateCanvas(baseCanvas());
    expect(r.ok).toBe(true);
  });

  it("flags self-loop edge", () => {
    const c = baseCanvas();
    const bad: FlowiseCanvas = {
      ...c,
      edges: [...c.edges, { id: "loop", source: "chain", target: "chain" }],
    };
    const r = validateCanvas(bad);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.message.includes("self-loop"))).toBe(true);
  });

  it("warns on orphan node", () => {
    const c = baseCanvas();
    const bad: FlowiseCanvas = {
      ...c,
      nodes: [
        ...c.nodes,
        { id: "orphan", type: "Tool", label: "tool", data: {} },
      ],
    };
    const r = validateCanvas(bad);
    expect(r.issues.some((i) => i.severity === "warning" && i.message.includes("Orphan"))).toBe(
      true,
    );
  });

  it("flags edge to missing node", () => {
    const c = baseCanvas();
    const bad: FlowiseCanvas = {
      ...c,
      edges: [...c.edges, { id: "ghost", source: "chain", target: "nope" }],
    };
    const r = validateCanvas(bad);
    expect(r.ok).toBe(false);
  });

  it("warns on unknown node type", () => {
    const c = baseCanvas();
    const bad: FlowiseCanvas = {
      ...c,
      nodes: [
        ...c.nodes,
        { id: "x", type: "MysteryNode", label: "x", data: {} },
      ],
      edges: [...c.edges, { id: "e3", source: "chain", target: "x" }],
    };
    const r = validateCanvas(bad);
    expect(r.issues.some((i) => i.severity === "warning" && i.message.includes("Unknown"))).toBe(
      true,
    );
  });

  it("listKnownNodeTypes returns names", () => {
    const types = listKnownNodeTypes();
    expect(types.length).toBeGreaterThan(5);
    expect(types).toContain("ChatInput");
  });
});
