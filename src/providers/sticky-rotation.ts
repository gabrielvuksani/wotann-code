/**
 * Sticky round-robin rotation primitive.
 *
 * Ported from decolua/9router's `getRotatedModels` pattern
 * (open-sse/services/combo.js, lines 18-65).
 *
 * WHY STICKY?
 * Naive round-robin rotates per request, which defeats Anthropic's prompt
 * cache: every request lands on a different credential's cache context and
 * triggers a full prefix re-fingerprint. Sticky rotation keeps the same
 * credential for `stickyLimit` consecutive uses (default 10), so a hot
 * conversation reuses the same prefix cache up to 10x before advancing.
 *
 * This is a pure primitive — no I/O, no env reads, no logging. State lives
 * in-memory per instance. The class is intentionally framework-agnostic so
 * the same shape can rotate credential IDs, model strings, host URLs, etc.
 *
 * NOT WIRED into account-pool / credential-pool yet. Rotating credentials
 * has auth + rate-limit consequences that need a separate integration
 * review. This commit ships the primitive + unit tests only.
 */

export interface StickyRotationOptions {
  /** Number of consecutive uses before advancing to the next item. Default 10. */
  readonly stickyLimit?: number;
  /** Items to rotate through, in priority order. Must be non-empty. */
  readonly items: readonly string[];
  /**
   * Optional caller-supplied tag (e.g. combo name, account-pool id).
   * Preserved verbatim and surfaced on the instance. Pure metadata —
   * `StickyRotation` does NOT use this to namespace state. Each instance
   * already owns its own state; namespacing is the caller's job (e.g. a
   * Map<rotationKey, StickyRotation>). Defaults to `undefined`.
   */
  readonly rotationKey?: string;
}

export interface StickyRotationStats {
  /** The item that the next `next()` call will return. */
  readonly current: string;
  /**
   * Uses remaining on `current` before rotation advances.
   * Always in the inclusive range [1, stickyLimit].
   */
  readonly usesRemaining: number;
  /** How many times rotation has advanced since construction. */
  readonly rotationCount: number;
}

const DEFAULT_STICKY_LIMIT = 10;

/**
 * Normalise stickyLimit to a positive integer. Mirrors the source pattern's
 * defensiveness: non-finite, NaN, zero, or negative values collapse to 1
 * (effectively per-request rotation, the safest fallback).
 */
function normaliseStickyLimit(raw: number | undefined): number {
  if (raw === undefined) return DEFAULT_STICKY_LIMIT;
  if (!Number.isFinite(raw)) return 1;
  const floored = Math.floor(raw);
  return floored > 0 ? floored : 1;
}

export class StickyRotation {
  /**
   * Frozen snapshot of items at construction. Held by reference but the
   * outer array is immutable from `StickyRotation`'s perspective — we
   * never mutate it. Caller-owned mutation after construction is
   * undefined behaviour.
   */
  readonly items: readonly string[];

  /** Resolved sticky limit (always >= 1). */
  readonly stickyLimit: number;

  /** Caller-supplied tag, preserved verbatim. */
  readonly rotationKey: string | undefined;

  /** Index into `items` of the currently-active rotation slot. */
  private currentIndex: number;

  /**
   * How many times `next()` has returned the current slot. When this
   * reaches `stickyLimit`, the NEXT call to `next()` advances the index
   * and resets the counter. (Same wrap semantics as the source pattern:
   * `nextUseCount >= normalizedStickyLimit` triggers advance.)
   */
  private consecutiveUseCount: number;

  /** Total number of times rotation has advanced. Read-only externally. */
  private advanceCount: number;

  constructor(options: StickyRotationOptions) {
    if (!options.items || options.items.length === 0) {
      throw new Error("StickyRotation: items must be a non-empty array");
    }
    this.items = options.items;
    this.stickyLimit = normaliseStickyLimit(options.stickyLimit);
    this.rotationKey = options.rotationKey;
    this.currentIndex = 0;
    this.consecutiveUseCount = 0;
    this.advanceCount = 0;
  }

  /**
   * Return the active item and consume one use.
   *
   * After `stickyLimit` consecutive returns of the same item, the next
   * call advances to the next item (wrapping at the end of `items`) and
   * resets the use counter. For a single-item array the index simply
   * wraps onto itself and the caller always sees the same value.
   */
  next(): string {
    const item = this.items[this.currentIndex];
    if (item === undefined) {
      // Unreachable: constructor guarantees non-empty `items` and we
      // always keep `currentIndex` in range. Tightens the type under
      // `noUncheckedIndexedAccess`.
      throw new Error("StickyRotation: invariant violated — index out of range");
    }
    this.consecutiveUseCount += 1;
    if (this.consecutiveUseCount >= this.stickyLimit) {
      this.currentIndex = (this.currentIndex + 1) % this.items.length;
      this.consecutiveUseCount = 0;
      this.advanceCount += 1;
    }
    return item;
  }

  /**
   * Return the active item WITHOUT consuming a use. Useful for diagnostic
   * logging or for callers that want to know which credential they would
   * receive without committing the cache-locality budget.
   */
  peek(): string {
    const item = this.items[this.currentIndex];
    if (item === undefined) {
      throw new Error("StickyRotation: invariant violated — index out of range");
    }
    return item;
  }

  /**
   * Manually advance to the next item and reset the use counter. Intended
   * for auth errors / rate-limit hits where the current credential is
   * known-bad and the caller wants to skip the rest of its sticky budget.
   * Counts as a rotation in `stats().rotationCount`.
   */
  forceRotate(): void {
    this.currentIndex = (this.currentIndex + 1) % this.items.length;
    this.consecutiveUseCount = 0;
    this.advanceCount += 1;
  }

  /**
   * Snapshot of current rotation state. Returns a new object on each call
   * (immutable from the caller's perspective — mutating the returned
   * object does not affect `StickyRotation` internals).
   */
  stats(): StickyRotationStats {
    const current = this.items[this.currentIndex];
    if (current === undefined) {
      throw new Error("StickyRotation: invariant violated — index out of range");
    }
    return {
      current,
      usesRemaining: this.stickyLimit - this.consecutiveUseCount,
      rotationCount: this.advanceCount,
    };
  }
}
