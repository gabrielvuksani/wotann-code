/**
 * domain-router tests — keyword routing + LLM tiebreak.
 */

import { describe, it, expect } from "vitest";
import {
  classify,
  toolsFor,
  listDomains,
  getDomain,
  type DomainTiebreaker,
} from "../../../src/intelligence/research-loops/domain-router.js";

describe("listDomains + getDomain", () => {
  it("lists exactly 4 domains", () => {
    const ids = listDomains().map((d) => d.id).sort();
    expect(ids).toEqual(["coding", "finance", "general", "science"]);
  });
  it("each domain has tools and description", () => {
    for (const dom of listDomains()) {
      expect(dom.description.length).toBeGreaterThan(10);
      expect(dom.tools.length).toBeGreaterThan(0);
    }
  });
  it("getDomain('finance') description forbids trading advice", () => {
    expect(getDomain("finance").description.toLowerCase()).toMatch(/never.*trading|never.*advice/);
  });
});

describe("classify — heuristics", () => {
  it("empty query → general w/ confidence 0", async () => {
    const c = await classify("   ");
    expect(c.domain).toBe("general");
    expect(c.confidence).toBe(0);
    expect(c.reason).toBe("default");
  });
  it("rejects non-string", async () => {
    // @ts-expect-error fuzz
    await expect(classify(42)).rejects.toThrow(/string/);
  });
  it("clearly-coding query → coding", async () => {
    const c = await classify("how do I refactor a typescript class");
    expect(c.domain).toBe("coding");
    expect(c.hits.length).toBeGreaterThan(0);
    expect(c.reason).toBe("keyword-match");
  });
  it("clearly-finance query → finance", async () => {
    const c = await classify("summarize the 10-K filing balance sheet");
    expect(c.domain).toBe("finance");
  });
  it("clearly-science query → science", async () => {
    const c = await classify("find arxiv paper with citation about p-value methodology");
    expect(c.domain).toBe("science");
  });
  it("no-match query → general default", async () => {
    const c = await classify("what is the capital of France");
    expect(c.domain).toBe("general");
    expect(c.reason).toBe("default");
  });
  it("ambiguous query with tied top scores triggers tiebreaker", async () => {
    const tiebreaker: DomainTiebreaker = async ({ candidates }) => {
      // Pick "coding" if available else first.
      return candidates.includes("coding") ? "coding" : (candidates[0] ?? "general");
    };
    // "code" → coding hit; "paper" → science hit. Tied 1-1.
    const c = await classify("write code that explains the paper", { tiebreaker });
    expect(c.reason).toBe("llm-tiebreak");
    expect(c.domain).toBe("coding");
  });
  it("confidence is clamped to [0,1]", async () => {
    // Lots of coding keywords → many hits, but we clamp at 1.
    const c = await classify(
      "code function class method debug refactor typescript javascript python rust compile import module algorithm lint build regex bug git",
    );
    expect(c.confidence).toBe(1);
  });
});

describe("toolsFor", () => {
  it("returns coding tools for coding query", async () => {
    const t = await toolsFor("debug a python class");
    expect(t).toContain("code-search");
  });
  it("returns finance public-data tools (no trading)", async () => {
    const t = await toolsFor("summarize a 10-Q earnings call");
    expect(t).toContain("filing-fetch");
    expect(t).not.toContain("trade");
    expect(t).not.toContain("portfolio");
  });
  it("returns general tools for off-topic query", async () => {
    const t = await toolsFor("what is the capital of France");
    expect(t).toContain("web-search");
  });
});
