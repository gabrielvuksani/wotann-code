import { describe, it, expect } from "vitest";
import {
  validateFlow,
  type CozeFlow,
} from "../../../src/orchestration/coze-flow/flow.js";

function baseFlow(): CozeFlow {
  return {
    id: "f1",
    nodes: [
      { id: "s", kind: "start", label: "start", config: {} },
      { id: "l", kind: "llm", label: "llm", config: { model: "x" } },
      { id: "e", kind: "end", label: "end", config: {} },
    ],
    edges: [
      { id: "e1", fromNodeId: "s", toNodeId: "l" },
      { id: "e2", fromNodeId: "l", toNodeId: "e" },
    ],
    params: [{ name: "input", type: "string", required: true }],
  };
}

describe("validateFlow", () => {
  it("accepts a minimal valid flow", () => {
    const r = validateFlow(baseFlow());
    expect(r.ok).toBe(true);
    expect(r.issues).toEqual([]);
  });

  it("flags duplicate node ids", () => {
    const f = baseFlow();
    const flow: CozeFlow = {
      ...f,
      nodes: [...f.nodes, { id: "s", kind: "code", label: "dup", config: {} }],
    };
    const r = validateFlow(flow);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.message.includes("Duplicate node id: s"))).toBe(true);
  });

  it("flags duplicate edge ids", () => {
    const f = baseFlow();
    const flow: CozeFlow = {
      ...f,
      edges: [...f.edges, { id: "e1", fromNodeId: "l", toNodeId: "e" }],
    };
    const r = validateFlow(flow);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.message.includes("Duplicate edge id: e1"))).toBe(true);
  });

  it("flags edges to unknown nodes", () => {
    const f = baseFlow();
    const flow: CozeFlow = {
      ...f,
      edges: [...f.edges, { id: "ex", fromNodeId: "ghost", toNodeId: "e" }],
    };
    const r = validateFlow(flow);
    expect(r.ok).toBe(false);
    expect(
      r.issues.some((i) => i.message.includes("unknown fromNodeId ghost")),
    ).toBe(true);
  });

  it("requires exactly one start node", () => {
    const f = baseFlow();
    const flow: CozeFlow = {
      ...f,
      nodes: f.nodes.filter((n) => n.kind !== "start"),
    };
    const r = validateFlow(flow);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.message.includes("Expected exactly 1 start"))).toBe(true);
  });

  it("requires at least one end node", () => {
    const f = baseFlow();
    const flow: CozeFlow = {
      ...f,
      nodes: f.nodes.filter((n) => n.kind !== "end"),
    };
    const r = validateFlow(flow);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.message.includes("No end node"))).toBe(true);
  });

  it("warns on branch nodes without conditions", () => {
    const flow: CozeFlow = {
      id: "br",
      nodes: [
        { id: "s", kind: "start", label: "s", config: {} },
        { id: "b", kind: "branch", label: "b", config: {} },
        { id: "e", kind: "end", label: "e", config: {} },
      ],
      edges: [
        { id: "e1", fromNodeId: "s", toNodeId: "b" },
        { id: "e2", fromNodeId: "b", toNodeId: "e" },
      ],
      params: [],
    };
    const r = validateFlow(flow);
    expect(r.issues.some((i) => i.severity === "warning")).toBe(true);
  });

  it("flags duplicate param names", () => {
    const f = baseFlow();
    const flow: CozeFlow = {
      ...f,
      params: [
        { name: "x", type: "string", required: true },
        { name: "x", type: "number", required: false },
      ],
    };
    const r = validateFlow(flow);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.message.includes("Duplicate param name"))).toBe(true);
  });
});
