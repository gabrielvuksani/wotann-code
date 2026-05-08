import { describe, expect, it } from "vitest";
import {
  defaultCompoundCheck,
  dualConfidenceSearch,
  iterDrag,
  iterDragNodes,
  recursivelyDecompose,
  rephraseQuery,
  type Hit,
} from "../../src/intelligence/research-strategies.js";

const hit = (url: string, title?: string): Hit => ({
  url,
  ...(title ? { title } : {}),
});

describe("research-strategies / rephraseQuery", () => {
  it("rewrites how-to questions into noun-phrase form", () => {
    expect(rephraseQuery("How do I optimize Postgres?")).toMatch(/best practices/);
    expect(rephraseQuery("how to write a JIT compiler?")).toMatch(/best practices/);
  });

  it("rewrites what-is questions", () => {
    expect(rephraseQuery("What is a vector database?")).toMatch(/definition of/);
  });

  it("rewrites why questions", () => {
    expect(rephraseQuery("Why does TLS handshake take so long?")).toMatch(/^reasons/);
  });

  it("strips conversational filler", () => {
    expect(rephraseQuery("tell me about react server components")).toBe(
      "react server components",
    );
  });
});

describe("research-strategies / dualConfidenceSearch", () => {
  it("returns confidence ≈ 1 when both passes return identical hits", async () => {
    const fixed = [hit("a"), hit("b"), hit("c")];
    const search = async () => fixed;
    const r = await dualConfidenceSearch("test", search);
    expect(r.confidence).toBeCloseTo(1, 5);
    expect(r.diverged).toBe(false);
    expect(r.overlap.length).toBe(3);
  });

  it("returns confidence near 0 when result sets are disjoint", async () => {
    const search = async (q: string) =>
      q === "test" ? [hit("a"), hit("b")] : [hit("x"), hit("y")];
    const r = await dualConfidenceSearch("test", search, {
      rephrase: () => "twin",
    });
    expect(r.confidence).toBe(0);
    expect(r.diverged).toBe(true);
  });

  it("computes Jaccard overlap correctly with partial agreement", async () => {
    const search = async (q: string) =>
      q === "test"
        ? [hit("a"), hit("b"), hit("c")]
        : [hit("b"), hit("c"), hit("d")];
    const r = await dualConfidenceSearch("test", search, {
      rephrase: () => "twin",
    });
    // Union: a,b,c,d (4); overlap: b,c (2); Jaccard = 2/4 = 0.5
    expect(r.confidence).toBeCloseTo(0.5);
    expect(r.diverged).toBe(false);
    expect(r.overlap.map((h) => h.url).sort()).toEqual(["b", "c"]);
  });

  it("respects hitsPerCall cap", async () => {
    const search = async () => Array.from({ length: 10 }, (_, i) => hit(`u${i}`));
    const r = await dualConfidenceSearch("q", search, {
      hitsPerCall: 3,
      rephrase: () => "twin",
    });
    expect(r.overlap.length).toBe(3);
  });

  it("uses the default rephraser when none supplied", async () => {
    const calls: string[] = [];
    const search = async (q: string) => {
      calls.push(q);
      return [hit("a")];
    };
    await dualConfidenceSearch("How do I write tests?", search);
    expect(calls.length).toBe(2);
    expect(calls[0]).toBe("How do I write tests?");
    expect(calls[1]).not.toBe(calls[0]);
  });
});

describe("research-strategies / defaultCompoundCheck", () => {
  it("flags 'and' / 'or' / semicolon questions", () => {
    expect(defaultCompoundCheck("how to install A and configure B?")).toBe(true);
    expect(defaultCompoundCheck("foo or bar?")).toBe(true);
    expect(defaultCompoundCheck("first thing; second thing")).toBe(true);
  });

  it("flags multi-interrogative questions", () => {
    expect(defaultCompoundCheck("what is X and how does it work?")).toBe(true);
  });

  it("flags very long questions", () => {
    const long = Array.from({ length: 30 }, () => "word").join(" ");
    expect(defaultCompoundCheck(long)).toBe(true);
  });

  it("returns false for atomic short questions", () => {
    expect(defaultCompoundCheck("How does TLS handshake work?")).toBe(false);
  });

  it("returns false on empty input", () => {
    expect(defaultCompoundCheck("")).toBe(false);
    expect(defaultCompoundCheck("   ")).toBe(false);
  });
});

describe("research-strategies / recursivelyDecompose", () => {
  it("returns atomic node when isCompound returns false", async () => {
    const decompose = async () => ["sub1", "sub2"];
    const r = await recursivelyDecompose("atomic question", decompose, {
      isCompound: () => false,
    });
    expect(r.children.length).toBe(0);
    expect(r.depth).toBe(0);
  });

  it("recurses through compound questions until atomic", async () => {
    const decompose = async (q: string) => {
      if (q === "root and stuff") return ["root", "stuff and more"];
      if (q === "stuff and more") return ["stuff", "more"];
      return [q];
    };
    const r = await recursivelyDecompose("root and stuff", decompose);
    expect(r.children.length).toBe(2);
    const second = r.children[1];
    expect(second?.children.length).toBe(2);
    expect(second?.children[0]?.text).toBe("stuff");
  });

  it("respects maxDepth", async () => {
    const decompose = async () => ["a and b", "c and d"];
    const r = await recursivelyDecompose("infinitely compound", decompose, {
      maxDepth: 1,
      isCompound: () => true,
    });
    expect(r.depth).toBe(0);
    expect(r.children.length).toBe(2);
    expect(r.children[0]?.children.length).toBe(0);
  });

  it("stops when decompose returns ≤1 child (no progress)", async () => {
    const decompose = async (q: string) => [q];
    const r = await recursivelyDecompose("root and stuff", decompose, {
      isCompound: () => true,
    });
    expect(r.children.length).toBe(0);
  });
});

describe("research-strategies / iterDrag", () => {
  const search = async (q: string): Promise<readonly Hit[]> => [
    hit(`${q}-doc-a`, `Doc A for ${q}`),
    hit(`${q}-doc-b`, `Doc B for ${q}`),
  ];
  const decompose = async (q: string) =>
    q === "root" ? ["sub1", "sub2"] : [];

  it("collects hits at each node and aggregates bottom-up", async () => {
    const root = await iterDrag("root", search, decompose, { maxDepth: 1 });
    expect(root.depth).toBe(0);
    expect(root.hits.length).toBe(2);
    expect(root.children.length).toBe(0); // "root" alone is atomic per defaultCompoundCheck

    // With a compound-shaped root, children DO populate.
    const compoundRoot = await iterDrag(
      "root and second",
      async (q) => [hit(`${q}-h`, `H for ${q}`)],
      async (q) => (q === "root and second" ? ["root", "second"] : []),
      { maxDepth: 1 },
    );
    expect(compoundRoot.children.length).toBe(2);
    expect(compoundRoot.aggregated).toMatch(/Q: root and second/);
    expect(compoundRoot.aggregated).toMatch(/Sub-answers:/);
  });

  it("respects maxDepth even on compound questions", async () => {
    const compoundDecompose = async () => ["a and b", "c and d"];
    const r = await iterDrag(
      "root and more",
      async () => [],
      compoundDecompose,
      { maxDepth: 0 },
    );
    expect(r.children.length).toBe(0);
  });

  it("dedupes hits by URL up to hitsPerNode", async () => {
    const dups: Hit[] = [hit("u1"), hit("u1"), hit("u2"), hit("u3"), hit("u4")];
    const dupSearch = async () => dups;
    const r = await iterDrag("solo question", dupSearch, async () => [], {
      hitsPerNode: 2,
      maxDepth: 0,
    });
    expect(r.hits.length).toBe(2);
    expect(r.hits[0]?.url).toBe("u1");
    expect(r.hits[1]?.url).toBe("u2");
  });

  it("uses custom aggregator when supplied", async () => {
    const aggregate = (q: string, hits: readonly Hit[]) =>
      `${q} :: ${hits.length} hits`;
    const r = await iterDrag(
      "single",
      async () => [hit("u1")],
      async () => [],
      { maxDepth: 0, aggregate },
    );
    expect(r.aggregated).toBe("single :: 1 hits");
  });

  it("iterDragNodes yields every node depth-first", async () => {
    // Force recursion at the second-level by giving it a compound shape.
    const root = await iterDrag(
      "root and second-branch and third-branch",
      async () => [hit("h")],
      async (q) =>
        q === "root and second-branch and third-branch"
          ? ["root", "second-branch and inner"]
          : q === "second-branch and inner"
            ? ["second-a", "second-b"]
            : [],
      { maxDepth: 2 },
    );
    const nodes = [...iterDragNodes(root)];
    const questions = nodes.map((n) => n.question);
    expect(questions[0]).toBe("root and second-branch and third-branch");
    expect(questions).toContain("second-a");
    expect(questions).toContain("second-b");
  });
});
