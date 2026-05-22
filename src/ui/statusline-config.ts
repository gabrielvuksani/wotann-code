/**
 * Statusline config — user-customisable segment list for the v3
 * `/statusline` command.
 *
 * Codex, OpenCode, and Crush all ship configurable status bars. The
 * pattern is the same everywhere: a canonical list of `Segment`
 * tokens, an ordered default, and a YAML/JSON override file. WOTANN's
 * existing `statusline.ts` already renders mode/model/context/cost as
 * its fixed segments — this module adds the LADDER on top:
 *
 *   - Default segments (8 ordered tokens):
 *       model · effort · sandbox · branch+dirty ·
 *       tokens/context% · $burn · activeGoal · uptime
 *   - Override layer in `~/.wotann/statusline.yaml` (YAML, list of
 *     tokens). Missing file → defaults. Malformed YAML → defaults
 *     (with a one-shot warn surfaced via `loadStatuslineConfig`).
 *   - Unknown tokens are silently dropped (honest fallback, QB#6) so a
 *     user typo doesn't crash the bar.
 *
 * Quality bars:
 *   QB#1 immutability — every loader returns frozen segment lists. The
 *        in-memory cache is replaced wholesale on reload, never mutated.
 *   QB#6 honest fallback — malformed YAML, missing file, unknown token
 *        all surface as the default set + an optional `warning` field.
 *        Never silently swallowed; the caller can render the warning.
 *   QB#7 per-call state — no module-level mutable cache. Each call to
 *        `loadStatuslineConfig` re-reads the file (callers can memoise
 *        externally if they care about perf).
 *   QB#13 env guard — `home` (config dir override) and `fs` adapters
 *        accepted as args so tests don't touch the real $HOME.
 */

import { existsSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { resolveWotannHomeSubdir } from "../utils/wotann-home.js";

// ── Public types ─────────────────────────────────────────────────────

/**
 * Canonical segment token set. The string literal union is the source
 * of truth — adding a new segment requires a one-line edit here plus
 * a renderer wire in `Statusline.tsx`. Order in the union is
 * presentation-irrelevant; the order in `DEFAULT_SEGMENTS` is what
 * ships out-of-the-box.
 *
 * (Norse-flavoured internal names map to plain user-facing labels —
 * users see `model`, `branch`, `cost` in the bar, not runes.)
 */
export type StatuslineSegment =
  | "model"
  | "effort"
  | "sandbox"
  | "branch"
  | "tokens"
  | "cost"
  | "goal"
  | "uptime";

export const ALL_SEGMENTS: readonly StatuslineSegment[] = Object.freeze([
  "model",
  "effort",
  "sandbox",
  "branch",
  "tokens",
  "cost",
  "goal",
  "uptime",
]);

/** Default segment list per the W14 spec — all 8 tokens, in order. */
export const DEFAULT_SEGMENTS: readonly StatuslineSegment[] = Object.freeze([
  "model",
  "effort",
  "sandbox",
  "branch",
  "tokens",
  "cost",
  "goal",
  "uptime",
]);

/**
 * Loaded statusline config. The shape is intentionally small: just an
 * ordered list of segments + optional warning. Future fields (custom
 * separator, color overrides) can be added without breaking callers.
 */
export interface StatuslineConfig {
  /** Ordered, deduplicated, validated segment list. */
  readonly segments: readonly StatuslineSegment[];
  /** Source of the config — `"default"` when no file, `"file"` when loaded. */
  readonly source: "default" | "file";
  /** When non-empty, a load issue the caller should surface to the user. */
  readonly warning?: string;
}

// ── Path helpers ─────────────────────────────────────────────────────

const CONFIG_FILE_NAME = "statusline.yaml";

/** Resolve the YAML config path under `~/.wotann/` or `WOTANN_HOME`. */
export function statuslineConfigPath(home?: string): string {
  if (home === undefined) return resolveWotannHomeSubdir(CONFIG_FILE_NAME);
  return join(home, ".wotann", CONFIG_FILE_NAME);
}

// ── Validation ───────────────────────────────────────────────────────

const SEGMENT_SET: ReadonlySet<string> = new Set<string>(ALL_SEGMENTS);

function isStatuslineSegment(value: unknown): value is StatuslineSegment {
  return typeof value === "string" && SEGMENT_SET.has(value);
}

/**
 * Coerce an arbitrary `parsedYaml` result into a clean segment list.
 * Unknown tokens are dropped; duplicates are deduplicated preserving
 * first-seen order. Returns the cleaned list plus an array of names
 * that were rejected (for the warning channel).
 */
function coerceSegmentList(parsed: unknown): {
  readonly segments: readonly StatuslineSegment[];
  readonly rejected: readonly string[];
} {
  // The YAML may be either a top-level list or an object with a
  // `segments` key. Both shapes are common in user-edited config
  // files — accept either so users don't have to memorise the
  // canonical layout.
  let candidate: unknown = parsed;
  if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj["segments"])) {
      candidate = obj["segments"];
    }
  }
  if (!Array.isArray(candidate)) {
    return { segments: [], rejected: [] };
  }
  const seen = new Set<StatuslineSegment>();
  const result: StatuslineSegment[] = [];
  const rejected: string[] = [];
  for (const raw of candidate) {
    if (isStatuslineSegment(raw)) {
      if (!seen.has(raw)) {
        seen.add(raw);
        result.push(raw);
      }
    } else if (typeof raw === "string") {
      rejected.push(raw);
    }
  }
  return { segments: Object.freeze(result), rejected: Object.freeze(rejected) };
}

// ── Loader / writer ──────────────────────────────────────────────────

export interface LoadOptions {
  /** Override the config path for tests. */
  readonly pathOverride?: string;
}

/**
 * Read the statusline config from disk. Returns the default list when:
 *   - no file exists (clean install — silent default)
 *   - the file is empty (treat as defaults)
 *   - the YAML is malformed (defaults + a warning string the caller can render)
 *   - every token in the file is unknown (defaults + warning)
 */
export function loadStatuslineConfig(opts: LoadOptions = {}): StatuslineConfig {
  const path = opts.pathOverride ?? statuslineConfigPath();
  if (!existsSync(path)) {
    return Object.freeze({ segments: DEFAULT_SEGMENTS, source: "default" });
  }
  let raw: string;
  try {
    raw = readFileSync(path, "utf-8");
  } catch (err) {
    return Object.freeze({
      segments: DEFAULT_SEGMENTS,
      source: "default",
      warning: `Failed to read ${path}: ${err instanceof Error ? err.message : String(err)}`,
    });
  }
  if (raw.trim().length === 0) {
    return Object.freeze({ segments: DEFAULT_SEGMENTS, source: "default" });
  }
  let parsed: unknown;
  try {
    parsed = parseYaml(raw);
  } catch (err) {
    return Object.freeze({
      segments: DEFAULT_SEGMENTS,
      source: "default",
      warning: `Malformed statusline.yaml (${err instanceof Error ? err.message : String(err)}); using defaults`,
    });
  }
  const { segments, rejected } = coerceSegmentList(parsed);
  if (segments.length === 0) {
    return Object.freeze({
      segments: DEFAULT_SEGMENTS,
      source: "default",
      warning:
        rejected.length > 0
          ? `No recognised segments in statusline.yaml (rejected: ${rejected.join(", ")}); using defaults`
          : "Empty statusline.yaml segment list; using defaults",
    });
  }
  if (rejected.length > 0) {
    return Object.freeze({
      segments,
      source: "file",
      warning: `Unknown segment(s) ignored: ${rejected.join(", ")}`,
    });
  }
  return Object.freeze({ segments, source: "file" });
}

export interface SaveOptions {
  /** Override the config path for tests. */
  readonly pathOverride?: string;
}

/**
 * Persist a segment list to YAML. Unknown tokens are dropped before
 * write so the on-disk file is always re-readable. Writes parent
 * directory as needed.
 */
export function saveStatuslineConfig(
  segments: readonly StatuslineSegment[],
  opts: SaveOptions = {},
): { readonly path: string; readonly written: readonly StatuslineSegment[] } {
  const path = opts.pathOverride ?? statuslineConfigPath();
  // Drop unknowns + dedupe before serialise (honest fallback).
  const seen = new Set<StatuslineSegment>();
  const cleaned: StatuslineSegment[] = [];
  for (const s of segments) {
    if (isStatuslineSegment(s) && !seen.has(s)) {
      seen.add(s);
      cleaned.push(s);
    }
  }
  const dir = dirname(path);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  const yaml = stringifyYaml({ segments: cleaned });
  writeFileSync(path, yaml, { encoding: "utf-8" });
  return { path, written: Object.freeze(cleaned) };
}

/**
 * Build a normalised config from an in-memory segment list (used by
 * the `/statusline` slash command before persisting). Returns the same
 * shape as `loadStatuslineConfig` so renderers can consume either
 * uniformly.
 */
export function configFromSegments(segments: readonly string[]): StatuslineConfig {
  const { segments: cleaned, rejected } = coerceSegmentList(segments);
  if (cleaned.length === 0) {
    return Object.freeze({
      segments: DEFAULT_SEGMENTS,
      source: "default",
      warning:
        rejected.length > 0
          ? `No recognised segments (rejected: ${rejected.join(", ")}); using defaults`
          : undefined,
    });
  }
  if (rejected.length > 0) {
    return Object.freeze({
      segments: cleaned,
      source: "file",
      warning: `Unknown segment(s) ignored: ${rejected.join(", ")}`,
    });
  }
  return Object.freeze({ segments: cleaned, source: "file" });
}
