/**
 * Skill architect lint — description quality rules for generated/imported skills.
 *
 * Inspired by agent-skills' skill-architect pattern: a skill description
 * should name its capability, include positive trigger language, include
 * negative trigger language, and stay inside the 1024-char Agent Skills cap.
 */

import { MAX_DESCRIPTION_LENGTH } from "../ports/anthropic-skill-validator.js";

export type SkillArchitectSeverity = "error" | "warning";

export interface SkillArchitectIssue {
  readonly code:
    | "description-required"
    | "description-too-long"
    | "missing-positive-trigger"
    | "missing-negative-trigger";
  readonly severity: SkillArchitectSeverity;
  readonly message: string;
}

export interface SkillArchitectLintResult {
  readonly ok: boolean;
  readonly issues: readonly SkillArchitectIssue[];
}

const POSITIVE_TRIGGER_RE = /\b(use (when|for)|invoke (when|for)|trigger(s)? (when|on)|helps? (with|when))\b/i;
const NEGATIVE_TRIGGER_RE = /\b(do not use|don't use|avoid (when|for)|not for|skip (when|for)|won't help)\b/i;

export function lintSkillDescriptionArchitecture(description: unknown): SkillArchitectLintResult {
  const issues: SkillArchitectIssue[] = [];
  if (typeof description !== "string" || description.trim().length === 0) {
    issues.push({
      code: "description-required",
      severity: "error",
      message: "description is required and must be non-empty",
    });
    return { ok: false, issues };
  }

  if (description.length > MAX_DESCRIPTION_LENGTH) {
    issues.push({
      code: "description-too-long",
      severity: "error",
      message: `description length ${description.length} exceeds max ${MAX_DESCRIPTION_LENGTH}`,
    });
  }
  if (!POSITIVE_TRIGGER_RE.test(description)) {
    issues.push({
      code: "missing-positive-trigger",
      severity: "warning",
      message: 'description should include positive trigger language such as "Use when..."',
    });
  }
  if (!NEGATIVE_TRIGGER_RE.test(description)) {
    issues.push({
      code: "missing-negative-trigger",
      severity: "warning",
      message: 'description should include negative trigger language such as "Do not use when..."',
    });
  }

  return { ok: issues.every((issue) => issue.severity !== "error"), issues };
}
