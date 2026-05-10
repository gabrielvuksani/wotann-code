/**
 * Adaptive selectors — selectors that survive DOM redesigns by tracking
 * element fingerprints and auto-relocating via fuzzy match.
 *
 * Modeled on D4Vinci/Scrapling's adaptive-selector pattern: a CSS / XPath
 * selector usually breaks when a site redesigns. Adaptive selectors store
 * enough metadata about the element (text, position-in-tree, sibling
 * context, attributes) that the lookup can FALL BACK to fuzzy matching
 * when the original selector misses.
 *
 * Pure data layer — accepts a typed `ElementShape` (a plain object), NOT
 * a real DOM node. The driver (chrome-bridge / camoufox-backend / agentic-
 * browser) is responsible for projecting real elements into ElementShape
 * before calling buildFingerprint / score / findBestMatch. This keeps the
 * module DOM-free, deterministic, and trivially unit-testable.
 *
 * QUALITY BARS
 *   - QB#1 immutable: every fingerprint, selector, and result type is
 *     `readonly`. mergeFingerprints returns a NEW fingerprint; it never
 *     mutates either input.
 *   - QB#3 honest tagged results: findBestMatch returns
 *     { ok: true, element, score } | { ok: false, reason } so callers
 *     can branch without throwing or guessing. score() returns a clamped
 *     [0,1] number — never NaN, never out of range.
 *   - QB#7 stateless: zero module-level mutable state. All inputs are
 *     parameters; outputs are pure functions of inputs. Threshold and
 *     scoring weights are exported `const`s callers can introspect.
 *   - QB#11 sibling-site: this module ONLY scores plain shapes — it does
 *     not touch DOM, CDP, or Playwright. The shape projection lives
 *     centrally in chrome-bridge / camoufox-backend (see those files).
 *   - QB#19 zombie-free: every exported symbol is referenced by tests
 *     and intended for the agentic-browser caller. No dead instances.
 */

// ── Core types ───────────────────────────────────────────────────────────

/**
 * A serialized snapshot of a DOM element. The driver projects a real
 * DOM node into this shape before handing it to the scorer.
 *
 * `prevSiblingText` / `nextSiblingText` are optional because root /
 * detached elements have no siblings. `attrs` excludes `id` and `class`
 * (those live in their own fields) to keep the attr-set comparison
 * focused on stable hooks like `data-testid`, `aria-label`, `name`,
 * `role`, `type`, `href`, `name`, etc.
 */
export interface ElementShape {
  readonly tag: string;
  readonly id?: string;
  readonly classNames: readonly string[];
  readonly textContent: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly prevSiblingText?: string;
  readonly nextSiblingText?: string;
  readonly cssPath: string;
  readonly xpath: string;
}

/**
 * The persisted fingerprint of an element. Computed once at capture
 * time, then re-scored against live candidates whenever the original
 * selector misses.
 *
 * `textContent` is bounded to 200 chars so fingerprints stay small in
 * storage and scoring stays O(1) per candidate.
 *
 * `siblingContext` is a single summarized string ("prev<<X>>next<<Y>>")
 * to make equality / similarity checks cheap.
 */
export interface ElementFingerprint {
  readonly tag: string;
  readonly id?: string;
  readonly classNames: readonly string[];
  readonly textContent: string; // first 200 chars
  readonly attrs: Readonly<Record<string, string>>;
  readonly siblingContext: string; // text content of prev/next siblings, summarized
  readonly cssPath: string; // original :nth-child path
  readonly xpath: string;
}

/**
 * The bundle the agentic browser persists per logical selector.
 *
 * `originalSelector` is what the user / planner asked for. When a fresh
 * `document.querySelector(originalSelector)` returns null, the caller
 * walks `fallbackStrategies` and rescores against `fingerprint` to
 * relocate the drifted element.
 */
export interface AdaptiveSelector {
  readonly originalSelector: string;
  readonly fingerprint: ElementFingerprint;
  readonly fallbackStrategies: readonly string[];
}

// ── Tunable scoring weights (exported so callers can introspect) ────────

export const SCORE_WEIGHTS = {
  tag: 0.2,
  id: 0.3,
  classOverlap: 0.2,
  textJaccard: 0.2,
  attrSetOverlap: 0.1,
} as const;

/**
 * Default minimum score for findBestMatch to consider a candidate a
 * match. Below this, callers receive { ok: false, reason: "below_threshold" }.
 */
export const DEFAULT_MATCH_THRESHOLD = 0.6;

/**
 * Texts shorter than this token count are considered "low-information".
 * Their Jaccard similarity is dampened so a short shared word like
 * "OK" doesn't anchor a match between unrelated buttons.
 */
const LOW_INFO_TOKEN_THRESHOLD = 3;

const TEXT_TOPK_TOKENS = 50;

// ── Pure helpers ─────────────────────────────────────────────────────────

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

function truncate(s: string, max: number): string {
  if (typeof s !== "string") return "";
  return s.length <= max ? s : s.slice(0, max);
}

function tokenize(text: string): readonly string[] {
  if (!text) return [];
  // Lowercase, split on non-word, drop empties. Stable across redesigns.
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 0);
}

function topKTokens(text: string, k: number): readonly string[] {
  const all = tokenize(text);
  if (all.length <= k) return all;
  return all.slice(0, k);
}

function jaccard<T>(a: readonly T[], b: readonly T[]): number {
  if (a.length === 0 && b.length === 0) return 1;
  const setA = new Set(a);
  const setB = new Set(b);
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersect = 0;
  for (const v of setA) {
    if (setB.has(v)) intersect++;
  }
  const union = setA.size + setB.size - intersect;
  if (union === 0) return 0;
  return intersect / union;
}

function attrSetKeys(attrs: Readonly<Record<string, string>>): readonly string[] {
  // Compare key=value pairs as a single token so both presence AND value
  // matter (data-testid="login" vs data-testid="signup" must not match).
  const keys: string[] = [];
  for (const [k, v] of Object.entries(attrs)) {
    keys.push(`${k}=${v}`);
  }
  return keys;
}

function summarizeSiblings(prev?: string, next?: string): string {
  const p = truncate((prev ?? "").trim(), 80);
  const n = truncate((next ?? "").trim(), 80);
  return `prev<<${p}>>next<<${n}>>`;
}

function freezeStringArray(arr: readonly string[]): readonly string[] {
  return Object.freeze([...arr]);
}

function freezeAttrs(attrs: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
  // Sort keys for deterministic equality between rebuilt fingerprints.
  const sorted: Record<string, string> = {};
  for (const k of Object.keys(attrs).sort()) {
    const v = attrs[k];
    if (typeof v === "string") sorted[k] = v;
  }
  return Object.freeze(sorted);
}

// ── Public API ───────────────────────────────────────────────────────────

/**
 * Build a fingerprint from an element shape. Pure. Input is not
 * mutated; output is fully frozen.
 */
export function buildFingerprint(element: ElementShape): ElementFingerprint {
  const fp: ElementFingerprint = {
    tag: (element.tag || "").toLowerCase(),
    ...(element.id ? { id: element.id } : {}),
    classNames: freezeStringArray(element.classNames ?? []),
    textContent: truncate((element.textContent ?? "").trim(), 200),
    attrs: freezeAttrs(element.attrs ?? {}),
    siblingContext: summarizeSiblings(element.prevSiblingText, element.nextSiblingText),
    cssPath: element.cssPath ?? "",
    xpath: element.xpath ?? "",
  };
  return Object.freeze(fp);
}

/**
 * Wrap a selector + element into a persistable AdaptiveSelector with
 * a built-in ordered list of fallback strategies. The strategies are
 * NAMES of approaches, not executable code — the caller's lookup
 * engine picks each one up and executes it against a live DOM.
 */
export function buildAdaptiveSelector(args: {
  readonly selector: string;
  readonly element: ElementShape;
}): AdaptiveSelector {
  const fingerprint = buildFingerprint(args.element);
  const strategies = freezeStringArray([
    "by-text",
    "by-attr-set",
    "by-sibling-context",
    "by-class-overlap",
    "by-xpath",
  ]);
  return Object.freeze({
    originalSelector: args.selector,
    fingerprint,
    fallbackStrategies: strategies,
  });
}

/**
 * Score a candidate element against a fingerprint. Returns a number
 * in [0,1]. Pure — never throws, never returns NaN.
 *
 * Components (weights from SCORE_WEIGHTS):
 *   - tag match           : 1 if exact, else 0
 *   - id match            : 1 if both have an id and they match, else
 *                           0. If neither has an id, the weight is
 *                           redistributed proportionally to other
 *                           components (we don't penalize id-less elts).
 *   - class overlap       : Jaccard of class name sets
 *   - text Jaccard        : Jaccard of top-K tokens, dampened when
 *                           total token count is below LOW_INFO threshold
 *   - attr set overlap    : Jaccard of "k=v" pairs
 */
export function score(candidate: ElementShape, fingerprint: ElementFingerprint): number {
  if (!candidate || !fingerprint) return 0;

  const cTag = (candidate.tag || "").toLowerCase();
  const fTag = fingerprint.tag.toLowerCase();
  const tagScore = cTag === fTag && cTag.length > 0 ? 1 : 0;

  // ID handling: if EITHER side lacks an id, redistribute the id weight
  // across the remaining components so we don't punish id-less DOMs.
  const bothHaveId = !!candidate.id && !!fingerprint.id;
  let idContribution = 0;
  let weightTag = SCORE_WEIGHTS.tag;
  let weightClass = SCORE_WEIGHTS.classOverlap;
  let weightText = SCORE_WEIGHTS.textJaccard;
  let weightAttr = SCORE_WEIGHTS.attrSetOverlap;

  if (bothHaveId) {
    idContribution = candidate.id === fingerprint.id ? SCORE_WEIGHTS.id : 0;
  } else {
    // Redistribute id weight across the other four components evenly.
    const slice = SCORE_WEIGHTS.id / 4;
    weightTag += slice;
    weightClass += slice;
    weightText += slice;
    weightAttr += slice;
  }

  const classScore = jaccard(candidate.classNames ?? [], fingerprint.classNames ?? []);

  const candTokensAll = tokenize(candidate.textContent ?? "");
  const fpTokensAll = tokenize(fingerprint.textContent ?? "");
  const candTokens = topKTokens(candidate.textContent ?? "", TEXT_TOPK_TOKENS);
  const fpTokens = topKTokens(fingerprint.textContent ?? "", TEXT_TOPK_TOKENS);
  let textScore = jaccard(candTokens, fpTokens);
  // Dampen low-information matches: if either side has very few tokens
  // and they're not exact, halve the contribution so a stray "OK" or
  // "Submit" doesn't anchor unrelated buttons.
  if (
    candTokensAll.length < LOW_INFO_TOKEN_THRESHOLD ||
    fpTokensAll.length < LOW_INFO_TOKEN_THRESHOLD
  ) {
    if (textScore < 1) textScore *= 0.5;
  }

  const attrScore = jaccard(
    attrSetKeys(candidate.attrs ?? {}),
    attrSetKeys(fingerprint.attrs ?? {}),
  );

  const total =
    tagScore * weightTag +
    idContribution +
    classScore * weightClass +
    textScore * weightText +
    attrScore * weightAttr;

  return clamp01(total);
}

// ── Match results (honest tagged unions per QB#3) ───────────────────────

export interface MatchOk {
  readonly ok: true;
  readonly element: ElementShape;
  readonly score: number;
}

export interface MatchFail {
  readonly ok: false;
  readonly reason: "no_candidates" | "below_threshold" | "invalid_fingerprint";
  readonly bestScore?: number;
}

export type MatchResult = MatchOk | MatchFail;

export interface FindBestMatchOptions {
  readonly threshold?: number;
}

/**
 * Pick the highest-scoring candidate >= threshold (default 0.6).
 * Returns a tagged union — never throws.
 */
export function findBestMatch(
  candidates: readonly ElementShape[],
  fingerprint: ElementFingerprint,
  options: FindBestMatchOptions = {},
): MatchResult {
  if (!fingerprint || !fingerprint.tag) {
    return Object.freeze({ ok: false as const, reason: "invalid_fingerprint" as const });
  }
  if (!candidates || candidates.length === 0) {
    return Object.freeze({ ok: false as const, reason: "no_candidates" as const });
  }
  const threshold =
    typeof options.threshold === "number" && Number.isFinite(options.threshold)
      ? clamp01(options.threshold)
      : DEFAULT_MATCH_THRESHOLD;

  let bestIdx = -1;
  let bestScore = -1;
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (!c) continue;
    const s = score(c, fingerprint);
    if (s > bestScore) {
      bestScore = s;
      bestIdx = i;
    }
  }

  if (bestIdx < 0) {
    return Object.freeze({ ok: false as const, reason: "no_candidates" as const });
  }
  if (bestScore < threshold) {
    return Object.freeze({
      ok: false as const,
      reason: "below_threshold" as const,
      bestScore,
    });
  }
  const matched = candidates[bestIdx];
  if (!matched) {
    return Object.freeze({ ok: false as const, reason: "no_candidates" as const });
  }
  return Object.freeze({
    ok: true as const,
    element: matched,
    score: bestScore,
  });
}

// ── Adaptive update ──────────────────────────────────────────────────────

/**
 * Merge a previously stored fingerprint with a freshly observed one.
 * Used to "drift" the stored snapshot as a site evolves so we don't
 * keep re-matching against stale state.
 *
 * Strategy:
 *   - Tag: prefer prior (tags rarely change; if they do the selector is
 *     probably wrong anyway)
 *   - id: prefer observed (ids that come and go are rare; observed wins)
 *   - classNames: union (a redesign typically ADDS classes; rarely
 *     removes the originals immediately)
 *   - textContent: prefer observed (text is the most volatile)
 *   - attrs: per-key prefer observed; keep prior keys not present in
 *     observed (so transient render gaps don't drop a stable data-id)
 *   - siblingContext / cssPath / xpath: prefer observed
 *
 * Pure: neither input is mutated.
 */
export function mergeFingerprints(
  prior: ElementFingerprint,
  observed: ElementFingerprint,
): ElementFingerprint {
  const mergedClasses = freezeStringArray(
    Array.from(new Set([...(prior.classNames ?? []), ...(observed.classNames ?? [])])),
  );

  const mergedAttrs: Record<string, string> = {};
  for (const [k, v] of Object.entries(prior.attrs ?? {})) {
    mergedAttrs[k] = v;
  }
  for (const [k, v] of Object.entries(observed.attrs ?? {})) {
    mergedAttrs[k] = v;
  }

  const observedHasId = !!observed.id;
  const idValue = observedHasId ? observed.id : prior.id;

  const merged: ElementFingerprint = {
    tag: prior.tag || observed.tag,
    ...(idValue ? { id: idValue } : {}),
    classNames: mergedClasses,
    textContent: truncate(observed.textContent || prior.textContent || "", 200),
    attrs: freezeAttrs(mergedAttrs),
    siblingContext: observed.siblingContext || prior.siblingContext,
    cssPath: observed.cssPath || prior.cssPath,
    xpath: observed.xpath || prior.xpath,
  };
  return Object.freeze(merged);
}
