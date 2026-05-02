/**
 * Combined awesome-imports catalog data.
 *
 * Concatenates `entries-skills.ts` (skill/agent reference repos) and
 * `entries-domains.ts` (framework/domain reference repos). The split
 * exists to keep each file under the 250-LOC ceiling.
 *
 * No transformations. No side effects. The order is: skills first,
 * domains second — preserving stable diff-friendly ordering.
 */

import type { AwesomeEntry } from "./types.js";
import { ENTRIES_SKILLS } from "./entries-skills.js";
import { ENTRIES_DOMAINS } from "./entries-domains.js";

export const AWESOME_IMPORTS: readonly AwesomeEntry[] = [...ENTRIES_SKILLS, ...ENTRIES_DOMAINS];
