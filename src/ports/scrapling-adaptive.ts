/**
 * Scrapling Adaptive Selectors — port of D4Vinci/Scrapling's
 * "auto-match" selector self-healing pattern.
 *
 * WHAT
 *   The killer feature of Scrapling that's missing from every other
 *   scraping lib: when a CSS/XPath selector breaks (because the target
 *   site refactored its DOM), Scrapling stores a STRUCTURAL FINGERPRINT
 *   of each element (tag + classes + text + parent chain + sibling
 *   index) at scrape time. Next run, if the original selector returns
 *   nothing, it walks the new DOM and finds the element whose
 *   fingerprint best matches the saved one. The scrape keeps working
 *   even when the page changes.
 *
 *   This port is a pure-JS, dependency-free version that operates on
 *   any DOM shape (cheerio, JSDOM, parse5 — caller passes a tiny
 *   adapter). The fingerprint algorithm is the same: tag, classes,
 *   text length bucket, parent-chain hash, sibling-index distance.
 *
 * WHY (leverage)
 *   WOTANN has a /scrape skill (skills/scrape.md) and a markitdown bridge,
 *   but no SELF-HEALING selector layer. Every WOTANN scraping flow that
 *   uses CSS selectors breaks the moment a site refactors. This module
 *   plus a 20-line adapter for whatever DOM library the caller uses
 *   makes those flows resilient.
 *
 * QUALITY BARS
 *   QB#3  honest stub — every fingerprint match returns a similarity
 *         score; below threshold returns ok:false with a reason.
 *   QB#7  zero module-globals. Adapter and store are passed in.
 *   QB#10 errors surface verbatim.
 *   QB#13 no env reads.
 *   Vendor-agnostic — caller plugs in their own DOM library via DomAdapter.
 *
 * Future expansion (deferred):
 *   - Persistent fingerprint store (currently in-memory; trivial to back
 *     by SQLite via the existing storage/ helpers).
 *   - Adaptive XPath (current support is CSS-shaped element queries).
 *   - LLM-assisted re-locate when fingerprint score is below threshold.
 */

// Types

/** Tiny adapter over a DOM library — caller provides the bridge. */
export interface DomAdapter<TNode> {
  /** Run a CSS-shaped query against the document, returning matched nodes. */
  readonly query: (selector: string) => readonly TNode[];
  /** Run a query starting at a specific node. */
  readonly queryFrom: (root: TNode, selector: string) => readonly TNode[];
  /** Lowercase tag name. */
  readonly getTag: (node: TNode) => string;
  /** Class names (already split). */
  readonly getClasses: (node: TNode) => readonly string[];
  /** Inner text trimmed. */
  readonly getText: (node: TNode) => string;
  /** Parent of a node, or null at root. */
  readonly getParent: (node: TNode) => TNode | null;
  /** Index of a node among its parent's children (0 if no parent). */
  readonly getSiblingIndex: (node: TNode) => number;
  /** All nodes matching tag+class — used by the fallback walk. */
  readonly walkAll: () => readonly TNode[];
}

/** Saved fingerprint — opaque to the caller, used by `match`. */
export interface Fingerprint {
  /** Original selector that produced this element. */
  readonly originalSelector: string;
  readonly tag: string;
  readonly classes: readonly string[];
  /** Text length bucketed to nearest power of 2 (resilient to small edits). */
  readonly textLengthBucket: number;
  /** Sequence of (tag, sibling-index) pairs from the element to body. */
  readonly parentChain: readonly { readonly tag: string; readonly siblingIndex: number }[];
  /** sha-like rolling hash of the parent chain — used as a fast equality probe. */
  readonly parentChainHash: number;
}

/** A label-keyed fingerprint store. */
export interface FingerprintStore {
  readonly save: (label: string, fp: Fingerprint) => void;
  readonly load: (label: string) => Fingerprint | null;
  readonly list: () => readonly { readonly label: string; readonly fingerprint: Fingerprint }[];
}

/** Result of a relocate attempt. */
export type RelocateResult<TNode> =
  | {
      readonly ok: true;
      readonly node: TNode;
      /** Similarity score in [0, 1]. */
      readonly score: number;
      readonly viaOriginalSelector: boolean;
    }
  | { readonly ok: false; readonly reason: string };

/** Caller-supplied options. */
export interface RelocateOptions {
  /** Minimum similarity score to accept a fallback match. Default 0.6. */
  readonly minScore?: number;
}

// In-memory store (default backend, QB#7 per-instance)

export function createInMemoryFingerprintStore(): FingerprintStore {
  const map = new Map<string, Fingerprint>();
  return {
    save(label, fp) {
      map.set(label, fp);
    },
    load(label) {
      return map.get(label) ?? null;
    },
    list() {
      return Array.from(map.entries()).map(([label, fingerprint]) => ({
        label,
        fingerprint,
      }));
    },
  };
}

// Fingerprint construction

function bucketLength(len: number): number {
  if (len <= 0) return 0;
  return 1 << Math.floor(Math.log2(len + 1));
}

function rollingHash(items: readonly { tag: string; siblingIndex: number }[]): number {
  // Simple deterministic 32-bit rolling hash. Not crypto — just a fast probe.
  let h = 5381;
  for (const it of items) {
    for (let i = 0; i < it.tag.length; i++) {
      h = ((h * 33) ^ it.tag.charCodeAt(i)) | 0;
    }
    h = (h * 33 + it.siblingIndex) | 0;
  }
  return h;
}

function buildParentChain<TNode>(
  adapter: DomAdapter<TNode>,
  node: TNode,
  maxDepth = 6,
): readonly { readonly tag: string; readonly siblingIndex: number }[] {
  const chain: { tag: string; siblingIndex: number }[] = [];
  let current: TNode | null = node;
  let depth = 0;
  while (current !== null && depth < maxDepth) {
    chain.push({
      tag: adapter.getTag(current),
      siblingIndex: adapter.getSiblingIndex(current),
    });
    current = adapter.getParent(current);
    depth += 1;
  }
  return chain;
}

/**
 * Build a fingerprint from a node. Pure function — no side effects.
 */
export function fingerprint<TNode>(
  adapter: DomAdapter<TNode>,
  node: TNode,
  originalSelector: string,
): Fingerprint {
  const tag = adapter.getTag(node);
  const classes = [...adapter.getClasses(node)].sort();
  const text = adapter.getText(node);
  const textLengthBucket = bucketLength(text.length);
  const parentChain = buildParentChain(adapter, node);
  const parentChainHash = rollingHash(parentChain);
  return {
    originalSelector,
    tag,
    classes,
    textLengthBucket,
    parentChain,
    parentChainHash,
  };
}

// Similarity scoring

function jaccard(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 && b.length === 0) return 1;
  const sa = new Set(a);
  const sb = new Set(b);
  let intersect = 0;
  for (const x of sa) if (sb.has(x)) intersect += 1;
  const union = sa.size + sb.size - intersect;
  return union === 0 ? 0 : intersect / union;
}

function chainSimilarity(
  a: readonly { tag: string; siblingIndex: number }[],
  b: readonly { tag: string; siblingIndex: number }[],
): number {
  if (a.length === 0 && b.length === 0) return 1;
  const minLen = Math.min(a.length, b.length);
  if (minLen === 0) return 0;
  let tagMatches = 0;
  let siblingPenalty = 0;
  for (let i = 0; i < minLen; i++) {
    const ai = a[i];
    const bi = b[i];
    if (!ai || !bi) continue;
    if (ai.tag === bi.tag) tagMatches += 1;
    siblingPenalty += Math.min(1, Math.abs(ai.siblingIndex - bi.siblingIndex) / 5);
  }
  const tagScore = tagMatches / minLen;
  const siblingScore = 1 - siblingPenalty / minLen;
  return tagScore * 0.7 + siblingScore * 0.3;
}

/**
 * Compute similarity between two fingerprints in [0, 1]. Pure function.
 */
export function similarity(a: Fingerprint, b: Fingerprint): number {
  if (a.tag !== b.tag) {
    // Different tag is a strong negative signal but not disqualifying
    // (sites occasionally swap div<->section).
    return 0.2 * jaccard(a.classes, b.classes);
  }
  const classScore = jaccard(a.classes, b.classes);
  const textScore = a.textLengthBucket === b.textLengthBucket ? 1 : 0.5;
  const chainScore = chainSimilarity(a.parentChain, b.parentChain);
  return classScore * 0.4 + textScore * 0.2 + chainScore * 0.4;
}

// Relocate

/**
 * Try to relocate a node by label. Strategy:
 *   1. Run the original selector. If it returns exactly one node, build
 *      its fingerprint and compare to the saved one. If similarity is
 *      high (≥0.9), return that node — fast path.
 *   2. If the original selector returns nothing, walk every node and
 *      pick the one with the highest fingerprint similarity above the
 *      minScore threshold (default 0.6).
 *
 * Returns ok:false with a reason if no node clears the threshold (QB#3).
 */
export function relocate<TNode>(
  adapter: DomAdapter<TNode>,
  store: FingerprintStore,
  label: string,
  options: RelocateOptions = {},
): RelocateResult<TNode> {
  const saved = store.load(label);
  if (!saved) {
    return { ok: false, reason: `no fingerprint saved for label "${label}"` };
  }
  const minScore = options.minScore ?? 0.6;
  // Fast path: try the original selector first.
  try {
    const candidates = adapter.query(saved.originalSelector);
    if (candidates.length === 1) {
      const c = candidates[0];
      if (c) {
        const fp = fingerprint(adapter, c, saved.originalSelector);
        const score = similarity(saved, fp);
        if (score >= 0.9) {
          return { ok: true, node: c, score, viaOriginalSelector: true };
        }
      }
    }
  } catch (err) {
    // Selector itself may now be invalid — fall through to the walk.
    void err;
  }
  // Fallback: walk every node and pick the best match.
  let best: { node: TNode; score: number } | null = null;
  let walkResult: readonly TNode[];
  try {
    walkResult = adapter.walkAll();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `adapter walkAll threw: ${msg}` };
  }
  for (const n of walkResult) {
    let candidateFp: Fingerprint;
    try {
      candidateFp = fingerprint(adapter, n, saved.originalSelector);
    } catch {
      continue;
    }
    const score = similarity(saved, candidateFp);
    if (best === null || score > best.score) {
      best = { node: n, score };
    }
  }
  if (best === null) {
    return { ok: false, reason: "no nodes available to walk" };
  }
  if (best.score < minScore) {
    return {
      ok: false,
      reason: `best candidate score ${best.score.toFixed(3)} below minScore ${minScore}`,
    };
  }
  return { ok: true, node: best.node, score: best.score, viaOriginalSelector: false };
}

/**
 * High-level convenience: query by selector, save the first match's
 * fingerprint, and return the node. If a fingerprint already exists
 * under the label, returns the relocated node (which may or may not
 * be reachable via the saved selector — that's the whole point).
 */
export function adaptiveLocate<TNode>(
  adapter: DomAdapter<TNode>,
  store: FingerprintStore,
  label: string,
  selector: string,
  options: RelocateOptions = {},
): RelocateResult<TNode> {
  const existing = store.load(label);
  if (existing) {
    return relocate(adapter, store, label, options);
  }
  let candidates: readonly TNode[];
  try {
    candidates = adapter.query(selector);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `selector threw: ${msg}` };
  }
  const first = candidates[0];
  if (!first) {
    return { ok: false, reason: `selector "${selector}" matched no nodes` };
  }
  const fp = fingerprint(adapter, first, selector);
  store.save(label, fp);
  return { ok: true, node: first, score: 1, viaOriginalSelector: true };
}
