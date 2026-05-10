import { describe, expect, it } from "vitest";
import {
  createInMemoryStore,
  dedupConsolidator,
  heuristicExtractor,
  runPhaseOne,
  runPhaseTwo,
  type RolloutTurn,
} from "../../src/memory/two-phase-consolidator.ts";

const t = (turnIndex: number, role: RolloutTurn["role"], content: string, meta?: Record<string, unknown>): RolloutTurn => ({
  turnIndex,
  role,
  content,
  ...(meta ? { meta } : {}),
});

describe("heuristicExtractor", () => {
  it("extracts user preferences", async () => {
    const facts = await heuristicExtractor([
      t(0, "user", "I prefer Tailwind over Bootstrap"),
    ]);
    expect(facts.some((f) => f.source === "preference")).toBe(true);
  });

  it("extracts assistant decisions", async () => {
    const facts = await heuristicExtractor([
      t(0, "assistant", "I'll go with PostgreSQL for this."),
    ]);
    expect(facts.some((f) => f.source === "decision")).toBe(true);
  });

  it("flags errors in assistant output", async () => {
    const facts = await heuristicExtractor([
      t(0, "assistant", "Error: connection refused"),
    ]);
    expect(facts.some((f) => f.source === "error")).toBe(true);
  });

  it("extracts file-writes from tool meta", async () => {
    const facts = await heuristicExtractor([
      t(0, "tool", "wrote file", { toolName: "write_file", file: "src/foo.ts" }),
    ]);
    expect(facts.some((f) => f.source === "file-write" && f.content.includes("src/foo.ts"))).toBe(true);
  });

  it("flags repeated tool patterns (3+)", async () => {
    const facts = await heuristicExtractor([
      t(0, "tool", "x", { toolName: "grep" }),
      t(1, "tool", "x", { toolName: "grep" }),
      t(2, "tool", "x", { toolName: "grep" }),
    ]);
    expect(facts.some((f) => f.source === "tool-pattern" && f.content.includes("grep"))).toBe(true);
  });

  it("does NOT flag tool patterns under threshold", async () => {
    const facts = await heuristicExtractor([
      t(0, "tool", "x", { toolName: "grep" }),
      t(1, "tool", "x", { toolName: "grep" }),
    ]);
    expect(facts.some((f) => f.source === "tool-pattern")).toBe(false);
  });
});

describe("dedupConsolidator", () => {
  it("merges high-overlap facts into one entry", async () => {
    const cons = dedupConsolidator(() => 1_000_000);
    const facts = [
      { id: "f1", source: "decision" as const, content: "use postgresql for the database", turnIndex: 0, confidence: 0.9 },
      { id: "f2", source: "decision" as const, content: "use postgresql for the database really", turnIndex: 1, confidence: 0.9 },
    ];
    const r = await cons(facts, []);
    expect(r.merged).toHaveLength(1);
    expect(r.added).toHaveLength(1);
  });

  it("creates new entries for distinct facts", async () => {
    const cons = dedupConsolidator(() => 1);
    const facts = [
      { id: "f1", source: "decision" as const, content: "alpha approach", turnIndex: 0, confidence: 0.9 },
      { id: "f2", source: "decision" as const, content: "beta unrelated topic", turnIndex: 1, confidence: 0.9 },
    ];
    const r = await cons(facts, []);
    expect(r.added).toHaveLength(2);
  });

  it("drops low-confidence facts", async () => {
    const cons = dedupConsolidator(() => 1);
    const r = await cons(
      [{ id: "f1", source: "user-said", content: "hi", turnIndex: 0, confidence: 0.2 }],
      [],
    );
    expect(r.dropped).toHaveLength(1);
    expect(r.added).toHaveLength(0);
  });

  it("preserves prior memories when merging", async () => {
    const cons = dedupConsolidator(() => 1);
    const prior = [
      {
        id: "m1",
        content: "alpha decision",
        source: "decision" as const,
        firstSeenAt: "2026-01-01T00:00:00Z",
        lastSeenAt: "2026-01-01T00:00:00Z",
        accessCount: 1,
        mergedFromIds: [],
      },
    ];
    const r = await cons(
      [{ id: "f1", source: "decision", content: "beta", turnIndex: 0, confidence: 0.9 }],
      prior,
    );
    expect(r.merged.find((m) => m.id === "m1")).toBeDefined();
    expect(r.merged).toHaveLength(2);
  });

  it("matches across distinct sources are NOT merged", async () => {
    const cons = dedupConsolidator(() => 1);
    const r = await cons(
      [
        { id: "f1", source: "decision", content: "use mongodb", turnIndex: 0, confidence: 0.9 },
        { id: "f2", source: "preference", content: "use mongodb", turnIndex: 1, confidence: 0.9 },
      ],
      [],
    );
    expect(r.added).toHaveLength(2);
  });

  it("increments accessCount on merge", async () => {
    const cons = dedupConsolidator(() => 1);
    const prior = [
      {
        id: "m1",
        content: "use postgres for the database server",
        source: "decision" as const,
        firstSeenAt: "2026-01-01T00:00:00Z",
        lastSeenAt: "2026-01-01T00:00:00Z",
        accessCount: 1,
        mergedFromIds: ["f0"],
      },
    ];
    const r = await cons(
      [
        {
          id: "f1",
          source: "decision",
          content: "use postgres for the database server now",
          turnIndex: 0,
          confidence: 0.9,
        },
      ],
      prior,
    );
    const m1 = r.merged.find((m) => m.id === "m1");
    expect(m1?.accessCount).toBe(2);
    expect(m1?.mergedFromIds).toEqual(["f0", "f1"]);
  });
});

describe("runPhaseOne", () => {
  it("appends extracted facts to the stage", async () => {
    const store = createInMemoryStore();
    const r = await runPhaseOne({
      rollout: [t(0, "user", "I prefer dark mode")],
      store,
    });
    expect(r.extracted.length).toBeGreaterThan(0);
    expect(r.stageSize).toBe(r.extracted.length);
  });

  it("accumulates across multiple phase-one calls", async () => {
    const store = createInMemoryStore();
    await runPhaseOne({ rollout: [t(0, "user", "I prefer dark mode")], store });
    const r = await runPhaseOne({ rollout: [t(1, "user", "I prefer Tailwind")], store });
    expect(r.stageSize).toBeGreaterThan(1);
  });
});

describe("runPhaseTwo", () => {
  it("consolidates the stage and clears it", async () => {
    const store = createInMemoryStore();
    await runPhaseOne({ rollout: [t(0, "user", "I prefer dark mode for the editor")], store });
    const r = await runPhaseTwo({ store, now: () => 1 });
    expect(r.added.length + r.updated.length).toBeGreaterThan(0);
    expect((await store.loadStage()).length).toBe(0);
  });

  it("preserves consolidated memories across phase-two calls", async () => {
    const store = createInMemoryStore();
    await runPhaseOne({ rollout: [t(0, "user", "I prefer dark mode for editor")], store });
    await runPhaseTwo({ store, now: () => 1 });
    const after1 = await store.loadAll();
    await runPhaseOne({ rollout: [t(1, "user", "I prefer light mode for terminal")], store });
    await runPhaseTwo({ store, now: () => 2 });
    const after2 = await store.loadAll();
    expect(after2.length).toBeGreaterThanOrEqual(after1.length);
  });
});

describe("createInMemoryStore", () => {
  it("supports the full lifecycle", async () => {
    const s = createInMemoryStore();
    expect(await s.loadAll()).toHaveLength(0);
    await s.appendStage([
      { id: "f1", source: "user-said", content: "x", turnIndex: 0, confidence: 0.9 },
    ]);
    expect(await s.loadStage()).toHaveLength(1);
    await s.clearStage();
    expect(await s.loadStage()).toHaveLength(0);
    await s.save([
      {
        id: "m1",
        content: "x",
        source: "user-said",
        firstSeenAt: "t",
        lastSeenAt: "t",
        accessCount: 1,
        mergedFromIds: ["f1"],
      },
    ]);
    expect(await s.loadAll()).toHaveLength(1);
  });
});
