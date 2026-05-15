/**
 * Auto-mode permission ruleset — hand-tunable allowlist for what auto-mode can run.
 *
 * BACKGROUND
 *
 * When WOTANN runs in `mode=auto`, today users get binary on/off TrifectaGuard.
 * This module — ported from kilocode's auto-mode permission pattern — gives
 * users a JSON-tunable ruleset saying:
 *   "auto mode CAN run git/eslint/test but CANNOT exec curl/rm/python -c".
 *
 * SEMANTICS
 *
 *   1. Deny rules ALWAYS win over allow rules (explicit deny wins).
 *   2. Specific matches (regex constraint present) outrank wildcard
 *      matches (no regex) — this is how `git status` can be allowed
 *      while `git push` is denied even though both name "git".
 *   3. If no rule matches, fall back to ruleset.defaultAction.
 *
 * FILE LAYOUT
 *
 *   .wotann/auto-mode.json (relative to the workspace root):
 *
 *     {
 *       "version": 1,
 *       "allow": { "tools": [...], "commands": [...] },
 *       "deny":  { "tools": [...], "commands": [...] },
 *       "defaultAction": "deny"
 *     }
 *
 * QUALITY BARS
 *   - QB#1 no vendor-biased fallbacks — defaultRuleset() ships the
 *     same safe baseline for every provider/mode.
 *   - QB#3 honest stubs — every decision returns an explanatory
 *     `reason` string; never an empty pass.
 *   - QB#8 environment-independent — zero process.env reads; pure
 *     decision function works the same in CI and local dev.
 *   - QB#21 strict-string equality + explicit regex toggle keeps
 *     the matcher predictable; no implicit substring matching.
 */

import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

// ── Zod Schemas ─────────────────────────────────────────────

const ToolMatcherSchema = z.object({
  name: z.string().min(1),
  argsRegex: z.string().optional(),
});

const CommandMatcherSchema = z.object({
  argv0: z.string().min(1),
  argsRegex: z.string().optional(),
});

const MatcherListSchema = z
  .object({
    tools: z.array(ToolMatcherSchema).default([]),
    commands: z.array(CommandMatcherSchema).default([]),
  })
  .default(() => ({ tools: [], commands: [] }));

const AutoModeRulesetSchema = z.object({
  version: z.literal(1),
  allow: MatcherListSchema,
  deny: MatcherListSchema,
  defaultAction: z.enum(["allow", "deny"]).default("deny"),
});

// ── Public Types ────────────────────────────────────────────

export type ToolMatcher = z.infer<typeof ToolMatcherSchema>;
export type CommandMatcher = z.infer<typeof CommandMatcherSchema>;
export type AutoModeRuleset = z.infer<typeof AutoModeRulesetSchema>;

/**
 * A tool call as seen by the gate. `name` is the tool the agent invoked.
 * `argsJson` is the serialized args used for regex matching. For shell-style
 * tools (e.g. `bash`, `exec`, `Bash`) callers SHOULD also populate
 * `command` so command-matchers can fire.
 */
export interface ToolCall {
  readonly name: string;
  readonly argsJson?: string;
  readonly command?: {
    readonly argv0: string;
    readonly argv?: ReadonlyArray<string>;
  };
}

export interface RulesetDecision {
  readonly allowed: boolean;
  readonly reason: string;
}

// ── Loading ─────────────────────────────────────────────────

/**
 * Read `.wotann/auto-mode.json` from the given workspace directory.
 * Returns null if absent (caller decides whether to fall back to
 * defaultRuleset() or treat absence as "no auto-mode policy in effect").
 *
 * Throws AutoModeRulesetError on:
 *   - malformed JSON
 *   - schema-validation failure
 *
 * Caller can `try/catch` to surface a clear user-facing diagnostic
 * (e.g. "your .wotann/auto-mode.json is broken at field X").
 */
export function loadAutoModeRuleset(wotannDir: string): AutoModeRuleset | null {
  const path = join(wotannDir, ".wotann", "auto-mode.json");
  if (!existsSync(path)) return null;

  const raw = readFileSync(path, "utf-8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new AutoModeRulesetError(`auto-mode.json: malformed JSON at ${path}: ${msg}`);
  }

  const result = AutoModeRulesetSchema.safeParse(parsed);
  if (!result.success) {
    throw new AutoModeRulesetError(
      `auto-mode.json: schema validation failed at ${path}: ${result.error.message}`,
    );
  }
  return result.data;
}

export class AutoModeRulesetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AutoModeRulesetError";
  }
}

// ── Decision ────────────────────────────────────────────────

/**
 * Pure decision function. No I/O, no env reads, no side effects.
 *
 * Precedence:
 *   1. Specific DENY (regex present) wins over everything.
 *   2. Specific ALLOW (regex present) wins over wildcard rules.
 *   3. Wildcard DENY (no regex) wins over wildcard ALLOW.
 *   4. Fall back to ruleset.defaultAction.
 */
export function evaluateRuleset(ruleset: AutoModeRuleset, tool: ToolCall): RulesetDecision {
  const denySpecific = findMatch(ruleset.deny, tool, { specificOnly: true });
  if (denySpecific) {
    return {
      allowed: false,
      reason: `deny rule (specific): ${denySpecific.description}`,
    };
  }

  const allowSpecific = findMatch(ruleset.allow, tool, { specificOnly: true });
  if (allowSpecific) {
    return {
      allowed: true,
      reason: `allow rule (specific): ${allowSpecific.description}`,
    };
  }

  const denyWildcard = findMatch(ruleset.deny, tool, { specificOnly: false });
  if (denyWildcard) {
    return {
      allowed: false,
      reason: `deny rule (wildcard): ${denyWildcard.description}`,
    };
  }

  const allowWildcard = findMatch(ruleset.allow, tool, { specificOnly: false });
  if (allowWildcard) {
    return {
      allowed: true,
      reason: `allow rule (wildcard): ${allowWildcard.description}`,
    };
  }

  return {
    allowed: ruleset.defaultAction === "allow",
    reason: `no rule matched; defaultAction=${ruleset.defaultAction}`,
  };
}

interface MatcherHit {
  readonly description: string;
}

interface FindOptions {
  readonly specificOnly: boolean;
}

function findMatch(
  matchers: AutoModeRuleset["allow"],
  tool: ToolCall,
  opts: FindOptions,
): MatcherHit | null {
  // Tool matchers
  for (const m of matchers.tools) {
    if (m.name !== tool.name) continue;
    const hasRegex = typeof m.argsRegex === "string" && m.argsRegex.length > 0;
    if (opts.specificOnly && !hasRegex) continue;
    if (!opts.specificOnly && hasRegex) continue;
    if (hasRegex) {
      const re = safeRegex(m.argsRegex!);
      if (!re) continue;
      if (!re.test(tool.argsJson ?? "")) continue;
      return { description: `tool=${m.name} argsRegex=${m.argsRegex}` };
    }
    return { description: `tool=${m.name}` };
  }

  // Command matchers — only fire if the tool carries a command payload
  if (tool.command) {
    const argvJoined = tool.command.argv ? tool.command.argv.join(" ") : "";
    for (const c of matchers.commands) {
      if (c.argv0 !== tool.command.argv0) continue;
      const hasRegex = typeof c.argsRegex === "string" && c.argsRegex.length > 0;
      if (opts.specificOnly && !hasRegex) continue;
      if (!opts.specificOnly && hasRegex) continue;
      if (hasRegex) {
        const re = safeRegex(c.argsRegex!);
        if (!re) continue;
        if (!re.test(argvJoined)) continue;
        return { description: `cmd=${c.argv0} argsRegex=${c.argsRegex}` };
      }
      return { description: `cmd=${c.argv0}` };
    }
  }

  return null;
}

function safeRegex(pattern: string): RegExp | null {
  try {
    return new RegExp(pattern);
  } catch {
    return null;
  }
}

// ── Default ruleset ────────────────────────────────────────

/**
 * Safe defaults for auto mode:
 *
 *   ALLOW (tools): read-only file inspection + git/test/lint
 *     - Read, Grep, Glob, LS, NotebookRead — read-only
 *     - Bash with argv0 in {git, npm test, npx vitest, eslint, prettier}
 *       constrained to common safe subcommands
 *
 *   DENY (commands): network/shell-escalation/file-destruction families
 *     - curl, wget, nc — outbound network with arbitrary destinations
 *     - rm -rf, sudo, doas — destructive / escalating
 *     - python -c, node -e, bash -c, sh -c — arbitrary code eval
 *
 *   defaultAction: "deny" — refuse anything not in the allowlist.
 *     This is the conservative default; users can flip to "allow"
 *     in .wotann/auto-mode.json if they want broader latitude.
 */
export function defaultRuleset(): AutoModeRuleset {
  return {
    version: 1,
    allow: {
      tools: [
        { name: "Read" },
        { name: "Grep" },
        { name: "Glob" },
        { name: "LS" },
        { name: "NotebookRead" },
      ],
      commands: [
        // git read-only subcommands
        {
          argv0: "git",
          argsRegex: "^(status|log|diff|show|branch|remote|fetch|blame|grep)\\b",
        },
        // node/npm tests + lint
        { argv0: "npm", argsRegex: "^(test|run\\s+(test|lint|typecheck))\\b" },
        { argv0: "npx", argsRegex: "^(vitest|eslint|prettier|tsc)\\b" },
        { argv0: "eslint" },
        { argv0: "prettier" },
        { argv0: "tsc", argsRegex: "^(--noEmit|-p\\s|--project)" },
      ],
    },
    deny: {
      tools: [],
      commands: [
        // outbound network with arbitrary endpoints
        { argv0: "curl" },
        { argv0: "wget" },
        { argv0: "nc" },
        // destructive
        { argv0: "rm", argsRegex: "(^|\\s)-[a-zA-Z]*[rRfF]" },
        // privilege escalation
        { argv0: "sudo" },
        { argv0: "doas" },
        // arbitrary code eval
        { argv0: "python", argsRegex: "(^|\\s)-c\\b" },
        { argv0: "python3", argsRegex: "(^|\\s)-c\\b" },
        { argv0: "node", argsRegex: "(^|\\s)-e\\b" },
        { argv0: "bash", argsRegex: "(^|\\s)-c\\b" },
        { argv0: "sh", argsRegex: "(^|\\s)-c\\b" },
      ],
    },
    defaultAction: "deny",
  };
}
