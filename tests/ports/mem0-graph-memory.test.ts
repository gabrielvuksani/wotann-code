/**
 * Tests for src/ports/mem0-graph-memory.ts.
 *
 * Verifies:
 *   - extractTriples pattern fallback finds (s, p, o) triples
 *   - extractTriples honest stub: bad input -> ok:false
 *   - LLM callback path works and propagates errors as ok:false
 *   - createInMemoryGraphStore is per-instance (QB#7)
 *   - persistTriples is idempotent on (from, relation, to)
 *   - ingestText composes extract + persist
 *   - neighborhood walks N hops correctly
 */

import { describe, it, expect } from "vitest";
import {
  extractTriples,
  persistTriples,
  ingestText,
  neighborhood,
  createInMemoryGraphStore,
  type ExtractedTriple,
  type GraphEntity,
} from "../../src/ports/mem0-graph-memory.js";

function makeEntity(id: string, type = "person"): GraphEntity {
  return { id, type, label: id, meta: {} };
}

describe("mem0-graph-memory: extractTriples (pattern fallback)", () => {
  it("extracts works-at triple", async () => {
    const out = await extractTriples("Alice works at Acme Corp.");
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("expected ok");
    expect(out.triples).toHaveLength(1);
    const t = out.triples[0];
    expect(t).toBeDefined();
    if (!t) throw new Error("expected triple");
    expect(t.subject.label).toBe("Alice");
    expect(t.predicate).toBe("works-at");
    expect(t.object.label).toBe("Acme Corp");
    expect(t.object.type).toBe("organization");
  });

  it("extracts knows triple", async () => {
    const out = await extractTriples("Alice knows Bob.");
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("expected ok");
    expect(out.triples).toHaveLength(1);
    const t = out.triples[0];
    if (!t) throw new Error("expected triple");
    expect(t.predicate).toBe("knows");
    expect(t.subject.id).toBe("alice");
    expect(t.object.id).toBe("bob");
  });

  it("extracts has-email triple", async () => {
    const out = await extractTriples("Alice's email is alice@example.com");
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("expected ok");
    expect(out.triples).toHaveLength(1);
    const t = out.triples[0];
    if (!t) throw new Error("expected triple");
    expect(t.predicate).toBe("has-email");
    expect(t.object.type).toBe("email");
    expect(t.object.label).toBe("alice@example.com");
  });

  it("returns empty triples for empty text", async () => {
    const out = await extractTriples("   ");
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("expected ok");
    expect(out.triples).toHaveLength(0);
  });

  it("extracts multiple triples from one paragraph", async () => {
    const text = "Alice works at Acme. Bob lives in Toronto. Alice knows Bob.";
    const out = await extractTriples(text);
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("expected ok");
    expect(out.triples.length).toBeGreaterThanOrEqual(3);
    const predicates = out.triples.map((t) => t.predicate);
    expect(predicates).toContain("works-at");
    expect(predicates).toContain("lives-in");
    expect(predicates).toContain("knows");
  });

  it("stamps turnId on entity meta when option set", async () => {
    const out = await extractTriples("Alice knows Bob.", { turnId: "T123" });
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("expected ok");
    expect(out.triples[0]?.subject.meta.turnId).toBe("T123");
    expect(out.triples[0]?.object.meta.turnId).toBe("T123");
  });
});

describe("mem0-graph-memory: extractTriples honest stubs (QB#3)", () => {
  it("returns ok:false on non-string input", async () => {
    // Force-cast to test the runtime guard.
    const out = await extractTriples(123 as unknown as string);
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("expected failure");
    expect(out.reason).toContain("string");
  });

  it("returns ok:false when LLM callback throws", async () => {
    const out = await extractTriples("anything", {
      llm: () => {
        throw new Error("model unreachable");
      },
    });
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("expected failure");
    expect(out.reason).toContain("llm extractor threw");
    expect(out.reason).toContain("model unreachable");
  });

  it("returns ok:false when LLM callback returns non-array", async () => {
    const out = await extractTriples("anything", {
      llm: () => ({ not: "an array" } as unknown as readonly ExtractedTriple[]),
    });
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("expected failure");
    expect(out.reason).toContain("non-array");
  });

  it("LLM callback path works on success", async () => {
    const llmTriple: ExtractedTriple = {
      subject: makeEntity("carol"),
      predicate: "studies",
      object: makeEntity("biology", "subject"),
    };
    const out = await extractTriples("Carol studies biology.", {
      llm: () => [llmTriple],
      turnId: "T1",
    });
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("expected ok");
    expect(out.triples).toHaveLength(1);
    // turnId should have been stamped onto the LLM-supplied entities.
    expect(out.triples[0]?.subject.meta.turnId).toBe("T1");
    expect(out.triples[0]?.object.meta.turnId).toBe("T1");
  });
});

describe("mem0-graph-memory: createInMemoryGraphStore (QB#7)", () => {
  it("each call returns a fresh independent store", () => {
    const a = createInMemoryGraphStore();
    const b = createInMemoryGraphStore();
    a.addEntity(makeEntity("alice"));
    expect(a.getEntities()).toHaveLength(1);
    expect(b.getEntities()).toHaveLength(0);
  });

  it("addEntity is idempotent on id and merges meta", () => {
    const store = createInMemoryGraphStore();
    store.addEntity({ id: "a", type: "person", label: "Alice", meta: { src: "1" } });
    store.addEntity({ id: "a", type: "person", label: "Alice", meta: { extra: "yes" } });
    const ents = store.getEntities();
    expect(ents).toHaveLength(1);
    const merged = ents[0];
    if (!merged) throw new Error("expected entity");
    expect(merged.meta).toEqual({ src: "1", extra: "yes" });
  });

  it("addEdge dedupes by (from, relation, to)", () => {
    const store = createInMemoryGraphStore();
    store.addEntity(makeEntity("a"));
    store.addEntity(makeEntity("b"));
    store.addEdge({ from: "a", to: "b", relation: "knows", turnId: null, meta: {} });
    store.addEdge({ from: "a", to: "b", relation: "knows", turnId: null, meta: {} });
    expect(store.getEdgesFrom("a")).toHaveLength(1);
    expect(store.getEdgesTo("b")).toHaveLength(1);
  });

  it("filter predicate works on getEntities", () => {
    const store = createInMemoryGraphStore();
    store.addEntity(makeEntity("alice"));
    store.addEntity({ id: "acme", type: "organization", label: "Acme", meta: {} });
    const orgs = store.getEntities((e) => e.type === "organization");
    expect(orgs).toHaveLength(1);
    expect(orgs[0]?.id).toBe("acme");
  });
});

describe("mem0-graph-memory: persistTriples + ingestText", () => {
  it("persistTriples adds entities and edges", () => {
    const store = createInMemoryGraphStore();
    const triples: ExtractedTriple[] = [
      {
        subject: makeEntity("alice"),
        predicate: "knows",
        object: makeEntity("bob"),
      },
    ];
    const summary = persistTriples(store, triples);
    expect(summary.entitiesAdded).toBe(2);
    expect(summary.edgesAdded).toBe(1);
  });

  it("persistTriples is idempotent on duplicate triples", () => {
    const store = createInMemoryGraphStore();
    const triples: ExtractedTriple[] = [
      {
        subject: makeEntity("alice"),
        predicate: "knows",
        object: makeEntity("bob"),
      },
    ];
    persistTriples(store, triples);
    const summary = persistTriples(store, triples);
    expect(summary.entitiesAdded).toBe(0);
    expect(summary.edgesAdded).toBe(0);
  });

  it("ingestText composes extraction and persistence", async () => {
    const store = createInMemoryGraphStore();
    const out = await ingestText(store, "Alice knows Bob. Bob lives in Toronto.");
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("expected ok");
    expect(out.triples.length).toBeGreaterThanOrEqual(2);
    expect(store.getEntities().length).toBeGreaterThanOrEqual(3);
  });

  it("ingestText surfaces extraction errors honestly", async () => {
    const store = createInMemoryGraphStore();
    const out = await ingestText(store, "x", {
      llm: () => {
        throw new Error("network");
      },
    });
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("expected failure");
    expect(out.reason).toContain("network");
  });
});

describe("mem0-graph-memory: neighborhood query", () => {
  it("walks 1 hop", () => {
    const store = createInMemoryGraphStore();
    store.addEntity(makeEntity("a"));
    store.addEntity(makeEntity("b"));
    store.addEdge({ from: "a", to: "b", relation: "knows", turnId: null, meta: {} });
    const out = neighborhood(store, "a", 1);
    expect(out).toHaveLength(1);
    expect(out[0]?.to).toBe("b");
  });

  it("walks 2 hops", () => {
    const store = createInMemoryGraphStore();
    store.addEntity(makeEntity("a"));
    store.addEntity(makeEntity("b"));
    store.addEntity(makeEntity("c"));
    store.addEdge({ from: "a", to: "b", relation: "knows", turnId: null, meta: {} });
    store.addEdge({ from: "b", to: "c", relation: "knows", turnId: null, meta: {} });
    const out = neighborhood(store, "a", 2);
    expect(out).toHaveLength(2);
    expect(out.map((e) => e.to).sort()).toEqual(["b", "c"]);
  });

  it("returns empty for maxDepth < 1", () => {
    const store = createInMemoryGraphStore();
    store.addEntity(makeEntity("a"));
    expect(neighborhood(store, "a", 0)).toHaveLength(0);
  });

  it("does not infinite-loop on cycles", () => {
    const store = createInMemoryGraphStore();
    store.addEntity(makeEntity("a"));
    store.addEntity(makeEntity("b"));
    store.addEdge({ from: "a", to: "b", relation: "x", turnId: null, meta: {} });
    store.addEdge({ from: "b", to: "a", relation: "y", turnId: null, meta: {} });
    const out = neighborhood(store, "a", 5);
    // 2 unique edges, traversal terminates because visited prevents revisit.
    expect(out.length).toBeGreaterThanOrEqual(2);
    expect(out.length).toBeLessThan(20);
  });
});
