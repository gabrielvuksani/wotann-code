/**
 * prompt-eval — promptfoo-style provider eval matrix.
 *
 * Runs a single prompt across N caller-supplied providers and grades
 * each provider's response against an assertion list. Output is a
 * machine-readable JSON report (callers serialize with JSON.stringify).
 *
 * The shape mirrors the open-source promptfoo runner:
 *   { prompt, providers: [...], assertions: [...] }
 *
 * Pure adapter — providers are injected via a minimal callable shape
 * `(prompt: string) => Promise<ProviderInvocation>`. No process.env
 * reads, no module-level state.
 *
 * Quality bars
 *   QB #6  honest abstention — `passed === false` when an assertion
 *          can't be evaluated; we do NOT silently report success.
 *   QB #7  zero module-level state.
 *   QB #13 zero `process.env` reads.
 */

// ── Provider contract ─────────────────────────────────────

/**
 * One provider invocation result. The provider is responsible for
 * returning the actual response string + any usage metadata it
 * has visibility into. The eval harness then grades it.
 */
export interface ProviderInvocation {
  readonly response: string;
  /** Optional cost in USD (provider/model/usage-aware). */
  readonly costUsd?: number;
  /** Optional latency in ms. */
  readonly latencyMs?: number;
}

/**
 * Caller-injected provider. The harness never imports any concrete
 * provider — keeping it provider-agnostic per CLAUDE.md.
 */
export interface EvalProvider {
  readonly name: string;
  readonly invoke: (prompt: string) => Promise<ProviderInvocation>;
}

// ── Assertion contract ────────────────────────────────────

export type EvalAssertion =
  | { readonly type: "contains"; readonly value: string; readonly caseSensitive?: boolean }
  | { readonly type: "matches"; readonly pattern: string; readonly flags?: string }
  | { readonly type: "json-schema"; readonly required: readonly string[] }
  | { readonly type: "cost-under"; readonly maxUsd: number }
  | { readonly type: "latency-under"; readonly maxMs: number };

export interface AssertionResult {
  readonly assertion: EvalAssertion;
  readonly passed: boolean;
  readonly reason: string;
}

// ── Result types ─────────────────────────────────────────

export interface ProviderRunResult {
  readonly provider: string;
  readonly response: string;
  readonly costUsd: number | null;
  readonly latencyMs: number | null;
  readonly errorMessage: string | null;
  readonly assertions: readonly AssertionResult[];
  /** True iff every assertion passed AND no error occurred. */
  readonly passed: boolean;
}

export interface EvalReport {
  readonly prompt: string;
  readonly results: readonly ProviderRunResult[];
  /** Number of providers that fully passed (all assertions). */
  readonly passCount: number;
  /** Number of providers that ran (no thrown error). */
  readonly ranCount: number;
  readonly totalProviders: number;
  /** Wall-clock ms across the whole run (Promise.all'd). */
  readonly totalDurationMs: number;
}

// ── Assertion evaluation ─────────────────────────────────

function evalAssertion(assertion: EvalAssertion, invocation: ProviderInvocation): AssertionResult {
  if (assertion.type === "contains") {
    const haystack = assertion.caseSensitive
      ? invocation.response
      : invocation.response.toLowerCase();
    const needle = assertion.caseSensitive ? assertion.value : assertion.value.toLowerCase();
    const passed = haystack.includes(needle);
    return {
      assertion,
      passed,
      reason: passed ? "found substring" : `missing substring: ${assertion.value}`,
    };
  }
  if (assertion.type === "matches") {
    let regex: RegExp;
    try {
      regex = new RegExp(assertion.pattern, assertion.flags);
    } catch (err) {
      return {
        assertion,
        passed: false,
        reason: `invalid pattern: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    const passed = regex.test(invocation.response);
    return {
      assertion,
      passed,
      reason: passed ? "pattern matched" : `pattern did not match: ${assertion.pattern}`,
    };
  }
  if (assertion.type === "json-schema") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(invocation.response);
    } catch (err) {
      return {
        assertion,
        passed: false,
        reason: `not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { assertion, passed: false, reason: "JSON root must be an object" };
    }
    const obj = parsed as Record<string, unknown>;
    const missing: string[] = [];
    for (const key of assertion.required) {
      if (!Object.prototype.hasOwnProperty.call(obj, key)) {
        missing.push(key);
      }
    }
    const passed = missing.length === 0;
    return {
      assertion,
      passed,
      reason: passed ? "all required keys present" : `missing keys: ${missing.join(", ")}`,
    };
  }
  if (assertion.type === "cost-under") {
    if (invocation.costUsd === undefined) {
      return { assertion, passed: false, reason: "provider did not report cost" };
    }
    const passed = invocation.costUsd <= assertion.maxUsd;
    return {
      assertion,
      passed,
      reason: `cost=$${invocation.costUsd.toFixed(6)} max=$${assertion.maxUsd.toFixed(6)}`,
    };
  }
  // latency-under
  if (invocation.latencyMs === undefined) {
    return { assertion, passed: false, reason: "provider did not report latency" };
  }
  const passed = invocation.latencyMs <= assertion.maxMs;
  return {
    assertion,
    passed,
    reason: `latency=${invocation.latencyMs}ms max=${assertion.maxMs}ms`,
  };
}

// ── Per-provider runner ──────────────────────────────────

async function runOne(
  provider: EvalProvider,
  prompt: string,
  assertions: readonly EvalAssertion[],
  now: () => number,
): Promise<ProviderRunResult> {
  const t0 = now();
  let invocation: ProviderInvocation;
  try {
    invocation = await provider.invoke(prompt);
  } catch (err) {
    const t1 = now();
    return {
      provider: provider.name,
      response: "",
      costUsd: null,
      latencyMs: t1 - t0,
      errorMessage: err instanceof Error ? err.message : String(err),
      assertions: assertions.map((a) => ({
        assertion: a,
        passed: false,
        reason: "provider threw",
      })),
      passed: false,
    };
  }
  const elapsed = invocation.latencyMs ?? now() - t0;
  const filledInvocation: ProviderInvocation = {
    response: invocation.response,
    ...(invocation.costUsd !== undefined ? { costUsd: invocation.costUsd } : {}),
    latencyMs: elapsed,
  };
  const assertionResults: AssertionResult[] = assertions.map((a) =>
    evalAssertion(a, filledInvocation),
  );
  const allPassed = assertionResults.every((r) => r.passed);
  return {
    provider: provider.name,
    response: invocation.response,
    costUsd: invocation.costUsd ?? null,
    latencyMs: elapsed,
    errorMessage: null,
    assertions: assertionResults,
    passed: allPassed,
  };
}

// ── Public API ───────────────────────────────────────────

export interface EvalRequest {
  readonly prompt: string;
  readonly providers: readonly EvalProvider[];
  readonly assertions: readonly EvalAssertion[];
  /** Injected clock — defaults to Date.now. Useful for deterministic tests. */
  readonly now?: () => number;
}

/**
 * Run the prompt across every provider in parallel, evaluate each
 * response against the assertion list, and return the report.
 *
 * Throws iff `providers.length === 0` (which is always a caller bug —
 * the alternative is a vacuously-passing report which violates QB #6).
 */
export async function runPromptEval(req: EvalRequest): Promise<EvalReport> {
  if (req.providers.length === 0) {
    throw new Error("prompt-eval: at least one provider is required");
  }
  const clock = req.now ?? ((): number => Date.now());
  const startedAt = clock();
  const results = await Promise.all(
    req.providers.map((p) => runOne(p, req.prompt, req.assertions, clock)),
  );
  const totalDurationMs = clock() - startedAt;
  const passCount = results.filter((r) => r.passed).length;
  const ranCount = results.filter((r) => r.errorMessage === null).length;
  return {
    prompt: req.prompt,
    results,
    passCount,
    ranCount,
    totalProviders: req.providers.length,
    totalDurationMs,
  };
}

/** Serialize a report for `--output report.json` style usage. */
export function serializeReport(report: EvalReport): string {
  return JSON.stringify(report, null, 2);
}
