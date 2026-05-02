/**
 * n8n-style workflow template tests.
 */

import { describe, it, expect } from "vitest";
import {
  loadTemplates,
  findTemplate,
  validateTemplate,
} from "../../src/automation/n8n-templates.js";

describe("n8n templates loader", () => {
  it("loads all bundled templates with no errors", () => {
    const { templates, errors } = loadTemplates();
    expect(errors.length).toBe(0);
    expect(templates.length).toBeGreaterThanOrEqual(5);
    const ids = templates.map((t) => t.id).sort();
    expect(ids).toContain("daily-summary");
    expect(ids).toContain("slack-incident-route");
    expect(ids).toContain("github-pr-triage");
    expect(ids).toContain("cost-alert");
    expect(ids).toContain("voice-memo-transcribe");
  });

  it("findTemplate returns the template by id", () => {
    const found = findTemplate("daily-summary");
    expect(found?.name).toBe("Daily Summary");
    expect(found?.trigger.kind).toBe("cron");
  });

  it("findTemplate returns undefined for unknown id", () => {
    expect(findTemplate("does-not-exist")).toBeUndefined();
  });

  it("each template has nodes with valid next refs", () => {
    const { templates } = loadTemplates();
    for (const tpl of templates) {
      const ids = new Set(tpl.nodes.map((n) => n.id));
      for (const node of tpl.nodes) {
        for (const ref of node.next ?? []) {
          expect(ids.has(ref)).toBe(true);
        }
      }
    }
  });
});

describe("validateTemplate", () => {
  it("rejects non-object root", () => {
    const r = validateTemplate("not-an-object");
    expect(r.ok).toBe(false);
  });

  it("rejects empty nodes", () => {
    const r = validateTemplate({
      id: "x",
      name: "X",
      description: "x",
      trigger: { kind: "manual" },
      nodes: [],
      tags: [],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.includes("nodes is empty"))).toBe(true);
  });

  it("rejects duplicate node ids", () => {
    const r = validateTemplate({
      id: "x",
      name: "X",
      description: "x",
      trigger: { kind: "manual" },
      nodes: [
        { id: "a", tool: "t", inputs: {} },
        { id: "a", tool: "t", inputs: {} },
      ],
      tags: [],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.includes("duplicate"))).toBe(true);
  });

  it("rejects unknown trigger kinds", () => {
    const r = validateTemplate({
      id: "x",
      name: "X",
      description: "x",
      trigger: { kind: "carrier-pigeon" },
      nodes: [{ id: "a", tool: "t", inputs: {} }],
      tags: [],
    });
    expect(r.ok).toBe(false);
  });

  it("rejects next references to unknown node ids", () => {
    const r = validateTemplate({
      id: "x",
      name: "X",
      description: "x",
      trigger: { kind: "manual" },
      nodes: [{ id: "a", tool: "t", inputs: {}, next: ["ghost"] }],
      tags: [],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.includes("ghost"))).toBe(true);
  });

  it("accepts a minimal valid template", () => {
    const r = validateTemplate({
      id: "x",
      name: "X",
      description: "x",
      trigger: { kind: "manual" },
      nodes: [{ id: "a", tool: "t", inputs: {} }],
      tags: ["test"],
    });
    expect(r.ok).toBe(true);
  });

  it("accepts cron / webhook / channel triggers", () => {
    const variants = [
      { kind: "cron", cron: "* * * * *" },
      { kind: "webhook", path: "/x" },
      { kind: "channel", channel: "slack" },
    ];
    for (const trigger of variants) {
      const r = validateTemplate({
        id: "x",
        name: "X",
        description: "x",
        trigger,
        nodes: [{ id: "a", tool: "t", inputs: {} }],
        tags: [],
      });
      expect(r.ok).toBe(true);
    }
  });

  it("rejects template missing required fields", () => {
    const r = validateTemplate({});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.some((e) => e.includes("id"))).toBe(true);
      expect(r.errors.some((e) => e.includes("name"))).toBe(true);
    }
  });
});

describe("loadTemplates failure modes", () => {
  it("returns errors instead of throwing on a bad directory", () => {
    const r = loadTemplates("/dev/this-path-does-not-exist-xyz");
    expect(r.templates.length).toBe(0);
    expect(r.errors.length).toBe(1);
    expect(r.errors[0]).toContain("readdir failed");
  });
});
