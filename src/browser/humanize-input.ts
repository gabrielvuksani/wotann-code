/**
 * Behavioral input humanization — defeats FingerprintJS / Cloudflare bot
 * detection by generating mouse paths, typing cadences, and scroll
 * profiles indistinguishable from human behavior.
 *
 * Ported from CloakBrowser research. WOTANN already uses Camoufox for
 * browser-side stealth (fingerprint masking, WebGL spoof, canvas noise),
 * but Camoufox does NOT humanize INPUT — straight-line mouse paths and
 * uniform keypress intervals are the most reliable bot tells.
 *
 * This module emits driver-agnostic event streams:
 *   - readonly Point[]       — mouse path with cubic-Bézier curvature
 *   - readonly TypingEvent[] — press/backspace stream with bigram-aware
 *                              cadence + occasional typo+correction
 *   - readonly ScrollEvent[] — accel/cruise/decel scroll profile
 *
 * The runner (chrome-bridge, atomic-actions, etc.) consumes these as
 * timed sequences and dispatches via CDP / Playwright.
 *
 * QUALITY BARS
 *   - QB#1  immutable: all inputs `readonly`, all outputs `Object.freeze`d
 *   - QB#6  honest output: deterministic with seed; no Math.random leakage
 *   - QB#7  per-call state: mulberry32 PRNG is local to each call
 *   - QB#11 sibling-site scan: only this module owns input humanization
 *   - QB#13 env guard: zero `process.env` reads
 *
 * NO deps: mulberry32 PRNG is ~10 LOC inline.
 */

// ── Types ────────────────────────────────────────────────────────────────

export interface Point {
  readonly x: number;
  readonly y: number;
  readonly t: number; // time offset in ms
}

export interface MouseHumanizeOptions {
  readonly startMs?: number;
  readonly minDurationMs?: number;
  readonly maxDurationMs?: number;
  readonly seed?: number;
  readonly overshoot?: boolean;
}

export interface TypingHumanizeOptions {
  readonly text: string;
  readonly startMs?: number;
  readonly meanIntervalMs?: number;
  readonly typoProbability?: number;
  readonly seed?: number;
}

export interface TypingEvent {
  readonly type: "press" | "backspace";
  readonly key: string;
  readonly t: number; // ms offset
}

export interface ScrollHumanizeOptions {
  readonly fromY: number;
  readonly toY: number;
  readonly startMs?: number;
  readonly seed?: number;
}

export interface ScrollEvent {
  readonly y: number;
  readonly t: number;
}

// ── Deterministic PRNG (mulberry32) ──────────────────────────────────────

/**
 * mulberry32 — a tiny seeded PRNG with full 2^32 period. Output is
 * deterministic for a given seed and uniformly distributed in [0, 1).
 *
 * Chosen over Math.random because Math.random is not seedable and would
 * make the module untestable + non-reproducible across CI runs.
 */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return function rng(): number {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

// ── Mouse path — cubic Bézier with overshoot ─────────────────────────────

/**
 * Cubic Bézier interpolation. Order 3 (4 control points, including the
 * endpoints) is enough to model the slight curvature humans introduce
 * via wrist-pivot, while staying cheap to sample. Higher orders add
 * micro-wiggle but are statistically detectable as over-smooth.
 */
function cubicBezier(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const u = 1 - t;
  const uu = u * u;
  const uuu = uu * u;
  const tt = t * t;
  const ttt = tt * t;
  return uuu * p0 + 3 * uu * t * p1 + 3 * u * tt * p2 + ttt * p3;
}

/**
 * Variable-density timestep — humans accelerate from rest, cruise mid-path,
 * decelerate to settle. We sample with an ease-in-out curve so endpoints
 * are denser (slower velocity) and the middle is sparser (faster velocity).
 * This is the inverse of constant-time sampling that bots use.
 */
function easeInOutSine(t: number): number {
  return -(Math.cos(Math.PI * t) - 1) / 2;
}

export function humanizeMousePath(
  from: Point,
  to: Point,
  opts: MouseHumanizeOptions = {},
): readonly Point[] {
  const startMs = opts.startMs ?? 0;
  const minDur = opts.minDurationMs ?? 200;
  const maxDur = opts.maxDurationMs ?? 1200;
  const seed = opts.seed ?? 0xc0ffee;
  const overshoot = opts.overshoot !== false; // default true

  const rng = mulberry32(seed);

  // Total duration scales with Euclidean distance, clamped.
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  const baseDur = clamp(dist * 1.8 + 180, minDur, maxDur);
  const duration = baseDur * (0.85 + rng() * 0.3); // ±15% jitter

  // Sample count scales with distance — ~1 sample per 8px, min 14.
  const sampleCount = Math.max(14, Math.min(80, Math.round(dist / 8) + 14));

  // Bézier control points — perpendicular offset proportional to distance.
  // Sign of offset is randomized so curves can bow either way.
  const perpX = -dy / (dist || 1);
  const perpY = dx / (dist || 1);
  const curvature = (0.15 + rng() * 0.25) * (rng() < 0.5 ? -1 : 1);
  const offset = dist * curvature;

  const c1x = from.x + dx * 0.3 + perpX * offset;
  const c1y = from.y + dy * 0.3 + perpY * offset;
  const c2x = from.x + dx * 0.7 + perpX * offset * 0.6;
  const c2y = from.y + dy * 0.7 + perpY * offset * 0.6;

  // Optional overshoot — sail slightly past `to`, then settle. Computed
  // as a target a few px beyond `to` along the path direction.
  const overshootMagnitude = overshoot ? clamp(dist * 0.04, 2, 18) : 0;
  const dirX = dx / (dist || 1);
  const dirY = dy / (dist || 1);
  const overshootX = to.x + dirX * overshootMagnitude;
  const overshootY = to.y + dirY * overshootMagnitude;

  // Phase split: 0..0.85 = main path to overshoot target,
  //              0.85..1.0 = settle back from overshoot to true target.
  const mainEnd = overshoot ? 0.85 : 1.0;
  const points: Point[] = [];

  for (let i = 0; i < sampleCount; i++) {
    const raw = i / (sampleCount - 1);
    const eased = easeInOutSine(raw);

    let x: number;
    let y: number;

    if (!overshoot || eased <= mainEnd) {
      // Main Bézier path. Re-map eased into [0,1] over the main phase.
      const localT = overshoot ? eased / mainEnd : eased;
      const targetX = overshoot ? overshootX : to.x;
      const targetY = overshoot ? overshootY : to.y;
      x = cubicBezier(from.x, c1x, c2x, targetX, localT);
      y = cubicBezier(from.y, c1y, c2y, targetY, localT);
    } else {
      // Settle phase — straight lerp from overshoot back to true target.
      const localT = (eased - mainEnd) / (1 - mainEnd);
      x = lerp(overshootX, to.x, localT);
      y = lerp(overshootY, to.y, localT);
    }

    // Micro-jitter — sub-pixel hand tremor, larger mid-path than endpoints.
    const jitterScale = 4 * raw * (1 - raw); // peaks at 0.5
    const jx = (rng() - 0.5) * jitterScale;
    const jy = (rng() - 0.5) * jitterScale;

    const t = startMs + eased * duration;

    if (i === 0) {
      // Anchor first sample exactly at `from` — no jitter on entry.
      points.push(Object.freeze({ x: from.x, y: from.y, t: startMs }));
    } else if (i === sampleCount - 1) {
      // Anchor last sample exactly at `to` — no jitter on exit.
      points.push(Object.freeze({ x: to.x, y: to.y, t: startMs + duration }));
    } else {
      points.push(Object.freeze({ x: x + jx, y: y + jy, t }));
    }
  }

  return Object.freeze(points);
}

// ── Typing — bigram-aware cadence with occasional typo+correction ────────

/**
 * Common-letter bigrams — these pairs are typed faster than average
 * because the muscle memory for the transition is over-trained. Source:
 * Norvig's letter-pair frequency analysis of the Google Books corpus.
 *
 * Values are speed multipliers: <1 = faster than mean, >1 = slower.
 */
const FAST_BIGRAMS: Readonly<Record<string, number>> = Object.freeze({
  th: 0.7,
  he: 0.72,
  in: 0.75,
  er: 0.76,
  an: 0.77,
  re: 0.78,
  on: 0.78,
  at: 0.79,
  en: 0.79,
  nd: 0.8,
  ti: 0.8,
  es: 0.81,
  or: 0.81,
  te: 0.82,
  of: 0.82,
  ed: 0.82,
  is: 0.83,
  it: 0.83,
  al: 0.84,
  ar: 0.84,
  st: 0.84,
  to: 0.85,
  nt: 0.85,
  ng: 0.86,
  se: 0.86,
});

/**
 * Rare bigrams — letter pairs that are awkward on QWERTY (cross-hand
 * with no rhythm, or same-finger transitions) take longer than average.
 */
const SLOW_BIGRAMS: Readonly<Record<string, number>> = Object.freeze({
  qz: 1.6,
  qx: 1.55,
  jq: 1.5,
  zx: 1.5,
  qj: 1.5,
  vq: 1.45,
  bq: 1.45,
  gz: 1.4,
  pz: 1.4,
  fz: 1.4,
  kz: 1.4,
  vx: 1.35,
  jx: 1.35,
  zq: 1.35,
  xz: 1.3,
});

/**
 * Adjacent-key typo map — when a typo fires, the wrong key is usually
 * a neighbour on QWERTY. Maps each lowercase letter to a string of
 * candidate neighbour keys.
 */
const QWERTY_NEIGHBOURS: Readonly<Record<string, string>> = Object.freeze({
  q: "wa",
  w: "qeasd",
  e: "wrsdf",
  r: "etdfg",
  t: "ryfgh",
  y: "tughj",
  u: "yihjk",
  i: "uojkl",
  o: "ipkl",
  p: "ol",
  a: "qwsz",
  s: "awedxz",
  d: "serfcx",
  f: "dergvc",
  g: "frthbv",
  h: "gtynbj",
  j: "hyuknm",
  k: "juilm",
  l: "kiop",
  z: "asx",
  x: "zsdc",
  c: "xdfv",
  v: "cfgb",
  b: "vghn",
  n: "bhjm",
  m: "njk",
});

function bigramMultiplier(prev: string, cur: string): number {
  if (!prev || !cur) return 1;
  const key = (prev + cur).toLowerCase();
  const fast = FAST_BIGRAMS[key];
  if (fast !== undefined) return fast;
  const slow = SLOW_BIGRAMS[key];
  if (slow !== undefined) return slow;
  return 1;
}

function neighbourTypo(ch: string, rng: () => number): string | null {
  const low = ch.toLowerCase();
  const pool = QWERTY_NEIGHBOURS[low];
  if (!pool || pool.length === 0) return null;
  const idx = Math.floor(rng() * pool.length);
  const wrong = pool[idx];
  if (wrong === undefined) return null;
  // Preserve case of the original character.
  return ch === low ? wrong : wrong.toUpperCase();
}

export function humanizeTyping(opts: TypingHumanizeOptions): readonly TypingEvent[] {
  const text = opts.text;
  const startMs = opts.startMs ?? 0;
  const meanInterval = opts.meanIntervalMs ?? 65;
  const typoProb = clamp(opts.typoProbability ?? 0.02, 0, 1);
  const seed = opts.seed ?? 0xfeedface;
  const rng = mulberry32(seed);

  const events: TypingEvent[] = [];
  let t = startMs;
  let prev = "";

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === undefined) continue;

    // Per-character interval = mean * bigram multiplier * jitter(±30%)
    const bigram = bigramMultiplier(prev, ch);
    const jitter = 0.7 + rng() * 0.6; // 0.7..1.3
    const interval = meanInterval * bigram * jitter;
    t += interval;

    // Roll for typo BEFORE emitting the real key.
    if (typoProb > 0 && rng() < typoProb) {
      const wrong = neighbourTypo(ch, rng);
      if (wrong !== null) {
        // Emit the wrong key.
        events.push(Object.freeze({ type: "press", key: wrong, t }));
        // Pause briefly (~realization time), then backspace.
        const realization = meanInterval * (1.5 + rng() * 1.2);
        t += realization;
        events.push(Object.freeze({ type: "backspace", key: "Backspace", t }));
        // Brief pause before retry.
        const retry = meanInterval * (0.6 + rng() * 0.5);
        t += retry;
      }
    }

    // Emit the correct key.
    events.push(Object.freeze({ type: "press", key: ch, t }));
    prev = ch;
  }

  return Object.freeze(events);
}

// ── Scroll — accel/cruise/decel profile ──────────────────────────────────

/**
 * Human scroll profiles have three distinct phases:
 *   1. Acceleration — short ramp-up from rest (~15-25% of duration)
 *   2. Cruise       — sustained peak velocity through the middle
 *   3. Deceleration — soft landing on the target Y (~25-35% of duration)
 *
 * Bot scroll detection looks for either constant-velocity (instant jump)
 * or linear ramp (uniformly accelerated). This profile uses a trapezoid
 * with rounded corners that matches real wheel/trackpad behavior.
 */
export function humanizeScroll(opts: ScrollHumanizeOptions): readonly ScrollEvent[] {
  const fromY = opts.fromY;
  const toY = opts.toY;
  const startMs = opts.startMs ?? 0;
  const seed = opts.seed ?? 0xdecaf;
  const rng = mulberry32(seed);

  const distance = toY - fromY;
  const absDist = Math.abs(distance);

  // Total duration scales with distance — roughly 1.2ms per pixel,
  // clamped to a reasonable range, ±15% jitter.
  const duration = clamp(absDist * 1.2 + 200, 250, 2500) * (0.85 + rng() * 0.3);

  // ~50ms tick interval per spec, with small jitter so ticks don't land
  // on a perfectly periodic grid.
  const baseTick = 50;
  const tickCount = Math.max(6, Math.round(duration / baseTick));

  // Phase boundaries — accel = first 20%, decel = last 30%, cruise = middle.
  const accelEnd = 0.2;
  const decelStart = 0.7;

  /**
   * Velocity profile sampled at normalized time u ∈ [0,1]:
   *   - accel:    smoothstep from 0 → 1 over [0, accelEnd]
   *   - cruise:   constant 1 over [accelEnd, decelStart]
   *   - decel:    smoothstep from 1 → 0 over [decelStart, 1]
   * The displacement at time u is the integral of velocity * total_distance.
   * We pre-compute via numeric integration so the curve is exact.
   */
  function velocity(u: number): number {
    if (u < accelEnd) {
      const local = u / accelEnd;
      return local * local * (3 - 2 * local); // smoothstep
    }
    if (u < decelStart) {
      return 1;
    }
    const local = (u - decelStart) / (1 - decelStart);
    const eased = local * local * (3 - 2 * local);
    return 1 - eased;
  }

  // Integrate velocity over the full range so we can normalize.
  const integrationSteps = 200;
  let totalIntegral = 0;
  for (let i = 0; i < integrationSteps; i++) {
    const u = (i + 0.5) / integrationSteps;
    totalIntegral += velocity(u);
  }
  totalIntegral /= integrationSteps;
  // totalIntegral is now the time-averaged velocity. distance = duration * mean_v.
  // We scale velocity by (distance / (duration * totalIntegral)) when emitting.
  const scale = distance / (duration * totalIntegral);

  const events: ScrollEvent[] = [];
  let y = fromY;
  events.push(Object.freeze({ y: fromY, t: startMs }));

  let lastT = 0;
  for (let i = 1; i < tickCount - 1; i++) {
    const u = i / (tickCount - 1);
    const tickT = u * duration;
    const dt = tickT - lastT;
    // Mid-tick velocity for trapezoidal integration of the segment.
    const midU = (u + lastT / duration) / 2;
    const v = velocity(midU) * scale;
    y += v * dt;
    lastT = tickT;
    // Small per-tick timing jitter (±15% of base tick), but keep monotonic.
    const jitterT = startMs + tickT + (rng() - 0.5) * baseTick * 0.3;
    const t = Math.max(events[events.length - 1]!.t + 1, Math.min(startMs + duration - 1, jitterT));
    events.push(Object.freeze({ y, t }));
  }

  // Anchor exact endpoint.
  events.push(Object.freeze({ y: toY, t: startMs + duration }));
  return Object.freeze(events);
}
