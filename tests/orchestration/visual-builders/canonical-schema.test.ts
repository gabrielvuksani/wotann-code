import { describe, it, expect } from "vitest";
import {
  fromSim,
  toSim,
  fromFlowise,
  validateFlow,
  type SimGraph,
  type FlowiseGraph,
  type CanonicalFlow,
} from "../../../src/orchestration/visual-builders/canonical-schema.js";

const sampleSim: SimGraph = {
  graph: {
    id: "g1",
    name: "Hello",
    nodes: [
      { id: "n1", type: "input" },
      { id: "n2", type: "llm-claude", data: { model: "sonnet" } },
      { id: "n3", type: "output" },
    ],
    edges: [
      { id: "e1", source: "n1", target: "n2" },
      { id: "e2", source: "n2", target: "n3", sourceHandle: "main" },
    ],
  },
};

const sampleFlowise: FlowiseGraph = {
  chatflowId: "abc",
  name: "Hi",
  flowData: {
    nodes: [
      { id: "a", data: { type: "ChatInput" } },
      { id: "b", data: { type: "ChatModelClaude" }, inputs: { temp: 0.2 } },
      { id: "c", data: { type: "ChatOutput" } },
    ],
    edges: [
      { id: "x", source: "a", target: "b" },
      { id: "y", source: "b", target: "c" },
    ],
  },
};

describe("canonical-schema", () => {
  it("fromSim maps types into canonical kinds", () => {
    const flow = fromSim(sampleSim);
    expect(flow.nodes.find((n) => n.id === "n1")?.kind).toBe("input");
    expect(flow.nodes.find((n) => n.id === "n2")?.kind).toBe("llm");
    expect(flow.nodes.find((n) => n.id === "n3")?.kind).toBe("output");
    expect(flow.edges.find((e) => e.id === "e2")?.port).toBe("main");
  });

  it("toSim is round-trip compatible (id-preserving)", () => {
    const flow = fromSim(sampleSim);
    const back = toSim(flow, "g1");
    expect(back.graph.id).toBe("g1");
    expect(back.graph.nodes).toHaveLength(3);
    expect(back.graph.edges.find((e) => e.id === "e2")?.sourceHandle).toBe("main");
  });

  it("fromFlowise maps Chat* node types", () => {
    const flow = fromFlowise(sampleFlowise);
    expect(flow.nodes.find((n) => n.id === "a")?.kind).toBe("input");
    expect(flow.nodes.find((n) => n.id === "b")?.kind).toBe("llm");
    expect(flow.nodes.find((n) => n.id === "c")?.kind).toBe("output");
    expect(flow.meta.sourceBuilder).toBe("flowise");
  });

  it("validateFlow finds unknown edge endpoints", () => {
    const broken: CanonicalFlow = {
      version: 1,
      nodes: [{ id: "n1", kind: "input", label: "in", config: {} }],
      edges: [{ id: "e", from: "n1", to: "missing" }],
      meta: { name: "broken" },
    };
    const issues = validateFlow(broken);
    expect(issues.length).toBe(1);
    expect(issues[0]).toContain("unknown 'to' node");
  });

  it("validateFlow returns empty for well-formed graph", () => {
    const flow = fromSim(sampleSim);
    expect(validateFlow(flow)).toEqual([]);
  });
});
