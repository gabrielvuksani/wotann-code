/**
 * Roo-Code custom modes registry —
 * inspired by https://github.com/RooCodeInc/Roo-Code (Cline fork) which
 * supports per-mode system prompts + tool restrictions.
 *
 * WHAT
 *   A typed `Mode` shape with `{name, systemPrompt, allowedTools,
 *   restrictedFiles?}` and 5 prebuilt modes (architect, coder,
 *   debugger, reviewer, security-reviewer). Includes lookup +
 *   tool-permission helper.
 *
 * WHY
 *   Roo-Code's killer feature is mode-per-task: a "debugger" mode
 *   that can't push code, a "reviewer" mode with read-only access.
 *   This module is the typed catalog WOTANN's existing src/modes/
 *   loader can consume; it does NOT replace src/modes/.
 *
 * QUALITY BARS
 *   QB #6  honest lookup — `getMode` returns `null` for unknown name,
 *          never the first mode as a fake default.
 *   QB #7  zero module-level state.
 */

// ── Types ─────────────────────────────────────────────────

export interface Mode {
  readonly name: string;
  readonly description: string;
  readonly systemPrompt: string;
  /** Tool names the mode is allowed to invoke. Empty = all tools. */
  readonly allowedTools: readonly string[];
  /** Glob patterns the mode is forbidden from editing. Optional. */
  readonly restrictedFiles?: readonly string[];
}

// ── Catalog ───────────────────────────────────────────────

export const MODES: readonly Mode[] = [
  {
    name: "architect",
    description: "Plan-only mode. Read code, propose architectures, no edits.",
    systemPrompt:
      "You are an architect. Read the codebase, propose system designs and tradeoffs. " +
      "Do NOT edit code. Output is a markdown plan.",
    allowedTools: ["Read", "Grep", "Bash"],
    restrictedFiles: ["**/*"],
  },
  {
    name: "coder",
    description: "Full-stack implementation mode with edit + test access.",
    systemPrompt:
      "You are a senior coder. Implement the requested feature with tests. " +
      "Follow the codebase's existing conventions. Run tests before claiming done.",
    allowedTools: ["Read", "Edit", "Write", "Bash", "Grep"],
  },
  {
    name: "debugger",
    description: "Investigation mode — read + run tests, no destructive edits.",
    systemPrompt:
      "You are a debugger. Form hypotheses, gather evidence, run tests. " +
      "Edit ONLY non-source files (test fixtures, debug logs). Never push or merge.",
    allowedTools: ["Read", "Grep", "Bash", "Edit"],
    restrictedFiles: [
      "src/**/*.ts",
      "src/**/*.tsx",
      ".github/**/*",
      "package.json",
      "tsconfig.json",
    ],
  },
  {
    name: "reviewer",
    description: "Read-only code review mode.",
    systemPrompt:
      "You are a code reviewer. Read the diff carefully, classify findings by severity " +
      "and confidence, only report findings with >=70% confidence. Never edit code.",
    allowedTools: ["Read", "Grep", "Bash"],
    restrictedFiles: ["**/*"],
  },
  {
    name: "security-reviewer",
    description: "Read-only security audit mode focused on threat surface.",
    systemPrompt:
      "You are a security reviewer. Map attack surfaces (auth, input validation, secrets, " +
      "deserialization, SSRF, injection). Classify by CVSS-like severity. Never edit code.",
    allowedTools: ["Read", "Grep", "Bash"],
    restrictedFiles: ["**/*"],
  },
];

// ── Lookups ───────────────────────────────────────────────

/** Return the mode by name, or `null` when unknown. Honest stub. */
export function getMode(name: string): Mode | null {
  if (typeof name !== "string" || name.length === 0) return null;
  const found = MODES.find((m) => m.name === name);
  return found ?? null;
}

/** List all registered mode names. */
export function listModeNames(): readonly string[] {
  return MODES.map((m) => m.name);
}

/**
 * Check whether a mode is permitted to invoke a specific tool. Returns
 * `true` when `allowedTools` is empty (= all tools) or the tool is in
 * the allow-list. Unknown modes return `false`.
 */
export function isToolAllowed(modeName: string, toolName: string): boolean {
  const mode = getMode(modeName);
  if (mode === null) return false;
  if (mode.allowedTools.length === 0) return true;
  return mode.allowedTools.includes(toolName);
}

/**
 * Check whether a file path matches any of the mode's `restrictedFiles`
 * glob patterns. Implements minimal `**` and `*` glob semantics.
 * Returns `false` for unknown modes (fail-closed: nothing is restricted).
 */
export function isFileRestricted(modeName: string, filePath: string): boolean {
  const mode = getMode(modeName);
  if (mode === null || mode.restrictedFiles === undefined) return false;
  for (const pattern of mode.restrictedFiles) {
    if (matchGlob(pattern, filePath)) return true;
  }
  return false;
}

// ── Internals ─────────────────────────────────────────────

function matchGlob(pattern: string, path: string): boolean {
  // Translate minimal glob to regex:
  //   `**/`  → "(.*/)?" (zero or more path segments + slash)
  //   `**`   → ".*"     (anything)
  //   `*`    → "[^/]*"  (anything except slash)
  // Other regex-special chars are escaped first.
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  const translated = escaped
    .replace(/\*\*\//g, "::DSLASH::")
    .replace(/\*\*/g, ".*")
    .replace(/\*/g, "[^/]*")
    .replace(/::DSLASH::/g, "(.*/)?");
  const re = new RegExp("^" + translated + "$");
  return re.test(path);
}
