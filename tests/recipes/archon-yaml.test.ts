/**
 * archon-yaml prebuilt workflows — every shipped YAML file must parse
 * cleanly with the Archon workflow loader.
 *
 * This is a "commit-claim verification" test (QB #14): if a YAML changes
 * shape, the test fails with a precise field-pointing error.
 */

import { describe, it, expect } from "vitest";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { readdir } from "node:fs/promises";
import { loadArchonWorkflow } from "../../src/orchestration/archon-workflow-loader.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const YAML_DIR = join(HERE, "..", "..", "src", "recipes", "archon-yaml");

describe("archon-yaml prebuilt workflows", () => {
  it("ships at least 5 workflows", async () => {
    const entries = await readdir(YAML_DIR);
    const yamls = entries.filter((f) => f.endsWith(".yaml"));
    expect(yamls.length).toBeGreaterThanOrEqual(5);
  });

  const expected = [
    "bug-fix.yaml",
    "pr-review.yaml",
    "dependency-bump.yaml",
    "test-coverage.yaml",
    "refactor.yaml",
  ];

  for (const name of expected) {
    it(`parses ${name} cleanly`, async () => {
      const r = await loadArchonWorkflow(join(YAML_DIR, name));
      if (!r.ok) {
        throw new Error(`${name} failed to parse: ${r.error}`);
      }
      expect(r.workflow.name).toBeTruthy();
      expect(r.workflow.steps.length).toBeGreaterThan(2);
      // Every dependsOn ref must resolve — loader already enforces this,
      // but assert again to make the intent visible.
      const knownNames = new Set(r.workflow.steps.map((s) => s.name));
      for (const step of r.workflow.steps) {
        for (const dep of step.dependsOn ?? []) {
          expect(knownNames.has(dep)).toBe(true);
        }
      }
    });
  }
});
