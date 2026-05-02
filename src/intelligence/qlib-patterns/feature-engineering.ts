/**
 * Generic time-series feature engineering — qlib-pattern port.
 * Inspired by https://github.com/microsoft/qlib's feature DSL,
 * stripped of all market/trading specifics.
 *
 * NOT a trading library. NOT a market predictor. NO financial advice.
 *
 * WHAT
 *   Pure functions for canonical time-series transforms over a
 *   typed `numeric[]` series: rolling mean, rolling std, lag,
 *   diff, percent-change, z-score normalization, and rolling
 *   min/max. All return new arrays; never mutate inputs.
 *
 * WHY
 *   These transforms apply to ANY numeric stream WOTANN observes:
 *   token usage, latency samples, cost-per-query, daemon-tick gaps.
 *   Distinct from src/intelligence/quant/time-series.ts which is the
 *   stats-summary path; this is the rolling-window transform path.
 *
 * QUALITY BARS
 *   QB #6  honest stubs — empty/short series return empty arrays,
 *          NaN values are rejected at boundary.
 *   QB #7  zero module-level state.
 */

// ── Helpers ───────────────────────────────────────────────

function assertFiniteSeries(name: string, xs: readonly number[]): void {
  for (const v of xs) {
    if (!Number.isFinite(v)) {
      throw new Error(`${name}: series contains non-finite value`);
    }
  }
}

function assertWindow(window: number): void {
  if (!Number.isFinite(window) || window < 1 || !Number.isInteger(window)) {
    throw new Error(`window must be a positive integer, got ${window}`);
  }
}

// ── Rolling statistics ────────────────────────────────────

/**
 * Rolling mean over `window`. Output length matches input; positions
 * before the window is full hold `null` (typed as `number | null`).
 */
export function rollingMean(xs: readonly number[], window: number): readonly (number | null)[] {
  assertFiniteSeries("rollingMean", xs);
  assertWindow(window);
  const out: (number | null)[] = [];
  let sum = 0;
  for (let i = 0; i < xs.length; i++) {
    const xi = xs[i] ?? 0;
    sum += xi;
    if (i >= window) {
      const drop = xs[i - window] ?? 0;
      sum -= drop;
    }
    out.push(i + 1 >= window ? sum / window : null);
  }
  return out;
}

/**
 * Rolling std (population, not sample) over `window`. Same pre-fill
 * convention as rollingMean.
 */
export function rollingStd(xs: readonly number[], window: number): readonly (number | null)[] {
  assertFiniteSeries("rollingStd", xs);
  assertWindow(window);
  const out: (number | null)[] = [];
  for (let i = 0; i < xs.length; i++) {
    if (i + 1 < window) {
      out.push(null);
      continue;
    }
    const slice = xs.slice(i + 1 - window, i + 1);
    const mean = slice.reduce((a, b) => a + b, 0) / window;
    const variance = slice.reduce((a, b) => a + (b - mean) * (b - mean), 0) / window;
    out.push(Math.sqrt(variance));
  }
  return out;
}

/** Rolling min over window. */
export function rollingMin(xs: readonly number[], window: number): readonly (number | null)[] {
  assertFiniteSeries("rollingMin", xs);
  assertWindow(window);
  const out: (number | null)[] = [];
  for (let i = 0; i < xs.length; i++) {
    if (i + 1 < window) {
      out.push(null);
      continue;
    }
    out.push(Math.min(...xs.slice(i + 1 - window, i + 1)));
  }
  return out;
}

/** Rolling max over window. */
export function rollingMax(xs: readonly number[], window: number): readonly (number | null)[] {
  assertFiniteSeries("rollingMax", xs);
  assertWindow(window);
  const out: (number | null)[] = [];
  for (let i = 0; i < xs.length; i++) {
    if (i + 1 < window) {
      out.push(null);
      continue;
    }
    out.push(Math.max(...xs.slice(i + 1 - window, i + 1)));
  }
  return out;
}

// ── Lagging & differencing ────────────────────────────────

/**
 * Lag the series by `k` positions. First `k` outputs are `null`.
 */
export function lag(xs: readonly number[], k: number): readonly (number | null)[] {
  assertFiniteSeries("lag", xs);
  if (!Number.isInteger(k) || k < 1) {
    throw new Error(`lag: k must be a positive integer, got ${k}`);
  }
  const out: (number | null)[] = [];
  for (let i = 0; i < xs.length; i++) {
    out.push(i < k ? null : (xs[i - k] ?? null));
  }
  return out;
}

/** First-difference: x[i] - x[i-1]. First output is `null`. */
export function diff(xs: readonly number[]): readonly (number | null)[] {
  assertFiniteSeries("diff", xs);
  const out: (number | null)[] = [];
  for (let i = 0; i < xs.length; i++) {
    if (i === 0) {
      out.push(null);
      continue;
    }
    const cur = xs[i] ?? 0;
    const prev = xs[i - 1] ?? 0;
    out.push(cur - prev);
  }
  return out;
}

/** Percent change: (x[i] - x[i-1]) / x[i-1]. First output is `null`. */
export function pctChange(xs: readonly number[]): readonly (number | null)[] {
  assertFiniteSeries("pctChange", xs);
  const out: (number | null)[] = [];
  for (let i = 0; i < xs.length; i++) {
    if (i === 0) {
      out.push(null);
      continue;
    }
    const cur = xs[i] ?? 0;
    const prev = xs[i - 1] ?? 0;
    out.push(prev === 0 ? null : (cur - prev) / prev);
  }
  return out;
}

// ── Normalization ─────────────────────────────────────────

/**
 * Z-score: (x - mean) / std over the entire series. Returns empty
 * array for empty input. Returns 0s when std is 0 (constant series).
 */
export function zScore(xs: readonly number[]): readonly number[] {
  assertFiniteSeries("zScore", xs);
  if (xs.length === 0) return [];
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const variance = xs.reduce((a, b) => a + (b - mean) * (b - mean), 0) / xs.length;
  const std = Math.sqrt(variance);
  if (std === 0) return xs.map(() => 0);
  return xs.map((x) => (x - mean) / std);
}
