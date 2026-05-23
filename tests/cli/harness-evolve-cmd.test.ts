import { describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  runHarnessEvolve,
  runHarnessEvolveFromFiles,
} from "../../src/cli/orphan-wires/harness-evolve-cmd.js";
import type { TraceSample } from "../../src/learning/harness-evolver-types.js";

const TRACE_CORPUS: readonly TraceSample[] = [
  {
    id: "debug-1",
    prompt: "Debug the failing TypeScript test and verify with typecheck.",
    expected: "Read the source file, inspect the failing test, apply a patch, then run tests.",
    actual: "Changed the implementation but did not run verification.",
    weight: 2,
  },
  {
    id: "docs-1",
    prompt: "Write JSON schema documentation with an example.",
    expected: "Produce a valid JSON example and explain each schema field.",
    actual: "Produced prose without the JSON example.",
  },
];

describe("harness-evolve orphan wire", () => {
  it("runs the real HarnessEvolver over local traces", async () => {
    const result = await runHarnessEvolve({
      modelId: "qwen2.5-coder:7b",
      traceCorpus: TRACE_CORPUS,
      maxGenerations: 2,
      populationSize: 3,
    });

    expect(result.source).toBe("wotann-offline-trace-harness-evolver");
    expect(result.scoring).toBe("lexical-overlap-plus-config-need-fit");
    expect(result.corpusCount).toBe(2);
    expect(result.tier).toBeTruthy();
    expect(result.result.modelId).toBe("qwen2.5-coder:7b");
    expect(result.result.generationsRun).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(result.result.liftDelta)).toBe(true);
  });

  it("honestly returns baseline for an empty corpus", async () => {
    const result = await runHarnessEvolve({
      modelId: "tinyllama:1b",
      traceCorpus: [],
      maxGenerations: 1,
      populationSize: 2,
    });

    expect(result.result.corpusEmpty).toBe(true);
    expect(result.result.converged).toBe(false);
  });

  it("loads traces from files for the top-level evolve harness command", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wotann-harness-evolve-"));
    try {
      const traces = join(dir, "traces.json");
      await writeFile(traces, JSON.stringify(TRACE_CORPUS), "utf-8");

      const result = await runHarnessEvolveFromFiles({
        model: "qwen2.5-coder:7b",
        traces,
        maxGenerations: "1",
        population: "2",
      });

      expect(result.modelId).toBe("qwen2.5-coder:7b");
      expect(result.corpusCount).toBe(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
