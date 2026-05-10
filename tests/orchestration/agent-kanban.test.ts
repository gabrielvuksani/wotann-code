/**
 * agent-kanban tests — reducer correctness, immutability, queries, renderers.
 *
 * Coverage:
 *   - All 7 action kinds fold into expected state.
 *   - Immutability: new state object every apply, version+1, cards frozen.
 *   - applyActions folds in order.
 *   - cardsInLane / cardById / laneCounts return correct subsets.
 *   - blockingComments returns only unresolved.
 *   - throughput counts by event timestamp threshold.
 *   - renderTextBoard never crashes on empty / many-card states.
 *   - renderMarkdownBoard is grep-friendly + deterministic.
 *   - QB#3 honest: bad actions are no-ops, never throws.
 */

import { describe, it, expect } from "vitest";
import {
  createKanban,
  applyAction,
  applyActions,
  cardsInLane,
  cardById,
  laneCounts,
  blockingComments,
  throughput,
  renderTextBoard,
  renderMarkdownBoard,
  exportJson,
  LANES,
  type AgentCard,
  type KanbanAction,
  type Comment,
} from "../../src/orchestration/agent-kanban.js";

// ── Fixtures ─────────────────────────────────────────────────────────

function mkCard(overrides: Partial<AgentCard> = {}): AgentCard {
  return {
    id: "c1",
    taskId: "t1",
    label: "Plan auth",
    lane: "backlog",
    status: "queued",
    progressPct: 0,
    lastEventAt: 1000,
    ...overrides,
  };
}

function mkComment(overrides: Partial<Comment> = {}): Comment {
  return {
    id: "cm1",
    author: "reviewer",
    body: "needs tests",
    createdAt: 2000,
    resolved: false,
    ...overrides,
  };
}

// ── createKanban + structural invariants ─────────────────────────────

describe("createKanban", () => {
  it("returns an empty frozen state with version 0", () => {
    const s = createKanban();
    expect(s.cards).toEqual([]);
    expect(s.version).toBe(0);
    expect(Object.isFrozen(s)).toBe(true);
    expect(Object.isFrozen(s.cards)).toBe(true);
  });
});

// ── Each of the 7 action kinds ───────────────────────────────────────

describe("applyAction — card-created", () => {
  it("appends a card and bumps version", () => {
    const s0 = createKanban();
    const card = mkCard();
    const s1 = applyAction(s0, { kind: "card-created", card });
    expect(s1.cards).toHaveLength(1);
    expect(s1.cards[0]?.id).toBe("c1");
    expect(s1.version).toBe(1);
  });

  it("rejects duplicate IDs as no-op (still bumps version)", () => {
    const card = mkCard();
    const s1 = applyAction(createKanban(), { kind: "card-created", card });
    const s2 = applyAction(s1, { kind: "card-created", card });
    expect(s2.cards).toHaveLength(1);
    expect(s2.version).toBe(2);
  });

  it("clamps progressPct to [0,100] and handles non-finite", () => {
    const a = applyAction(createKanban(), {
      kind: "card-created",
      card: mkCard({ id: "a", progressPct: 250 }),
    });
    const b = applyAction(a, {
      kind: "card-created",
      card: mkCard({ id: "b", progressPct: -10 }),
    });
    const c = applyAction(b, {
      kind: "card-created",
      card: mkCard({ id: "c", progressPct: Number.NaN }),
    });
    expect(c.cards.find((x) => x.id === "a")?.progressPct).toBe(100);
    expect(c.cards.find((x) => x.id === "b")?.progressPct).toBe(0);
    expect(c.cards.find((x) => x.id === "c")?.progressPct).toBe(0);
  });
});

describe("applyAction — card-moved", () => {
  it("moves a card to the target lane and updates lastEventAt", () => {
    const s1 = applyAction(createKanban(), { kind: "card-created", card: mkCard() });
    const s2 = applyAction(s1, { kind: "card-moved", id: "c1", toLane: "active", ts: 5000 });
    const c = cardById(s2, "c1");
    expect(c?.lane).toBe("active");
    expect(c?.lastEventAt).toBe(5000);
    expect(s2.version).toBe(2);
  });

  it("missing card is a no-op (version still bumps)", () => {
    const s1 = createKanban();
    const s2 = applyAction(s1, { kind: "card-moved", id: "ghost", toLane: "active", ts: 1 });
    expect(s2.cards).toHaveLength(0);
    expect(s2.version).toBe(1);
  });
});

describe("applyAction — card-progress", () => {
  it("updates progress and clamps", () => {
    const s1 = applyAction(createKanban(), { kind: "card-created", card: mkCard() });
    const s2 = applyAction(s1, { kind: "card-progress", id: "c1", pct: 42, ts: 3000 });
    expect(cardById(s2, "c1")?.progressPct).toBe(42);
    expect(cardById(s2, "c1")?.lastEventAt).toBe(3000);

    const s3 = applyAction(s2, { kind: "card-progress", id: "c1", pct: 999, ts: 4000 });
    expect(cardById(s3, "c1")?.progressPct).toBe(100);
  });
});

describe("applyAction — card-status", () => {
  it("updates status and lastEventAt", () => {
    const s1 = applyAction(createKanban(), { kind: "card-created", card: mkCard() });
    const s2 = applyAction(s1, { kind: "card-status", id: "c1", status: "running", ts: 6000 });
    expect(cardById(s2, "c1")?.status).toBe("running");
    expect(cardById(s2, "c1")?.lastEventAt).toBe(6000);
  });
});

describe("applyAction — comment-added", () => {
  it("appends a comment to the card", () => {
    const s1 = applyAction(createKanban(), { kind: "card-created", card: mkCard() });
    const s2 = applyAction(s1, { kind: "comment-added", cardId: "c1", comment: mkComment() });
    const c = cardById(s2, "c1");
    expect(c?.pendingComments).toHaveLength(1);
    expect(c?.pendingComments?.[0]?.id).toBe("cm1");
    expect(c?.lastEventAt).toBe(2000);
  });

  it("rejects duplicate comment IDs as no-op", () => {
    const s1 = applyAction(createKanban(), { kind: "card-created", card: mkCard() });
    const cm = mkComment();
    const s2 = applyAction(s1, { kind: "comment-added", cardId: "c1", comment: cm });
    const s3 = applyAction(s2, { kind: "comment-added", cardId: "c1", comment: cm });
    expect(cardById(s3, "c1")?.pendingComments).toHaveLength(1);
    expect(s3.version).toBe(3);
  });

  it("ignores comments for missing cards (no-op + version bump)", () => {
    const s1 = createKanban();
    const s2 = applyAction(s1, { kind: "comment-added", cardId: "ghost", comment: mkComment() });
    expect(s2.cards).toHaveLength(0);
    expect(s2.version).toBe(1);
  });
});

describe("applyAction — comment-resolved", () => {
  it("flips resolved=true on the matching comment only", () => {
    const s1 = applyActions(createKanban(), [
      { kind: "card-created", card: mkCard() },
      { kind: "comment-added", cardId: "c1", comment: mkComment({ id: "cm1" }) },
      { kind: "comment-added", cardId: "c1", comment: mkComment({ id: "cm2" }) },
    ]);
    const s2 = applyAction(s1, {
      kind: "comment-resolved",
      cardId: "c1",
      commentId: "cm1",
      ts: 7000,
    });
    const c = cardById(s2, "c1");
    expect(c?.pendingComments?.find((x) => x.id === "cm1")?.resolved).toBe(true);
    expect(c?.pendingComments?.find((x) => x.id === "cm2")?.resolved).toBe(false);
    expect(c?.lastEventAt).toBe(7000);
  });

  it("missing comment id is a no-op", () => {
    const s1 = applyActions(createKanban(), [
      { kind: "card-created", card: mkCard() },
      { kind: "comment-added", cardId: "c1", comment: mkComment() },
    ]);
    const s2 = applyAction(s1, {
      kind: "comment-resolved",
      cardId: "c1",
      commentId: "no-such-comment",
      ts: 8000,
    });
    expect(cardById(s2, "c1")?.pendingComments?.[0]?.resolved).toBe(false);
  });
});

describe("applyAction — card-removed", () => {
  it("removes the card", () => {
    const s1 = applyActions(createKanban(), [
      { kind: "card-created", card: mkCard({ id: "a" }) },
      { kind: "card-created", card: mkCard({ id: "b" }) },
    ]);
    const s2 = applyAction(s1, { kind: "card-removed", id: "a" });
    expect(s2.cards.map((c) => c.id)).toEqual(["b"]);
  });

  it("missing id is a no-op (version still bumps)", () => {
    const s1 = createKanban();
    const s2 = applyAction(s1, { kind: "card-removed", id: "ghost" });
    expect(s2.cards).toHaveLength(0);
    expect(s2.version).toBe(1);
  });
});

// ── Immutability invariants ──────────────────────────────────────────

describe("applyAction — immutability", () => {
  it("returns a NEW state object (not same ref)", () => {
    const s0 = createKanban();
    const s1 = applyAction(s0, { kind: "card-created", card: mkCard() });
    expect(s1).not.toBe(s0);
  });

  it("each apply increments version by exactly 1", () => {
    let s = createKanban();
    for (let i = 0; i < 5; i++) {
      s = applyAction(s, { kind: "card-created", card: mkCard({ id: `id-${i}` }) });
    }
    expect(s.version).toBe(5);
  });

  it("returned state, cards array, and each card are frozen", () => {
    const s = applyActions(createKanban(), [
      { kind: "card-created", card: mkCard() },
      { kind: "comment-added", cardId: "c1", comment: mkComment() },
    ]);
    expect(Object.isFrozen(s)).toBe(true);
    expect(Object.isFrozen(s.cards)).toBe(true);
    for (const c of s.cards) {
      expect(Object.isFrozen(c)).toBe(true);
      if (c.pendingComments) {
        expect(Object.isFrozen(c.pendingComments)).toBe(true);
        for (const cm of c.pendingComments) expect(Object.isFrozen(cm)).toBe(true);
      }
    }
  });

  it("does not mutate the prior state", () => {
    const s0 = createKanban();
    const s1 = applyAction(s0, { kind: "card-created", card: mkCard() });
    expect(s0.cards).toHaveLength(0);
    expect(s0.version).toBe(0);
    expect(s1.cards).toHaveLength(1);
  });
});

// ── applyActions folds ───────────────────────────────────────────────

describe("applyActions", () => {
  it("folds a sequence in order", () => {
    const actions: KanbanAction[] = [
      { kind: "card-created", card: mkCard({ id: "a", lane: "backlog" }) },
      { kind: "card-moved", id: "a", toLane: "planning", ts: 100 },
      { kind: "card-moved", id: "a", toLane: "active", ts: 200 },
      { kind: "card-progress", id: "a", pct: 50, ts: 300 },
      { kind: "card-moved", id: "a", toLane: "done", ts: 400 },
    ];
    const final = applyActions(createKanban(), actions);
    const c = cardById(final, "a");
    expect(c?.lane).toBe("done");
    expect(c?.progressPct).toBe(50);
    expect(c?.lastEventAt).toBe(400);
    expect(final.version).toBe(actions.length);
  });

  it("empty list returns identical state", () => {
    const s0 = createKanban();
    const s1 = applyActions(s0, []);
    expect(s1).toBe(s0);
  });
});

// ── Query helpers ────────────────────────────────────────────────────

describe("cardsInLane", () => {
  it("returns only cards in the requested lane, in insertion order", () => {
    const s = applyActions(createKanban(), [
      { kind: "card-created", card: mkCard({ id: "a", lane: "active" }) },
      { kind: "card-created", card: mkCard({ id: "b", lane: "backlog" }) },
      { kind: "card-created", card: mkCard({ id: "c", lane: "active" }) },
    ]);
    expect(cardsInLane(s, "active").map((x) => x.id)).toEqual(["a", "c"]);
    expect(cardsInLane(s, "backlog").map((x) => x.id)).toEqual(["b"]);
    expect(cardsInLane(s, "done")).toEqual([]);
  });
});

describe("cardById", () => {
  it("returns the card or null", () => {
    const s = applyAction(createKanban(), { kind: "card-created", card: mkCard({ id: "x" }) });
    expect(cardById(s, "x")?.id).toBe("x");
    expect(cardById(s, "missing")).toBeNull();
  });
});

describe("laneCounts", () => {
  it("returns zero-filled counts when empty", () => {
    const counts = laneCounts(createKanban());
    for (const l of LANES) expect(counts[l]).toBe(0);
  });

  it("counts cards per lane", () => {
    const s = applyActions(createKanban(), [
      { kind: "card-created", card: mkCard({ id: "1", lane: "backlog" }) },
      { kind: "card-created", card: mkCard({ id: "2", lane: "backlog" }) },
      { kind: "card-created", card: mkCard({ id: "3", lane: "active" }) },
      { kind: "card-created", card: mkCard({ id: "4", lane: "done" }) },
      { kind: "card-created", card: mkCard({ id: "5", lane: "failed" }) },
    ]);
    const counts = laneCounts(s);
    expect(counts.backlog).toBe(2);
    expect(counts.planning).toBe(0);
    expect(counts.active).toBe(1);
    expect(counts.verifying).toBe(0);
    expect(counts.done).toBe(1);
    expect(counts.failed).toBe(1);
  });
});

describe("blockingComments", () => {
  it("returns only UNresolved comments across all cards", () => {
    const s = applyActions(createKanban(), [
      { kind: "card-created", card: mkCard({ id: "a" }) },
      { kind: "card-created", card: mkCard({ id: "b" }) },
      { kind: "comment-added", cardId: "a", comment: mkComment({ id: "x", body: "blocker" }) },
      { kind: "comment-added", cardId: "a", comment: mkComment({ id: "y", body: "ok" }) },
      { kind: "comment-added", cardId: "b", comment: mkComment({ id: "z", body: "also blocker" }) },
      { kind: "comment-resolved", cardId: "a", commentId: "y", ts: 9000 },
    ]);
    const blockers = blockingComments(s);
    expect(blockers.map((b) => b.comment.id).sort()).toEqual(["x", "z"]);
    for (const b of blockers) expect(b.comment.resolved).toBe(false);
  });

  it("returns empty when no comments exist", () => {
    expect(blockingComments(createKanban())).toEqual([]);
  });
});

describe("throughput", () => {
  it("counts moved/completed/failed since timestamp", () => {
    const s = applyActions(createKanban(), [
      { kind: "card-created", card: mkCard({ id: "a", lane: "done", lastEventAt: 100 }) },
      { kind: "card-created", card: mkCard({ id: "b", lane: "done", lastEventAt: 500 }) },
      { kind: "card-created", card: mkCard({ id: "c", lane: "failed", lastEventAt: 600 }) },
      { kind: "card-created", card: mkCard({ id: "d", lane: "active", lastEventAt: 700 }) },
    ]);
    const t = throughput(s, 400);
    expect(t.moved).toBe(3);
    expect(t.completed).toBe(1);
    expect(t.failed).toBe(1);
  });

  it("threshold is inclusive", () => {
    const s = applyAction(createKanban(), {
      kind: "card-created",
      card: mkCard({ id: "edge", lane: "done", lastEventAt: 1000 }),
    });
    expect(throughput(s, 1000).moved).toBe(1);
    expect(throughput(s, 1001).moved).toBe(0);
  });
});

// ── Renderers ────────────────────────────────────────────────────────

describe("renderTextBoard", () => {
  it("does not crash on empty state", () => {
    const out = renderTextBoard(createKanban());
    expect(typeof out).toBe("string");
    expect(out).toContain("BACKLOG");
    expect(out).toContain("PLANNING");
    expect(out).toContain("ACTIVE");
    expect(out).toContain("VERIFYING");
    expect(out).toContain("DONE");
    expect(out).toContain("FAILED");
    expect(out).toContain("(empty)");
  });

  it("does not crash on a state with many cards", () => {
    const actions: KanbanAction[] = [];
    for (let i = 0; i < 50; i++) {
      const lane = LANES[i % LANES.length];
      if (!lane) continue;
      actions.push({
        kind: "card-created",
        card: mkCard({ id: `c-${i}`, label: `task-${i}-with-a-fairly-long-label`, lane }),
      });
    }
    const s = applyActions(createKanban(), actions);
    const out = renderTextBoard(s);
    expect(typeof out).toBe("string");
    expect(out.length).toBeGreaterThan(0);
    // Counts row appears.
    expect(out).toMatch(/\(\d+\)/);
  });

  it("includes a per-lane count row", () => {
    const s = applyAction(createKanban(), {
      kind: "card-created",
      card: mkCard({ lane: "active" }),
    });
    const out = renderTextBoard(s);
    expect(out).toMatch(/\(1\)/);
  });
});

describe("renderMarkdownBoard", () => {
  it("is grep-friendly: contains predictable headings and bullet markers", () => {
    const s = applyActions(createKanban(), [
      { kind: "card-created", card: mkCard({ id: "a", label: "A | with pipe" }) },
      { kind: "card-created", card: mkCard({ id: "b", lane: "active" }) },
      { kind: "comment-added", cardId: "a", comment: mkComment({ body: "bad | here" }) },
    ]);
    const md = renderMarkdownBoard(s);
    expect(md).toContain("# Kanban Board");
    expect(md).toContain("## Lane Counts");
    expect(md).toContain("## Blocking Comments: 1");
    // Pipes inside cells must be escaped so the table stays parseable.
    expect(md).toContain("A \\| with pipe");
    expect(md).toContain("bad \\| here");
    // Lane count rows present for all 6 lanes.
    for (const l of LANES) expect(md).toContain(`- ${l}: `);
  });

  it("is deterministic: same state -> identical output", () => {
    const actions: KanbanAction[] = [
      { kind: "card-created", card: mkCard({ id: "z", lane: "done" }) },
      { kind: "card-created", card: mkCard({ id: "a", lane: "active" }) },
      { kind: "card-created", card: mkCard({ id: "m", lane: "backlog" }) },
    ];
    const out1 = renderMarkdownBoard(applyActions(createKanban(), actions));
    const out2 = renderMarkdownBoard(applyActions(createKanban(), actions));
    expect(out1).toBe(out2);
  });

  it("sorts cards by lane index then id", () => {
    const s = applyActions(createKanban(), [
      { kind: "card-created", card: mkCard({ id: "z", lane: "done" }) },
      { kind: "card-created", card: mkCard({ id: "a", lane: "active" }) },
      { kind: "card-created", card: mkCard({ id: "b", lane: "active" }) },
      { kind: "card-created", card: mkCard({ id: "y", lane: "backlog" }) },
    ]);
    const md = renderMarkdownBoard(s);
    // backlog "y" before active "a" before active "b" before done "z".
    const yi = md.indexOf("| y |");
    const ai = md.indexOf("| a |");
    const bi = md.indexOf("| b |");
    const zi = md.indexOf("| z |");
    expect(yi).toBeGreaterThan(0);
    expect(yi).toBeLessThan(ai);
    expect(ai).toBeLessThan(bi);
    expect(bi).toBeLessThan(zi);
  });
});

describe("exportJson", () => {
  it("round-trips through JSON.parse", () => {
    const s = applyActions(createKanban(), [
      { kind: "card-created", card: mkCard({ id: "a" }) },
      { kind: "comment-added", cardId: "a", comment: mkComment() },
    ]);
    const json = exportJson(s);
    const parsed = JSON.parse(json) as { version: number; cards: { id: string }[] };
    expect(parsed.version).toBe(s.version);
    expect(parsed.cards).toHaveLength(1);
    expect(parsed.cards[0]?.id).toBe("a");
  });

  it("represents cards with no comments as empty array", () => {
    const s = applyAction(createKanban(), { kind: "card-created", card: mkCard() });
    const parsed = JSON.parse(exportJson(s)) as {
      cards: { pendingComments: unknown[] }[];
    };
    expect(parsed.cards[0]?.pendingComments).toEqual([]);
  });
});

// ── QB#3 honest: bad inputs never throw ──────────────────────────────

describe("QB#3 honest", () => {
  it("applyAction never throws on missing-card actions", () => {
    const s = createKanban();
    expect(() =>
      applyAction(s, { kind: "card-moved", id: "ghost", toLane: "active", ts: 1 }),
    ).not.toThrow();
    expect(() =>
      applyAction(s, { kind: "card-progress", id: "ghost", pct: 50, ts: 1 }),
    ).not.toThrow();
    expect(() =>
      applyAction(s, { kind: "card-status", id: "ghost", status: "running", ts: 1 }),
    ).not.toThrow();
    expect(() =>
      applyAction(s, { kind: "comment-added", cardId: "ghost", comment: mkComment() }),
    ).not.toThrow();
    expect(() =>
      applyAction(s, { kind: "comment-resolved", cardId: "ghost", commentId: "x", ts: 1 }),
    ).not.toThrow();
    expect(() => applyAction(s, { kind: "card-removed", id: "ghost" })).not.toThrow();
  });

  it("invalid lane on card-moved is a no-op", () => {
    const s1 = applyAction(createKanban(), { kind: "card-created", card: mkCard() });
    // Cast through unknown to bypass TS — simulating a runtime corruption.
    const bad = { kind: "card-moved", id: "c1", toLane: "invalid-lane", ts: 1 } as unknown as KanbanAction;
    const s2 = applyAction(s1, bad);
    expect(cardById(s2, "c1")?.lane).toBe("backlog");
  });
});
