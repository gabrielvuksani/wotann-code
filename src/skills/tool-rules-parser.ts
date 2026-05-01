/**
 * Tool-rules frontmatter parser — bridges YAML/TOML metadata to the
 * orchestration-layer `ToolRule` discriminated union.
 *
 * MOTIVATION
 *
 * Round 25 introduced `ToolRule` (init/continue/terminal/child) and
 * Round 29 wired the validator into a tool-flow-gate middleware, but
 * the only path to register rules end-to-end was a manual
 * `MiddlewarePipeline` construction. The "Resurrect, don't delete"
 * pattern says: extend, don't tear down. This parser is the missing
 * front door — skills and recipes declare rules in their frontmatter
 * and the runtime layers them in.
 *
 * SCHEMA (as authored in skill/recipe frontmatter)
 *
 *   tool_rules:
 *     - type: init        # InitToolRule(tool)
 *       tool: Read
 *     - type: terminal    # TerminalToolRule(tool)
 *       tool: complete
 *     - type: continue    # ContinueToolRule(after, allowed)
 *       tool: Edit         # alias for `after` (more author-friendly)
 *       after: [Read]      # array of allowed previous tools
 *     - type: child       # ChildToolRule(parent, child)
 *       tool: Write        # alias for `child`
 *       parent: Edit
 *
 * The parser intentionally accepts two orientations for `continue`
 * and `child` — the orchestration types are written from the rule's
 * perspective ("after X, allow Y"), but it's more natural for skill
 * authors to write from the tool's perspective ("Edit may run after
 * Read"). The parser handles both.
 *
 * QUALITY BARS
 *   - QB#3 honest stubs: every malformed input throws a clear,
 *     field-pointing Error. No silent drops, no partial parses.
 *   - QB#7 per-call state: pure function. No globals, no caches.
 */

import type { ToolRule } from "../orchestration/tool-rules.js";

const VALID_KINDS = ["init", "terminal", "continue", "child"] as const;
type RuleKind = (typeof VALID_KINDS)[number];

/**
 * Parse a `tool_rules` frontmatter value (already-deserialized from
 * YAML) into a typed `ToolRule[]`. Throws `Error` on any malformed
 * shape with a precise field-pointing message.
 *
 * Returns `undefined` when the input is `undefined` (the field was
 * absent — backward-compatible: pre-existing skills without
 * `tool_rules` continue to load).
 */
export function parseToolRulesFrontmatter(raw: unknown): readonly ToolRule[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw new Error("tool_rules must be an array");
  }
  const out: ToolRule[] = [];
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`tool_rules[${String(i)}] must be a mapping`);
    }
    const obj = entry as Record<string, unknown>;
    const type = obj["type"];
    if (typeof type !== "string" || !isValidKind(type)) {
      throw new Error(
        `tool_rules[${String(i)}].type must be one of [${VALID_KINDS.join(", ")}], got ${stringifyForError(type)}`,
      );
    }
    out.push(buildRule(type, obj, i));
  }
  return Object.freeze(out);
}

function isValidKind(s: string): s is RuleKind {
  return (VALID_KINDS as readonly string[]).includes(s);
}

function buildRule(kind: RuleKind, obj: Record<string, unknown>, index: number): ToolRule {
  switch (kind) {
    case "init": {
      const tool = readNonEmptyString(obj, "tool", index);
      return { kind: "init", tool };
    }
    case "terminal": {
      const tool = readNonEmptyString(obj, "tool", index);
      return { kind: "terminal", tool };
    }
    case "continue": {
      // Two valid shapes:
      //   {tool: Edit, after: [Read]}  — author-friendly: "Edit may
      //                                   run after Read"
      //   {after: Read, allowed: [Edit]} — type-shaped
      const allowedRaw = obj["allowed"];
      const afterRaw = obj["after"];
      const toolRaw = obj["tool"];
      if (Array.isArray(allowedRaw)) {
        // Type-shaped: after is a string, allowed is the array.
        const after = readNonEmptyString(obj, "after", index);
        const allowed = readStringArray(allowedRaw, "allowed", index);
        return { kind: "continue", after, allowed };
      }
      if (Array.isArray(afterRaw) && typeof toolRaw === "string") {
        // Author-friendly shape: tool may run after one of [after...].
        // We expand into one continue rule per `after` entry.
        // For a single rule object, that's one rule per parent —
        // but the validator expects one continue rule per `after`
        // tool, so we only return the first when authors stack a
        // single rule. To keep the parser straightforward and the
        // resulting semantics deterministic, we forbid multi-after
        // shorthand and ask authors to author one rule per parent.
        if (afterRaw.length !== 1) {
          throw new Error(
            `tool_rules[${String(index)}].after must be a single-element array when authored from the tool's perspective; for multiple parents author one continue rule per parent`,
          );
        }
        const onlyParent = afterRaw[0];
        if (typeof onlyParent !== "string" || onlyParent.length === 0) {
          throw new Error(`tool_rules[${String(index)}].after[0] must be a non-empty string`);
        }
        return {
          kind: "continue",
          after: onlyParent,
          allowed: Object.freeze([toolRaw]),
        };
      }
      throw new Error(
        `tool_rules[${String(index)}] (continue) requires either {after: string, allowed: string[]} or {tool: string, after: [string]}`,
      );
    }
    case "child": {
      // Two valid shapes:
      //   {parent: Edit, child: Write}     — type-shaped
      //   {tool: Write, parent: Edit}      — author-friendly
      const parent = readNonEmptyString(obj, "parent", index);
      const child =
        typeof obj["child"] === "string"
          ? (obj["child"] as string)
          : typeof obj["tool"] === "string"
            ? (obj["tool"] as string)
            : "";
      if (child.length === 0) {
        throw new Error(
          `tool_rules[${String(index)}] (child) requires a non-empty 'child' or 'tool' field`,
        );
      }
      return { kind: "child", parent, child };
    }
  }
}

function readNonEmptyString(obj: Record<string, unknown>, key: string, index: number): string {
  const v = obj[key];
  if (typeof v !== "string" || v.length === 0) {
    throw new Error(`tool_rules[${String(index)}].${key} must be a non-empty string`);
  }
  return v;
}

function readStringArray(raw: unknown, key: string, index: number): readonly string[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(`tool_rules[${String(index)}].${key} must be a non-empty array of strings`);
  }
  const out: string[] = [];
  for (let j = 0; j < raw.length; j++) {
    const item = raw[j];
    if (typeof item !== "string" || item.length === 0) {
      throw new Error(
        `tool_rules[${String(index)}].${key}[${String(j)}] must be a non-empty string`,
      );
    }
    out.push(item);
  }
  return Object.freeze(out);
}

function stringifyForError(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
