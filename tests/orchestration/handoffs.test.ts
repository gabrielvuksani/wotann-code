import { describe, it, expect } from "vitest";
import {
  createRegistry,
  registerAgent,
  removeAgent,
  listAgentIds,
  executeHandoff,
  dropToolMessages,
  lastN,
  type HandoffAgent,
  type HandoffRequest,
  type HandoffMessage,
} from "../../src/orchestration/handoffs.js";

const baseAgent: HandoffAgent<string, string> = {
  id: "writer",
  description: "writes prose",
  handler: (payload, history, reason) =>
    `[${reason.category}] ${payload}|h=${history.length}`,
};

const echoAgent: HandoffAgent<string, string> = {
  id: "echo",
  description: "echoes back",
  handler: (payload) => payload,
};

function req(
  overrides: Partial<HandoffRequest<string>> = {},
): HandoffRequest<string> {
  return {
    fromAgentId: "router",
    toAgentId: "writer",
    reason: { category: "specialist", summary: "needs prose" },
    payload: "hi",
    history: [],
    correlationId: "c1",
    ...overrides,
  };
}

describe("handoffs registry", () => {
  it("creates a fresh registry from a list", () => {
    const r = createRegistry([baseAgent, echoAgent]);
    expect(listAgentIds(r)).toEqual(["writer", "echo"]);
  });

  it("rejects duplicate ids in createRegistry", () => {
    expect(() => createRegistry([baseAgent, baseAgent])).toThrow(/duplicate/i);
  });

  it("returns a NEW registry from registerAgent (immutability)", () => {
    const r1 = createRegistry([baseAgent]);
    const r2 = registerAgent(r1, echoAgent);
    expect(r1).not.toBe(r2);
    expect(listAgentIds(r1)).toEqual(["writer"]);
    expect(listAgentIds(r2)).toEqual(["writer", "echo"]);
  });

  it("rejects re-registering an existing id", () => {
    const r = createRegistry([baseAgent]);
    expect(() => registerAgent(r, baseAgent)).toThrow(/already/i);
  });

  it("removeAgent on missing id is a no-op (same reference)", () => {
    const r = createRegistry([baseAgent]);
    const r2 = removeAgent(r, "missing");
    expect(r2).toBe(r);
  });

  it("removeAgent returns a NEW registry without the agent", () => {
    const r1 = createRegistry([baseAgent, echoAgent]);
    const r2 = removeAgent(r1, "echo");
    expect(listAgentIds(r1)).toEqual(["writer", "echo"]);
    expect(listAgentIds(r2)).toEqual(["writer"]);
  });
});

describe("executeHandoff", () => {
  it("returns ok=true with the handler's result", async () => {
    const r = createRegistry([baseAgent]);
    const out = await executeHandoff<string, string>(r, req(), {
      now: () => 100,
    });
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.result).toBe("[specialist] hi|h=0");
      expect(out.toAgentId).toBe("writer");
      expect(out.correlationId).toBe("c1");
    }
  });

  it("returns ok=false on unknown target", async () => {
    const r = createRegistry([baseAgent]);
    const out = await executeHandoff(r, req({ toAgentId: "ghost" }));
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toMatch(/unknown/i);
  });

  it("rejects self-handoff", async () => {
    const r = createRegistry([baseAgent]);
    const out = await executeHandoff(
      r,
      req({ fromAgentId: "writer", toAgentId: "writer" }),
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toMatch(/self-handoff/i);
  });

  it("captures thrown handlers as ok=false envelope", async () => {
    const angry: HandoffAgent<string, string> = {
      id: "angry",
      description: "throws",
      handler: () => {
        throw new Error("nope");
      },
    };
    const r = createRegistry([angry]);
    const out = await executeHandoff(r, req({ toAgentId: "angry" }));
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toBe("nope");
  });

  it("invokes the input filter before the handler", async () => {
    const filter: HandoffAgent<string, string> = {
      id: "filter",
      description: "uses filter",
      handler: (_p, history) => `len=${history.length}`,
      inputFilter: (h) => h.slice(-1),
    };
    const r = createRegistry([filter]);
    const history: HandoffMessage[] = [
      { role: "user", content: "a" },
      { role: "assistant", content: "b" },
      { role: "user", content: "c" },
    ];
    const out = await executeHandoff<string, string>(
      r,
      req({ toAgentId: "filter", history }),
    );
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.result).toBe("len=1");
  });

  it("invokes the observer with filtered history", async () => {
    const observed: { count: number } = { count: 0 };
    const r = createRegistry([baseAgent]);
    await executeHandoff(r, req(), {
      observer: () => {
        observed.count += 1;
      },
    });
    expect(observed.count).toBe(1);
  });

  it("swallows observer errors so the handoff still completes", async () => {
    const r = createRegistry([baseAgent]);
    const out = await executeHandoff(r, req(), {
      observer: () => {
        throw new Error("observer crash");
      },
    });
    expect(out.ok).toBe(true);
  });
});

describe("filter helpers", () => {
  it("dropToolMessages removes role=tool entries", () => {
    const input: HandoffMessage[] = [
      { role: "user", content: "u" },
      { role: "tool", content: "t" },
      { role: "assistant", content: "a" },
    ];
    expect(dropToolMessages(input)).toEqual([
      { role: "user", content: "u" },
      { role: "assistant", content: "a" },
    ]);
  });

  it("lastN returns the last n messages", () => {
    const input: HandoffMessage[] = [
      { role: "user", content: "1" },
      { role: "user", content: "2" },
      { role: "user", content: "3" },
    ];
    expect(lastN(2)(input)).toEqual([
      { role: "user", content: "2" },
      { role: "user", content: "3" },
    ]);
  });

  it("lastN returns input unchanged when n >= length", () => {
    const input: HandoffMessage[] = [{ role: "user", content: "1" }];
    expect(lastN(5)(input)).toBe(input);
  });

  it("lastN throws on negative n", () => {
    expect(() => lastN(-1)).toThrow();
  });
});
