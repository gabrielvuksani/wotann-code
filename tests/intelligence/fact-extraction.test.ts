/**
 * Tests for fact-extraction (mem0 port).
 *
 * Coverage:
 *  1. Heuristic path extracts "I prefer X" pattern.
 *  2. Heuristic path extracts "we decided X" pattern.
 *  3. Heuristic deduplicates identical triples within a turn.
 *  4. LLM path parses well-formed JSON output.
 *  5. LLM path returns ok:false on bad JSON output (honest failure).
 *  6. dedupeFacts collapses across turns.
 *  7. Empty turn (no user/assistant) returns ok:true with []
 */

import { describe, expect, it } from "vitest";
import {
  extractFacts,
  dedupeFacts,
  buildExtractionPrompt,
  type AtomicFact,
  type LlmCall,
} from "../../src/intelligence/fact-extraction.js";

describe("fact-extraction (heuristic path)", () => {
  it("extracts 'I prefer X' from a user turn", async () => {
    const result = await extractFacts({
      turnId: "t1",
      user: "I prefer TypeScript over JavaScript.",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const f = result.facts.find((x) => x.subject === "user" && x.predicate === "prefer");
    expect(f).toBeDefined();
    expect(f?.object.toLowerCase()).toContain("typescript");
    expect(f?.extractedBy).toBe("heuristic");
    expect(f?.source).toBe("t1");
  });

  it("extracts 'we decided' from an assistant turn", async () => {
    const result = await extractFacts({
      turnId: "t2",
      assistant: "OK, we decided to use Postgres for storage.",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const f = result.facts.find((x) => x.subject === "team");
    expect(f).toBeDefined();
    expect(f?.predicate).toBe("decided");
    expect(f?.object.toLowerCase()).toContain("postgres");
  });

  it("deduplicates repeated triples within one turn", async () => {
    const result = await extractFacts({
      turnId: "t3",
      user: "I prefer Vim. I prefer Vim. I prefer Vim.",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const vimFacts = result.facts.filter((x) => x.object.toLowerCase().includes("vim"));
    expect(vimFacts.length).toBe(1);
  });

  it("returns ok:true with [] when no patterns match", async () => {
    const result = await extractFacts({ turnId: "t4", user: "Hello there!" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.facts.length).toBe(0);
  });

  it("returns ok:true with [] when no user or assistant text supplied", async () => {
    const result = await extractFacts({ turnId: "t5" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.facts.length).toBe(0);
  });
});

describe("fact-extraction (llm path)", () => {
  it("parses well-formed JSON triples from the LLM", async () => {
    const llm: LlmCall = async () =>
      JSON.stringify([
        { subject: "Alice", predicate: "owns", object: "a cat" },
        { subject: "Bob", predicate: "lives in", object: "Tokyo" },
      ]);
    const result = await extractFacts({ turnId: "t-llm", user: "Alice has a cat. Bob is in Tokyo." }, { llm });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.facts.length).toBe(2);
    expect(result.facts[0]?.extractedBy).toBe("llm");
    expect(result.facts[0]?.confidence).toBe(0.85);
    expect(result.facts[0]?.source).toBe("t-llm");
  });

  it("returns ok:false when the LLM emits non-JSON", async () => {
    const llm: LlmCall = async () => "this is not JSON at all";
    const result = await extractFacts({ turnId: "t-bad", user: "anything" }, { llm });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("no JSON array found");
    expect(result.hint).toBeDefined();
  });

  it("returns ok:false when the LLM throws", async () => {
    const llm: LlmCall = async () => {
      throw new Error("network down");
    };
    const result = await extractFacts({ turnId: "t-throw", user: "anything" }, { llm });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("network down");
  });

  it("respects maxFacts cap", async () => {
    const llm: LlmCall = async () =>
      JSON.stringify(
        Array.from({ length: 100 }, (_, i) => ({
          subject: `s${i}`,
          predicate: "is",
          object: `o${i}`,
        })),
      );
    const result = await extractFacts({ turnId: "t-cap", user: "x" }, { llm, maxFacts: 3 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.facts.length).toBe(3);
  });
});

describe("fact-extraction utilities", () => {
  it("dedupeFacts collapses cross-turn duplicates", () => {
    const facts: AtomicFact[] = [
      { subject: "user", predicate: "prefer", object: "vim", source: "t1", extractedBy: "heuristic", confidence: 0.6 },
      { subject: "user", predicate: "prefer", object: "vim", source: "t2", extractedBy: "heuristic", confidence: 0.6 },
      { subject: "user", predicate: "prefer", object: "emacs", source: "t3", extractedBy: "heuristic", confidence: 0.6 },
    ];
    const out = dedupeFacts(facts);
    expect(out.length).toBe(2);
    expect(out[0]?.source).toBe("t1");
  });

  it("buildExtractionPrompt produces a prompt that mentions the schema", () => {
    const p = buildExtractionPrompt("hello world");
    expect(p).toContain("subject");
    expect(p).toContain("predicate");
    expect(p).toContain("object");
    expect(p).toContain("hello world");
  });
});
