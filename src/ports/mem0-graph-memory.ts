/**
 * mem0 Graph Memory — port of mem0ai/mem0's graph-memory layer.
 *
 * WHAT
 *   Mem0 v3 ships TWO complementary memory layers:
 *     1. Vector memory — flat ADD-only fact list (already ported in
 *        src/memory/mem0-add-only.ts).
 *     2. GRAPH memory — entities + typed relationships extracted from
 *        the same conversation, stored as a property graph and queried
 *        by entity/relation. This is what the present module ports.
 *
 *   The two layers are complementary: vector memory answers "what did
 *   the user say about X?", graph memory answers "who/what is connected
 *   to whom?". Together they form a stronger long-term memory than
 *   either alone — see docs/internal/RESEARCH_LONGMEMEVAL_SYSTEMS_DEEP.md
 *   for the published delta.
 *
 * WHY (leverage)
 *   WOTANN already has a graph-rag.ts (chunk graph) and entity-types.ts
 *   (typed entity dictionary), but no PIPELINE that turns a conversation
 *   turn into a (entity, relation, entity) triple set without an LLM.
 *   This port supplies that missing pipeline as a pure pattern-based
 *   extractor — same approach Mem0's open-source repo uses as its
 *   "no LLM available" fallback. When an LLM IS available, the caller
 *   plugs it in via the optional `llm` callback.
 *
 * QUALITY BARS
 *   QB#3  honest stub — returns `{ ok: false, reason }` envelopes for
 *         malformed input; never silently succeeds.
 *   QB#7  zero module-level mutable state. The graph store is a value
 *         passed in, not a singleton.
 *   QB#10 errors surface verbatim via the `reason` field.
 *   QB#13 no env reads.
 *   QB#19 every type is consumed by at least one exported function.
 *   Vendor-agnostic — no hardcoded model IDs. The optional LLM callback
 *   is provided by the caller.
 *
 * Future expansion (deferred):
 *   - Pluggable graph backend (Neo4j, Memgraph, in-process). Currently
 *     uses an in-memory adjacency list; swappable behind GraphStore.
 *   - LLM-driven entity disambiguation (currently exact-match by id).
 *   - Temporal edges (already exists in src/memory/bi-temporal-edges.ts;
 *     can be wired in a follow-up).
 */

// Types

/** A node in the graph - an entity. */
export interface GraphEntity {
  readonly id: string;
  /** Canonical entity type (person, place, organization, concept, etc.). */
  readonly type: string;
  /** Human-readable label. */
  readonly label: string;
  /** Free-form metadata. */
  readonly meta: Readonly<Record<string, string>>;
}

/** A directed edge in the graph - a relationship. */
export interface GraphEdge {
  /** Source entity id. */
  readonly from: string;
  /** Target entity id. */
  readonly to: string;
  /** Relationship verb (e.g. "knows", "works-at", "located-in"). */
  readonly relation: string;
  /** Optional source turn id for provenance. */
  readonly turnId: string | null;
  /** Free-form metadata. */
  readonly meta: Readonly<Record<string, string>>;
}

/** A triple extracted from text - the unit of graph-memory writes. */
export interface ExtractedTriple {
  readonly subject: GraphEntity;
  readonly predicate: string;
  readonly object: GraphEntity;
}

/** Discriminated-union extraction outcome (QB#3). */
export type ExtractionOutcome =
  | { readonly ok: true; readonly triples: readonly ExtractedTriple[] }
  | { readonly ok: false; readonly reason: string };

/** A pluggable LLM callback for triple extraction. */
export type TripleExtractorLLM = (
  text: string,
) => Promise<readonly ExtractedTriple[]> | readonly ExtractedTriple[];

/** Caller-supplied options. */
export interface ExtractTriplesOptions {
  /** Optional turn id for provenance stamping. */
  readonly turnId?: string;
  /** Optional LLM callback. If absent, the pattern-based fallback is used. */
  readonly llm?: TripleExtractorLLM;
}

/** A pluggable graph store. Implementations may be in-memory, Neo4j, etc. */
export interface GraphStore {
  /** Add an entity. Idempotent on `id`. */
  readonly addEntity: (entity: GraphEntity) => void;
  /** Add an edge. Idempotent on (from, relation, to). */
  readonly addEdge: (edge: GraphEdge) => void;
  /** Get all entities matching a predicate. */
  readonly getEntities: (predicate?: (e: GraphEntity) => boolean) => readonly GraphEntity[];
  /** Get all edges out of a given entity id. */
  readonly getEdgesFrom: (id: string) => readonly GraphEdge[];
  /** Get all edges in to a given entity id. */
  readonly getEdgesTo: (id: string) => readonly GraphEdge[];
}

// In-memory graph store (default backend)

/**
 * Build an in-memory graph store. Each call returns a fresh instance -
 * QB#7: no module-global state.
 */
export function createInMemoryGraphStore(): GraphStore {
  // Per-instance state - no module-globals.
  const entities = new Map<string, GraphEntity>();
  const outEdges = new Map<string, GraphEdge[]>();
  const inEdges = new Map<string, GraphEdge[]>();

  return {
    addEntity(entity) {
      // Insert if new, or merge meta if existing - last-write-wins on label.
      const existing = entities.get(entity.id);
      if (!existing) {
        entities.set(entity.id, entity);
        return;
      }
      const mergedMeta = { ...existing.meta, ...entity.meta };
      const merged: GraphEntity = {
        id: existing.id,
        type: entity.type !== "" ? entity.type : existing.type,
        label: entity.label !== "" ? entity.label : existing.label,
        meta: mergedMeta,
      };
      entities.set(entity.id, merged);
    },
    addEdge(edge) {
      // Dedup by (from, relation, to).
      const existingFrom = outEdges.get(edge.from) ?? [];
      const dup = existingFrom.find((e) => e.relation === edge.relation && e.to === edge.to);
      if (dup) return;
      outEdges.set(edge.from, [...existingFrom, edge]);
      const existingTo = inEdges.get(edge.to) ?? [];
      inEdges.set(edge.to, [...existingTo, edge]);
    },
    getEntities(predicate) {
      const all = Array.from(entities.values());
      if (!predicate) return all;
      return all.filter(predicate);
    },
    getEdgesFrom(id) {
      return outEdges.get(id) ?? [];
    },
    getEdgesTo(id) {
      return inEdges.get(id) ?? [];
    },
  };
}

// Pattern-based fallback extractor

const SUBJECT_VERB_OBJECT = [
  // "Alice works at Acme" -> (Alice, works-at, Acme)
  {
    regex: /\b([A-Z][a-zA-Z]+)\s+works\s+at\s+([A-Z][\w&\- ]*?)(?=[.,;]|$)/g,
    relation: "works-at",
  },
  // "Alice lives in Toronto" -> (Alice, lives-in, Toronto)
  {
    regex: /\b([A-Z][a-zA-Z]+)\s+lives\s+in\s+([A-Z][\w&\- ]*?)(?=[.,;]|$)/g,
    relation: "lives-in",
  },
  // "Alice knows Bob" -> (Alice, knows, Bob)
  { regex: /\b([A-Z][a-zA-Z]+)\s+knows\s+([A-Z][a-zA-Z]+)\b/g, relation: "knows" },
  // "Alice manages Bob" -> (Alice, manages, Bob)
  { regex: /\b([A-Z][a-zA-Z]+)\s+manages\s+([A-Z][a-zA-Z]+)\b/g, relation: "manages" },
  // "Alice's email is foo@bar.com" -> (Alice, has-email, foo@bar.com)
  {
    regex: /\b([A-Z][a-zA-Z]+)'s\s+email\s+is\s+([\w.+-]+@[\w.-]+\.\w+)/g,
    relation: "has-email",
  },
] as const;

function patternExtract(text: string, turnId: string | null): readonly ExtractedTriple[] {
  const out: ExtractedTriple[] = [];
  for (const { regex, relation } of SUBJECT_VERB_OBJECT) {
    // The regex iterators are stateful. Make a fresh copy each loop.
    const localRegex = new RegExp(regex.source, regex.flags);
    let match: RegExpExecArray | null = localRegex.exec(text);
    while (match !== null) {
      const subjectLabel = match[1]?.trim();
      const objectLabel = match[2]?.trim();
      if (subjectLabel && objectLabel) {
        const subject: GraphEntity = {
          id: subjectLabel.toLowerCase(),
          type: "person",
          label: subjectLabel,
          meta: turnId !== null ? { turnId } : {},
        };
        const objectIdSeed =
          relation === "has-email"
            ? objectLabel.toLowerCase()
            : objectLabel.toLowerCase().replace(/\s+/g, "-");
        const objectType =
          relation === "has-email"
            ? "email"
            : relation === "works-at"
              ? "organization"
              : relation === "lives-in"
                ? "location"
                : "person";
        const objectEntity: GraphEntity = {
          id: objectIdSeed,
          type: objectType,
          label: objectLabel,
          meta: turnId !== null ? { turnId } : {},
        };
        out.push({ subject, predicate: relation, object: objectEntity });
      }
      match = localRegex.exec(text);
    }
  }
  return out;
}

// Public API

/**
 * Extract triples from text. Uses the optional LLM callback if supplied;
 * otherwise falls back to the pattern-based extractor. Returns a
 * discriminated-union result (QB#3).
 */
export async function extractTriples(
  text: string,
  options: ExtractTriplesOptions = {},
): Promise<ExtractionOutcome> {
  if (typeof text !== "string") {
    return { ok: false, reason: "text must be a string" };
  }
  if (text.trim().length === 0) {
    return { ok: true, triples: [] };
  }
  const turnId = options.turnId ?? null;
  if (options.llm) {
    try {
      const triples = await options.llm(text);
      if (!Array.isArray(triples)) {
        return { ok: false, reason: "llm callback returned non-array" };
      }
      // Stamp turnId provenance on every triple's entities if missing.
      const stamped: ExtractedTriple[] = triples.map((t) => ({
        subject:
          turnId !== null && !t.subject.meta.turnId
            ? { ...t.subject, meta: { ...t.subject.meta, turnId } }
            : t.subject,
        predicate: t.predicate,
        object:
          turnId !== null && !t.object.meta.turnId
            ? { ...t.object, meta: { ...t.object.meta, turnId } }
            : t.object,
      }));
      return { ok: true, triples: stamped };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, reason: `llm extractor threw: ${msg}` };
    }
  }
  return { ok: true, triples: patternExtract(text, turnId) };
}

/**
 * Persist a set of triples to a graph store. Adds entities (idempotent
 * on id) and edges (idempotent on from/relation/to). Returns the count
 * of distinct entities + edges actually added.
 */
export function persistTriples(
  store: GraphStore,
  triples: readonly ExtractedTriple[],
): { readonly entitiesAdded: number; readonly edgesAdded: number } {
  const beforeEntities = store.getEntities().length;
  const beforeEdges = store
    .getEntities()
    .reduce((acc, e) => acc + store.getEdgesFrom(e.id).length, 0);
  for (const t of triples) {
    store.addEntity(t.subject);
    store.addEntity(t.object);
    store.addEdge({
      from: t.subject.id,
      to: t.object.id,
      relation: t.predicate,
      turnId: t.subject.meta.turnId ?? null,
      meta: {},
    });
  }
  const afterEntities = store.getEntities().length;
  const afterEdges = store
    .getEntities()
    .reduce((acc, e) => acc + store.getEdgesFrom(e.id).length, 0);
  return {
    entitiesAdded: afterEntities - beforeEntities,
    edgesAdded: afterEdges - beforeEdges,
  };
}

/**
 * High-level convenience: extract triples from text and persist them.
 * Returns the extraction outcome plus the persistence summary.
 */
export async function ingestText(
  store: GraphStore,
  text: string,
  options: ExtractTriplesOptions = {},
): Promise<
  | {
      readonly ok: true;
      readonly triples: readonly ExtractedTriple[];
      readonly entitiesAdded: number;
      readonly edgesAdded: number;
    }
  | { readonly ok: false; readonly reason: string }
> {
  const extraction = await extractTriples(text, options);
  if (!extraction.ok) return extraction;
  const summary = persistTriples(store, extraction.triples);
  return {
    ok: true,
    triples: extraction.triples,
    entitiesAdded: summary.entitiesAdded,
    edgesAdded: summary.edgesAdded,
  };
}

/**
 * Query: walk N hops from a given entity id, returning all reachable
 * (entity, edge) pairs. Bounded by `maxDepth` (default 2). Useful for
 * "tell me everything you know about Alice" queries.
 */
export function neighborhood(
  store: GraphStore,
  entityId: string,
  maxDepth = 2,
): readonly GraphEdge[] {
  if (maxDepth < 1) return [];
  const visited = new Set<string>([entityId]);
  const collected: GraphEdge[] = [];
  let frontier: string[] = [entityId];
  for (let depth = 0; depth < maxDepth; depth++) {
    const next: string[] = [];
    for (const id of frontier) {
      const outFromId = store.getEdgesFrom(id);
      for (const edge of outFromId) {
        collected.push(edge);
        if (!visited.has(edge.to)) {
          visited.add(edge.to);
          next.push(edge.to);
        }
      }
    }
    frontier = next;
    if (frontier.length === 0) break;
  }
  return collected;
}
