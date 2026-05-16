/**
 * society-debate-wire.test.ts — proves the 3 zombies are wired into
 * production orchestration code:
 *
 *   #18 multi-agent-society/society.ts   -> SocietyBackedHierarchy
 *   #19 generative-agents-deep/
 *       observation-stream.ts            -> SocietyBackedHierarchy.tick()/recall()
 *   #21 owl/debate.ts                    -> runFormalDebate()
 *
 * Each test reaches through the consumer's public surface and triggers
 * the zombie's code path so a regression in either layer would fail
 * here, not only in the zombie's self-test.
 *
 * Quality bars exercised:
 *   QB#6  honest stubs — empty hierarchy throws, no fake society
 *   QB#7  per-instance state — two hierarchies do not share memory
 *   QB#14 verification — every claim asserted, no environment reads
 */

import { describe, it, expect } from "vitest";
import {
  SocietyBackedHierarchy,
  AgentHierarchyManager,
} from "../../src/orchestration/agent-hierarchy.js";
import { Society } from "../../src/orchestration/multi-agent-society/society.js";
import {
  runFormalDebate,
  type PersonaExecutor,
  type PersonaResponse,
} from "../../src/orchestration/dual-persona-reviewer.js";

// ── SocietyBackedHierarchy ────────────────────────────────

describe("SocietyBackedHierarchy: wires society.ts + observation-stream.ts", () => {
  it("constructs without a society (honest stub — QB#6)", () => {
    const h = new SocietyBackedHierarchy({ seed: 1 });
    expect(h.memoryCount).toBe(0);
    // No agents -> societyInstance throws, NOT silently returns a fake one.
    expect(() => h.societyInstance).toThrow(/no agents spawned yet/i);
  });

  it("tick() before spawn throws — honest stub", async () => {
    const h = new SocietyBackedHierarchy({ seed: 1 });
    await expect(h.tick()).rejects.toThrow(/no agents spawned yet/i);
  });

  it("spawnSocietyAgent enforces the depth gate FIRST (no society mutation on reject)", () => {
    const h = new SocietyBackedHierarchy({ seed: 1, maxDepth: 2 });
    h.spawnSocietyAgent("root", null, "root task", { traits: ["leader"] });
    h.spawnSocietyAgent("child", "root", "child task", { traits: ["worker"] });
    // child is at depth 1; max depth 2 -> can't spawn grandchild.
    expect(() =>
      h.spawnSocietyAgent("gc", "child", "grand", { traits: ["worker"] }),
    ).toThrow(/max depth/i);
    // Hierarchy unchanged after rejection:
    expect(h.getTree()).toHaveLength(2);
    // Society state unchanged after rejection (still 2 agents):
    expect(h.societyInstance.agents).toHaveLength(2);
  });

  it("tick() drives Society AND ingests observation-stream memory", async () => {
    const h = new SocietyBackedHierarchy({ seed: 42, worldDescription: "lab" });
    h.spawnSocietyAgent("alice", null, "investigate", { traits: ["curious"] });
    h.spawnSocietyAgent("bob", null, "report", { traits: ["meticulous"] });
    const r1 = await h.tick();
    expect(r1.tick).toBe(1);
    expect(r1.outputs.map((o) => o.agentId).sort()).toEqual(["alice", "bob"]);
    // 2 agents x 1 tick = 2 memory records ingested.
    expect(h.memoryCount).toBe(2);
    // Run more ticks; memory continues to grow.
    await h.tick();
    await h.tick();
    expect(h.memoryCount).toBe(6);
  });

  it("recall() retrieves observation-stream memory via cosine + recency", async () => {
    const h = new SocietyBackedHierarchy({ seed: 7, memoryDecayRate: 0.1, memoryTopK: 3 });
    h.spawnSocietyAgent("a1", null, "task1", { traits: ["alpha"] });
    h.spawnSocietyAgent("a2", null, "task2", { traits: ["beta"] });
    await h.tick();
    await h.tick();
    const results = h.recall("fixture", 2);
    // 4 records, topK=3 -> 3 returned (or fewer if cosine collapses to zero).
    expect(results.length).toBeGreaterThan(0);
    expect(results.length).toBeLessThanOrEqual(3);
    for (const r of results) {
      expect(r.recency).toBeGreaterThan(0);
      expect(r.recency).toBeLessThanOrEqual(1);
      expect(r.memory.importance).toBeGreaterThanOrEqual(0);
    }
  });

  it("per-instance state — two hierarchies do not share memory (QB#7)", async () => {
    const h1 = new SocietyBackedHierarchy({ seed: 1 });
    const h2 = new SocietyBackedHierarchy({ seed: 2 });
    h1.spawnSocietyAgent("x", null, "t", { traits: ["a"] });
    h2.spawnSocietyAgent("y", null, "t", { traits: ["a"] });
    await h1.tick();
    expect(h1.memoryCount).toBe(1);
    expect(h2.memoryCount).toBe(0);
    await h2.tick();
    await h2.tick();
    expect(h1.memoryCount).toBe(1);
    expect(h2.memoryCount).toBe(2);
  });

  it("societyInstance returns the real underlying Society (proves wire)", () => {
    const h = new SocietyBackedHierarchy({ seed: 99 });
    h.spawnSocietyAgent("solo", null, "task", { traits: ["solo"] });
    expect(h.societyInstance).toBeInstanceOf(Society);
    expect(h.societyInstance.agents).toHaveLength(1);
    expect(h.societyInstance.world.seed).toBe(99);
  });

  it("forwards canSpawnChild / updateStatus / getAgent to the hierarchy gate", () => {
    const h = new SocietyBackedHierarchy({ seed: 1, maxDepth: 2 });
    h.spawnSocietyAgent("root", null, "r", { traits: ["x"] });
    expect(h.canSpawnChild("root")).toBe(true);
    h.spawnSocietyAgent("child", "root", "c", { traits: ["y"] });
    expect(h.canSpawnChild("child")).toBe(false);
    h.updateStatus("root", "running");
    expect(h.getAgent("root")?.status).toBe("running");
  });

  it("custom embedder hook is invoked (proves caller-injectable embedding)", async () => {
    const calls: string[] = [];
    const fixedEmbed = (t: string) => {
      calls.push(t);
      // 4-d vector with the text length so cosine still works.
      return Object.freeze([t.length, 1, 0, 0]);
    };
    const h = new SocietyBackedHierarchy({ seed: 3, embedder: fixedEmbed });
    h.spawnSocietyAgent("e1", null, "t", { traits: ["x"] });
    await h.tick();
    expect(calls.length).toBeGreaterThan(0);
    h.recall("probe", 1);
    expect(calls).toContain("probe");
  });
});

describe("AgentHierarchyManager (existing behavior unchanged after wire)", () => {
  it("standalone manager still works — wire is opt-in", () => {
    const m = new AgentHierarchyManager(2);
    m.registerAgent("root", null, "r");
    m.registerAgent("c", "root", "c");
    expect(m.getTree()).toHaveLength(2);
  });
});

// ── runFormalDebate (owl/debate.ts wire) ──────────────────

describe("runFormalDebate: wires owl/debate.ts into dual-persona-reviewer", () => {
  it("with no executor, returns deterministic fixture-escalate (honest stub QB#6)", async () => {
    const v = await runFormalDebate(
      "artifact body",
      { phaseName: "Phase1", phaseGoal: "ship the thing" },
    );
    expect(v.outcome).toBe("escalate");
    expect(v.reason).toMatch(/fixture LLM/i);
    expect(v.totalTokens).toBe(0);
    expect(v.critic.verdict).toBe("abstain");
    expect(v.defender.verdict).toBe("abstain");
  });

  it("with executor, runs 1 opening + N rebuttal rounds, aggregates verdict", async () => {
    const calls: { kind: string }[] = [];
    const executor: PersonaExecutor = async (kind) => {
      calls.push({ kind });
      const resp: PersonaResponse =
        kind === "critic"
          ? {
              verdict: "reject",
              confidence: 0.9,
              reasoning: "missing rigor",
              tokensUsed: 50,
              issues: ["thin sourcing", "no controls"],
            }
          : {
              verdict: "accept",
              confidence: 0.9,
              reasoning: "covers all goals",
              tokensUsed: 40,
              strengths: ["clear thesis", "well organised"],
            };
      return resp;
    };
    const v = await runFormalDebate(
      "artifact",
      { phaseName: "P", phaseGoal: "G" },
      executor,
      { rebuttalTurns: 2 },
    );
    // 1 opening + 2 rebuttals = 3 rounds * 2 debaters = 6 executor calls.
    expect(calls).toHaveLength(6);
    expect(calls.filter((c) => c.kind === "critic")).toHaveLength(3);
    expect(calls.filter((c) => c.kind === "defender")).toHaveLength(3);
    // Both sides high-confidence + opposite -> escalate (matches autonovel matrix).
    expect(v.outcome).toBe("escalate");
    // Tokens accumulated across turns: 3 * 50 + 3 * 40 = 270.
    expect(v.totalTokens).toBe(270);
    expect(v.critic.tokensUsed).toBe(150);
    expect(v.defender.tokensUsed).toBe(120);
  });

  it("real executor reaching consensus -> pass outcome", async () => {
    const executor: PersonaExecutor = async (kind) => {
      const resp: PersonaResponse =
        kind === "critic"
          ? {
              verdict: "accept",
              confidence: 0.85,
              reasoning: "no blocking issues",
              tokensUsed: 30,
              issues: [],
            }
          : {
              verdict: "accept",
              confidence: 0.9,
              reasoning: "passes the bar",
              tokensUsed: 25,
              strengths: ["solid"],
            };
      return resp;
    };
    const v = await runFormalDebate(
      "artifact",
      { phaseName: "P", phaseGoal: "G" },
      executor,
      { rebuttalTurns: 1 },
    );
    expect(v.outcome).toBe("pass");
    expect(v.reason).toMatch(/formal debate/i);
  });

  it("real executor reaching mutual rejection -> reject outcome", async () => {
    const executor: PersonaExecutor = async () => {
      const resp: PersonaResponse = {
        verdict: "reject",
        confidence: 0.95,
        reasoning: "off-goal",
        tokensUsed: 20,
        issues: ["x"],
      };
      return resp;
    };
    const v = await runFormalDebate(
      "artifact",
      { phaseName: "P", phaseGoal: "G" },
      executor,
      { rebuttalTurns: 1 },
    );
    expect(v.outcome).toBe("reject");
  });

  it("default rebuttalTurns is 2 (1 opening + 2 = 3 rounds)", async () => {
    const calls: string[] = [];
    const executor: PersonaExecutor = async (kind) => {
      calls.push(kind);
      const resp: PersonaResponse = {
        verdict: "abstain",
        confidence: 0.5,
        reasoning: "n/a",
        tokensUsed: 1,
        ...(kind === "critic" ? { issues: [] } : { strengths: [] }),
      };
      return resp;
    };
    await runFormalDebate("a", { phaseName: "P", phaseGoal: "G" }, executor);
    expect(calls).toHaveLength(6);
  });
});
