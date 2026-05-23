import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { HookHandler, HookPayload, HookResult } from "../hooks/engine.js";

export type PermissionDslEffect = "allow" | "ask" | "deny";

export interface PermissionDslRule {
  readonly pattern: string;
  readonly effect: PermissionDslEffect;
}

export interface PermissionDslDecision {
  readonly effect: PermissionDslEffect;
  readonly matchedRule: PermissionDslRule | null;
  readonly target: string;
  readonly reason: string;
}

export interface PermissionDslConfig {
  readonly rules: readonly PermissionDslRule[];
}

const EFFECT_RANK: Readonly<Record<PermissionDslEffect, number>> = {
  allow: 0,
  ask: 1,
  deny: 2,
};

export function parsePermissionDslConfig(raw: unknown): PermissionDslConfig {
  if (Array.isArray(raw)) {
    return {
      rules: raw.map((entry) => parseRuleEntry(entry)),
    };
  }
  if (typeof raw === "object" && raw !== null) {
    const record = raw as Readonly<Record<string, unknown>>;
    if (Array.isArray(record["rules"])) {
      return {
        rules: record["rules"].map((entry) => parseRuleEntry(entry)),
      };
    }
    return {
      rules: Object.entries(record).map(([pattern, effect]) => parseRuleObject(pattern, effect)),
    };
  }
  throw new Error("permission DSL config must be an object or rule array");
}

export function loadPermissionDslConfig(workspaceRoot: string): PermissionDslConfig | null {
  const path = join(workspaceRoot, ".wotann", "permissions.json");
  if (!existsSync(path)) return null;
  return parsePermissionDslConfig(JSON.parse(readFileSync(path, "utf-8")) as unknown);
}

export function evaluatePermissionDsl(
  config: PermissionDslConfig,
  input: {
    readonly toolName: string;
    readonly toolInput?: Readonly<Record<string, unknown>>;
  },
): PermissionDslDecision {
  const targets = buildTargets(input);
  let best: { readonly rule: PermissionDslRule; readonly target: string; readonly score: number } | null =
    null;
  for (const rule of config.rules) {
    const regex = globToRegex(rule.pattern);
    for (const target of targets) {
      if (!regex.test(target)) continue;
      const score = specificity(rule.pattern) * 10 + EFFECT_RANK[rule.effect];
      if (!best || score > best.score) {
        best = { rule, target, score };
      }
    }
  }
  if (!best) {
    return {
      effect: "ask",
      matchedRule: null,
      target: targets[0] ?? input.toolName,
      reason: "no permission rule matched",
    };
  }
  return {
    effect: best.rule.effect,
    matchedRule: best.rule,
    target: best.target,
    reason: `matched "${best.rule.pattern}" => ${best.rule.effect}`,
  };
}

export function createPermissionDslHook(options: {
  readonly workspaceRoot?: string;
  readonly rulesProvider?: (workspaceRoot: string) => PermissionDslConfig | null;
} = {}): HookHandler {
  return {
    name: "permission-dsl",
    event: "PreToolUse",
    profile: "standard",
    priority: 8,
    handler: (payload: HookPayload): HookResult => {
      const workspaceRoot = options.workspaceRoot ?? process.cwd();
      const config = (options.rulesProvider ?? loadPermissionDslConfig)(workspaceRoot);
      if (!config || config.rules.length === 0) return { action: "allow", hookName: "permission-dsl" };
      const decision = evaluatePermissionDsl(config, {
        toolName: payload.toolName ?? "unknown",
        toolInput: payload.toolInput,
      });
      if (decision.effect === "allow") return { action: "allow", hookName: "permission-dsl" };
      if (decision.effect === "deny") {
        return {
          action: "block",
          hookName: "permission-dsl",
          message: `[PermissionDSL] denied ${decision.target}: ${decision.reason}`,
        };
      }
      return {
        action: "defer",
        resolver: "approval",
        reason: `[PermissionDSL] approval required for ${decision.target}: ${decision.reason}`,
        hookName: "permission-dsl",
      };
    },
  };
}

function parseRuleEntry(entry: unknown): PermissionDslRule {
  if (typeof entry !== "object" || entry === null) {
    throw new Error("permission rule must be an object");
  }
  const record = entry as Readonly<Record<string, unknown>>;
  const pattern = record["pattern"];
  const effect = record["effect"];
  if (typeof pattern !== "string") throw new Error("permission rule pattern must be a string");
  return parseRuleObject(pattern, effect);
}

function parseRuleObject(pattern: string, effect: unknown): PermissionDslRule {
  if (effect !== "allow" && effect !== "ask" && effect !== "deny") {
    throw new Error(`permission rule "${pattern}" effect must be allow, ask, or deny`);
  }
  return Object.freeze({ pattern, effect });
}

function buildTargets(input: {
  readonly toolName: string;
  readonly toolInput?: Readonly<Record<string, unknown>>;
}): readonly string[] {
  const toolName = input.toolName.toLowerCase();
  const command = extractCommand(input.toolInput);
  const targets = command ? [command, `${toolName} ${command}`, toolName] : [toolName];
  return Object.freeze(targets.map((target) => target.trim().replace(/\s+/g, " ")));
}

function extractCommand(toolInput: Readonly<Record<string, unknown>> | undefined): string | null {
  if (!toolInput) return null;
  for (const key of ["command", "cmd", "script", "shell", "code"]) {
    const value = toolInput[key];
    if (typeof value === "string" && value.trim().length > 0) return value;
  }
  return null;
}

function globToRegex(pattern: string): RegExp {
  let out = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i] ?? "";
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        out += ".*";
        i += 1;
      } else {
        out += "[\\s\\S]*";
      }
    } else if (ch === "?") {
      out += "[\\s\\S]";
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${out}$`, "i");
}

function specificity(pattern: string): number {
  return pattern.replace(/[*?\s]/g, "").length;
}
