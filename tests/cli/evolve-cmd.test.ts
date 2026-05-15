/**
 * Tests for the `wotann evolve` CLI handler (src/cli/commands/evolve.ts).
 *
 * The handler is pure (no commander, no process.exit, no chalk) so each
 * subcommand can be tested by constructing the options and asserting
 * the returned `lines` + `success`.
 *
 * The `run` subcommand dispatches to `src/evolution/runner.evolveSkill`
 * which dispatches to `src/evolution/optimizer.runOptimization` — the
 * SAME entry-point the daemon uses (verified by `dream-runner.ts`
 * imports). We stub the mutate/evaluate callers so the test suite does
 * not actually exec a mutation prompt against a provider.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runEvolveCommand } from "../../src/cli/commands/evolve.js";
import {
  makeStubEvaluator,
  makeStubMutator,
} from "../../src/evolution/optimizer.js";

const SAMPLE_SKILL = `---
name: sample-skill
description: A sample skill used as the evolution baseline in tests.
triggers:
  - "trigger one"
  - "trigger two"
---

# Sample Skill

Body content for the skill. Plain prose, no placeholders.
`;

describe("runEvolveCommand", () => {
  let wotannDir: string;
  let skillPath: string;

  beforeEach(() => {
    wotannDir = mkdtempSync(join(tmpdir(), "wotann-evolve-cmd-"));
    skillPath = join(wotannDir, "sample-skill.md");
    writeFileSync(skillPath, SAMPLE_SKILL, "utf-8");
  });

  afterEach(() => {
    rmSync(wotannDir, { recursive: true, force: true });
  });

  // ── status ──────────────────────────────────────────────────────────────

  describe("status", () => {
    it("returns 'no evolution runs yet' when state file is missing", async () => {
      const result = await runEvolveCommand({ action: "status", wotannDir });
      expect(result.success).toBe(true);
      expect(result.lines.join("\n")).toMatch(/no evolution runs yet/i);
    });

    it("renders the fixture state file", async () => {
      writeFileSync(
        join(wotannDir, "evolution-state.json"),
        JSON.stringify({
          lastRunIso: "2026-05-14T01:23:45.000Z",
          lastFitness: 0.789,
          currentGeneration: 4,
          mutationCount: 11,
          bestVariantId: "mut-abc-r0",
        }),
        "utf-8",
      );
      const result = await runEvolveCommand({ action: "status", wotannDir });
      expect(result.success).toBe(true);
      const joined = result.lines.join("\n");
      expect(joined).toContain("2026-05-14T01:23:45.000Z");
      expect(joined).toContain("0.789");
      expect(joined).toContain("4");
      expect(joined).toContain("11");
      expect(joined).toContain("mut-abc-r0");
    });

    it("surfaces a parse error when state file is corrupt", async () => {
      writeFileSync(join(wotannDir, "evolution-state.json"), "{ not json", "utf-8");
      const result = await runEvolveCommand({ action: "status", wotannDir });
      expect(result.success).toBe(false);
      expect(result.error ?? "").toMatch(/failed to read state file/i);
    });
  });

  // ── history ─────────────────────────────────────────────────────────────

  describe("history", () => {
    it("returns 'no generations recorded yet' when log file is missing", async () => {
      const result = await runEvolveCommand({ action: "history", wotannDir });
      expect(result.success).toBe(true);
      expect(result.lines.join("\n")).toMatch(/no generations recorded yet/i);
    });

    it("renders the most recent N rows of the audit log in reverse order", async () => {
      const logPath = join(wotannDir, "evolution-log.jsonl");
      for (let i = 0; i < 12; i++) {
        appendFileSync(
          logPath,
          JSON.stringify({
            timestamp: Date.parse("2026-05-14T00:00:00Z") + i * 1000,
            generation: i,
            score: i / 12,
            mutationCount: i,
            accepted: i % 2 === 0,
            variantId: `v-${i}`,
          }) + "\n",
        );
      }
      const result = await runEvolveCommand({ action: "history", wotannDir, limit: 3 });
      expect(result.success).toBe(true);
      const joined = result.lines.join("\n");
      expect(joined).toMatch(/last 3 of 12/);
      // Reverse order — gen 11 first, then 10, then 9.
      const idx11 = joined.indexOf("gen 11");
      const idx10 = joined.indexOf("gen 10");
      const idx9 = joined.indexOf("gen 9");
      expect(idx11).toBeGreaterThan(-1);
      expect(idx10).toBeGreaterThan(idx11);
      expect(idx9).toBeGreaterThan(idx10);
      // Accepted flag surfaces.
      expect(joined).toMatch(/ACCEPTED|rejected/);
    });

    it("tolerates a partially-written trailing line without failing", async () => {
      const logPath = join(wotannDir, "evolution-log.jsonl");
      appendFileSync(
        logPath,
        JSON.stringify({ generation: 1, score: 0.5 }) + "\n{ this is co",
      );
      const result = await runEvolveCommand({ action: "history", wotannDir });
      expect(result.success).toBe(true);
      expect(result.lines.join("\n")).toContain("gen 1");
    });

    it("rejects a non-positive limit", async () => {
      const result = await runEvolveCommand({ action: "history", wotannDir, limit: 0 });
      expect(result.success).toBe(false);
      expect(result.error ?? "").toMatch(/invalid limit/i);
    });
  });

  // ── constraints ─────────────────────────────────────────────────────────

  describe("constraints", () => {
    it("prints FORBIDDEN_TOKENS verbatim", async () => {
      const result = await runEvolveCommand({ action: "constraints", wotannDir });
      expect(result.success).toBe(true);
      const joined = result.lines.join("\n");
      for (const tok of ["TODO", "FIXME", "XXX", "<placeholder>"]) {
        expect(joined).toContain(tok);
      }
      // Size caps.
      expect(joined).toContain("15360");
      expect(joined).toContain("500");
      // Structural rule about frontmatter.
      expect(joined).toMatch(/YAML frontmatter/i);
    });
  });

  // ── run ─────────────────────────────────────────────────────────────────

  describe("run", () => {
    it("wires through to the Optimizer with stubbed callers", async () => {
      const result = await runEvolveCommand({
        action: "run",
        wotannDir,
        skillPath,
        generations: 1,
        population: 2,
        targetFitness: 0.0,
        mutate: makeStubMutator(),
        evaluate: makeStubEvaluator(),
      });
      expect(result.success).toBe(true);
      const joined = result.lines.join("\n");
      // Progress lines appear (we used the direct optimizer path).
      expect(joined).toMatch(/baseline scored/i);
      // Summary block appears.
      expect(joined).toMatch(/Evolution complete/i);
      expect(joined).toContain(skillPath);
      // Target fitness was 0 → must be reached.
      expect(joined).toMatch(/target fitness 0\.000 reached/);
    });

    it("dispatches the runner path when population is unset (no progress lines)", async () => {
      const result = await runEvolveCommand({
        action: "run",
        wotannDir,
        skillPath,
        generations: 1,
        mutate: makeStubMutator(),
        evaluate: makeStubEvaluator(),
      });
      expect(result.success).toBe(true);
      const joined = result.lines.join("\n");
      expect(joined).toMatch(/Evolution complete/i);
      // No "generation 1 starting" line because we used evolveSkill (no onProgress).
      expect(joined).not.toMatch(/generation 1 starting/);
    });

    it("fails honestly when skillPath is missing", async () => {
      const result = await runEvolveCommand({
        action: "run",
        wotannDir,
        mutate: makeStubMutator(),
        evaluate: makeStubEvaluator(),
      });
      expect(result.success).toBe(false);
      expect(result.error ?? "").toMatch(/skillPath/i);
    });

    it("fails honestly when skillPath does not exist", async () => {
      const result = await runEvolveCommand({
        action: "run",
        wotannDir,
        skillPath: join(wotannDir, "nope.md"),
        mutate: makeStubMutator(),
        evaluate: makeStubEvaluator(),
      });
      expect(result.success).toBe(false);
      expect(result.error ?? "").toMatch(/skill not found/i);
    });

    it("fails honestly when mutate/evaluate callers are not injected AND requireInjected:true", async () => {
      // After the dedup-evolve-command fix, the default is to auto-inject
      // stub callers (preserving the legacy `wotann evolve <skillPath>` UX).
      // Tests that want the old "requires injection" assertion must opt in
      // via requireInjected:true.
      const result = await runEvolveCommand({
        action: "run",
        wotannDir,
        skillPath,
        requireInjected: true,
      });
      expect(result.success).toBe(false);
      expect(result.error ?? "").toMatch(/mutate \+ evaluate/i);
    });

    it("auto-injects stub callers by default and succeeds without programmatic wiring", async () => {
      // The legacy `wotann evolve <skillPath>` CLI relied on auto-stub
      // injection. After dedup, the new run subcommand preserves that UX
      // — no injection required.
      const result = await runEvolveCommand({
        action: "run",
        wotannDir,
        skillPath,
        generations: 1,
      });
      expect(result.success).toBe(true);
    });
  });

  // ── invalid action ──────────────────────────────────────────────────────

  describe("invalid action", () => {
    it("returns success=false and an unknown-action error", async () => {
      // Cast to unknown then to the action type so the TS-level exhaustive
      // check still works in production; the test exercises the default arm.
      const result = await runEvolveCommand({
        action: "nonsense" as unknown as "status",
        wotannDir,
      });
      expect(result.success).toBe(false);
      expect(result.error ?? "").toMatch(/unknown action/i);
    });
  });

  // ── shapes ──────────────────────────────────────────────────────────────

  it("returns the action field on every result", async () => {
    const result = await runEvolveCommand({ action: "constraints", wotannDir });
    expect(result.action).toBe("constraints");
  });
});
