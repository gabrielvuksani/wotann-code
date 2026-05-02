/**
 * ripple-test-scope — pick tests by ripple risk, not full suite (compound-engineering ce-simplify-code).
 *
 * Background: EveryInc/compound-engineering-plugin v3.4.0 shipped the
 * `ce-simplify-code` skill with a "ripple-risk test scoping" pattern —
 * instead of running the full suite on every edit, pick tests that touch:
 *   1. The edited file directly,
 *   2. Tests that touch direct dependents within the same package,
 *   3. Tests that touch transitive dependents 1 hop further out.
 *
 * This module ships the SCOPE-SELECTION LOGIC. The actual test runner
 * (vitest/jest/etc.) is a wiring concern.
 *
 * Design:
 *   - Pure: input is a heuristic import-graph, output is the test list.
 *   - The graph is a string → string[] map of "file imports these files".
 *     Building that map from grep is the caller's job (see recipes/);
 *     keeping that out of this module preserves testability.
 *   - We bound transitive expansion at 1 hop. That matches the
 *     compound-engineering paper's "blast radius" findings: 2+ hops
 *     drag the scope back toward "full suite" without catching
 *     materially more regressions.
 *
 * Ported from: EveryInc/compound-engineering-plugin commit 74624f8.
 */

// ── Public types ─────────────────────────────────────────

export const RIPPLE_HOP_LIMIT = 1 as const;

export interface ImportGraph {
  /**
   * For each file, the set of files it imports (resolved paths, no
   * extension assumptions). Files NOT in the map are leaves.
   */
  readonly edges: ReadonlyMap<string, readonly string[]>;
}

export interface TestCatalog {
  /**
   * For each test file, the set of source files it covers (transitively,
   * via imports). The caller computes this once and caches it; we treat
   * it as a black-box index here.
   */
  readonly coverage: ReadonlyMap<string, readonly string[]>;
}

export interface RippleScopeInput {
  /** Files the user just edited. */
  readonly editedFiles: readonly string[];
  /** Import graph for the source tree. */
  readonly graph: ImportGraph;
  /** Index of test → covered source files. */
  readonly tests: TestCatalog;
  /**
   * Hop limit override, default 1. Values < 0 collapse to 0 (direct tests
   * only); values > 4 saturate at 4 (effectively the full graph).
   */
  readonly maxHops?: number;
}

export interface RippleScopeResult {
  /** Test files chosen to run. Sorted, deduped. */
  readonly tests: readonly string[];
  /** Source files in the ripple zone. Includes `editedFiles`. */
  readonly rippleZone: readonly string[];
  /** Whether the zone hit the hop limit (caller may want to escalate to full suite). */
  readonly saturated: boolean;
}

// ── Pure algorithm ───────────────────────────────────────

/**
 * Compute the ripple zone and pick tests that cover any file in it.
 *
 *   - Hop 0: the edited files themselves.
 *   - Hop 1: direct dependents (anyone that imports an edited file).
 *   - Hop n: dependents of hop n−1.
 *
 * Stops at `maxHops` (default 1). When the zone hits the hop limit AND
 * grew on the last expansion, `saturated` is true so callers can opt
 * into a full-suite run.
 */
export function selectRippleTests(input: RippleScopeInput): RippleScopeResult {
  const maxHops = clampHops(input.maxHops);
  const edited = uniqueSorted(input.editedFiles);
  if (edited.length === 0) {
    return { tests: [], rippleZone: [], saturated: false };
  }

  const reverseEdges = buildReverseIndex(input.graph);
  const zone = new Set<string>(edited);
  let frontier = new Set<string>(edited);
  let saturated = false;

  for (let hop = 0; hop < maxHops; hop++) {
    const next = new Set<string>();
    for (const f of frontier) {
      const dependents = reverseEdges.get(f);
      if (!dependents) continue;
      for (const d of dependents) {
        if (zone.has(d)) continue;
        zone.add(d);
        next.add(d);
      }
    }
    if (next.size === 0) break;
    frontier = next;
    if (hop === maxHops - 1 && next.size > 0) saturated = true;
  }

  // Pick tests whose coverage intersects the zone.
  const chosen = new Set<string>();
  for (const [testFile, covered] of input.tests.coverage) {
    for (const c of covered) {
      if (zone.has(c)) {
        chosen.add(testFile);
        break;
      }
    }
  }

  return {
    tests: uniqueSorted([...chosen]),
    rippleZone: uniqueSorted([...zone]),
    saturated,
  };
}

/**
 * Build a reverse index: for each file, who imports it. The caller-supplied
 * forward graph (`A imports [B, C]`) becomes (`B -> [A]`, `C -> [A]`).
 */
function buildReverseIndex(graph: ImportGraph): Map<string, string[]> {
  const reverse = new Map<string, string[]>();
  for (const [from, imports] of graph.edges) {
    for (const imported of imports) {
      const list = reverse.get(imported);
      if (list) {
        list.push(from);
      } else {
        reverse.set(imported, [from]);
      }
    }
  }
  return reverse;
}

function clampHops(maxHops: number | undefined): number {
  if (typeof maxHops !== "number" || !Number.isFinite(maxHops)) return RIPPLE_HOP_LIMIT;
  if (maxHops < 0) return 0;
  if (maxHops > 4) return 4;
  return Math.floor(maxHops);
}

function uniqueSorted(xs: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  for (const x of xs) {
    if (typeof x === "string" && x.length > 0) seen.add(x);
  }
  return [...seen].sort();
}
