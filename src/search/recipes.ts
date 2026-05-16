/**
 * Research recipes — depth-named compositions of `adaptive-router` and
 * `token-juice`. Four steps on a single depth axis:
 *
 *   quickSummary  — 1 backend, top 3 hits, light compression
 *   detailed      — 2 backends, top 5 hits, normal compression
 *   report        — 3 backends, top 10 hits, normal compression
 *   document      — 3 backends, all hits, aggressive compression
 *
 * Each recipe takes a question + injected providers, runs adaptive
 * routing, optionally fetches body text via an injected `fetchBody`
 * callback, and compresses the joined body with TokenJuice. Return
 * shapes are frozen and JSON-serializable so callers can persist them.
 *
 * QB#6 honest fallback — recipes mark unavailable steps via
 * `meta.warnings` rather than throwing. QB#7 per-session state — the
 * caller owns the UrlMap and may pass it through multiple recipe runs.
 *
 * Pure orchestration. No real network or LLM calls in this file; all
 * IO is dependency-injected so the test layer can stub it.
 */
import {
  route,
  type BackendHit,
  type RouterProviders,
  type RouteResult,
} from "./adaptive-router.js";
import {
  compressToolResult,
  createUrlMap,
  type CompressionMeta,
  type UrlMap,
} from "../context/token-juice.js";

// ── Public types ──────────────────────────────────────────────

export type RecipeName = "quickSummary" | "detailed" | "report" | "document";

/** Resolve a hit URL to body text. Caller decides whether to fetch live
 * or read from cache. Return `null` to signal "skip this hit". */
export type FetchBody = (url: string) => Promise<string | null>;

export interface RecipeDeps {
  readonly providers: RouterProviders;
  /** Optional body fetcher. If omitted, recipes work in
   * "snippets only" mode (no body compression). */
  readonly fetchBody?: FetchBody;
  /** Caller-owned URL map. If omitted, recipes create a fresh one. */
  readonly urlMap?: UrlMap;
}

export interface RecipeOptions {
  /** Override the per-recipe defaults. */
  readonly maxBackends?: number;
  readonly maxHits?: number;
  /** Disable HTML→markdown collapse in TokenJuice. Default false. */
  readonly disableHtml?: boolean;
}

export interface RecipeMeta {
  readonly recipe: RecipeName;
  readonly route: RouteResult;
  readonly urlMap: UrlMap;
  readonly compression?: CompressionMeta;
  readonly warnings: readonly string[];
  readonly hitsFetched: number;
  readonly hitsSkipped: number;
}

export interface RecipeResult {
  readonly question: string;
  /** A short headline string. For quickSummary this is the top hit's
   * title; for richer recipes this is a concatenation of titles. */
  readonly headline: string;
  /** Selected hits in router order, capped by `maxHits`. */
  readonly hits: readonly BackendHit[];
  /** Compressed body text. Empty string when `fetchBody` is absent or
   * every hit was skipped. */
  readonly body: string;
  readonly meta: RecipeMeta;
}

// ── Recipe profiles ───────────────────────────────────────────

interface RecipeProfile {
  readonly maxBackends: number;
  readonly maxHits: number;
  /** Lower threshold = compress smaller bodies. */
  readonly minInputBytes: number;
  /** Smaller window = fold more aggressively. */
  readonly fragmentWindowSize: number;
}

const PROFILES: Readonly<Record<RecipeName, RecipeProfile>> = Object.freeze({
  quickSummary: { maxBackends: 1, maxHits: 3, minInputBytes: 400, fragmentWindowSize: 96 },
  detailed: { maxBackends: 2, maxHits: 5, minInputBytes: 300, fragmentWindowSize: 80 },
  report: { maxBackends: 3, maxHits: 10, minInputBytes: 200, fragmentWindowSize: 64 },
  document: { maxBackends: 3, maxHits: 50, minInputBytes: 100, fragmentWindowSize: 48 },
});

// ── Helpers ──────────────────────────────────────────────────

function takeUniqueHits(routeResult: RouteResult, maxHits: number): readonly BackendHit[] {
  const seen = new Set<string>();
  const picked: BackendHit[] = [];
  for (const hit of routeResult.allHits) {
    if (picked.length >= maxHits) break;
    const key = hit.url || `${hit.source}:${hit.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(hit);
  }
  return Object.freeze(picked);
}

function buildHeadline(hits: readonly BackendHit[], recipe: RecipeName): string {
  if (hits.length === 0) return "";
  if (recipe === "quickSummary") return hits[0]?.title ?? "";
  const titles = hits.map((h) => h.title).filter((t) => t.length > 0);
  return titles.slice(0, 5).join(" · ");
}

async function fetchAndCompress(
  hits: readonly BackendHit[],
  fetchBody: FetchBody | undefined,
  urlMap: UrlMap,
  profile: RecipeProfile,
  disableHtml: boolean,
): Promise<{
  readonly body: string;
  readonly compression?: CompressionMeta;
  readonly fetched: number;
  readonly skipped: number;
  readonly warnings: readonly string[];
}> {
  if (!fetchBody) {
    return Object.freeze({
      body: "",
      fetched: 0,
      skipped: hits.length,
      warnings: Object.freeze(["fetchBody not provided — snippets-only mode"]),
    });
  }
  const warnings: string[] = [];
  let fetched = 0;
  let skipped = 0;
  const parts: string[] = [];
  for (const hit of hits) {
    try {
      const body = await fetchBody(hit.url);
      if (body === null || body.length === 0) {
        skipped += 1;
        continue;
      }
      parts.push(`# ${hit.title}\n${body}`);
      fetched += 1;
    } catch (err) {
      skipped += 1;
      const msg = err instanceof Error ? err.message : String(err);
      warnings.push(`fetchBody(${hit.url}): ${msg}`);
    }
  }
  if (parts.length === 0) {
    return Object.freeze({
      body: "",
      fetched: 0,
      skipped,
      warnings: Object.freeze(warnings),
    });
  }
  const joined = parts.join("\n\n");
  const result = compressToolResult(joined, urlMap, {
    minInputBytes: profile.minInputBytes,
    fragmentWindowSize: profile.fragmentWindowSize,
    disableHtml,
  });
  return Object.freeze({
    body: result.compressed,
    compression: result.meta,
    fetched,
    skipped,
    warnings: Object.freeze(warnings),
  });
}

// ── Core executor ─────────────────────────────────────────────

async function runRecipe(
  recipe: RecipeName,
  question: string,
  deps: RecipeDeps,
  options?: RecipeOptions,
): Promise<RecipeResult> {
  if (typeof question !== "string" || question.trim().length === 0) {
    throw new Error("recipes: question must be a non-empty string");
  }
  const profile = PROFILES[recipe];
  const maxBackends = Math.max(1, options?.maxBackends ?? profile.maxBackends);
  const maxHits = Math.max(1, options?.maxHits ?? profile.maxHits);
  const disableHtml = options?.disableHtml ?? false;
  const urlMap = deps.urlMap ?? createUrlMap();

  const routeResult = await route(question, deps.providers, { maxBackends });
  const hits = takeUniqueHits(routeResult, maxHits);

  const warnings: string[] = [];
  for (const r of routeResult.results) {
    if (r.status === "skipped" && r.reason) warnings.push(`${r.backend}: ${r.reason}`);
    if (r.status === "error" && r.error) warnings.push(`${r.backend}: ${r.error}`);
  }
  if (hits.length === 0) warnings.push("no hits from any backend");

  const fetchOutcome = await fetchAndCompress(hits, deps.fetchBody, urlMap, profile, disableHtml);
  for (const w of fetchOutcome.warnings) warnings.push(w);

  const meta: RecipeMeta = Object.freeze({
    recipe,
    route: routeResult,
    urlMap,
    ...(fetchOutcome.compression !== undefined ? { compression: fetchOutcome.compression } : {}),
    warnings: Object.freeze(warnings),
    hitsFetched: fetchOutcome.fetched,
    hitsSkipped: fetchOutcome.skipped,
  });

  return Object.freeze({
    question,
    headline: buildHeadline(hits, recipe),
    hits,
    body: fetchOutcome.body,
    meta,
  });
}

// ── Named recipes ─────────────────────────────────────────────

/** Single-backend, top 3, light compression. Best for "what is X?" */
export function quickSummary(
  question: string,
  deps: RecipeDeps,
  options?: RecipeOptions,
): Promise<RecipeResult> {
  return runRecipe("quickSummary", question, deps, options);
}

/** Two backends, top 5, normal compression. Best for "how does X work?" */
export function detailed(
  question: string,
  deps: RecipeDeps,
  options?: RecipeOptions,
): Promise<RecipeResult> {
  return runRecipe("detailed", question, deps, options);
}

/** Three backends, top 10. Best for survey/comparison questions. */
export function report(
  question: string,
  deps: RecipeDeps,
  options?: RecipeOptions,
): Promise<RecipeResult> {
  return runRecipe("report", question, deps, options);
}

/** Three backends, all hits up to 50, aggressive compression. Best for
 * "give me everything you can find on X." */
export function document(
  question: string,
  deps: RecipeDeps,
  options?: RecipeOptions,
): Promise<RecipeResult> {
  return runRecipe("document", question, deps, options);
}

/** Generic entry point keyed by recipe name (for routing layers). */
export function runByName(
  name: RecipeName,
  question: string,
  deps: RecipeDeps,
  options?: RecipeOptions,
): Promise<RecipeResult> {
  return runRecipe(name, question, deps, options);
}

// ── Test exports ─────────────────────────────────────────────

export const _internals = Object.freeze({
  PROFILES,
  takeUniqueHits,
  buildHeadline,
  fetchAndCompress,
});
