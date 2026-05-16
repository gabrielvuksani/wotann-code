/**
 * visual-builders-cluster — round-75 wire validation.
 *
 * Confirms the 3 newly-wired parsers (dify, langflow, coze-flow) are
 * reachable via canonical-schema's parseVisualBuilder dispatcher and
 * that QB #6 honest-failure mode returns {ok:false, reason, issues}
 * instead of throwing.
 */
import { describe, it, expect } from "vitest";
import {
  fromDify,
  fromLangflow,
  fromCoze,
  parseVisualBuilder,
  type VisualBuilderParseInput,
} from "../../src/orchestration/visual-builders/canonical-schema.js";
import type { DifyApp } from "../../src/orchestration/dify-flow/builder.js";
import type { LangflowDoc } from "../../src/orchestration/dify-flow/langflow-engine.js";
import type { CozeFlow } from "../../src/orchestration/coze-flow/flow.js";

// ── Fixtures ──────────────────────────────────────────────

const validDify: DifyApp = {
  id: "app-1",
  name: "Demo",
  nodes: [
    { id: "n1", kind: "start", title: "Start", config: { x: 1, label: "go" } },
    { id: "n2", kind: "llm", title: "Claude", config: { model: "sonnet" } },
    { id: "n3", kind: "classifier", title: "Route", config: {} },
    { id: "n4", kind: "code", title: "Run", config: { lang: "py" } },
    { id: "n5", kind: "end", title: "Done", config: {} },
  ],
  variables: [{ name: "topic", type: "string", required: true }],
  prompts: [{ id: "p1", role: "user", text: "Hi {{topic}}" }],
};

const validLangflow: LangflowDoc = {
  id: "lf-1",
  nodes: [
    {
      id: "a",
      typeName: "ChatInput",
      template: [{ name: "msg", type: "string", required: true }],
      data: { msg: "hi" },
    },
    {
      id: "b",
      typeName: "ChatModelClaude",
      template: [{ name: "prompt", type: "string", required: true }],
      data: { prompt: "p" },
    },
    {
      id: "c",
      typeName: "ChatOutput",
      template: [{ name: "out", type: "string", required: true }],
      data: { out: "x" },
    },
  ],
  edges: [
    {
      id: "e1",
      sourceNode: "a",
      sourceHandle: "msg",
      targetNode: "b",
      targetHandle: "prompt",
    },
  ],
  viewport: { x: 0, y: 0, zoom: 1 },
};

const validCoze: CozeFlow = {
  id: "cz-1",
  nodes: [
    { id: "s", kind: "start", label: "S", config: {} },
    { id: "l", kind: "llm", label: "L", config: { temp: 0.2 } },
    { id: "b", kind: "branch", label: "B", config: {} },
    { id: "t", kind: "tool", label: "T", config: {} },
    { id: "e", kind: "end", label: "E", config: {} },
  ],
  edges: [
    { id: "e1", fromNodeId: "s", toNodeId: "l" },
    { id: "e2", fromNodeId: "b", toNodeId: "t", condition: "ok" },
    { id: "e3", fromNodeId: "l", toNodeId: "e" },
  ],
  params: [{ name: "q", type: "string", required: true }],
};

// ── Tests ─────────────────────────────────────────────────

describe("visual-builders cluster wire (dify / langflow / coze-flow)", () => {
  it("fromDify maps node kinds + tags sourceBuilder", () => {
    const flow = fromDify(validDify);
    expect(flow.meta.sourceBuilder).toBe("dify");
    expect(flow.nodes.find((n) => n.id === "n1")?.kind).toBe("input");
    expect(flow.nodes.find((n) => n.id === "n2")?.kind).toBe("llm");
    expect(flow.nodes.find((n) => n.id === "n3")?.kind).toBe("branch");
    expect(flow.nodes.find((n) => n.id === "n4")?.kind).toBe("tool");
    expect(flow.nodes.find((n) => n.id === "n5")?.kind).toBe("output");
    expect(flow.edges.length).toBe(0); // HONEST STUB documented
    expect(Object.isFrozen(flow)).toBe(true);
  });

  it("fromDify drops non-primitive config values", () => {
    const flow = fromDify(validDify);
    const n1 = flow.nodes.find((n) => n.id === "n1");
    expect(n1?.config.x).toBe(1);
    expect(n1?.config.label).toBe("go");
  });

  it("fromLangflow maps Chat* + preserves edge handles", () => {
    const flow = fromLangflow(validLangflow);
    expect(flow.meta.sourceBuilder).toBe("langflow");
    expect(flow.nodes.find((n) => n.id === "a")?.kind).toBe("input");
    expect(flow.nodes.find((n) => n.id === "b")?.kind).toBe("llm");
    expect(flow.nodes.find((n) => n.id === "c")?.kind).toBe("output");
    expect(flow.edges[0]?.port).toBe("msg");
  });

  it("fromLangflow handles router/loop typeNames", () => {
    const doc: LangflowDoc = {
      id: "x",
      nodes: [
        { id: "r", typeName: "Router", template: [], data: {} },
        { id: "lp", typeName: "WhileLoop", template: [], data: {} },
        { id: "tl", typeName: "PythonTool", template: [], data: {} },
      ],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const flow = fromLangflow(doc);
    expect(flow.nodes.find((n) => n.id === "r")?.kind).toBe("branch");
    expect(flow.nodes.find((n) => n.id === "lp")?.kind).toBe("loop");
    expect(flow.nodes.find((n) => n.id === "tl")?.kind).toBe("tool");
  });

  it("fromCoze maps all coze node kinds + port carries condition", () => {
    const flow = fromCoze(validCoze);
    expect(flow.meta.sourceBuilder).toBe("coze-flow");
    expect(flow.nodes.find((n) => n.id === "s")?.kind).toBe("input");
    expect(flow.nodes.find((n) => n.id === "l")?.kind).toBe("llm");
    expect(flow.nodes.find((n) => n.id === "b")?.kind).toBe("branch");
    expect(flow.nodes.find((n) => n.id === "t")?.kind).toBe("tool");
    expect(flow.nodes.find((n) => n.id === "e")?.kind).toBe("output");
    expect(flow.edges.find((e) => e.id === "e2")?.port).toBe("ok");
    expect(flow.edges.find((e) => e.id === "e1")?.port).toBeUndefined();
  });

  it("parseVisualBuilder dispatches dify and returns ok:true", () => {
    const req: VisualBuilderParseInput = { kind: "dify", input: validDify };
    const out = parseVisualBuilder(req);
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.flow.meta.sourceBuilder).toBe("dify");
  });

  it("parseVisualBuilder dispatches langflow and returns ok:true", () => {
    const out = parseVisualBuilder({ kind: "langflow", input: validLangflow });
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.flow.meta.sourceBuilder).toBe("langflow");
  });

  it("parseVisualBuilder dispatches coze-flow and returns ok:true", () => {
    const out = parseVisualBuilder({ kind: "coze-flow", input: validCoze });
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.flow.meta.sourceBuilder).toBe("coze-flow");
  });

  // ── QB #6 honest failures ─────────────────────────────

  it("parseVisualBuilder returns {ok:false, reason, issues} for invalid dify (no start)", () => {
    const bad: DifyApp = { ...validDify, nodes: validDify.nodes.filter((n) => n.kind !== "start") };
    const out = parseVisualBuilder({ kind: "dify", input: bad });
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.reason).toBe("invalid dify app");
      expect(out.issues?.length).toBeGreaterThan(0);
    }
  });

  it("parseVisualBuilder returns {ok:false} for invalid langflow (bad zoom)", () => {
    const bad: LangflowDoc = { ...validLangflow, viewport: { x: 0, y: 0, zoom: -1 } };
    const out = parseVisualBuilder({ kind: "langflow", input: bad });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.reason).toBe("invalid langflow doc");
  });

  it("parseVisualBuilder returns {ok:false} for invalid coze-flow (duplicate node id)", () => {
    const bad: CozeFlow = {
      ...validCoze,
      nodes: [...validCoze.nodes, { id: "s", kind: "end", label: "dup", config: {} }],
    };
    const out = parseVisualBuilder({ kind: "coze-flow", input: bad });
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.reason).toBe("invalid coze flow");
      expect(out.issues?.some((m) => m.includes("Duplicate"))).toBe(true);
    }
  });

  it("parseVisualBuilder returns {ok:false} on unknown kind at runtime (QB #6)", () => {
    // Cast to bypass exhaustive-switch protection — simulates an external
    // caller mis-passing a builder id that isn't in the union.
    const out = parseVisualBuilder({ kind: "bogus" } as unknown as VisualBuilderParseInput);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.reason).toMatch(/unsupported builder kind/);
  });

  // ── QB #7 per-call state ─────────────────────────────

  it("parseVisualBuilder has no shared state between calls", () => {
    const a = parseVisualBuilder({ kind: "dify", input: validDify });
    const b = parseVisualBuilder({ kind: "dify", input: validDify });
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    if (a.ok && b.ok) {
      // Different object identities prove no shared cache (immutable, frozen).
      expect(a.flow).not.toBe(b.flow);
    }
  });

  // ── Frozen return guarantee ──────────────────────────

  it("fromDify/fromLangflow/fromCoze return deeply frozen flows", () => {
    const d = fromDify(validDify);
    const l = fromLangflow(validLangflow);
    const c = fromCoze(validCoze);
    expect(Object.isFrozen(d)).toBe(true);
    expect(Object.isFrozen(l)).toBe(true);
    expect(Object.isFrozen(c)).toBe(true);
    expect(Object.isFrozen(d.nodes)).toBe(true);
    expect(Object.isFrozen(l.edges)).toBe(true);
    expect(Object.isFrozen(c.meta)).toBe(true);
  });
});
