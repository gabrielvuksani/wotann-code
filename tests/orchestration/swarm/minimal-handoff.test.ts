import { describe, it, expect } from "vitest";
import {
  handoff,
  chainHandoffs,
  type SwarmAgent,
} from "../../../src/orchestration/swarm/minimal-handoff.js";

const upper: SwarmAgent<string, string> = {
  id: "upper",
  instructions: "uppercase the input",
  handler: (s) => s.toUpperCase(),
};

const exclaim: SwarmAgent<string, string> = {
  id: "exclaim",
  instructions: "add an exclamation",
  handler: (s) => `${s}!`,
};

const broken: SwarmAgent<string, string> = {
  id: "broken",
  instructions: "always throws",
  handler: () => {
    throw new Error("boom");
  },
};

describe("swarm minimal-handoff", () => {
  it("hands off and returns ok envelope on success", async () => {
    const out = await handoff(upper, exclaim, "hi");
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.from).toBe("upper");
      expect(out.to).toBe("exclaim");
      expect(out.result).toBe("hi!");
    }
  });

  it("rejects self-handoff with a clear error", async () => {
    const out = await handoff(upper, upper, "hi");
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error).toMatch(/self-handoff/i);
      expect(out.from).toBe("upper");
      expect(out.to).toBe("upper");
    }
  });

  it("captures handler throws as ok:false (never rejects)", async () => {
    const out = await handoff(upper, broken, "hi");
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error).toBe("boom");
      expect(out.to).toBe("broken");
    }
  });

  it("chainHandoffs threads context through agents", async () => {
    const out = await chainHandoffs([upper, exclaim], "hi");
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.result).toBe("hi!");
    }
  });

  it("chainHandoffs runs A -> B -> C end-to-end", async () => {
    const exclaim2: SwarmAgent<string, string> = {
      id: "exclaim2",
      instructions: "add another exclamation",
      handler: (s) => `${s}!`,
    };
    const out = await chainHandoffs([upper, exclaim, exclaim2], "hi");
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.result).toBe("hi!!");
    }
  });

  it("chainHandoffs short-circuits on the first failure", async () => {
    const out = await chainHandoffs([upper, broken, exclaim], "hi");
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error).toBe("boom");
    }
  });

  it("chainHandoffs rejects fewer than 2 agents", async () => {
    const out = await chainHandoffs<string>([upper], "hi");
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error).toMatch(/at least 2/);
    }
  });
});
