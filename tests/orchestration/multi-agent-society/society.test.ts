/**
 * Society + Agent + World tests — deterministic multi-agent simulation.
 */

import { describe, it, expect } from "vitest";
import { SocietyAgent } from "../../../src/orchestration/multi-agent-society/agent.js";
import {
  Society,
  createSociety,
} from "../../../src/orchestration/multi-agent-society/society.js";
import {
  makeWorld,
  tickAdvance,
  withMessage,
  withDescription,
  messagesFor,
  mulberry32,
} from "../../../src/orchestration/multi-agent-society/world.js";

describe("agent.SocietyAgent", () => {
  it("rejects empty id", () => {
    expect(() => new SocietyAgent({ id: "", traits: [] })).toThrow(/non-empty/);
  });
  it("rejects bad trait", () => {
    expect(() => new SocietyAgent({ id: "alice", traits: [""] })).toThrow(/bad trait/);
  });
  it("withMemory is immutable — original is unchanged", () => {
    const a = new SocietyAgent({ id: "alice", traits: ["curious"] });
    const a2 = a.withMemory({ tickAdded: 1, content: "saw bob", importance: 0.5 });
    expect(a.memory).toHaveLength(0);
    expect(a2.memory).toHaveLength(1);
    expect(a).not.toBe(a2);
  });
  it("withRelationship rejects self-affinity", () => {
    const a = new SocietyAgent({ id: "alice", traits: [] });
    expect(() => a.withRelationship("alice", 0.5)).toThrow(/self/);
  });
  it("withPlanStep accumulates plan steps", () => {
    let a = new SocietyAgent({ id: "alice", traits: [] });
    a = a.withPlanStep({ tick: 1, action: "wave" });
    a = a.withPlanStep({ tick: 2, action: "speak" });
    expect(a.plan.map((p) => p.action)).toEqual(["wave", "speak"]);
  });
  it("default reasoner is deterministic", async () => {
    const a = new SocietyAgent({ id: "alice", traits: ["kind"] });
    const out1 = await a.reason("village square", 1);
    const out2 = await a.reason("village square", 1);
    expect(out1).toBe(out2);
    expect(out1).toContain("alice");
    expect(out1).toContain("kind");
  });
  it("rejects out-of-range importance", () => {
    const a = new SocietyAgent({ id: "alice", traits: [] });
    expect(() => a.withMemory({ tickAdded: 0, content: "x", importance: 1.5 })).toThrow(/importance/);
  });
});

describe("world.makeWorld + transitions", () => {
  it("rejects non-integer seed", () => {
    expect(() => makeWorld({ seed: 1.5 })).toThrow(/integer/);
  });
  it("tickAdvance increments tick but keeps description", () => {
    const w = makeWorld({ seed: 1, description: "morning" });
    const w2 = tickAdvance(w);
    expect(w.tick).toBe(0);
    expect(w2.tick).toBe(1);
    expect(w2.description).toBe("morning");
  });
  it("withMessage appends and returns new", () => {
    const w = makeWorld({ seed: 1 });
    const w2 = withMessage(w, { tick: 1, speaker: "alice", listener: "bob", text: "hi" });
    expect(w.messages).toHaveLength(0);
    expect(w2.messages).toHaveLength(1);
  });
  it("withMessage rejects empty text", () => {
    const w = makeWorld({ seed: 1 });
    expect(() =>
      withMessage(w, { tick: 1, speaker: "alice", listener: null, text: "" }),
    ).toThrow(/non-empty/);
  });
  it("messagesFor returns broadcast + addressed", () => {
    let w = makeWorld({ seed: 1 });
    w = withMessage(w, { tick: 1, speaker: "alice", listener: null, text: "hello" });
    w = withMessage(w, { tick: 1, speaker: "alice", listener: "bob", text: "hi bob" });
    w = withMessage(w, { tick: 1, speaker: "alice", listener: "carol", text: "hi carol" });
    expect(messagesFor(w, "bob").map((m) => m.text)).toEqual(["hello", "hi bob"]);
  });
  it("withDescription updates description only", () => {
    const w = makeWorld({ seed: 1, description: "morning" });
    const w2 = withDescription(w, "evening");
    expect(w2.description).toBe("evening");
    expect(w2.tick).toBe(w.tick);
  });
  it("mulberry32 is deterministic and produces values in [0,1)", () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    const seqA = [a(), a(), a(), a()];
    const seqB = [b(), b(), b(), b()];
    expect(seqA).toEqual(seqB);
    for (const v of seqA) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});

describe("society.Society", () => {
  it("rejects empty agent list", () => {
    expect(() => new Society({ seed: 1, agents: [] })).toThrow(/at least one/);
  });
  it("rejects duplicate agent ids", () => {
    const a1 = new SocietyAgent({ id: "alice", traits: [] });
    const a2 = new SocietyAgent({ id: "alice", traits: [] });
    expect(() => new Society({ seed: 1, agents: [a1, a2] })).toThrow(/duplicate/);
  });
  it("agents are sorted by id for deterministic ordering", () => {
    const a = new SocietyAgent({ id: "charlie", traits: [] });
    const b = new SocietyAgent({ id: "alice", traits: [] });
    const c = new SocietyAgent({ id: "bob", traits: [] });
    const s = createSociety({ seed: 1, agents: [a, b, c] });
    expect(s.agents.map((x) => x.id)).toEqual(["alice", "bob", "charlie"]);
  });
  it("tick advances world and grows every agent's plan", async () => {
    const a = new SocietyAgent({ id: "alice", traits: ["curious"] });
    const b = new SocietyAgent({ id: "bob", traits: ["calm"] });
    const s = createSociety({ seed: 1, worldDescription: "square", agents: [a, b] });
    const r1 = await s.tick();
    expect(r1.tick).toBe(1);
    expect(r1.outputs).toHaveLength(2);
    expect(s.world.tick).toBe(1);
    for (const ag of s.agents) {
      expect(ag.plan).toHaveLength(1);
    }
  });
  it("run(N) advances exactly N ticks", async () => {
    const a = new SocietyAgent({ id: "alice", traits: [] });
    const s = createSociety({ seed: 1, agents: [a] });
    await s.run(5);
    expect(s.world.tick).toBe(5);
    const found = s.findAgent("alice");
    if (!found) throw new Error("expected alice");
    expect(found.plan).toHaveLength(5);
  });
  it("two societies with same seed + same agents → same outputs (deterministic)", async () => {
    const make = (): Society => {
      const a = new SocietyAgent({ id: "alice", traits: ["kind"] });
      const b = new SocietyAgent({ id: "bob", traits: ["wise"] });
      return new Society({ seed: 1, worldDescription: "park", agents: [a, b] });
    };
    const s1 = make();
    const s2 = make();
    const r1 = await s1.run(3);
    const r2 = await s2.run(3);
    expect(r1.outputs).toEqual(r2.outputs);
  });
  it("custom reasoner sees recent memory", async () => {
    let seen = "";
    const a = new SocietyAgent({
      id: "alice",
      traits: [],
      reasoner: async (input) => {
        seen = input.recentMemory.map((m) => m.content).join(",");
        return "noted";
      },
      initialMemory: [{ tickAdded: 0, content: "hello", importance: 0.5 }],
    });
    const s = createSociety({ seed: 1, agents: [a] });
    await s.tick();
    expect(seen).toBe("hello");
  });
  it("emit injects message into world; preserves determinism", async () => {
    const a = new SocietyAgent({ id: "alice", traits: [] });
    const s = createSociety({ seed: 1, agents: [a] });
    s.emit({ tick: 0, speaker: "narrator", listener: null, text: "begin!" });
    expect(s.world.messages).toHaveLength(1);
  });
  it("snapshot is JSON-stringifiable", async () => {
    const a = new SocietyAgent({ id: "alice", traits: [] });
    const s = createSociety({ seed: 1, agents: [a] });
    await s.run(2);
    const snap = s.snapshot();
    const json = JSON.stringify(snap);
    expect(JSON.parse(json).world.tick).toBe(2);
  });
});
