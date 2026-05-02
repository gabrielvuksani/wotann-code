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

export type { AgentPattern, AgentPatternKind, AgentPatternRef } from "./types.js";
export { AGENT_PATTERNS } from "./patterns.js";

/** Total count — stable across releases unless an entry is intentionally added/removed. */
export const AGENT_PATTERN_COUNT: number = AGENT_PATTERNS.length;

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
