/**
 * 12-factor enforcer — runs every principle's check against an AgentSpec
 * and returns a structured violations report.
 *
 * Pure function on its inputs; no module-level state.
 */

import { PRINCIPLES, type AgentSpec, type Principle } from "./principles.js";

export interface PrincipleResult {
  readonly id: number;
  readonly slug: string;
  readonly title: string;
  readonly status: "passed" | "violated" | "unknown";
}

export interface ValidationReport {
  readonly total: number;
  readonly passed: number;
  readonly violated: number;
  readonly unknown: number;
  readonly results: readonly PrincipleResult[];
  readonly violations: readonly PrincipleResult[];
}

/**
 * Validate an agent spec against all 12 principles. Returns a report
 * with per-principle status and the aggregate counts.
 */
export function validate(spec: AgentSpec): ValidationReport {
  const results: PrincipleResult[] = PRINCIPLES.map((p: Principle) => ({
    id: p.id,
    slug: p.slug,
    title: p.title,
    status: p.check(spec),
  }));

  const passed = results.filter((r) => r.status === "passed").length;
  const violated = results.filter((r) => r.status === "violated").length;
  const unknown = results.filter((r) => r.status === "unknown").length;
  const violations = results.filter((r) => r.status === "violated");

  return {
    total: results.length,
    passed,
    violated,
    unknown,
    results,
    violations,
  };
}

/**
 * Convenience: validate and return only whether ALL principles pass
 * (treating unknown as "fail-safe-ok" — explicit violations only).
 */
export function isCompliant(spec: AgentSpec): boolean {
  return validate(spec).violated === 0;
}
