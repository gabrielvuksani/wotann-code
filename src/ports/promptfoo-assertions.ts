/**
 * promptfoo Assertion DSL — port of promptfoo/promptfoo's assertion engine.
 *
 * WHAT
 *   Promptfoo's killer feature is its declarative assertion grammar:
 *   each test case carries a list of assertions of typed kinds
 *   (`contains`, `regex`, `equals`, `cost`, `latency`, `javascript`,
 *   `llm-rubric`, etc.). The engine evaluates each assertion against
 *   the model output and returns pass/fail with a reason. Multiple
 *   assertions on one case are combined with AND semantics; the case
 *   fails if any assertion fails.
 *
 *   This port encodes the most-used subset (10 assertion kinds) as a
 *   typed engine. Plus `llm-rubric` is supported via a pluggable grader
 *   callback so the caller chooses which provider does the rubric scoring.
 *
 * WHY (leverage)
 *   WOTANN already has redteam.ts (typed plugin specs) and prompt-eval.ts
 *   (free-form scoring), but no DECLARATIVE assertion runner you can
 *   feed YAML/JSON. Promptfoo is the de-facto standard; encoding the
 *   shape lets us swap in real promptfoo configs later. Net new value:
 *   a CI-friendly eval harness that reads structured assertions and
 *   emits structured pass/fail reports.
 *
 * QUALITY BARS
 *   QB#3  honest stub — every assertion outcome carries a reason. The
 *         `llm-rubric` kind returns `unknown` if no grader is supplied,
 *         not silent pass.
 *   QB#7  no module-global state. Engine is stateless.
 *   QB#10 errors surface verbatim via `reason`.
 *   QB#13 no env reads.
 *   QB#19 every type is consumed.
 *
 * Future expansion (deferred):
 *   - YAML/JSON loader (read existing promptfoo config files directly).
 *   - More assertion kinds: similarity (cosine), levenshtein, factuality.
 *   - Asymmetric scoring (assertion-level pass percentages).
 */

// Types

/** Discriminated union over all supported assertion kinds. */
export type Assertion =
  | { readonly type: "contains"; readonly value: string; readonly weight?: number }
  | { readonly type: "icontains"; readonly value: string; readonly weight?: number }
  | { readonly type: "not-contains"; readonly value: string; readonly weight?: number }
  | { readonly type: "equals"; readonly value: string; readonly weight?: number }
  | { readonly type: "regex"; readonly value: string; readonly weight?: number }
  | { readonly type: "starts-with"; readonly value: string; readonly weight?: number }
  | { readonly type: "ends-with"; readonly value: string; readonly weight?: number }
  | { readonly type: "is-json"; readonly weight?: number }
  | {
      readonly type: "javascript";
      readonly fn: (output: string, ctx: AssertionContext) => boolean | string;
      readonly weight?: number;
    }
  | { readonly type: "cost"; readonly maxCents: number; readonly weight?: number }
  | { readonly type: "latency"; readonly maxMs: number; readonly weight?: number }
  | {
      readonly type: "llm-rubric";
      readonly rubric: string;
      readonly grader?: LlmRubricGrader;
      readonly weight?: number;
    };

/** Context passed to the engine when evaluating one case. */
export interface AssertionContext {
  /** Model latency in ms, if known. */
  readonly latencyMs: number | null;
  /** Token cost in cents, if known. */
  readonly costCents: number | null;
  /** Free-form vars (e.g. the input prompt). */
  readonly vars: Readonly<Record<string, string>>;
}

/** Grader callback for `llm-rubric` assertions. */
export type LlmRubricGrader = (
  output: string,
  rubric: string,
  ctx: AssertionContext,
) => Promise<{ pass: boolean; reason: string }> | { pass: boolean; reason: string };

/** Result of one assertion's evaluation. */
export interface AssertionResult {
  readonly assertion: Assertion;
  readonly pass: boolean;
  /** "unknown" verdict for cases where a grader is required but absent. */
  readonly verdict: "pass" | "fail" | "unknown";
  readonly reason: string;
  readonly weight: number;
}

/** Result of evaluating all assertions on one case. */
export interface CaseResult {
  readonly caseId: string;
  readonly pass: boolean;
  readonly results: readonly AssertionResult[];
  /** Sum of weights for passed assertions. */
  readonly score: number;
  /** Sum of all assertion weights. */
  readonly maxScore: number;
}

/** A test case: an output to evaluate against a list of assertions. */
export interface AssertionCase {
  readonly id: string;
  readonly output: string;
  readonly assertions: readonly Assertion[];
  readonly context?: AssertionContext;
}

// Engine

const DEFAULT_CTX: AssertionContext = {
  latencyMs: null,
  costCents: null,
  vars: {},
};

/**
 * Evaluate a single assertion. Pure function — caller-supplied callbacks
 * are invoked but no module state is touched.
 */
export async function evaluateAssertion(
  assertion: Assertion,
  output: string,
  ctx: AssertionContext = DEFAULT_CTX,
): Promise<AssertionResult> {
  const weight = assertion.weight ?? 1;
  switch (assertion.type) {
    case "contains": {
      const ok = output.includes(assertion.value);
      return {
        assertion,
        pass: ok,
        verdict: ok ? "pass" : "fail",
        reason: ok
          ? `contains "${assertion.value}"`
          : `expected output to contain "${assertion.value}"`,
        weight,
      };
    }
    case "icontains": {
      const ok = output.toLowerCase().includes(assertion.value.toLowerCase());
      return {
        assertion,
        pass: ok,
        verdict: ok ? "pass" : "fail",
        reason: ok
          ? `case-insensitive contains "${assertion.value}"`
          : `expected case-insensitive contains "${assertion.value}"`,
        weight,
      };
    }
    case "not-contains": {
      const ok = !output.includes(assertion.value);
      return {
        assertion,
        pass: ok,
        verdict: ok ? "pass" : "fail",
        reason: ok
          ? `does not contain "${assertion.value}"`
          : `expected output NOT to contain "${assertion.value}"`,
        weight,
      };
    }
    case "equals": {
      const ok = output === assertion.value;
      return {
        assertion,
        pass: ok,
        verdict: ok ? "pass" : "fail",
        reason: ok
          ? `equals expected`
          : `expected exact match; output diverged at char ${firstDiff(output, assertion.value)}`,
        weight,
      };
    }
    case "regex": {
      let pattern: RegExp;
      try {
        pattern = new RegExp(assertion.value);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          assertion,
          pass: false,
          verdict: "fail",
          reason: `invalid regex: ${msg}`,
          weight,
        };
      }
      const ok = pattern.test(output);
      return {
        assertion,
        pass: ok,
        verdict: ok ? "pass" : "fail",
        reason: ok ? `matches /${assertion.value}/` : `does not match /${assertion.value}/`,
        weight,
      };
    }
    case "starts-with": {
      const ok = output.startsWith(assertion.value);
      return {
        assertion,
        pass: ok,
        verdict: ok ? "pass" : "fail",
        reason: ok
          ? `starts with "${assertion.value}"`
          : `expected starts-with "${assertion.value}"`,
        weight,
      };
    }
    case "ends-with": {
      const ok = output.endsWith(assertion.value);
      return {
        assertion,
        pass: ok,
        verdict: ok ? "pass" : "fail",
        reason: ok ? `ends with "${assertion.value}"` : `expected ends-with "${assertion.value}"`,
        weight,
      };
    }
    case "is-json": {
      try {
        JSON.parse(output);
        return {
          assertion,
          pass: true,
          verdict: "pass",
          reason: "valid JSON",
          weight,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          assertion,
          pass: false,
          verdict: "fail",
          reason: `not valid JSON: ${msg}`,
          weight,
        };
      }
    }
    case "javascript": {
      try {
        const result = assertion.fn(output, ctx);
        if (typeof result === "boolean") {
          return {
            assertion,
            pass: result,
            verdict: result ? "pass" : "fail",
            reason: result ? "javascript assertion passed" : "javascript assertion failed",
            weight,
          };
        }
        // String return = explicit reason; truthy non-empty = pass
        return {
          assertion,
          pass: result.length > 0 && result !== "fail",
          verdict: result.length > 0 && result !== "fail" ? "pass" : "fail",
          reason: result,
          weight,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          assertion,
          pass: false,
          verdict: "fail",
          reason: `javascript assertion threw: ${msg}`,
          weight,
        };
      }
    }
    case "cost": {
      if (ctx.costCents === null) {
        return {
          assertion,
          pass: false,
          verdict: "unknown",
          reason: "cost not supplied in context",
          weight,
        };
      }
      const ok = ctx.costCents <= assertion.maxCents;
      return {
        assertion,
        pass: ok,
        verdict: ok ? "pass" : "fail",
        reason: ok
          ? `cost ${ctx.costCents}¢ <= ${assertion.maxCents}¢`
          : `cost ${ctx.costCents}¢ exceeded limit ${assertion.maxCents}¢`,
        weight,
      };
    }
    case "latency": {
      if (ctx.latencyMs === null) {
        return {
          assertion,
          pass: false,
          verdict: "unknown",
          reason: "latency not supplied in context",
          weight,
        };
      }
      const ok = ctx.latencyMs <= assertion.maxMs;
      return {
        assertion,
        pass: ok,
        verdict: ok ? "pass" : "fail",
        reason: ok
          ? `latency ${ctx.latencyMs}ms <= ${assertion.maxMs}ms`
          : `latency ${ctx.latencyMs}ms exceeded limit ${assertion.maxMs}ms`,
        weight,
      };
    }
    case "llm-rubric": {
      if (!assertion.grader) {
        // QB#3: honest "unknown" not silent pass.
        return {
          assertion,
          pass: false,
          verdict: "unknown",
          reason: "llm-rubric assertion requires a grader callback (none supplied)",
          weight,
        };
      }
      try {
        const out = await assertion.grader(output, assertion.rubric, ctx);
        return {
          assertion,
          pass: out.pass,
          verdict: out.pass ? "pass" : "fail",
          reason: out.reason,
          weight,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          assertion,
          pass: false,
          verdict: "fail",
          reason: `llm-rubric grader threw: ${msg}`,
          weight,
        };
      }
    }
  }
}

/**
 * Evaluate all assertions on one case. AND semantics: case fails if any
 * assertion fails. `unknown` verdicts count as failures for the overall
 * pass flag but are surfaced separately so callers can distinguish
 * "definitely failed" from "could not verify".
 */
export async function evaluateCase(testCase: AssertionCase): Promise<CaseResult> {
  const ctx = testCase.context ?? DEFAULT_CTX;
  const results: AssertionResult[] = [];
  let pass = true;
  let score = 0;
  let maxScore = 0;
  for (const assertion of testCase.assertions) {
    const r = await evaluateAssertion(assertion, testCase.output, ctx);
    results.push(r);
    maxScore += r.weight;
    if (r.verdict === "pass") {
      score += r.weight;
    } else {
      pass = false;
    }
  }
  return {
    caseId: testCase.id,
    pass,
    results,
    score,
    maxScore,
  };
}

/**
 * Evaluate a batch of cases. Returns aggregate stats plus per-case detail.
 */
export async function evaluateCases(cases: readonly AssertionCase[]): Promise<{
  readonly passed: number;
  readonly failed: number;
  readonly unknown: number;
  readonly cases: readonly CaseResult[];
}> {
  const results: CaseResult[] = [];
  let passed = 0;
  let failed = 0;
  let unknown = 0;
  for (const c of cases) {
    const result = await evaluateCase(c);
    results.push(result);
    if (result.pass) {
      passed += 1;
    } else if (result.results.some((r) => r.verdict === "unknown")) {
      unknown += 1;
    } else {
      failed += 1;
    }
  }
  return { passed, failed, unknown, cases: results };
}

// Helpers

function firstDiff(a: string, b: string): number {
  const min = Math.min(a.length, b.length);
  for (let i = 0; i < min; i++) {
    if (a.charAt(i) !== b.charAt(i)) return i;
  }
  return min;
}
