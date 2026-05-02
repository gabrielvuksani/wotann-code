/**
 * LangChain-style typed chain abstraction —
 * inspired by https://github.com/langchain-ai/langchain (LCEL/Runnable).
 *
 * WHAT
 *   A pure-functional `Chain<I, O>` that composes async transformations
 *   without coupling to any LLM provider. Supports `pipe`, `withFallback`,
 *   and `withRetry` modifiers, all returning new chain instances.
 *
 * WHY
 *   LangChain's most useful idea is the Runnable interface: a typed,
 *   composable function-as-object. WOTANN's middleware pipeline is
 *   provider-aware; this abstraction is provider-AGNOSTIC for use in
 *   skill bodies, hook handlers, and intelligence pipelines that need
 *   typed composition without dragging in LangChain itself.
 *
 * QUALITY BARS
 *   QB #6  honest stubs — failure surfaces as a typed Result, never
 *          silently fakes a value.
 *   QB #7  per-call state — chains carry no module-level state.
 *   QB #13 no env reads.
 */

// ── Types ─────────────────────────────────────────────────

/** Async transform signature. */
export type ChainFn<I, O> = (input: I) => Promise<O>;

/** Chain execution result discriminated by `ok`. */
export type ChainResult<O> =
  | { readonly ok: true; readonly value: O }
  | { readonly ok: false; readonly error: Error };

export interface RetryOptions {
  /** Maximum attempts (>=1). */
  readonly maxAttempts: number;
  /** Base delay in ms between attempts (default 0). */
  readonly baseDelayMs?: number;
}

// ── Chain ─────────────────────────────────────────────────

/**
 * Immutable typed chain. Each modifier returns a NEW chain.
 *
 * Construct via {@link makeChain}; use {@link Chain.run} to execute.
 */
export class Chain<I, O> {
  private readonly fn: ChainFn<I, O>;

  constructor(fn: ChainFn<I, O>) {
    if (typeof fn !== "function") {
      throw new Error("chain: fn must be a function");
    }
    this.fn = fn;
  }

  /** Compose with another chain whose input is this chain's output. */
  pipe<U>(next: Chain<O, U>): Chain<I, U> {
    return new Chain<I, U>(async (input: I) => {
      const mid = await this.fn(input);
      return next.fn(mid);
    });
  }

  /** Wrap with a fallback — if `fn` throws, run `fallback` with the same input. */
  withFallback(fallback: ChainFn<I, O>): Chain<I, O> {
    if (typeof fallback !== "function") {
      throw new Error("chain: fallback must be a function");
    }
    return new Chain<I, O>(async (input: I) => {
      try {
        return await this.fn(input);
      } catch {
        return fallback(input);
      }
    });
  }

  /** Retry the underlying fn up to `maxAttempts` times. */
  withRetry(opts: RetryOptions): Chain<I, O> {
    if (!Number.isFinite(opts.maxAttempts) || opts.maxAttempts < 1) {
      throw new Error(`chain: maxAttempts must be >=1, got ${opts.maxAttempts}`);
    }
    const baseDelay =
      opts.baseDelayMs !== undefined && opts.baseDelayMs >= 0 ? opts.baseDelayMs : 0;
    return new Chain<I, O>(async (input: I) => {
      let lastErr: unknown = new Error("chain: retry exhausted with no error captured");
      for (let attempt = 0; attempt < opts.maxAttempts; attempt++) {
        try {
          return await this.fn(input);
        } catch (e) {
          lastErr = e;
          if (attempt < opts.maxAttempts - 1 && baseDelay > 0) {
            await new Promise((r) => setTimeout(r, baseDelay));
          }
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
    });
  }

  /** Execute the chain. Throws on error — use {@link runResult} for typed Result. */
  async run(input: I): Promise<O> {
    return this.fn(input);
  }

  /** Execute and return a discriminated Result, never throws. */
  async runResult(input: I): Promise<ChainResult<O>> {
    try {
      const value = await this.fn(input);
      return { ok: true, value };
    } catch (e) {
      const error = e instanceof Error ? e : new Error(String(e));
      return { ok: false, error };
    }
  }
}

// ── Factories ─────────────────────────────────────────────

/** Construct a chain from an async function. */
export function makeChain<I, O>(fn: ChainFn<I, O>): Chain<I, O> {
  return new Chain<I, O>(fn);
}

/** Identity chain: passes input through unchanged. Useful as a base. */
export function identityChain<T>(): Chain<T, T> {
  return new Chain<T, T>(async (x) => x);
}

/** Lifts a synchronous function into a chain. */
export function liftChain<I, O>(fn: (input: I) => O): Chain<I, O> {
  return new Chain<I, O>(async (input) => fn(input));
}
