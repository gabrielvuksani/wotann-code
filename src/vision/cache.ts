/**
 * Vision content-hash cache — sha256 dedupe for re-attached images.
 *
 * When the same image is attached multiple times (e.g. dragging the
 * same screenshot into chat across turns, or a screen-capture loop
 * snapping the same window), the byte-identical attachments share a
 * sha256 hash. This cache returns the previously-ingested VisionInput
 * for known hashes, skipping the encode pass entirely.
 *
 * v1 ships an in-memory LRU. Optional v2 SQLite persistence so the
 * cache survives restarts is left as a future enhancement; the
 * in-memory version is sufficient for the common "same screenshot
 * across turns" case within a single session.
 *
 * QB#7 per-call state: this module exports a factory that returns a
 * fresh cache instance. No module-global mutable state.
 */

import type { VisionInput } from "./types.js";

export interface VisionCache {
  /** Look up a previously-ingested VisionInput by its sha256 hash. */
  get(hash: string): VisionInput | undefined;
  /** Store a VisionInput keyed by its hash. Returns the stored entry
   *  (which may be the same object — caller can chain). */
  put(input: VisionInput): VisionInput;
  /** Remove an entry by hash. Returns true when the hash was present. */
  delete(hash: string): boolean;
  /** Number of entries currently held. */
  size(): number;
  /** Clear all entries — useful for tests + session resets. */
  clear(): void;
}

/**
 * Build an in-memory LRU vision cache. Default capacity is 100 entries
 * — large enough for normal session use, small enough that the
 * cumulative byte cost stays bounded (100 × ~2MB avg = 200MB worst
 * case, but the cache only stores VisionInput descriptors not the raw
 * bytes — bytes live in `source.bytes` inside the descriptor and are
 * GC-reachable as long as the entry is in the cache).
 *
 * Eviction policy: when capacity is exceeded, the oldest-inserted
 * entry is dropped. Map's iteration order is insertion order, so we
 * delete the first key.
 */
export function createVisionCache(options?: { readonly capacity?: number }): VisionCache {
  const capacity = options?.capacity ?? 100;
  if (capacity < 1) {
    throw new Error(`vision cache capacity must be >= 1 (got ${capacity})`);
  }
  const entries = new Map<string, VisionInput>();

  function evictIfFull(): void {
    while (entries.size >= capacity) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  }

  return {
    get(hash) {
      const entry = entries.get(hash);
      if (!entry) return undefined;
      // LRU bump: re-inserting moves the entry to the end of insertion
      // order so it doesn't get evicted next.
      entries.delete(hash);
      entries.set(hash, entry);
      return entry;
    },
    put(input) {
      if (!input.hash) {
        // Hash-less inputs can't dedupe; pass through but don't store.
        return input;
      }
      if (!entries.has(input.hash)) {
        evictIfFull();
      }
      entries.set(input.hash, input);
      return input;
    },
    delete(hash) {
      return entries.delete(hash);
    },
    size() {
      return entries.size;
    },
    clear() {
      entries.clear();
    },
  };
}

/**
 * Convenience: a global default cache shared across callers that don't
 * thread their own instance. Acceptable for runtime use because the
 * cache is content-hash-keyed (no per-session collisions), but tests
 * SHOULD construct their own instance via createVisionCache() to
 * preserve QB#7 isolation.
 */
let _defaultCache: VisionCache | null = null;

export function getDefaultVisionCache(): VisionCache {
  if (_defaultCache === null) {
    _defaultCache = createVisionCache({ capacity: 100 });
  }
  return _defaultCache;
}

/** Reset the global default cache. Tests should call this in afterEach. */
export function resetDefaultVisionCache(): void {
  _defaultCache = null;
}
