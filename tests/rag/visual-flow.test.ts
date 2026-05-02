/**
 * Tests for visual-flow (langflow + Flowise port).
 *
 * Coverage:
 *  1. Validates a clean DAG.
 *  2. Detects duplicate node ids.
 *  3. Detects cycles.
 *  4. Detects unknown edge refs.
 *  5. Topological order is deterministic and dependency-respecting.
 *  6. runFlow threads outputs into downstream nodes.
 *  7. runFlow returns honest error when a node throws.
 */

import { describe, expect, it } from "vitest";

import {
  runFlow,
  topologicalOrder,
  validateFlow,
  type FlowDefinition,
  type NodeRegistry,
} from "../../src/rag/visual-flow.js";

const REGISTRY: NodeRegistry = {
  source: () => "hello",
  upper: (_p, ctx) => {
    const inp = Object.values(ctx.inputs)[0];
    return typeof inp === "string" ? inp.toUpperCase() : "";
  },
  echo: (_p, ctx) => Object.values(ctx.inputs)[0] ?? ctx.flowInput,
  fail: () => {
    throw new Error("nope");
  },
};

const DAG: FlowDefinition = {
  nodes: [
    { id: "s", type: "source" },
    { id: "u", type: "upper" },
    { id: "e", type: "echo" },
  ],
  edges: [
    { from: "s", to: "u" },
    { from: "u", to: "e" },
  ],
};

describe("visual-flow", () => {
  it("validates a clean DAG", () => {
    const v = validateFlow(DAG, REGISTRY);
    expect(v.ok).toBe(true);
    expect(v.errors).toEqual([]);
  });

  it("detects duplicate node ids", () => {
    const v = validateFlow(
      {
        nodes: [
          { id: "x", type: "source" },
          { id: "x", type: "source" },
        ],
        edges: [],
      },
      REGISTRY,
    );
    expect(v.ok).toBe(false);
    expect(v.errors.some((e) => e.code === "duplicate-id")).toBe(true);
  });

  it("detects cycles", () => {
    const v = validateFlow(
      {
        nodes: [
          { id: "a", type: "echo" },
          { id: "b", type: "echo" },
        ],
        edges: [
          { from: "a", to: "b" },
          { from: "b", to: "a" },
        ],
      },
      REGISTRY,
    );
    expect(v.ok).toBe(false);
    expect(v.errors.some((e) => e.code === "cycle")).toBe(true);
  });

  it("detects unknown edge refs", () => {
    const v = validateFlow(
      {
        nodes: [{ id: "a", type: "echo" }],
        edges: [{ from: "a", to: "missing" }],
      },
      REGISTRY,
    );
    expect(v.ok).toBe(false);
    expect(v.errors.some((e) => e.code === "unknown-node-ref")).toBe(true);
  });

  it("topologicalOrder respects dependencies", () => {
    const order = topologicalOrder(DAG);
    expect(order.indexOf("s")).toBeLessThan(order.indexOf("u"));
    expect(order.indexOf("u")).toBeLessThan(order.indexOf("e"));
  });

  it("runFlow threads outputs into downstream nodes", async () => {
    const result = await runFlow(DAG, REGISTRY, undefined);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.outputs["e"]).toBe("HELLO");
    expect(result.order.includes("u")).toBe(true);
  });

  it("runFlow returns honest error when a node throws", async () => {
    const def: FlowDefinition = {
      nodes: [{ id: "x", type: "fail" }],
      edges: [],
    };
    const result = await runFlow(def, REGISTRY, undefined);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.stage).toBe("node");
    expect(result.nodeId).toBe("x");
  });

  it("runFlow returns validation error on unknown node type", async () => {
    const def: FlowDefinition = {
      nodes: [{ id: "x", type: "ghost" }],
      edges: [],
    };
    const result = await runFlow(def, REGISTRY, undefined);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.stage).toBe("validation");
  });
});
