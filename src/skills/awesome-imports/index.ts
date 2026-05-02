/**
 * Awesome-imports — typed registry of curated 3rd-party skill/agent
 * repositories that WOTANN points users at for inspiration.
 *
 * **Pure metadata only.** Nothing is vendored, mirrored, or re-licensed.
 * The registry exists so the prompt engine and TUI palette can suggest
 * external sources for users who want to extend WOTANN beyond the
 * built-in skill set.
 *
 * Adding a repo is a metadata-only operation: no code is fetched, no
 * binary is downloaded, no secret is read. The TUI surfaces the URL so
 * the user opens it in a browser themselves and decides what to clone.
 *
 * Module split:
 *  - `types.ts`   — `AwesomeEntry`, `AwesomeCategory`
 *  - `entries.ts` — the actual data (~280 lines of records)
 *  - `index.ts`   — public API: helpers + re-exports (this file)
 *
 * License field is best-effort. When uncertain, the maintainer set it
 * to `null` rather than guessing.
 */

import type { AwesomeCategory, AwesomeEntry } from "./types.js";
import { AWESOME_IMPORTS } from "./entries.js";

export type { AwesomeCategory, AwesomeEntry } from "./types.js";
export { AWESOME_IMPORTS } from "./entries.js";

/** Lookup an entry by exact `owner/repo`. Returns null on miss. */
export function findAwesomeByRepo(repo: string): AwesomeEntry | null {
  for (const entry of AWESOME_IMPORTS) {
    if (entry.repo === repo) return entry;
  }
  return null;
}

/** Filter by category. Returns a fresh array (never null). */
export function awesomeByCategory(category: AwesomeCategory): readonly AwesomeEntry[] {
  const out: AwesomeEntry[] = [];
  for (const entry of AWESOME_IMPORTS) {
    if (entry.category === category) out.push(entry);
  }
  return out;
}

/**
 * All distinct categories present in the registry, sorted. Useful for
 * palette UIs that group entries by section.
 */
export function listAwesomeCategories(): readonly AwesomeCategory[] {
  const seen = new Set<AwesomeCategory>();
  for (const entry of AWESOME_IMPORTS) seen.add(entry.category);
  return [...seen].sort();
}

/** Total count — stable identifier for tests. */
export const AWESOME_COUNT: number = AWESOME_IMPORTS.length;
