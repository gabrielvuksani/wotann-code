import { describe, expect, it } from "vitest";
import {
  buildRaptorTree,
  defaultRaptorClusterer,
  searchRaptorTree,
  type RaptorDocument,
} from "../../src/memory/raptor.js";

const docs: readonly RaptorDocument[] = [
  { id: "cat", text: "cat kitten feline purr" },
  { id: "dog", text: "dog puppy canine bark" },
  { id: "typescript", text: "typescript compiler typecheck code" },
  { id: "vitest", text: "vitest test suite assertion code" },
];

function vectorFor(text: string): readonly number[] {
  const lower = text.toLowerCase();
  return [
    Number(/cat|kitten|feline|dog|puppy|canine|animal|purr|bark/.test(lower)),
    Number(/typescript|compiler|vitest|test|code|assertion|suite|typecheck/.test(lower)),
    lower.length / 100,
  ];
}

async function embed(texts: readonly string[]): Promise<readonly (readonly number[])[]> {
  return texts.map(vectorFor);
}

async function summarize(input: {
  readonly level: number;
  readonly childIds: readonly string[];
  readonly texts: readonly string[];
}): Promise<string> {
  return `L${input.level} ${input.childIds.join(",")}: ${input.texts.join(" | ")}`;
}

describe("RAPTOR hierarchical summarization", () => {
  it("builds recursive summary nodes with parent/child structure", async () => {
    const tree = await buildRaptorTree(docs, {
      embed,
      summarize,
      maxChildrenPerCluster: 2,
      similarityThreshold: 0.75,
    });

    expect(tree.leafIds).toEqual(["cat", "dog", "typescript", "vitest"]);
    expect(tree.maxLevel).toBeGreaterThanOrEqual(1);
    expect([...tree.nodes.values()].filter((node) => node.kind === "summary").length).toBeGreaterThan(0);
    const cat = tree.nodes.get("cat");
    expect(cat?.parentIds.length).toBe(1);
    const catParent = tree.nodes.get(cat?.parentIds[0] ?? "");
    expect(catParent?.childIds).toContain("cat");
    expect(catParent?.text).toContain("cat");
  });

  it("retrieves through summary roots into relevant leaves", async () => {
    const tree = await buildRaptorTree(docs, {
      embed,
      summarize,
      maxChildrenPerCluster: 2,
      similarityThreshold: 0.75,
    });

    const hits = await searchRaptorTree(tree, "compiler code test", {
      embedQuery: async (query) => vectorFor(query),
      topK: 4,
      branchFactor: 2,
      includeSummaries: false,
      includeLeaves: true,
    });

    expect(hits.map((hit) => hit.node.id)).toEqual(
      expect.arrayContaining(["typescript", "vitest"]),
    );
    expect(hits[0]?.score).toBeGreaterThan(0.9);
    expect(hits.every((hit) => hit.node.kind === "leaf")).toBe(true);
  });

  it("accepts caller-provided clusters for UMAP/GMM-style integrations", async () => {
    const tree = await buildRaptorTree(docs, {
      embed,
      summarize,
      maxChildrenPerCluster: 4,
      cluster: (nodes) => [
        nodes.filter((node) => ["cat", "dog"].includes(node.id)).map((node) => node.id),
        nodes.filter((node) => ["typescript", "vitest"].includes(node.id)).map((node) => node.id),
      ],
    });

    const summaries = [...tree.nodes.values()].filter((node) => node.kind === "summary");
    expect(summaries).toHaveLength(2);
    expect(summaries.map((node) => node.childIds)).toEqual(
      expect.arrayContaining([
        ["cat", "dog"],
        ["typescript", "vitest"],
      ]),
    );
  });

  it("validates embedder, clusterer, and document failures honestly", async () => {
    await expect(buildRaptorTree([], { embed, summarize })).rejects.toThrow(/at least one document/);
    await expect(
      buildRaptorTree([{ id: "x", text: "" }], { embed, summarize }),
    ).rejects.toThrow(/text must be non-empty/);
    await expect(
      buildRaptorTree([{ id: "x", text: "hello" }], {
        embed: async () => [],
        summarize,
      }),
    ).rejects.toThrow(/returned 0 vectors for 1 texts/);
    await expect(
      buildRaptorTree(docs.slice(0, 2), {
        embed,
        summarize,
        cluster: () => [["cat", "cat"]],
      }),
    ).rejects.toThrow(/duplicate node/);
  });

  it("clusters deterministically with the default centroid agglomerator", async () => {
    const clusters = defaultRaptorClusterer(
      [
        { id: "b", kind: "leaf", level: 0, text: "b", embedding: [1, 0], childIds: [], parentIds: [] },
        { id: "a", kind: "leaf", level: 0, text: "a", embedding: [1, 0], childIds: [], parentIds: [] },
        { id: "c", kind: "leaf", level: 0, text: "c", embedding: [0, 1], childIds: [], parentIds: [] },
      ],
      { maxChildrenPerCluster: 2, similarityThreshold: 0.9 },
    );

    expect(clusters).toEqual([["a", "b"], ["c"]]);
  });
});
