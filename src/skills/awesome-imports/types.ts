/**
 * Type definitions for the awesome-imports catalog.
 *
 * Split from `index.ts` so the catalog data file (`entries.ts`) can
 * import the type without pulling in re-exported helpers, and so each
 * file stays under the 250-LOC ceiling.
 */

/**
 * Coarse category for grouping in the palette / docs.
 *
 * Categories are intentionally broad — finer-grained tags are inferred
 * by the prompt engine from the description text. New categories may
 * be added as the registry grows; do not depend on this list being
 * exhaustive.
 */
export type AwesomeCategory =
  | "typescript"
  | "react"
  | "ml"
  | "finance"
  | "devops"
  | "security"
  | "productivity"
  | "agents"
  | "skills-catalog"
  | "scientific"
  | "courses"
  | "marketing"
  | "growth"
  | "system-prompts"
  | "frontend"
  | "engineering";

/**
 * One catalog entry. `lastChecked` is an ISO date string (YYYY-MM-DD)
 * recording the last time a maintainer eyeballed the repo for staleness
 * — it is informational only, not a freshness guarantee.
 *
 * `license` is best-effort from the upstream README; downstream code
 * MUST not rely on this field for legal compliance, only for display.
 */
export interface AwesomeEntry {
  readonly repo: string;
  readonly category: AwesomeCategory;
  readonly description: string;
  readonly url: string;
  readonly license: string | null;
  readonly lastChecked: string;
}
