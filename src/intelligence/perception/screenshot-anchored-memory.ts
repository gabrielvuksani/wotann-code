/**
 * screenshot-anchored-memory — index agent observations + actions by
 * the screenshot region they happened in, so a replay debugger can
 * answer "what did the agent see when it clicked Submit?".
 *
 * INSPIRATION (verified May 2026)
 * ─────────────────────────────────────────────────────────────────────
 *  Anthropic Computer Use docs — every action returns a fresh
 *    screenshot for the next turn:
 *    https://platform.claude.com/docs/en/docs/build-with-claude/computer-use
 *    "After each step, take a screenshot and carefully evaluate if
 *     you have achieved the right outcome."
 *  ChatGPT Atlas "browser memories" — Atlas remembers facts and
 *    insights from visited pages, with privacy controls:
 *    https://openai.com/index/introducing-chatgpt-atlas/
 *  WOTANN's `intelligence/multimodal-extract.ts` extracts text from
 *    images already; this module is the spatial inverse — given
 *    coordinates inside an image, find what we recorded there.
 *
 * Pure data layer. The `index` is an immutable map keyed by
 * screenshot id; entries inside hold rectangles + observations. A
 * `lookupRegion` query intersects a rectangle against the index and
 * returns matching entries.
 *
 * QUALITY BARS
 *   - QB#1 immutable: every record + index is `readonly`, ops return
 *     new copies
 *   - QB#6 honest stub: lookups return `[]` for empty inputs (never
 *     throws, never invents)
 *   - QB#7 stateless: no module-level mutable state
 *   - QB#13 no env reads
 *   - QB#19 helpers all consumed by the public API
 */

// ── Types ────────────────────────────────────────────────────────────

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface AnchoredObservation {
  readonly id: string;
  readonly screenshotId: string;
  readonly region: Rect;
  /** Free-form note: "clicked Submit", "saw error 'Invalid email'", etc. */
  readonly note: string;
  /** ms since unix epoch. */
  readonly timestamp: number;
  /** Optional anchor type for filtering. */
  readonly kind?: "action" | "observation" | "error";
}

export interface AnchoredIndex {
  /** Map screenshot-id → list of observations on that screenshot. */
  readonly byScreenshot: Readonly<Record<string, readonly AnchoredObservation[]>>;
}

// ── Construction ─────────────────────────────────────────────────────

export function emptyIndex(): AnchoredIndex {
  return Object.freeze({
    byScreenshot: Object.freeze({}) as Readonly<Record<string, readonly AnchoredObservation[]>>,
  });
}

export function recordObservation(index: AnchoredIndex, obs: AnchoredObservation): AnchoredIndex {
  const existing = index.byScreenshot[obs.screenshotId] ?? [];
  const next: Record<string, readonly AnchoredObservation[]> = {
    ...index.byScreenshot,
    [obs.screenshotId]: Object.freeze([...existing, obs]) as readonly AnchoredObservation[],
  };
  return Object.freeze({
    byScreenshot: Object.freeze(next) as Readonly<Record<string, readonly AnchoredObservation[]>>,
  });
}

// ── Geometry ─────────────────────────────────────────────────────────

/** Rectangle intersection test. */
export function rectsIntersect(a: Rect, b: Rect): boolean {
  if (a.w <= 0 || a.h <= 0 || b.w <= 0 || b.h <= 0) return false;
  if (a.x + a.w <= b.x) return false;
  if (b.x + b.w <= a.x) return false;
  if (a.y + a.h <= b.y) return false;
  if (b.y + b.h <= a.y) return false;
  return true;
}

/** Intersection-over-union for two rectangles. 0 if disjoint. */
export function rectIoU(a: Rect, b: Rect): number {
  if (!rectsIntersect(a, b)) return 0;
  const ix = Math.max(a.x, b.x);
  const iy = Math.max(a.y, b.y);
  const ix2 = Math.min(a.x + a.w, b.x + b.w);
  const iy2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, ix2 - ix) * Math.max(0, iy2 - iy);
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/** Point-in-rect test. */
export function pointInRect(px: number, py: number, r: Rect): boolean {
  return px >= r.x && px < r.x + r.w && py >= r.y && py < r.y + r.h;
}

// ── Queries ──────────────────────────────────────────────────────────

export interface LookupRegionQuery {
  readonly screenshotId: string;
  readonly region: Rect;
  /** Minimum IoU for a match. Default 0.0 (any overlap). */
  readonly minIoU?: number;
  readonly kind?: AnchoredObservation["kind"];
}

/** Return all observations on the given screenshot whose region
 *  overlaps the query region (with optional minIoU). */
export function lookupRegion(
  index: AnchoredIndex,
  q: LookupRegionQuery,
): readonly AnchoredObservation[] {
  const list = index.byScreenshot[q.screenshotId];
  if (!list || list.length === 0) return [];
  const minIoU = q.minIoU ?? 0;
  return list.filter((o) => {
    if (q.kind && o.kind !== q.kind) return false;
    if (minIoU <= 0) return rectsIntersect(o.region, q.region);
    return rectIoU(o.region, q.region) >= minIoU;
  });
}

export interface LookupPointQuery {
  readonly screenshotId: string;
  readonly x: number;
  readonly y: number;
  readonly kind?: AnchoredObservation["kind"];
}

/** Return all observations whose region contains the given point. */
export function lookupPoint(
  index: AnchoredIndex,
  q: LookupPointQuery,
): readonly AnchoredObservation[] {
  const list = index.byScreenshot[q.screenshotId];
  if (!list || list.length === 0) return [];
  return list.filter((o) => {
    if (q.kind && o.kind !== q.kind) return false;
    return pointInRect(q.x, q.y, o.region);
  });
}

/** Aggregate: number of observations across all screenshots. */
export function indexSize(index: AnchoredIndex): number {
  let n = 0;
  for (const k of Object.keys(index.byScreenshot)) {
    n += index.byScreenshot[k]?.length ?? 0;
  }
  return n;
}

/** Drop a single screenshot's observations. Used when the screenshot
 *  is evicted from the on-disk store. Returns a new index. */
export function dropScreenshot(index: AnchoredIndex, screenshotId: string): AnchoredIndex {
  if (!(screenshotId in index.byScreenshot)) return index;
  const next: Record<string, readonly AnchoredObservation[]> = {};
  for (const k of Object.keys(index.byScreenshot)) {
    if (k === screenshotId) continue;
    const v = index.byScreenshot[k];
    if (v) next[k] = v;
  }
  return Object.freeze({
    byScreenshot: Object.freeze(next) as Readonly<Record<string, readonly AnchoredObservation[]>>,
  });
}
