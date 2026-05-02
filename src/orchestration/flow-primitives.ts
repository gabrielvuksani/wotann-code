/**
 * Flow primitives — port of Google ADK's Sequential / Parallel / Loop
 * agent composition (see https://github.com/google/adk-python — `agents/`
 * directory: SequentialAgent, ParallelAgent, LoopAgent).
 *
 * WHAT
 *   Three pure-logic combinators that run a list of "step" functions in:
 *     1. sequence — left-to-right, threading state forward
 *     2. parallel — fan-out + fan-in with bounded concurrency
 *     3. loop     — repeat until a predicate is satisfied or maxIters
 *
 * WHY
 *   Coordinator owns "phased DAG", Cowork owns "disjoint scope fan-out",
 *   parallel-coordinator owns "synthesizer over outputs". None of those
 *   give a CALLER-FACING tiny vocabulary for "run these in order / at
 *   once / until done" without standing up a full execution graph.
 *
 *   ADK's three-primitive set is widely copied (LangChain, agno, others)
 *   because it composes cleanly. This module is the WOTANN-flavored
 *   take: typed state, immutable, no module state, honest failure.
 *
 * QUALITY BARS
 *   QB #6  honest failure envelopes — `runSequential`, `runParallel`,
 *          `runLoop` all return discriminated-union outcomes. A thrown
 *          step becomes `{ ok: false, ... }`; never rejects.
 *   QB #7  zero module-level state.
 *   QB #13 zero `process.env` reads — every config explicit.
 *
 * Code style follows orchestration/ conventions: readonly fields,
 * interface-per-shape, JSDoc-dense, no ad-hoc state.
 */

// ── Types ─────────────────────────────────────────────────

/** A single step in a flow. Pure on its inputs (apart from the abort signal). */
export type FlowStep<TState, TOutput> = (
  state: TState,
  signal?: AbortSignal,
) => Promise<TOutput> | TOutput;

/** Result of one step execution. */
export type StepOutcome<TOutput> =
  | { readonly ok: true; readonly output: TOutput; readonly durationMs: number }
  | { readonly ok: false; readonly error: string; readonly durationMs: number };

/** Result of a sequential run. */
export interface SequentialOutcome<TOutput> {
  readonly ok: boolean;
  readonly steps: readonly StepOutcome<TOutput>[];
  readonly stoppedAt: number;
  readonly totalMs: number;
}

/** Result of a parallel run. Order matches input order. */
export interface ParallelOutcome<TOutput> {
  readonly ok: boolean;
  readonly steps: readonly StepOutcome<TOutput>[];
  readonly totalMs: number;
}

/** Result of a loop run. */
export interface LoopOutcome<TOutput> {
  readonly ok: boolean;
  readonly iterations: readonly StepOutcome<TOutput>[];
  readonly stoppedReason: "predicate" | "max-iterations" | "error" | "abort";
  readonly totalMs: number;
}

// ── Utilities ────────────────────────────────────────────

interface Clock {
  readonly now: () => number;
}

const DEFAULT_CLOCK: Clock = { now: Date.now };

async function timeStep<TOutput>(
  fn: () => Promise<TOutput> | TOutput,
  clock: Clock,
): Promise<StepOutcome<TOutput>> {
  const start = clock.now();
  try {
    const output = await fn();
    return { ok: true, output, durationMs: clock.now() - start };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      durationMs: clock.now() - start,
    };
  }
}

// ── Sequential ───────────────────────────────────────────

export interface SequentialOptions {
  readonly now?: () => number;
  readonly stopOnError?: boolean;
  readonly signal?: AbortSignal;
}

/**
 * Run steps left-to-right, threading the same state object through each.
 * `stopOnError` (default true) halts on the first failure.
 */
export async function runSequential<TState, TOutput>(
  state: TState,
  steps: readonly FlowStep<TState, TOutput>[],
  options: SequentialOptions = {},
): Promise<SequentialOutcome<TOutput>> {
  const clock: Clock = options.now ? { now: options.now } : DEFAULT_CLOCK;
  const stopOnError = options.stopOnError ?? true;
  const start = clock.now();
  const outcomes: StepOutcome<TOutput>[] = [];

  for (let i = 0; i < steps.length; i++) {
    if (options.signal?.aborted) {
      return {
        ok: false,
        steps: outcomes,
        stoppedAt: i,
        totalMs: clock.now() - start,
      };
    }
    const step = steps[i];
    if (!step) continue;
    const outcome = await timeStep(() => step(state, options.signal), clock);
    outcomes.push(outcome);
    if (!outcome.ok && stopOnError) {
      return {
        ok: false,
        steps: outcomes,
        stoppedAt: i + 1,
        totalMs: clock.now() - start,
      };
    }
  }

  const allOk = outcomes.every((o) => o.ok);
  return {
    ok: allOk,
    steps: outcomes,
    stoppedAt: outcomes.length,
    totalMs: clock.now() - start,
  };
}

// ── Parallel ─────────────────────────────────────────────

export interface ParallelOptions {
  readonly now?: () => number;
  /** Max concurrent steps. Defaults to `steps.length` (full fan-out). */
  readonly concurrency?: number;
  readonly signal?: AbortSignal;
}

/**
 * Run all steps concurrently with bounded concurrency. Order of
 * outcomes matches order of input steps.
 */
export async function runParallel<TState, TOutput>(
  state: TState,
  steps: readonly FlowStep<TState, TOutput>[],
  options: ParallelOptions = {},
): Promise<ParallelOutcome<TOutput>> {
  const clock: Clock = options.now ? { now: options.now } : DEFAULT_CLOCK;
  const start = clock.now();
  const concurrency = Math.max(1, Math.min(options.concurrency ?? steps.length, steps.length));

  if (steps.length === 0) {
    return { ok: true, steps: [], totalMs: clock.now() - start };
  }

  const outcomes: StepOutcome<TOutput>[] = new Array(steps.length);
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < steps.length) {
      const idx = cursor++;
      if (options.signal?.aborted) {
        outcomes[idx] = {
          ok: false,
          error: "aborted",
          durationMs: 0,
        };
        continue;
      }
      const step = steps[idx];
      if (!step) continue;
      outcomes[idx] = await timeStep(() => step(state, options.signal), clock);
    }
  }

  const workers = Array.from({ length: concurrency }, () => worker());
  await Promise.all(workers);

  const allOk = outcomes.every((o) => o && o.ok);
  return {
    ok: allOk,
    steps: outcomes,
    totalMs: clock.now() - start,
  };
}

// ── Loop ─────────────────────────────────────────────────

export interface LoopOptions<TOutput> {
  readonly now?: () => number;
  readonly maxIterations: number;
  /** Stop when this predicate returns true. */
  readonly until: (lastOutcome: StepOutcome<TOutput>, iter: number) => boolean;
  readonly stopOnError?: boolean;
  readonly signal?: AbortSignal;
}

/**
 * Repeatedly invoke a single step until `until` returns true or
 * `maxIterations` is reached. The same state value is threaded; the
 * step is responsible for any internal mutation it needs.
 */
export async function runLoop<TState, TOutput>(
  state: TState,
  step: FlowStep<TState, TOutput>,
  options: LoopOptions<TOutput>,
): Promise<LoopOutcome<TOutput>> {
  if (options.maxIterations < 1) {
    throw new Error(`runLoop requires maxIterations >= 1, got ${options.maxIterations}`);
  }
  const clock: Clock = options.now ? { now: options.now } : DEFAULT_CLOCK;
  const stopOnError = options.stopOnError ?? true;
  const start = clock.now();
  const iterations: StepOutcome<TOutput>[] = [];

  for (let i = 0; i < options.maxIterations; i++) {
    if (options.signal?.aborted) {
      return {
        ok: false,
        iterations,
        stoppedReason: "abort",
        totalMs: clock.now() - start,
      };
    }
    const outcome = await timeStep(() => step(state, options.signal), clock);
    iterations.push(outcome);
    if (!outcome.ok && stopOnError) {
      return {
        ok: false,
        iterations,
        stoppedReason: "error",
        totalMs: clock.now() - start,
      };
    }
    if (options.until(outcome, i + 1)) {
      return {
        ok: outcome.ok,
        iterations,
        stoppedReason: "predicate",
        totalMs: clock.now() - start,
      };
    }
  }

  const last = iterations[iterations.length - 1];
  return {
    ok: last?.ok ?? false,
    iterations,
    stoppedReason: "max-iterations",
    totalMs: clock.now() - start,
  };
}
