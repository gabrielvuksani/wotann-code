/**
 * Archon Workflow YAML Loader
 *
 * Parse Archon-style workflow YAML into a typed, immutable workflow object.
 * The Archon project (https://github.com/coleam00/Archon) ships ~17 reusable
 * YAML workflow templates with a step-based shape:
 *
 *   name: bug-fix
 *   description: Reproduce, fix, verify a bug
 *   steps:
 *     - name: reproduce
 *       type: deterministic
 *       script: "npm test -- --grep <bug>"
 *     - name: diagnose
 *       type: ai
 *       prompt: "Find the root cause from the failure"
 *       dependsOn: [reproduce]
 *
 * This loader VALIDATES — it does NOT execute. Execution is the runner's job
 * (see dag-runner.ts for the topo-sorted scheduler).
 *
 * Quality bars:
 *   - QB #6 honest stubs: every malformed input returns
 *     {ok:false, error:"…specific field path…"}. Never throws on bad YAML.
 *   - QB #7 per-call state: zero module globals.
 *   - QB #13 env guard: never reads process.env.
 *   - QB #14 commit-claim verification: round-trip tests for every step kind
 *     plus a fuzz row asserting bad shapes are rejected.
 */

import { parse as parseYaml } from "yaml";
import { readFile } from "node:fs/promises";

// ── Public types ────────────────────────────────────────────

/** A workflow step is either deterministic (script) or AI-driven (prompt). */
export type ArchonStep = ArchonStepDeterministic | ArchonStepAi;

export interface ArchonStepDeterministic {
  readonly name: string;
  readonly type: "deterministic";
  readonly script: string;
  readonly dependsOn?: readonly string[];
  readonly description?: string;
  readonly timeoutMs?: number;
}

export interface ArchonStepAi {
  readonly name: string;
  readonly type: "ai";
  readonly prompt: string;
  readonly dependsOn?: readonly string[];
  readonly description?: string;
  readonly model?: string;
}

export interface ArchonWorkflow {
  readonly version: 1;
  readonly name: string;
  readonly description?: string;
  readonly steps: readonly ArchonStep[];
}

export type ArchonLoadResult =
  | { readonly ok: true; readonly workflow: ArchonWorkflow }
  | { readonly ok: false; readonly error: string };

// ── Public entry points ─────────────────────────────────────

export function parseArchonYaml(source: string): ArchonLoadResult {
  if (typeof source !== "string") {
    return { ok: false, error: "archon-workflow-loader: source must be a string" };
  }
  let raw: unknown;
  try {
    raw = parseYaml(source);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `archon-workflow-loader: YAML parse error — ${reason}` };
  }
  return validateWorkflow(raw);
}

export async function loadArchonWorkflow(absPath: string): Promise<ArchonLoadResult> {
  if (typeof absPath !== "string" || absPath.length === 0) {
    return { ok: false, error: "archon-workflow-loader: path must be a non-empty string" };
  }
  let source: string;
  try {
    source = await readFile(absPath, "utf8");
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `archon-workflow-loader: failed to read ${absPath} — ${reason}` };
  }
  return parseArchonYaml(source);
}

// ── Validation ──────────────────────────────────────────────

function validateWorkflow(raw: unknown): ArchonLoadResult {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "archon-workflow-loader: root must be an object" };
  }
  const obj = raw as Record<string, unknown>;
  const name = obj["name"];
  if (typeof name !== "string" || name.length === 0) {
    return { ok: false, error: "archon-workflow-loader: name must be a non-empty string" };
  }
  if (obj["description"] !== undefined && typeof obj["description"] !== "string") {
    return {
      ok: false,
      error: "archon-workflow-loader: description must be a string when present",
    };
  }
  const stepsRaw = obj["steps"];
  if (!Array.isArray(stepsRaw) || stepsRaw.length === 0) {
    return { ok: false, error: "archon-workflow-loader: steps must be a non-empty array" };
  }
  const steps: ArchonStep[] = [];
  const seenNames = new Set<string>();
  for (let i = 0; i < stepsRaw.length; i += 1) {
    const stepResult = validateStep(stepsRaw[i], i, seenNames);
    if (!stepResult.ok) {
      return { ok: false, error: stepResult.error };
    }
    steps.push(stepResult.step);
    seenNames.add(stepResult.step.name);
  }
  // Ensure dependsOn references resolve to known steps.
  for (const step of steps) {
    if (!step.dependsOn) continue;
    for (const dep of step.dependsOn) {
      if (!seenNames.has(dep)) {
        return {
          ok: false,
          error: `archon-workflow-loader: step "${step.name}" dependsOn unknown step "${dep}"`,
        };
      }
      if (dep === step.name) {
        return {
          ok: false,
          error: `archon-workflow-loader: step "${step.name}" cannot depend on itself`,
        };
      }
    }
  }
  const workflow: ArchonWorkflow = {
    version: 1,
    name,
    ...(typeof obj["description"] === "string" ? { description: obj["description"] } : {}),
    steps: Object.freeze(steps),
  };
  return { ok: true, workflow };
}

type StepValidation =
  | { readonly ok: true; readonly step: ArchonStep }
  | { readonly ok: false; readonly error: string };

function validateStep(raw: unknown, index: number, seenNames: ReadonlySet<string>): StepValidation {
  const where = `steps[${index}]`;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: `archon-workflow-loader: ${where} must be an object` };
  }
  const o = raw as Record<string, unknown>;
  const name = o["name"];
  if (typeof name !== "string" || name.length === 0) {
    return { ok: false, error: `archon-workflow-loader: ${where}.name must be a non-empty string` };
  }
  if (seenNames.has(name)) {
    return { ok: false, error: `archon-workflow-loader: duplicate step name "${name}"` };
  }
  const type = o["type"];
  if (type !== "deterministic" && type !== "ai") {
    return {
      ok: false,
      error: `archon-workflow-loader: ${where}.type must be "deterministic" or "ai"`,
    };
  }
  // dependsOn (optional)
  let dependsOn: readonly string[] | undefined;
  if (o["dependsOn"] !== undefined) {
    if (!Array.isArray(o["dependsOn"])) {
      return { ok: false, error: `archon-workflow-loader: ${where}.dependsOn must be an array` };
    }
    const deps: string[] = [];
    for (const d of o["dependsOn"]) {
      if (typeof d !== "string" || d.length === 0) {
        return {
          ok: false,
          error: `archon-workflow-loader: ${where}.dependsOn entries must be non-empty strings`,
        };
      }
      deps.push(d);
    }
    dependsOn = Object.freeze(deps);
  }
  if (o["description"] !== undefined && typeof o["description"] !== "string") {
    return { ok: false, error: `archon-workflow-loader: ${where}.description must be a string` };
  }
  if (type === "deterministic") {
    const script = o["script"];
    if (typeof script !== "string" || script.length === 0) {
      return {
        ok: false,
        error: `archon-workflow-loader: ${where}.script required for deterministic step`,
      };
    }
    if (
      o["timeoutMs"] !== undefined &&
      (typeof o["timeoutMs"] !== "number" || o["timeoutMs"] < 0)
    ) {
      return {
        ok: false,
        error: `archon-workflow-loader: ${where}.timeoutMs must be a non-negative number`,
      };
    }
    const step: ArchonStepDeterministic = {
      name,
      type: "deterministic",
      script,
      ...(dependsOn ? { dependsOn } : {}),
      ...(typeof o["description"] === "string" ? { description: o["description"] } : {}),
      ...(typeof o["timeoutMs"] === "number" ? { timeoutMs: o["timeoutMs"] } : {}),
    };
    return { ok: true, step };
  }
  // AI step
  const prompt = o["prompt"];
  if (typeof prompt !== "string" || prompt.length === 0) {
    return { ok: false, error: `archon-workflow-loader: ${where}.prompt required for ai step` };
  }
  if (o["model"] !== undefined && typeof o["model"] !== "string") {
    return { ok: false, error: `archon-workflow-loader: ${where}.model must be a string` };
  }
  const step: ArchonStepAi = {
    name,
    type: "ai",
    prompt,
    ...(dependsOn ? { dependsOn } : {}),
    ...(typeof o["description"] === "string" ? { description: o["description"] } : {}),
    ...(typeof o["model"] === "string" ? { model: o["model"] } : {}),
  };
  return { ok: true, step };
}
