import { describe, it, expect } from "vitest";
import {
  validateApp,
  type DifyApp,
} from "../../../src/orchestration/dify-flow/builder.js";

function baseApp(): DifyApp {
  return {
    id: "app1",
    name: "Demo",
    nodes: [
      { id: "s", kind: "start", title: "start", config: {} },
      { id: "l", kind: "llm", title: "llm", config: {} },
      { id: "e", kind: "end", title: "end", config: {} },
    ],
    variables: [
      { name: "input", type: "string", required: true },
      { name: "doc", type: "file", required: false },
    ],
    prompts: [
      { id: "p1", role: "user", text: "hello {{input}}" },
    ],
  };
}

describe("dify-flow/validateApp", () => {
  it("accepts a valid app", () => {
    const r = validateApp(baseApp());
    expect(r.ok).toBe(true);
  });

  it("flags duplicate node id", () => {
    const a = baseApp();
    const bad: DifyApp = {
      ...a,
      nodes: [...a.nodes, { id: "s", kind: "code", title: "dup", config: {} }],
    };
    const r = validateApp(bad);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.message.includes("Duplicate node id: s"))).toBe(true);
  });

  it("flags missing start node", () => {
    const a = baseApp();
    const bad: DifyApp = {
      ...a,
      nodes: a.nodes.filter((n) => n.kind !== "start"),
    };
    const r = validateApp(bad);
    expect(r.ok).toBe(false);
  });

  it("flags unknown variable references", () => {
    const a = baseApp();
    const bad: DifyApp = {
      ...a,
      prompts: [{ id: "p", role: "user", text: "hi {{ghost}}" }],
    };
    const r = validateApp(bad);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.message.includes("ghost"))).toBe(true);
  });

  it("flags file-typed variable referenced in text prompt", () => {
    const a = baseApp();
    const bad: DifyApp = {
      ...a,
      prompts: [{ id: "p", role: "user", text: "use {{doc}}" }],
    };
    const r = validateApp(bad);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.message.includes("file"))).toBe(true);
  });

  it("warns required + defaultValue conflict", () => {
    const a = baseApp();
    const bad: DifyApp = {
      ...a,
      variables: [
        { name: "input", type: "string", required: true, defaultValue: "x" },
      ],
    };
    const r = validateApp(bad);
    expect(r.issues.some((i) => i.severity === "warning")).toBe(true);
  });
});
