import { describe, expect, it } from "vitest";
import {
  rewindByMessages,
  rewindBySteps,
  turnCount,
  userMessageIndices,
} from "../../src/core/session-rewind.js";
import type { AgentMessage, SessionState } from "../../src/core/types.js";

function msg(
  role: AgentMessage["role"],
  content: string,
  extras: Partial<AgentMessage> = {},
): AgentMessage {
  return { role, content, ...extras };
}

function makeSession(messages: readonly AgentMessage[]): SessionState {
  let totalTokens = 0;
  let totalCost = 0;
  let toolCalls = 0;
  for (const m of messages) {
    totalTokens += m.tokensUsed ?? 0;
    totalCost += m.cost ?? 0;
    if (m.toolName) toolCalls += 1;
  }
  return {
    id: "test",
    startedAt: new Date(0),
    provider: "anthropic",
    model: "claude-sonnet-4-6",
    totalTokens,
    totalCost,
    toolCalls,
    messages,
    incognito: false,
  };
}

describe("session-rewind / userMessageIndices", () => {
  it("returns empty when no user messages", () => {
    expect(userMessageIndices([])).toEqual([]);
    expect(userMessageIndices([msg("system", "")])).toEqual([]);
  });

  it("indexes user-role messages only", () => {
    const m = [
      msg("system", "s"),
      msg("user", "u1"),
      msg("assistant", "a1"),
      msg("user", "u2"),
      msg("tool", "t", { toolName: "Read" }),
      msg("user", "u3"),
    ];
    expect(userMessageIndices(m)).toEqual([1, 3, 5]);
  });
});

describe("session-rewind / turnCount", () => {
  it("counts user-bounded turns", () => {
    const session = makeSession([
      msg("system", "s"),
      msg("user", "u1"),
      msg("assistant", "a1"),
      msg("user", "u2"),
    ]);
    expect(turnCount(session)).toBe(2);
  });

  it("returns 0 for an empty session", () => {
    expect(turnCount(makeSession([]))).toBe(0);
  });
});

describe("session-rewind / rewindByMessages", () => {
  it("is a no-op when n ≤ 0 or session is empty", () => {
    const session = makeSession([msg("user", "hi", { tokensUsed: 5 })]);
    expect(rewindByMessages(session, 0).changed).toBe(false);
    expect(rewindByMessages(session, -1).changed).toBe(false);
    expect(rewindByMessages(makeSession([]), 5).changed).toBe(false);
  });

  it("drops the last n messages and recomputes aggregates", () => {
    const session = makeSession([
      msg("user", "hi", { tokensUsed: 10, cost: 0.01 }),
      msg("assistant", "hello", { tokensUsed: 20, cost: 0.02 }),
      msg("tool", "result", { toolName: "Read", tokensUsed: 5, cost: 0.005 }),
    ]);
    expect(session.totalTokens).toBe(35);
    expect(session.toolCalls).toBe(1);

    const r = rewindByMessages(session, 2);
    expect(r.changed).toBe(true);
    expect(r.removed.length).toBe(2);
    expect(r.session.messages).toEqual([session.messages[0]]);
    expect(r.session.totalTokens).toBe(10);
    expect(r.session.totalCost).toBeCloseTo(0.01);
    expect(r.session.toolCalls).toBe(0);
  });

  it("clears every message when n ≥ length", () => {
    const session = makeSession([msg("user", "u"), msg("assistant", "a")]);
    const r = rewindByMessages(session, 99);
    expect(r.session.messages).toEqual([]);
    expect(r.session.totalTokens).toBe(0);
    expect(r.removed.length).toBe(2);
  });

  it("preserves immutability (returns new object)", () => {
    const session = makeSession([msg("user", "u"), msg("assistant", "a")]);
    const r = rewindByMessages(session, 1);
    expect(r.session).not.toBe(session);
    expect(session.messages.length).toBe(2); // original untouched
  });
});

describe("session-rewind / rewindBySteps", () => {
  it("is a no-op when n ≤ 0", () => {
    const session = makeSession([msg("user", "u")]);
    expect(rewindBySteps(session, 0).changed).toBe(false);
  });

  it("rewinds one turn including all assistant + tool messages", () => {
    const session = makeSession([
      msg("user", "u1", { tokensUsed: 5 }),
      msg("assistant", "a1", { tokensUsed: 10 }),
      msg("tool", "t1", { toolName: "Read", tokensUsed: 3 }),
      msg("user", "u2", { tokensUsed: 5 }),
      msg("assistant", "a2", { tokensUsed: 12 }),
    ]);
    const r = rewindBySteps(session, 1);
    expect(r.changed).toBe(true);
    expect(r.session.messages.length).toBe(3);
    expect(r.session.messages.map((m) => m.content)).toEqual(["u1", "a1", "t1"]);
    expect(r.removed.map((m) => m.content)).toEqual(["u2", "a2"]);
    expect(r.session.totalTokens).toBe(18);
    expect(r.session.toolCalls).toBe(1);
  });

  it("rewinds multiple turns at once", () => {
    const session = makeSession([
      msg("system", "s"),
      msg("user", "u1"),
      msg("assistant", "a1"),
      msg("user", "u2"),
      msg("assistant", "a2"),
      msg("user", "u3"),
      msg("assistant", "a3"),
    ]);
    const r = rewindBySteps(session, 2);
    expect(r.changed).toBe(true);
    expect(r.session.messages.map((m) => m.content)).toEqual(["s", "u1", "a1"]);
    expect(r.removed.map((m) => m.content)).toEqual(["u2", "a2", "u3", "a3"]);
  });

  it("clears every message when n ≥ user count", () => {
    const session = makeSession([
      msg("system", "s"),
      msg("user", "u1"),
      msg("assistant", "a1"),
    ]);
    const r = rewindBySteps(session, 5);
    expect(r.session.messages).toEqual([]);
    expect(r.removed.length).toBe(3);
  });

  it("falls back to clearing all messages when no user message present", () => {
    const session = makeSession([msg("system", "s"), msg("assistant", "a")]);
    const r = rewindBySteps(session, 1);
    expect(r.session.messages).toEqual([]);
    expect(r.removed.length).toBe(2);
  });
});
