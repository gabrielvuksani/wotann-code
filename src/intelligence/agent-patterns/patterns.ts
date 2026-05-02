/**
 * Combined agent-pattern catalog data.
 *
 * Concatenates `patterns-core.ts` (the canonical six) and
 * `patterns-extended.ts` (ensemble, verification, replanning). The
 * split exists to keep each file under the 250-LOC ceiling.
 *
 * Order is: core first, extended second — preserving stable
 * diff-friendly ordering. No transformations, no side effects.
 */

import type { AgentPattern } from "./types.js";
import { PATTERNS_CORE } from "./patterns-core.js";
import { PATTERNS_EXTENDED } from "./patterns-extended.js";

export const AGENT_PATTERNS: readonly AgentPattern[] = [...PATTERNS_CORE, ...PATTERNS_EXTENDED];
