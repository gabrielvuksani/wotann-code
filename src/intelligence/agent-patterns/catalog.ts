/**
 * Agent design pattern catalog — public API.
 *
 * Re-exports the types from `types.ts` and the data from `patterns.ts`,
 * and adds the lookup helpers. The split exists so the data file can
 * grow without pushing this file past the 250-LOC ceiling.
 *
 * Each catalog entry captures one *named* reasoning pattern from the
 * agent / LLM literature: when it applies, what its structure is, and
 * where to read more. The catalog is **pure data** — no side effects,
 * no LLM calls, no I/O. Pattern selection is delegated to
 * `pattern-mapper.ts` which scores tasks against this catalog.
 *
 * Entries are immutable. To add a new pattern, append to the array in
 * `patterns.ts` and rerun the catalog tests; nothing else changes.
 */

import type { AgentPattern, AgentPatternKind } from "./types.js";
import { AGENT_PATTERNS } from "./patterns.js";

export type {
  AgentPattern,
  AgentPatternKind,
  AgentPatternRef,
  PatternImpact,
  ModelSizeApplicability,
} from "./types.js";
export { AGENT_PATTERNS } from "./patterns.js";

/** Total count — stable across releases unless an entry is intentionally added/removed. */
export const AGENT_PATTERN_COUNT: number = AGENT_PATTERNS.length;

// Re-export the mapper's public surface so catalog.ts is the single
// canonical entry point for catalog + scoring. Re-exports use the
// `export ... from` form so they do NOT pull pattern-mapper.ts into
// the module-init phase (avoiding a circular-init failure — the mapper
// reads AGENT_PATTERNS at its own module-init time).
export type { PatternSuggestion } from "./pattern-mapper.js";
export {
  PATTERN_SUGGESTION_DEFAULT_LIMIT,
  PATTERN_SUGGESTION_MAX_LIMIT,
  suggestPatterns,
  suggestPatternsWithFallback,
  suggestPatternsForModel,
} from "./pattern-mapper.js";

/**
 * Convenience: return up to {@link PATTERN_SUGGESTION_DEFAULT_LIMIT}
 * scored suggestions for `task`, falling back to ReAct when no signal
 * matches. Wraps `suggestPatternsWithFallback` so callers that just
 * want "give me the best pattern(s) for this task" don't have to
 * thread the limit constant themselves.
 *
 * Pure function — identical input always returns identical output.
 * Uses dynamic require to avoid the pattern-mapper ↔ catalog circular
 * import init issue (mapper reads AGENT_PATTERNS at module init).
 */
export async function defaultTopPatterns(
  task: string,
): Promise<readonly import("./pattern-mapper.js").PatternSuggestion[]> {
  const m = await import("./pattern-mapper.js");
  return m.suggestPatternsWithFallback(task, m.PATTERN_SUGGESTION_DEFAULT_LIMIT);
}

/**
 * Strict variant of {@link defaultTopPatterns}: returns `[]` instead of
 * a ReAct fallback when no signal matches. Useful when the caller wants
 * an honest "no fit" answer (QB #6: honest stub over fake default).
 */
export async function defaultTopPatternsStrict(
  task: string,
): Promise<readonly import("./pattern-mapper.js").PatternSuggestion[]> {
  const m = await import("./pattern-mapper.js");
  return m.suggestPatterns(task, m.PATTERN_SUGGESTION_DEFAULT_LIMIT);
}

/**
 * Lookup a pattern by exact name (case-insensitive). Returns null on miss
 * — callers MUST treat unknown names as a non-fatal "no match".
 */
export function findPatternByName(name: string): AgentPattern | null {
  const needle = name.trim().toLowerCase();
  for (const pattern of AGENT_PATTERNS) {
    if (pattern.name.toLowerCase() === needle) return pattern;
  }
  return null;
}

/** All patterns of a given kind. Returns a fresh array (never null). */
export function patternsByKind(kind: AgentPatternKind): readonly AgentPattern[] {
  const out: AgentPattern[] = [];
  for (const pattern of AGENT_PATTERNS) {
    if (pattern.kind === kind) out.push(pattern);
  }
  return out;
}

/** All distinct kinds present, sorted. */
export function listPatternKinds(): readonly AgentPatternKind[] {
  const seen = new Set<AgentPatternKind>();
  for (const pattern of AGENT_PATTERNS) seen.add(pattern.kind);
  return [...seen].sort();
}
