/**
 * architect-implement — Aider-style two-pass orchestration.
 *
 * Aider's architect mode runs a strong reasoning model to produce a
 * structured spec, then hands the spec to a cheaper "implementer"
 * model that does the edit-by-edit code work. The split lets you pay
 * Opus prices on the hard part (architecture) and Haiku prices on the
 * mechanical part (typing it out).
 *
 * Pure module: `runArchitectImplement` accepts two LLM callables; if
 * either is missing it falls back to honest fixture text so the wiring
 * itself is testable without a real provider. No IO, no env reads.
 */

// ── Public types ────────────────────────────────────────────

/**
 * Minimal LLM shape: a function from a prompt string to a Promise of
 * the response text. Matches the lowest-common-denominator interface
 * across our 19 provider adapters.
 */
export type LlmCallable = (prompt: string) => Promise<string>;

export interface ArchitectImplementOptions {
  readonly architectLlm?: LlmCallable;
  readonly implementerLlm?: LlmCallable;
}

export interface ArchitectImplementResult {
  readonly spec: string;
  readonly implementation: string;
  readonly architectStub: boolean;
  readonly implementerStub: boolean;
}

// ── Honest stubs ─────────────────────────────────────────

/**
 * Fixture spec returned when no architect LLM is wired. This is an
 * HONEST stub — it tells the user the architect was missing rather
 * than silently returning success with a real-looking spec.
 */
function fixtureArchitectSpec(task: string): string {
  return [
    "# Architect Spec (fixture — no architect LLM was provided)",
    "",
    `Task: ${task}`,
    "",
    "## Plan",
    "1. Identify the inputs and outputs.",
    "2. Outline the data shapes.",
    "3. Sketch the control flow.",
    "",
    "## Implementer notes",
    "Implementer LLM should follow this plan literally.",
  ].join("\n");
}

function fixtureImplementation(spec: string): string {
  return [
    "// Implementation (fixture — no implementer LLM was provided)",
    "// Below is a placeholder that echoes the spec so the caller can",
    "// verify the wiring without a real provider. Replace with real",
    "// implementer output in production.",
    "/* SPEC START */",
    spec,
    "/* SPEC END */",
  ].join("\n");
}

// ── Public API ─────────────────────────────────────────

/**
 * Run architect → implementer two-pass. Returns BOTH artifacts plus
 * flags indicating which leg was stubbed. Flags let callers decide
 * whether to surface "this run was not real" warnings to the user.
 */
export async function runArchitectImplement(
  task: string,
  options: ArchitectImplementOptions = {},
): Promise<ArchitectImplementResult> {
  const { architectLlm, implementerLlm } = options;

  const architectStub = architectLlm === undefined;
  const implementerStub = implementerLlm === undefined;

  const architectPrompt = [
    "You are the ARCHITECT. Produce a structured spec for the task below.",
    "Output sections: ## Plan, ## Data shapes, ## Open questions.",
    "Do NOT write code. The implementer will do that next.",
    "",
    `TASK: ${task}`,
  ].join("\n");

  const spec = architectLlm ? await architectLlm(architectPrompt) : fixtureArchitectSpec(task);

  const implementerPrompt = [
    "You are the IMPLEMENTER. Follow the spec below LITERALLY.",
    "Do NOT redesign. Do NOT add features. Output code only.",
    "",
    "SPEC:",
    spec,
  ].join("\n");

  const implementation = implementerLlm
    ? await implementerLlm(implementerPrompt)
    : fixtureImplementation(spec);

  return Object.freeze({
    spec,
    implementation,
    architectStub,
    implementerStub,
  });
}

// ── Test-only fixture exposure ─────────────────────────────

export function _fixtureSpecForTesting(task: string): string {
  return fixtureArchitectSpec(task);
}

export function _fixtureImplForTesting(spec: string): string {
  return fixtureImplementation(spec);
}
