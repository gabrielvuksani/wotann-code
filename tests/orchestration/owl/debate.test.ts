import { describe, it, expect } from "vitest";
import {
  runDebate,
  type Debater,
  type DebateTranscriptEntry,
} from "../../../src/orchestration/owl/debate.js";

const dPro: Debater = { id: "pro", stance: "for" };
const dCon: Debater = { id: "con", stance: "against" };
const dMod: Debater = { id: "moderate", stance: "balanced" };

describe("OWL debate", () => {
  it("runs a 2-debater debate with the fixture LLM", async () => {
    const out = await runDebate([dPro, dCon], "Should we adopt X?", {
      rebuttalTurns: 1,
    });
    // 1 opening + 1 rebuttal = 2 rounds, 2 debaters = 4 entries.
    expect(out.transcript.length).toBe(4);
    expect(out.consensus).toMatch(/Should we adopt X/);
  });

  it("supports 3 debaters", async () => {
    const out = await runDebate([dPro, dCon, dMod], "Q?", { rebuttalTurns: 1 });
    expect(out.transcript.length).toBe(6); // 2 rounds * 3 debaters
  });

  it("rejects fewer than 2 debaters", async () => {
    await expect(runDebate([dPro], "q")).rejects.toThrow(/2-3 debaters/);
  });

  it("rejects more than 3 debaters", async () => {
    await expect(
      runDebate([dPro, dCon, dMod, { id: "x", stance: "x" }], "q"),
    ).rejects.toThrow(/2-3 debaters/);
  });

  it("rejects rebuttalTurns < 1", async () => {
    await expect(
      runDebate([dPro, dCon], "q", { rebuttalTurns: 0 }),
    ).rejects.toThrow(/rebuttalTurns/);
  });

  it("uses caller-supplied LLM when present", async () => {
    const calls: string[] = [];
    const llm = (prompt: string) => {
      calls.push(prompt);
      return `text:${calls.length}`;
    };
    const customPro: Debater = { ...dPro, llm };
    const out = await runDebate([customPro, dCon], "Q?", { rebuttalTurns: 1 });
    expect(calls.length).toBe(2); // pro speaks twice
    expect(out.transcript.some((t) => t.text.startsWith("text:"))).toBe(true);
  });

  it("uses caller-supplied judge", async () => {
    const judge = (
      _q: string,
      transcript: readonly DebateTranscriptEntry[],
    ) => ({
      consensus: `judged-${transcript.length}`,
      dissents: [],
    });
    const out = await runDebate([dPro, dCon], "Q?", {
      rebuttalTurns: 1,
      judge,
    });
    expect(out.consensus).toBe("judged-4");
  });
});
