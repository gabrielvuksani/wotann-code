/**
 * Mutation gate (BenchJack V6 defense): a green test run is worthless if the
 * tests have no real assertions ("100% coverage, 0% mutation score"). Mutate
 * the changed code; if the agent's OWN tests don't kill enough mutants,
 * downgrade a "reproduced" verdict to "weak-tests".
 *
 * The gate DECISION is pure. Running the mutation tool (Stryker/mutmut) inside
 * the verifier box is the injected `MutationRunner` (production wiring deferred,
 * same DI pattern as replay-runner / vm-isolation).
 */
export interface MutationResult {
  readonly killed: number;
  readonly total: number;
}

export interface MutationGateResult {
  readonly weakTests: boolean;
  readonly score: number; // killed/total, or 0 when total === 0
  readonly threshold: number;
  readonly reason?: string;
}

export const DEFAULT_MUTATION_THRESHOLD = 0.6;

/**
 * Pure. `total <= 0` means no mutants were generated — the tests do not
 * exercise the changed code at all — which is the worst case, so it is `weak`.
 */
export function gateMutation(
  result: MutationResult,
  threshold: number = DEFAULT_MUTATION_THRESHOLD,
): MutationGateResult {
  if (result.total <= 0) {
    return {
      weakTests: true,
      score: 0,
      threshold,
      reason: "no mutants generated — tests do not exercise the changed code",
    };
  }
  const score = result.killed / result.total;
  if (score < threshold) {
    return {
      weakTests: true,
      score,
      threshold,
      reason: `mutation score ${score.toFixed(2)} < threshold ${threshold}`,
    };
  }
  return { weakTests: false, score, threshold };
}

/** Injected runner (DI like replay-runner). Production wires Stryker/mutmut; tests stub. */
export interface MutationRunner {
  readonly probe: () => Promise<{ ok: boolean; reason?: string }>;
  readonly run: (dir: string, changedFiles: readonly string[]) => Promise<MutationResult>;
}

/**
 * Honest stub: a failed probe means the mutation tool is unavailable. Mutation
 * testing is a BONUS downgrade (the reproduction channel carries enforcement),
 * so "unavailable" does NOT set `weakTests` — it just records why it was skipped.
 */
export async function runMutationGate(
  dir: string,
  changedFiles: readonly string[],
  runner: MutationRunner,
  threshold: number = DEFAULT_MUTATION_THRESHOLD,
): Promise<MutationGateResult & { readonly unavailable?: string }> {
  const probe = await runner.probe();
  if (!probe.ok) {
    return {
      weakTests: false,
      score: 0,
      threshold,
      unavailable: `mutation:unavailable${probe.reason ? `:${probe.reason}` : ""}`,
    };
  }
  const result = await runner.run(dir, changedFiles);
  return gateMutation(result, threshold);
}
