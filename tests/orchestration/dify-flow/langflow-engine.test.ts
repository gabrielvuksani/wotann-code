import { describe, it, expect } from "vitest";
import {
  validateLangflow,
  type LangflowDoc,
} from "../../../src/orchestration/dify-flow/langflow-engine.js";

function baseDoc(): LangflowDoc {
  return {
    id: "doc1",
    nodes: [
      {
        id: "n1",
        typeName: "InputNode",
        template: [{ name: "text", type: "str", required: true }],
        data: { text: "hello" },
      },
      {
        id: "n2",
        typeName: "LLM",
        template: [
          { name: "input", type: "str", required: true },
          { name: "model", type: "str", required: true },
        ],
        data: { model: "claude" },
      },
    ],
    edges: [
      {
        id: "e1",
        sourceNode: "n1",
        sourceHandle: "out",
        targetNode: "n2",
        targetHandle: "input",
      },
    ],
    viewport: { x: 0, y: 0, zoom: 1 },
  };
}

describe("dify-flow/langflow-engine", () => {
  it("accepts a valid doc", () => {
    const r = validateLangflow(baseDoc());
    expect(r.ok).toBe(true);
  });

  it("flags edge to unknown node", () => {
    const d = baseDoc();
    const bad: LangflowDoc = {
      ...d,
      edges: [
        ...d.edges,
        {
          id: "e2",
          sourceNode: "ghost",
          sourceHandle: "out",
          targetNode: "n2",
          targetHandle: "input",
        },
      ],
    };
    const r = validateLangflow(bad);
    expect(r.ok).toBe(false);
  });

  it("flags edge to unknown slot", () => {
    const d = baseDoc();
    const bad: LangflowDoc = {
      ...d,
      edges: [
        {
          id: "ex",
          sourceNode: "n1",
          sourceHandle: "out",
          targetNode: "n2",
          targetHandle: "ghost",
        },
      ],
    };
    const r = validateLangflow(bad);
    expect(r.ok).toBe(false);
  });

  it("flags required slot with no edge AND no data", () => {
    const d = baseDoc();
    const bad: LangflowDoc = {
      ...d,
      nodes: d.nodes.map((n) =>
        n.id === "n2" ? { ...n, data: {} } : n,
      ),
      edges: [],
    };
    const r = validateLangflow(bad);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.message.includes("Required slot"))).toBe(true);
  });

  it("flags zero zoom", () => {
    const d = baseDoc();
    const bad: LangflowDoc = { ...d, viewport: { x: 0, y: 0, zoom: 0 } };
    expect(validateLangflow(bad).ok).toBe(false);
  });

  it("flags duplicate slot names within a node", () => {
    const d = baseDoc();
    const bad: LangflowDoc = {
      ...d,
      nodes: [
        {
          id: "x",
          typeName: "X",
          template: [
            { name: "a", type: "str", required: false },
            { name: "a", type: "int", required: false },
          ],
          data: {},
        },
        ...d.nodes,
      ],
    };
    const r = validateLangflow(bad);
    expect(r.ok).toBe(false);
  });
});
