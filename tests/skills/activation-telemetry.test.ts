import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SkillActivationTelemetry,
  extractCorpusForSkill,
  loadTelemetryLog,
} from "../../src/skills/activation-telemetry.js";

let work: string;

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), "wotann-telemetry-"));
});

afterEach(async () => {
  await rm(work, { recursive: true, force: true });
});

describe("SkillActivationTelemetry — record + persistence", () => {
  it("appends each event as a JSONL line on disk", async () => {
    const path = join(work, "log.jsonl");
    const t = new SkillActivationTelemetry({
      path,
      now: () => new Date("2026-05-09T00:00:00Z"),
    });
    await t.record({
      sessionId: "s1",
      prompt: "Add a SQL migration",
      triggered: { skill: "sql", kind: "auto" },
      candidates: [{ skill: "sql", score: 0.9 }],
    });
    await t.record({
      sessionId: "s1",
      prompt: "Render a React widget",
      triggered: { skill: "ui", kind: "user-named" },
      candidates: [
        { skill: "ui", score: 0.85 },
        { skill: "sql", score: 0.05 },
      ],
    });
    const raw = await readFile(path, "utf-8");
    const lines = raw.trim().split("\n");
    expect(lines.length).toBe(2);
    expect(JSON.parse(lines[0]!).triggered.skill).toBe("sql");
    expect(JSON.parse(lines[1]!).triggered.kind).toBe("user-named");
  });

  it("returns the recorded event with timestamp + default outcome", async () => {
    const t = new SkillActivationTelemetry({
      path: join(work, "log.jsonl"),
      now: () => new Date("2026-05-09T01:00:00Z"),
    });
    const ev = await t.record({
      sessionId: "s",
      prompt: "p",
      triggered: null,
      candidates: [],
    });
    expect(ev.ts).toBe("2026-05-09T01:00:00.000Z");
    expect(ev.outcome).toBe("unknown");
  });

  it("when enabled:false every method is a no-op (no disk write)", async () => {
    const path = join(work, "log.jsonl");
    const t = new SkillActivationTelemetry({ path, enabled: false });
    await t.record({
      sessionId: "s",
      prompt: "p",
      triggered: null,
      candidates: [],
    });
    // No disk write means the file doesn't exist.
    await expect(readFile(path, "utf-8")).rejects.toThrow();
    expect(t.snapshot().length).toBe(0);
  });

  it("snapshot returns a frozen copy", async () => {
    const t = new SkillActivationTelemetry({ path: join(work, "log.jsonl") });
    await t.record({
      sessionId: "s",
      prompt: "p",
      triggered: null,
      candidates: [],
    });
    const snap = t.snapshot();
    expect(Object.isFrozen(snap)).toBe(true);
  });
});

describe("SkillActivationTelemetry — markOutcome", () => {
  it("patches the most recent event for a session", async () => {
    const t = new SkillActivationTelemetry({ path: join(work, "log.jsonl") });
    await t.record({
      sessionId: "s1",
      prompt: "p1",
      triggered: { skill: "x", kind: "auto" },
      candidates: [],
    });
    await t.record({
      sessionId: "s1",
      prompt: "p2",
      triggered: { skill: "y", kind: "auto" },
      candidates: [],
    });
    expect(await t.markOutcome("s1", "regret")).toBe(true);
    const events = t.snapshot();
    expect(events[0]?.outcome).toBe("unknown");
    expect(events[1]?.outcome).toBe("regret");
  });

  it("appends an outcome-patch JSONL line that loadTelemetryLog folds in", async () => {
    const path = join(work, "log.jsonl");
    const t = new SkillActivationTelemetry({ path });
    await t.record({
      sessionId: "s",
      prompt: "p",
      triggered: { skill: "x", kind: "auto" },
      candidates: [],
    });
    expect(await t.markOutcome("s", "regret")).toBe(true);
    // Reload from disk: the patch must have folded into the activation.
    const result = loadTelemetryLog(path);
    expect(result.events.length).toBe(1);
    expect(result.events[0]?.outcome).toBe("regret");
  });

  it("returns enabled-flag fallback when no event recorded for session but enabled:true", async () => {
    const t = new SkillActivationTelemetry({ path: join(work, "log.jsonl") });
    // enabled is the default → true → patch is still useful for offline analysis.
    expect(await t.markOutcome("never-recorded", "ok")).toBe(true);
  });

  it("returns false when telemetry is disabled and no in-memory event", async () => {
    const t = new SkillActivationTelemetry({ enabled: false });
    expect(await t.markOutcome("never-recorded", "ok")).toBe(false);
  });
});

describe("SkillActivationTelemetry — memory cap behavior", () => {
  it("rotates oldest events when memoryCap is exceeded", async () => {
    const t = new SkillActivationTelemetry({
      path: join(work, "log.jsonl"),
      memoryCap: 3,
    });
    for (let i = 0; i < 5; i++) {
      await t.record({
        sessionId: `s${i}`,
        prompt: `p${i}`,
        triggered: null,
        candidates: [],
      });
    }
    const snap = t.snapshot();
    expect(snap.length).toBe(3);
    expect(snap.map((e) => e.prompt)).toEqual(["p2", "p3", "p4"]);
  });

  it("keeps recent-by-session pointers valid across rotations", async () => {
    const t = new SkillActivationTelemetry({
      path: join(work, "log.jsonl"),
      memoryCap: 2,
    });
    await t.record({
      sessionId: "old",
      prompt: "a",
      triggered: null,
      candidates: [],
    });
    await t.record({
      sessionId: "kept",
      prompt: "b",
      triggered: null,
      candidates: [],
    });
    await t.record({
      sessionId: "kept",
      prompt: "c",
      triggered: null,
      candidates: [],
    });
    // After cap=2 + three writes, "old" is rotated out. markOutcome
    // for "old" must not corrupt the kept-session pointer.
    expect(await t.markOutcome("kept", "ok")).toBe(true);
    expect(t.snapshot()[t.snapshot().length - 1]?.outcome).toBe("ok");
  });
});

describe("extractCorpusForSkill", () => {
  const events = (input: ReadonlyArray<Partial<{
    sessionId: string;
    prompt: string;
    triggered: { skill: string; kind: "auto" | "user-named" } | null;
    candidates: Array<{ skill: string; score: number }>;
    outcome: "ok" | "regret" | "unknown";
  }>>) =>
    input.map((p, i) => ({
      ts: `2026-05-09T00:00:${String(i).padStart(2, "0")}Z`,
      sessionId: p.sessionId ?? `s${i}`,
      prompt: p.prompt ?? `p${i}`,
      triggered: (p.triggered ?? null) as
        | { skill: string; kind: "auto" | "user-named" }
        | null,
      candidates: p.candidates ?? [],
      outcome: (p.outcome ?? "unknown") as "ok" | "regret" | "unknown",
    }));

  it("collects positives where the named skill triggered without regret", () => {
    const corpus = extractCorpusForSkill(
      events([
        { prompt: "fire-x-1", triggered: { skill: "x", kind: "auto" } },
        { prompt: "fire-x-regret", triggered: { skill: "x", kind: "auto" }, outcome: "regret" },
        { prompt: "fire-x-2", triggered: { skill: "x", kind: "user-named" }, outcome: "ok" },
      ]),
      "x",
    );
    expect(corpus.positives).toEqual(["fire-x-1", "fire-x-2"]);
  });

  it("collects near-miss negatives (other skill fired, named skill was a candidate)", () => {
    const corpus = extractCorpusForSkill(
      events([
        {
          prompt: "near-miss",
          triggered: { skill: "y", kind: "auto" },
          candidates: [
            { skill: "y", score: 0.6 },
            { skill: "x", score: 0.5 },
          ],
        },
      ]),
      "x",
    );
    expect(corpus.negatives).toEqual(["near-miss"]);
  });

  it("falls back to weak negatives when no candidate set is populated", () => {
    const corpus = extractCorpusForSkill(
      events([
        { prompt: "no-trigger-no-cands", triggered: null },
      ]),
      "x",
    );
    expect(corpus.negatives).toEqual(["no-trigger-no-cands"]);
  });

  it("does NOT count weak negative when candidate set still includes the skill", () => {
    const corpus = extractCorpusForSkill(
      events([
        {
          prompt: "no-trigger-but-candidate",
          triggered: null,
          candidates: [{ skill: "x", score: 0.4 }],
        },
      ]),
      "x",
    );
    expect(corpus.negatives).toEqual([]);
  });

  it("respects maxEach cap", () => {
    const corpus = extractCorpusForSkill(
      events([
        { prompt: "p1", triggered: { skill: "x", kind: "auto" } },
        { prompt: "p2", triggered: { skill: "x", kind: "auto" } },
        { prompt: "p3", triggered: { skill: "x", kind: "auto" } },
      ]),
      "x",
      { maxEach: 2 },
    );
    expect(corpus.positives.length).toBe(2);
  });

  it("scanned count reflects total events read", () => {
    const corpus = extractCorpusForSkill(
      events([
        { prompt: "a", triggered: null },
        { prompt: "b", triggered: { skill: "x", kind: "auto" } },
      ]),
      "x",
    );
    expect(corpus.scanned).toBe(2);
  });
});

describe("loadTelemetryLog", () => {
  it("returns empty result when file doesn't exist", () => {
    const result = loadTelemetryLog(join(work, "missing.jsonl"));
    expect(result.events).toEqual([]);
    expect(result.skipped).toBe(0);
  });

  it("parses valid JSONL lines and counts malformed", async () => {
    const path = join(work, "log.jsonl");
    const t = new SkillActivationTelemetry({ path });
    await t.record({
      sessionId: "s1",
      prompt: "valid",
      triggered: null,
      candidates: [],
    });
    // Append a malformed line
    await (await import("node:fs/promises")).appendFile(
      path,
      "not json at all\n",
      "utf-8",
    );
    await t.record({
      sessionId: "s1",
      prompt: "valid2",
      triggered: null,
      candidates: [],
    });
    const result = loadTelemetryLog(path);
    expect(result.events.length).toBe(2);
    expect(result.skipped).toBe(1);
  });

  it("round-trips an event corpus through extractCorpusForSkill", async () => {
    const path = join(work, "round.jsonl");
    const t = new SkillActivationTelemetry({ path });
    await t.record({
      sessionId: "s",
      prompt: "matching prompt",
      triggered: { skill: "target", kind: "auto" },
      candidates: [{ skill: "target", score: 0.9 }],
    });
    const result = loadTelemetryLog(path);
    const corpus = extractCorpusForSkill(result.events, "target");
    expect(corpus.positives).toEqual(["matching prompt"]);
  });
});
