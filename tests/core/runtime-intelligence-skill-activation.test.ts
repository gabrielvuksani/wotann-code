/**
 * Unit tests for buildSkillActivationPrompt — specifically the
 * `candidates` field added so the activation-telemetry sink has near-
 * miss data for the description-optimizer's mining heuristic.
 *
 * The function operates on a thin slice of SkillRegistry methods, so we
 * stub them directly rather than spinning up a full registry.
 */
import { describe, expect, it } from "vitest";
import { buildSkillActivationPrompt } from "../../src/core/runtime-intelligence.js";
import type {
  LoadedSkill,
  SkillMetadata,
  SkillRegistry,
  SkillSummary,
} from "../../src/skills/loader.js";

type MinSkillRegistry = Pick<
  SkillRegistry,
  "detectRelevant" | "getAlwaysActive" | "getSummaries" | "loadSkill"
>;

function meta(name: string, description: string, paths: string[] = []): SkillMetadata {
  return {
    name,
    description,
    category: "test",
    version: "1.0.0",
    paths,
    notFor: [],
    always: false,
    requirements: { tools: [], env: [] },
  } as unknown as SkillMetadata;
}

function summary(meta: SkillMetadata): SkillSummary {
  return {
    name: meta.name,
    description: meta.description,
    category: meta.category,
    version: meta.version,
    always: meta.always,
  };
}

function fakeRegistry(skills: SkillMetadata[]): MinSkillRegistry {
  return {
    detectRelevant: () => skills.filter((s) => s.paths.length > 0),
    getAlwaysActive: () => skills.filter((s) => s.always),
    getSummaries: () => skills.map(summary),
    loadSkill: (name: string): LoadedSkill | null => {
      const m = skills.find((s) => s.name === name);
      if (!m) return null;
      return {
        metadata: m,
        content: `# ${m.name}\n${m.description}`,
        path: `/fake/${m.name}.md`,
      } as unknown as LoadedSkill;
    },
  };
}

describe("buildSkillActivationPrompt — candidates field", () => {
  it("returns an empty candidates array when no skill matches", () => {
    const reg = fakeRegistry([
      meta("alpha", "totally unrelated skill"),
      meta("beta", "also unrelated"),
    ]);
    const result = buildSkillActivationPrompt(reg, "this prompt has no overlap", "/tmp");
    expect(result.names.length).toBe(0);
    expect(result.candidates.length).toBe(0);
  });

  it("includes keyword candidates with positive scores", () => {
    const reg = fakeRegistry([
      meta("sql", "SQL migrations and schema changes"),
      meta("ui", "React component design"),
    ]);
    const result = buildSkillActivationPrompt(reg, "Add a SQL migration", "/tmp");
    // sql should win
    expect(result.names[0]).toBe("sql");
    expect(result.candidates[0]?.skill).toBe("sql");
    expect(result.candidates[0]?.score).toBeGreaterThan(0);
  });

  it("path-detected skills get a perfect score (1.0) ahead of keyword candidates", () => {
    const reg = fakeRegistry([
      meta("path-driven", "matched via path glob", ["**/*.py"]),
      meta("keyword-rival", "another skill that scores via keywords"),
    ]);
    const result = buildSkillActivationPrompt(
      reg,
      "edit something keyword-rival related",
      "/tmp",
    );
    // The detectRelevant stub returns path-driven for ANY input, so it wins.
    expect(result.candidates[0]?.skill).toBe("path-driven");
    expect(result.candidates[0]?.score).toBe(1.0);
  });

  it("ranks candidates by score (descending)", () => {
    const reg = fakeRegistry([
      meta("a", "exact prompt phrase match exact prompt phrase"),
      meta("b", "phrase only"),
    ]);
    const result = buildSkillActivationPrompt(reg, "exact phrase", "/tmp");
    if (result.candidates.length >= 2) {
      expect(result.candidates[0]!.score).toBeGreaterThanOrEqual(
        result.candidates[1]!.score,
      );
    }
  });

  it("caps candidates at 8 to keep the telemetry payload bounded", () => {
    const skills = Array.from({ length: 20 }, (_, i) =>
      meta(`skill${i}`, `keyword match keyword match keyword match`),
    );
    const reg = fakeRegistry(skills);
    const result = buildSkillActivationPrompt(reg, "keyword match", "/tmp");
    expect(result.candidates.length).toBeLessThanOrEqual(8);
  });

  it("freezes the candidates array (immutable)", () => {
    const reg = fakeRegistry([meta("x", "foo bar")]);
    const result = buildSkillActivationPrompt(reg, "foo bar", "/tmp");
    expect(Object.isFrozen(result.candidates)).toBe(true);
  });

  it("returns runtime capability declarations for loaded active skills", () => {
    const constrained = {
      ...meta("docs", "documentation editing"),
      allowedTools: ["Read"],
      pathsRead: ["docs"],
      networkEndpoints: ["docs.example.com"],
    };
    const reg = fakeRegistry([constrained]);

    const result = buildSkillActivationPrompt(reg, "documentation", "/tmp");

    expect(result.capabilities).toEqual([
      {
        name: "docs",
        allowedTools: ["Read"],
        pathsRead: ["docs"],
        pathsWrite: undefined,
        networkEndpoints: ["docs.example.com"],
      },
    ]);
    expect(Object.isFrozen(result.capabilities)).toBe(true);
  });
});
