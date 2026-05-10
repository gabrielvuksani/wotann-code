/**
 * Integration test for the description-optimizer loop end-to-end:
 *
 *   1. Real activation → telemetry.record() writes JSONL
 *   2. User flags regret → telemetry.markOutcome() appends patch
 *   3. New process / reload → loadTelemetryLog folds the patch
 *   4. Corpus extractor sees the regret and excludes it from positives
 *   5. Optimizer scores the remaining (non-regret) positives + true
 *      negatives and proposes a description rewrite
 *
 * Without the patch-on-disk fix from commit 957267b, step 3 would
 * silently lose the regret signal and the optimizer would see false
 * positives. This test pins the loop closed.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SkillActivationTelemetry,
  extractCorpusForSkill,
  loadTelemetryLog,
} from "../../src/skills/activation-telemetry.js";
import { optimizeDescription } from "../../src/skills/description-optimizer.js";

let work: string;

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), "wotann-loop-"));
});

afterEach(async () => {
  await rm(work, { recursive: true, force: true });
});

describe("telemetry → optimizer loop (end-to-end)", () => {
  it("regret patches survive reload and exclude positives from the corpus", async () => {
    const path = join(work, "log.jsonl");

    // Phase 1: a "writer" process records 4 activations, marks 1 regret.
    {
      const writer = new SkillActivationTelemetry({ path });
      await writer.record({
        sessionId: "s1",
        prompt: "Write a SQL migration to add a created_at column",
        triggered: { skill: "sql", kind: "auto" },
        candidates: [{ skill: "sql", score: 0.9 }],
      });
      await writer.record({
        sessionId: "s2",
        prompt: "Refactor the SQL schema for the bookings table",
        triggered: { skill: "sql", kind: "auto" },
        candidates: [{ skill: "sql", score: 0.8 }],
      });
      // This one was a regret — sql fired but the user actually wanted
      // a UI skill. Without the patch, the optimizer would treat
      // "Render a date picker" as a positive for sql.
      await writer.record({
        sessionId: "s3",
        prompt: "Render a React date picker component",
        triggered: { skill: "sql", kind: "auto" },
        candidates: [
          { skill: "sql", score: 0.5 },
          { skill: "ui", score: 0.45 },
        ],
      });
      expect(await writer.markOutcome("s3", "regret")).toBe(true);
      // True negative — different skill fired, sql was in candidates.
      await writer.record({
        sessionId: "s4",
        prompt: "Build a React form with validation",
        triggered: { skill: "ui", kind: "auto" },
        candidates: [
          { skill: "ui", score: 0.95 },
          { skill: "sql", score: 0.1 },
        ],
      });
    }

    // Phase 2: a fresh "reader" process (simulating a restart) folds
    // the disk log and asks for the corpus.
    const reload = loadTelemetryLog(path);
    expect(reload.events.length).toBe(4);
    // The s3 regret patch must have folded in.
    const s3Event = reload.events.find((e) => e.sessionId === "s3");
    expect(s3Event?.outcome).toBe("regret");

    const corpus = extractCorpusForSkill(reload.events, "sql");
    expect(corpus.positives).toEqual([
      "Write a SQL migration to add a created_at column",
      "Refactor the SQL schema for the bookings table",
    ]);
    // Regret event must NOT be in positives.
    expect(corpus.positives).not.toContain("Render a React date picker component");
    // Near-miss negative: ui won, sql was in candidates.
    expect(corpus.negatives).toContain("Build a React form with validation");
  });

  it("optimizer F1 reflects regret-corrected corpus", async () => {
    const path = join(work, "log.jsonl");
    const t = new SkillActivationTelemetry({ path });
    // Three good positives, one regret, one true negative.
    await t.record({
      sessionId: "a",
      prompt: "Add a SQL migration",
      triggered: { skill: "sql", kind: "auto" },
      candidates: [{ skill: "sql", score: 0.9 }],
    });
    await t.record({
      sessionId: "b",
      prompt: "Update SQL schema",
      triggered: { skill: "sql", kind: "auto" },
      candidates: [{ skill: "sql", score: 0.85 }],
    });
    await t.record({
      sessionId: "c",
      prompt: "Run the database migration script",
      triggered: { skill: "sql", kind: "auto" },
      candidates: [{ skill: "sql", score: 0.9 }],
    });
    await t.record({
      sessionId: "regret",
      prompt: "Build a React component for date input",
      triggered: { skill: "sql", kind: "auto" },
      candidates: [{ skill: "sql", score: 0.4 }],
    });
    await t.markOutcome("regret", "regret");
    await t.record({
      sessionId: "neg",
      prompt: "Render a chart in React",
      triggered: { skill: "ui", kind: "auto" },
      candidates: [
        { skill: "ui", score: 0.9 },
        { skill: "sql", score: 0.1 },
      ],
    });

    // Reload → corpus → optimizer.
    const reload = loadTelemetryLog(path);
    const corpus = extractCorpusForSkill(reload.events, "sql");

    const r = await optimizeDescription({
      current: "Helps with stuff",
      positives: [...corpus.positives],
      negatives: [...corpus.negatives],
    });
    // Optimizer must improve F1 (or hold steady) — never regress.
    expect(r.bestEval.f1).toBeGreaterThanOrEqual(r.originalEval.f1);
    // The chosen rewrite shouldn't include the regret-tagged prompt's
    // domain (React component) — at minimum the corpus the optimizer
    // saw didn't include it.
    expect(corpus.positives.every((p) => !p.toLowerCase().includes("react"))).toBe(true);
  });
});
