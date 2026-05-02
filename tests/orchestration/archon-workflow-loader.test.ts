/**
 * Archon Workflow YAML Loader tests.
 *
 * Round-trips a real YAML workflow per step kind, plus fuzz rows asserting
 * each rejection path actually rejects with a precise field message.
 */

import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseArchonYaml,
  loadArchonWorkflow,
  type ArchonWorkflow,
} from "../../src/orchestration/archon-workflow-loader.js";

const VALID_YAML = `
name: test-flow
description: A test workflow
steps:
  - name: step1
    type: deterministic
    script: "echo hello"
  - name: step2
    type: ai
    prompt: "summarize"
    dependsOn: [step1]
    model: sonnet
  - name: step3
    type: deterministic
    script: "echo done"
    dependsOn: [step2]
    timeoutMs: 5000
`;

describe("archon-workflow-loader.parseArchonYaml", () => {
  it("parses a valid workflow with both step kinds", () => {
    const r = parseArchonYaml(VALID_YAML);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const wf: ArchonWorkflow = r.workflow;
    expect(wf.name).toBe("test-flow");
    expect(wf.description).toBe("A test workflow");
    expect(wf.steps).toHaveLength(3);
    const s0 = wf.steps[0];
    const s1 = wf.steps[1];
    const s2 = wf.steps[2];
    if (!s0 || !s1 || !s2) throw new Error("expected 3 steps");
    expect(s0.type).toBe("deterministic");
    expect(s1.type).toBe("ai");
    expect(s1.dependsOn).toEqual(["step1"]);
    expect(s2.type).toBe("deterministic");
  });

  it("rejects non-string source", () => {
    // @ts-expect-error — fuzz
    const r = parseArchonYaml(123);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("source must be a string");
  });

  it("rejects empty workflow name", () => {
    const r = parseArchonYaml(`name: ""\nsteps:\n  - name: a\n    type: deterministic\n    script: "x"`);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("name must be");
  });

  it("rejects unknown step type", () => {
    const r = parseArchonYaml(`name: f\nsteps:\n  - name: a\n    type: weird\n    script: "x"`);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain('type must be "deterministic" or "ai"');
  });

  it("rejects deterministic step missing script", () => {
    const r = parseArchonYaml(`name: f\nsteps:\n  - name: a\n    type: deterministic`);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("script required");
  });

  it("rejects ai step missing prompt", () => {
    const r = parseArchonYaml(`name: f\nsteps:\n  - name: a\n    type: ai`);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("prompt required");
  });

  it("rejects dependsOn referencing unknown step", () => {
    const r = parseArchonYaml(
      `name: f\nsteps:\n  - name: a\n    type: deterministic\n    script: "x"\n    dependsOn: [ghost]`,
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain('unknown step "ghost"');
  });

  it("rejects self-dependency", () => {
    const r = parseArchonYaml(
      `name: f\nsteps:\n  - name: a\n    type: deterministic\n    script: "x"\n  - name: b\n    type: deterministic\n    script: "y"\n    dependsOn: [b]`,
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("cannot depend on itself");
  });

  it("rejects duplicate step names", () => {
    const r = parseArchonYaml(
      `name: f\nsteps:\n  - name: a\n    type: deterministic\n    script: "x"\n  - name: a\n    type: deterministic\n    script: "y"`,
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("duplicate step name");
  });

  it("rejects empty steps array", () => {
    const r = parseArchonYaml(`name: f\nsteps: []`);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("steps must be a non-empty array");
  });

  it("rejects YAML parse errors", () => {
    const r = parseArchonYaml(`name: [unclosed\n`);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("YAML parse error");
  });
});

describe("archon-workflow-loader.loadArchonWorkflow (file)", () => {
  it("loads from disk when file exists", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wotann-archon-"));
    const file = join(dir, "wf.yaml");
    await writeFile(file, VALID_YAML, "utf8");
    const r = await loadArchonWorkflow(file);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.workflow.name).toBe("test-flow");
  });

  it("returns honest error when file missing", async () => {
    const r = await loadArchonWorkflow("/nonexistent/wotann-archon-test.yaml");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("failed to read");
  });

  it("rejects empty path", async () => {
    const r = await loadArchonWorkflow("");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("path must be a non-empty string");
  });
});
