/**
 * Everything-Claude-Code catalog — port of
 * https://github.com/affaan-m/everything-claude-code patterns.
 *
 * WHAT
 *   A typed, immutable catalog of common Claude Code usage patterns
 *   (slash-command shapes, hook recipes, MCP integration patterns).
 *   Metadata only — no execution. Consumers (e.g. a CLI surface that
 *   suggests "you might want X here") can read this catalog without
 *   re-walking GitHub.
 *
 * WHY
 *   The everything-claude-code repo is a reference of "things people
 *   actually do with CC". Encoding the shapes as typed catalog entries
 *   lets WOTANN surface them as suggestions without depending on the
 *   live network.
 *
 * QUALITY BARS
 *   QB #7  zero module-level state (catalog is a frozen literal).
 *   QB #13 no env reads.
 *   QB #19 every type is consumed by exported helpers.
 */

// ── Types ─────────────────────────────────────────────────

export type PatternCategory =
  | "slash-command"
  | "hook-recipe"
  | "mcp-integration"
  | "skill-pattern"
  | "agent-recipe";

export interface CatalogEntry {
  readonly id: string;
  readonly category: PatternCategory;
  readonly title: string;
  readonly summary: string;
  readonly tags: readonly string[];
}

// ── Catalog (frozen) ──────────────────────────────────────

const ENTRIES: readonly CatalogEntry[] = Object.freeze([
  Object.freeze({
    id: "slash-cmd-pr-summary",
    category: "slash-command" as const,
    title: "/pr-summary",
    summary: "Generate a structured PR description from a diff.",
    tags: Object.freeze(["pr", "git", "summary"]),
  }),
  Object.freeze({
    id: "slash-cmd-explain-error",
    category: "slash-command" as const,
    title: "/explain-error",
    summary: "Walk a stack trace and identify root cause + fix candidates.",
    tags: Object.freeze(["debug", "errors"]),
  }),
  Object.freeze({
    id: "hook-pre-commit-format",
    category: "hook-recipe" as const,
    title: "PreToolUse: format on Edit/Write",
    summary: "Run prettier/eslint --fix before any file write hits disk.",
    tags: Object.freeze(["format", "lint", "pre-tool"]),
  }),
  Object.freeze({
    id: "hook-post-edit-typecheck",
    category: "hook-recipe" as const,
    title: "PostToolUse: typecheck after Edit",
    summary: "Run tsc --noEmit after each file modification, surface failures inline.",
    tags: Object.freeze(["typecheck", "post-tool", "feedback"]),
  }),
  Object.freeze({
    id: "hook-stop-summary",
    category: "hook-recipe" as const,
    title: "Stop: save session summary",
    summary: "Persist the session's decisions and modified files to durable memory.",
    tags: Object.freeze(["memory", "stop", "session"]),
  }),
  Object.freeze({
    id: "mcp-github-context",
    category: "mcp-integration" as const,
    title: "GitHub via MCP",
    summary: "Fetch issues/PRs/commits as structured context, not raw HTTP.",
    tags: Object.freeze(["github", "mcp"]),
  }),
  Object.freeze({
    id: "mcp-context7-docs",
    category: "mcp-integration" as const,
    title: "Context7 docs lookup",
    summary: "Resolve library id then fetch authoritative docs before coding.",
    tags: Object.freeze(["docs", "context7", "research"]),
  }),
  Object.freeze({
    id: "skill-progressive-disclosure",
    category: "skill-pattern" as const,
    title: "Progressive disclosure",
    summary: "Skill loads on demand, zero cost until actually invoked.",
    tags: Object.freeze(["skill", "performance", "loader"]),
  }),
  Object.freeze({
    id: "skill-self-crystallization",
    category: "skill-pattern" as const,
    title: "Self-crystallization",
    summary: "Skill rewrites itself based on observed usage patterns.",
    tags: Object.freeze(["skill", "self-improve"]),
  }),
  Object.freeze({
    id: "agent-recipe-tdd",
    category: "agent-recipe" as const,
    title: "TDD agent loop",
    summary: "RED-GREEN-REFACTOR with test runs as ground-truth signal.",
    tags: Object.freeze(["tdd", "loop", "test"]),
  }),
  Object.freeze({
    id: "agent-recipe-tree-search",
    category: "agent-recipe" as const,
    title: "Best-first tree search",
    summary: "Parallel hypothesis exploration for hard debugging.",
    tags: Object.freeze(["debug", "search", "parallel"]),
  }),
]);

// ── Public API ────────────────────────────────────────────

/** All catalog entries (frozen, never mutated). */
export function listEntries(): readonly CatalogEntry[] {
  return ENTRIES;
}

/** Entries in a single category. */
export function entriesByCategory(category: PatternCategory): readonly CatalogEntry[] {
  return ENTRIES.filter((e) => e.category === category);
}

/** Entries that include ALL given tags. */
export function entriesByTags(tags: readonly string[]): readonly CatalogEntry[] {
  if (tags.length === 0) return ENTRIES;
  return ENTRIES.filter((e) => tags.every((t) => e.tags.includes(t)));
}

/** Entry by id, or undefined. */
export function getEntry(id: string): CatalogEntry | undefined {
  return ENTRIES.find((e) => e.id === id);
}
