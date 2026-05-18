/**
 * viewport-guard — guarantee a renderable terminal viewport before Ink mounts.
 *
 * Ink computes its Yoga root-box width from `stdout.columns` DIRECTLY.
 * Under `npx` wrappers, pipes, CI, and PTYs that don't report a size,
 * `columns` is `undefined` → Ink's root width collapses to 0 → every
 * glyph wraps onto its own line and box-drawing characters corrupt.
 * Verified via a PTY harness: the V3 shell rendered as unreadable
 * one-character-per-line soup with no usable prompt. WOTANN's own
 * `WidthAwareLayout` falls back to 80, but that governs only WOTANN
 * components — it never reaches Ink's root container.
 *
 * This guard repairs the stream Ink will read, and ONLY when the
 * reported geometry is invalid (undefined / 0 / negative / non-finite).
 * On a real TTY, `columns` is already valid so the stream is never
 * touched (important: `tty.WriteStream#columns` is a getter — we must
 * not assign to it when it's live).
 */

export interface Viewport {
  readonly columns: number;
  readonly rows: number;
}

const DEFAULT_VIEWPORT: Viewport = { columns: 80, rows: 24 };

function isUsable(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n) && n > 0;
}

type GeometryStream = { columns?: unknown; rows?: unknown } | null | undefined;

/**
 * Ensure `stream` reports a usable {columns, rows}. Mutates the stream
 * in place only for the dimensions that are invalid, then returns the
 * effective viewport. Never throws — a null/garbage stream yields the
 * fallback without mutation.
 */
export function ensureRenderableViewport(
  stream: GeometryStream = process.stdout as unknown as GeometryStream,
  fallback: Viewport = DEFAULT_VIEWPORT,
): Viewport {
  if (stream === null || typeof stream !== "object") {
    return { columns: fallback.columns, rows: fallback.rows };
  }

  const cols = isUsable(stream.columns) ? stream.columns : fallback.columns;
  const rows = isUsable(stream.rows) ? stream.rows : fallback.rows;

  if (!isUsable(stream.columns)) {
    try {
      stream.columns = cols;
    } catch {
      // tty getter without setter, or frozen stream — the returned
      // viewport still lets callers pass an explicit width to Ink.
    }
  }
  if (!isUsable(stream.rows)) {
    try {
      stream.rows = rows;
    } catch {
      /* see above */
    }
  }

  return { columns: cols, rows: rows };
}
