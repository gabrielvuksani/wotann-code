/**
 * Tests for Mem0Extractor (`src/memory/mem0-extractor.ts`).
 *
 * Coverage:
 *  1. Honest fallback when no LLM is configured — returns
 *     {ok:false, error:"no provider configured"}, NEVER silent empty.
 *  2. Successful extraction parses JSON array → frozen facts.
 *  3. Tolerates ```json fences.
 *  4. Returns {ok:false, error:"..."} when LLM throws.
 *  5. Returns {ok:false} when LLM emits non-JSON.
 *  6. Caps facts at maxFactsPerTurn.
 *  7. Entities attached when attachEntities=true (default).
 *  8. Facts are frozen + carry sourceTurn + timestamp.
 */

import { describe, expect, it } from "vitest";

import {
  Mem0Extractor,
  createMem0Extractor,
  mem0Extract,
  type Mem0ExtractInput,
} from "../../src/memory/mem0-extractor.js";

const INPUT: Mem0ExtractInput = {
  userMessage: "Book me a flight to Reykjavik on May 4.",
  assistantMessage: "I have booked your flight to Reykjavik on 2026-05-04 at 08:15.",
  currentFacts: [],
  sourceTurn: 7,
  now: () => 1_700_000_000_000,
};

describe("Mem0Extractor", () => {
  it("honest fallback — no LLM configured returns {ok:false, error:'no provider configured'}", async () => {
    const x = new Mem0Extractor();
    const r = await x.extract(INPUT);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("no provider configured");
  });

  it("parses a JSON array of fact strings into frozen Mem0V3Facts", async () => {
    const llm = async () =>
      JSON.stringify([
        "User booked a flight to Reykjavik on 2026-05-04.",
        "Departure time is 08:15.",
      ]);
    const x = new Mem0Extractor({ llm });
    const r = await x.extract(INPUT);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.facts.length).toBe(2);
    expect(r.facts[0]?.text).toContain("Reykjavik");
    expect(r.facts[0]?.sourceTurn).toBe(7);
    expect(r.facts[0]?.timestamp).toBe(1_700_000_000_000);
    expect(Object.isFrozen(r.facts)).toBe(true);
    expect(Object.isFrozen(r.facts[0])).toBe(true);
  });

  it("tolerates ```json fences and trailing prose", async () => {
    const llm = async () => '```json\n["fact one", "fact two"]\n```\n(end of output)';
    const x = new Mem0Extractor({ llm });
    const r = await x.extract(INPUT);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.facts.map((f) => f.text)).toEqual(["fact one", "fact two"]);
  });

  it("returns honest error when the LLM throws", async () => {
    const llm = async () => {
      throw new Error("network down");
    };
    const x = new Mem0Extractor({ llm });
    const r = await x.extract(INPUT);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("network down");
  });

  it("returns honest error on non-JSON output", async () => {
    const llm = async () => "I cannot do that, but here is a thought.";
    const x = new Mem0Extractor({ llm });
    const r = await x.extract(INPUT);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/not parseable/i);
  });

  it("caps facts at maxFactsPerTurn", async () => {
    const many = JSON.stringify(Array.from({ length: 25 }, (_, i) => `fact ${i}`));
    const x = new Mem0Extractor({ llm: async () => many, maxFactsPerTurn: 5 });
    const r = await x.extract(INPUT);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.facts.length).toBe(5);
  });

  it("attaches entity arrays when attachEntities=true (default)", async () => {
    const llm = async () => JSON.stringify(["User booked flight to Reykjavik on v2.0."]);
    const x = createMem0Extractor({ llm });
    const r = await x.extract(INPUT);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const entities = r.facts[0]?.entities ?? [];
    expect(entities.some((e) => e.includes("Reykjavik"))).toBe(true);
  });

  it("mem0Extract one-shot helper works", async () => {
    const llm = async () => JSON.stringify(["one"]);
    const r = await mem0Extract(INPUT, { llm });
    expect(r.ok).toBe(true);
  });
});
