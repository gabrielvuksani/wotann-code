import { describe, it, expect } from "vitest";
import {
  Chain,
  makeChain,
  identityChain,
  liftChain,
} from "../../../src/intelligence/langchain-patterns/chain.js";

describe("langchain-patterns/chain", () => {
  it("makeChain runs the wrapped fn", async () => {
    const c = makeChain<number, number>(async (n) => n + 1);
    expect(await c.run(2)).toBe(3);
  });

  it("pipe composes left-to-right and types thread through", async () => {
    const a = liftChain<number, number>((n) => n + 1);
    const b = liftChain<number, string>((n) => `v=${n}`);
    const ab = a.pipe(b);
    expect(await ab.run(2)).toBe("v=3");
  });

  it("withFallback runs fallback only when fn throws", async () => {
    const failing = makeChain<number, number>(async () => {
      throw new Error("boom");
    });
    const withFb = failing.withFallback(async (n) => n * 10);
    expect(await withFb.run(5)).toBe(50);
    const ok = makeChain<number, number>(async (n) => n + 1).withFallback(
      async () => 9999,
    );
    expect(await ok.run(2)).toBe(3);
  });

  it("withRetry retries up to maxAttempts then surfaces last error", async () => {
    let calls = 0;
    const flaky = makeChain<number, number>(async (n) => {
      calls += 1;
      if (calls < 3) throw new Error("not yet");
      return n + 100;
    });
    const c = flaky.withRetry({ maxAttempts: 5 });
    expect(await c.run(1)).toBe(101);
    expect(calls).toBe(3);
  });

  it("identityChain returns input unchanged", async () => {
    const id = identityChain<number>();
    expect(await id.run(42)).toBe(42);
  });

  it("runResult never throws — returns ok:false with error", async () => {
    const failing = makeChain<number, number>(async () => {
      throw new Error("kaboom");
    });
    const res = await failing.runResult(1);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.message).toContain("kaboom");
    }
  });

  it("constructor rejects non-function", () => {
    // @ts-expect-error testing runtime guard
    expect(() => new Chain("not a fn")).toThrow(/must be a function/);
  });

  it("withRetry rejects bad maxAttempts", () => {
    const c = makeChain<number, number>(async (n) => n);
    expect(() => c.withRetry({ maxAttempts: 0 })).toThrow(/maxAttempts/);
  });
});
