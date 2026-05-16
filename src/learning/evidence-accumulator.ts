/**
 * Evidence Accumulator — port of local-deep-research's
 * `advanced_search_system/evidence` module.
 *
 * LDR maintains a per-research-session evidence buffer: each claim
 * accumulates supporting/refuting evidence with provenance and confidence.
 * Source ranking falls out for free — sum the weights per source across
 * all claims. This module is the in-memory primitive; persistence is
 * intentionally NOT included so callers can compose it with whatever
 * store fits (Engram, decision-ledger, claims-graph).
 *
 * Why in-memory only?
 *   1. WOTANN already has `memory/store.ts` and `learning/decision-ledger.ts`
 *      for persistent claim storage. Re-implementing persistence here would
 *      duplicate semantics.
 *   2. The hot path is per-turn: a research loop appends evidence many
 *      times per second and reads it back inside the same turn. SQLite
 *      overhead would dominate.
 *   3. Callers that need cross-session persistence wrap this with their
 *      own serializer (snapshot to JSON on session end).
 *
 * Quality bars:
 *   - QB#6: rejects invalid input synchronously (negative weight, empty
 *     claim) — never silently coerces.
 *   - QB#7: each EvidenceAccumulator instance owns its own state. No
 *     module-level singletons.
 *   - Output is Object.freeze-d arrays so consumers can't mutate the
 *     accumulator state through the returned references.
 */

// ── Types ─────────────────────────────────────────────────

export interface EvidenceEntry {
  readonly claim: string;
  readonly source: string;
  readonly timestamp: string;
  readonly weight: number;
}

// ── Constants ─────────────────────────────────────────────

/** Default weight for an entry whose caller didn't specify one. 1.0 = direct evidence. */
export const DEFAULT_EVIDENCE_WEIGHT = 1.0 as const;

/** Maximum weight accepted. Guards against runaway aggregation. */
export const MAX_EVIDENCE_WEIGHT = 1.0 as const;

/** Minimum weight accepted. We accept zero (informational) but not negative. */
export const MIN_EVIDENCE_WEIGHT = 0.0 as const;

/** Default lookup limit for `evidenceFor`. */
export const DEFAULT_EVIDENCE_LOOKUP_LIMIT = 20 as const;

// ── Accumulator ──────────────────────────────────────────

export class EvidenceAccumulator {
  // Map<claim, EvidenceEntry[]> — append-only per claim. Sorting happens
  // at read time so writes stay O(1).
  private readonly byClaim = new Map<string, EvidenceEntry[]>();

  /**
   * Append an evidence entry for `claim` from `source` with optional
   * weight (default 1.0). Throws on invalid input — callers should
   * validate before calling.
   */
  appendEvidence(claim: string, source: string, weight?: number): void {
    if (typeof claim !== "string" || claim.trim().length === 0) {
      throw new TypeError("EvidenceAccumulator.appendEvidence: claim must be a non-empty string");
    }
    if (typeof source !== "string" || source.trim().length === 0) {
      throw new TypeError("EvidenceAccumulator.appendEvidence: source must be a non-empty string");
    }
    const w = weight ?? DEFAULT_EVIDENCE_WEIGHT;
    if (!Number.isFinite(w) || w < MIN_EVIDENCE_WEIGHT || w > MAX_EVIDENCE_WEIGHT) {
      throw new RangeError(
        `EvidenceAccumulator.appendEvidence: weight must be a finite number in [${MIN_EVIDENCE_WEIGHT}, ${MAX_EVIDENCE_WEIGHT}], got ${String(weight)}`,
      );
    }

    const entry: EvidenceEntry = Object.freeze({
      claim,
      source,
      timestamp: new Date().toISOString(),
      weight: w,
    });

    const existing = this.byClaim.get(claim);
    if (existing) {
      existing.push(entry);
    } else {
      this.byClaim.set(claim, [entry]);
    }
  }

  /**
   * Return entries supporting `claim`, sorted by weight DESC then
   * timestamp DESC. Limit defaults to 20; pass Infinity to disable.
   */
  evidenceFor(claim: string, limit?: number): readonly EvidenceEntry[] {
    if (typeof claim !== "string" || claim.length === 0) {
      return Object.freeze([]);
    }
    const entries = this.byClaim.get(claim);
    if (!entries || entries.length === 0) return Object.freeze([]);

    const effectiveLimit = limit ?? DEFAULT_EVIDENCE_LOOKUP_LIMIT;
    if (!Number.isFinite(effectiveLimit) && effectiveLimit !== Infinity) {
      throw new RangeError(
        `EvidenceAccumulator.evidenceFor: limit must be a finite number or Infinity, got ${String(limit)}`,
      );
    }
    if (effectiveLimit < 0) {
      throw new RangeError(
        `EvidenceAccumulator.evidenceFor: limit must be non-negative, got ${effectiveLimit}`,
      );
    }

    // Sort: weight DESC, then timestamp DESC. Ties on weight are broken by
    // newer entries first because "most recent" is a stronger default
    // tiebreaker than "first seen" in an accumulator context.
    const sorted = entries.slice().sort((a, b) => {
      if (a.weight !== b.weight) return b.weight - a.weight;
      // ISO-8601 strings sort lexicographically in chronological order.
      return b.timestamp.localeCompare(a.timestamp);
    });

    return Object.freeze(sorted.slice(0, effectiveLimit));
  }

  /**
   * Aggregate weight per source across ALL claims, returning
   * `[source, totalWeight]` pairs sorted by weight DESC.
   */
  rankedSources(): ReadonlyArray<readonly [string, number]> {
    const tally = new Map<string, number>();
    for (const entries of this.byClaim.values()) {
      for (const e of entries) {
        tally.set(e.source, (tally.get(e.source) ?? 0) + e.weight);
      }
    }
    const ranked: Array<readonly [string, number]> = [...tally.entries()]
      .map((p) => Object.freeze([p[0], p[1]] as const))
      .sort((a, b) => b[1] - a[1]);
    return Object.freeze(ranked);
  }

  /** Drop every accumulated entry. */
  clear(): void {
    this.byClaim.clear();
  }

  /** Total number of evidence entries across all claims. Useful for tests/telemetry. */
  size(): number {
    let n = 0;
    for (const entries of this.byClaim.values()) {
      n += entries.length;
    }
    return n;
  }

  /** Number of distinct claims tracked. */
  claimCount(): number {
    return this.byClaim.size;
  }
}
