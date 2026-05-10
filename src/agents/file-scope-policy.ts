/**
 * file-scope-policy — Per-agent file-write scope using regex allowlists.
 *
 * Port of the `.roomodes` `fileRegex` pattern from RooCodeInc/Roo-Code
 * (https://docs.roocode.com/features/custom-modes#file-restrictions).
 *
 * The motivation:
 *   When you spawn a "docs-extractor" agent, it should NOT be able to
 *   write into src/. When you spawn a "test-writer" agent, it should
 *   ONLY be able to write into tests/. When you spawn a "translate"
 *   agent, it should ONLY touch i18n/locale files. Without per-agent
 *   write scoping, a misbehaving agent can exfiltrate data through
 *   any writable file, and a confused agent can ship code where docs
 *   were requested.
 *
 * This module is a PURE function — given an agent's fileRegex policy
 * + a target file path, it returns "allow" or "deny" with a reason.
 * The actual enforcement is the caller's responsibility (typically
 * an Edit/Write tool wrapper) — this module just makes the policy
 * decidable in isolation, testable, and auditable.
 *
 * Quality bars:
 *   - QB#1 immutable: AgentScopePolicy + decisions are readonly + frozen
 *   - QB#3 honest: returns a tagged decision; never throws
 *   - QB#7 stateless: pure functions throughout
 *   - QB#11 sibling-site: composes cleanly with file-freeze.ts (which
 *     globally freezes files for any agent); this is per-agent scoping
 *
 * Usage:
 *   const policy = createPolicy({
 *     name: "test-writer",
 *     allowPatterns: [/^tests\//],
 *     denyPatterns: [/^tests\/critical-path\//],
 *   });
 *   const d = checkFileScope(policy, "tests/foo.test.ts");
 *   if (d.action === "deny") throw new Error(d.reason);
 *
 * Source: github.com/RooCodeInc/Roo-Code/.roomodes
 */

// ── Public types ─────────────────────────────────────────────────────

export interface AgentScopePolicy {
  readonly name: string;
  /**
   * Files that match ANY of these patterns are permitted (default
   * allow-list). When empty, ALL files are permitted unless explicitly
   * denied.
   */
  readonly allowPatterns: readonly RegExp[];
  /**
   * Files that match ANY of these patterns are denied, even if they
   * also match an allow pattern (deny wins). Used to carve exceptions
   * out of broad allow patterns.
   */
  readonly denyPatterns: readonly RegExp[];
  /**
   * When true, an empty allow list means DENY-ALL instead of allow-all.
   * Useful for read-only agents.
   */
  readonly defaultDeny: boolean;
}

export type ScopeDecision =
  | { readonly action: "allow"; readonly reason: string }
  | { readonly action: "deny"; readonly reason: string };

export interface ScopePolicyConfig {
  readonly name: string;
  readonly allowPatterns?: readonly (string | RegExp)[];
  readonly denyPatterns?: readonly (string | RegExp)[];
  readonly defaultDeny?: boolean;
}

// ── Constructor ──────────────────────────────────────────────────────

/**
 * Build an AgentScopePolicy. Patterns may be supplied as RegExp
 * directly or as glob-style strings (converted to RegExp via
 * `globToRegex`). Order does not matter — checkFileScope evaluates
 * deny first, then allow.
 */
export function createPolicy(config: ScopePolicyConfig): AgentScopePolicy {
  const allow = (config.allowPatterns ?? []).map(toRegex);
  const deny = (config.denyPatterns ?? []).map(toRegex);
  return Object.freeze({
    name: config.name,
    allowPatterns: Object.freeze(allow) as readonly RegExp[],
    denyPatterns: Object.freeze(deny) as readonly RegExp[],
    defaultDeny: config.defaultDeny ?? false,
  });
}

function toRegex(p: string | RegExp): RegExp {
  if (p instanceof RegExp) return p;
  return globToRegex(p);
}

/**
 * Convert a glob-like string into a RegExp anchored at start AND end.
 *
 * Supported wildcards (Roo-Code-compatible subset):
 *   *   - any chars except path separator
 *   **  - any chars including path separators
 *   ?   - exactly one char (not separator)
 *
 * Other regex metacharacters are escaped so they match literally.
 */
export function globToRegex(glob: string): RegExp {
  // Escape regex metacharacters EXCEPT * and ? which are glob wildcards.
  // \\, ^, $, ., |, +, (, ), [, ], {, } need escaping.
  let pattern = "";
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i] ?? "";
    if (ch === "*") {
      // Two stars in a row = match across path separators.
      if (glob[i + 1] === "*") {
        pattern += ".*";
        i += 1;
      } else {
        pattern += "[^/]*";
      }
    } else if (ch === "?") {
      pattern += "[^/]";
    } else if ("\\^$.|+()[]{}".includes(ch)) {
      pattern += "\\" + ch;
    } else {
      pattern += ch;
    }
  }
  return new RegExp(`^${pattern}$`);
}

// ── Decision ─────────────────────────────────────────────────────────

/**
 * Decide whether the given file path is allowed for this agent.
 * Order: deny patterns first; then allow patterns; then defaultDeny
 * fallback.
 */
export function checkFileScope(policy: AgentScopePolicy, filePath: string): ScopeDecision {
  if (typeof filePath !== "string" || filePath.length === 0) {
    return Object.freeze({
      action: "deny",
      reason: "file path must be a non-empty string",
    });
  }

  // Normalize: convert backslashes + remove leading "./".
  const normalized = filePath.replace(/\\/g, "/").replace(/^\.\//, "");

  // 1. Deny wins.
  for (const re of policy.denyPatterns) {
    if (re.test(normalized)) {
      return Object.freeze({
        action: "deny",
        reason: `${policy.name}: file "${normalized}" matches deny pattern ${re.source}`,
      });
    }
  }

  // 2. Allow lookup.
  if (policy.allowPatterns.length > 0) {
    for (const re of policy.allowPatterns) {
      if (re.test(normalized)) {
        return Object.freeze({
          action: "allow",
          reason: `${policy.name}: file "${normalized}" matches allow pattern ${re.source}`,
        });
      }
    }
    // No allow matched.
    return Object.freeze({
      action: "deny",
      reason: `${policy.name}: file "${normalized}" did not match any allow pattern`,
    });
  }

  // 3. Empty allow list — defaultDeny decides.
  if (policy.defaultDeny) {
    return Object.freeze({
      action: "deny",
      reason: `${policy.name}: empty allow list with defaultDeny → deny "${normalized}"`,
    });
  }

  return Object.freeze({
    action: "allow",
    reason: `${policy.name}: empty allow list (default-allow) → permit "${normalized}"`,
  });
}

/** Predicate convenience. */
export function isAllowed(policy: AgentScopePolicy, filePath: string): boolean {
  return checkFileScope(policy, filePath).action === "allow";
}

// ── Common policies ──────────────────────────────────────────────────

/**
 * Read-only policy — denies ALL writes. Use when an agent should never
 * touch the filesystem (research, summarization, planning).
 */
export const READ_ONLY_POLICY: AgentScopePolicy = createPolicy({
  name: "read-only",
  allowPatterns: [],
  defaultDeny: true,
});

/**
 * Tests-only policy — allows writes anywhere under tests/.
 */
export const TESTS_ONLY_POLICY: AgentScopePolicy = createPolicy({
  name: "tests-only",
  allowPatterns: ["tests/**"],
  defaultDeny: true,
});

/**
 * Docs-only policy — allows writes to docs/ + Markdown files at root.
 */
export const DOCS_ONLY_POLICY: AgentScopePolicy = createPolicy({
  name: "docs-only",
  allowPatterns: ["docs/**", "*.md"],
  defaultDeny: true,
});

/**
 * I18n-only policy — locale files only.
 */
export const I18N_ONLY_POLICY: AgentScopePolicy = createPolicy({
  name: "i18n-only",
  allowPatterns: ["locales/**", "i18n/**", "**/*.po", "**/*.mo"],
  defaultDeny: true,
});
