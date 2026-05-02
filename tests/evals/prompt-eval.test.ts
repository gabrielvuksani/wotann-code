import { describe, it, expect } from "vitest";
import {
  runPromptEval,
  serializeReport,
  type EvalProvider,
  type EvalAssertion,
} from "../../src/evals/prompt-eval.js";

function fakeProvider(
  name: string,
  response: string,
  costUsd?: number,
  latencyMs?: number,
): EvalProvider {
  return {
    name,
    invoke: async () => ({
      response,
      ...(costUsd !== undefined ? { costUsd } : {}),
      ...(latencyMs !== undefined ? { latencyMs } : {}),
    }),
  };
}

function throwingProvider(name: string, message: string): EvalProvider {
  return {
    name,
    invoke: async (): Promise<never> => {
      throw new Error(message);
    },
  };
}

describe("runPromptEval", () => {
  it("rejects when the provider list is empty", async () => {
    await expect(
      runPromptEval({ prompt: "hi", providers: [], assertions: [] }),
    ).rejects.toThrow(/at least one provider/);
  });

  it("runs every provider in parallel and returns one row per provider", async () => {
    const report = await runPromptEval({
      prompt: "say hello",
      providers: [
        fakeProvider("p1", "hello world"),
        fakeProvider("p2", "hi there"),
      ],
      assertions: [{ type: "contains", value: "hello", caseSensitive: false }],
    });
    expect(report.results).toHaveLength(2);
    expect(report.totalProviders).toBe(2);
  });

  it("contains assertion (case-insensitive by default)", async () => {
    const report = await runPromptEval({
      prompt: "hi",
      providers: [fakeProvider("p", "Hello WORLD")],
      assertions: [{ type: "contains", value: "hello world" }],
    });
    expect(report.results[0]!.passed).toBe(true);
  });

  it("contains assertion with caseSensitive=true distinguishes case", async () => {
    const report = await runPromptEval({
      prompt: "hi",
      providers: [fakeProvider("p", "Hello world")],
      assertions: [
        { type: "contains", value: "hello world", caseSensitive: true },
      ],
    });
    expect(report.results[0]!.passed).toBe(false);
  });

  it("matches assertion uses regex", async () => {
    const report = await runPromptEval({
      prompt: "hi",
      providers: [fakeProvider("p", "version 1.2.3")],
      assertions: [{ type: "matches", pattern: "\\d+\\.\\d+\\.\\d+" }],
    });
    expect(report.results[0]!.passed).toBe(true);
  });

  it("matches assertion handles invalid regex gracefully", async () => {
    const report = await runPromptEval({
      prompt: "hi",
      providers: [fakeProvider("p", "anything")],
      assertions: [{ type: "matches", pattern: "(unbalanced" }],
    });
    expect(report.results[0]!.passed).toBe(false);
    expect(report.results[0]!.assertions[0]!.reason).toContain("invalid pattern");
  });

  it("json-schema assertion validates required keys", async () => {
    const okJson = JSON.stringify({ title: "x", body: "y", extra: 1 });
    const badJson = JSON.stringify({ title: "x" });
    const report = await runPromptEval({
      prompt: "hi",
      providers: [fakeProvider("ok", okJson), fakeProvider("bad", badJson)],
      assertions: [{ type: "json-schema", required: ["title", "body"] }],
    });
    expect(report.results[0]!.passed).toBe(true);
    expect(report.results[1]!.passed).toBe(false);
  });

  it("json-schema assertion fails on non-object root", async () => {
    const report = await runPromptEval({
      prompt: "hi",
      providers: [fakeProvider("p", JSON.stringify(["a", "b"]))],
      assertions: [{ type: "json-schema", required: ["x"] }],
    });
    expect(report.results[0]!.passed).toBe(false);
    expect(report.results[0]!.assertions[0]!.reason).toContain("root must be an object");
  });

  it("cost-under abstains when provider didn't report cost", async () => {
    const report = await runPromptEval({
      prompt: "hi",
      providers: [fakeProvider("p", "x")],
      assertions: [{ type: "cost-under", maxUsd: 0.01 }],
    });
    expect(report.results[0]!.passed).toBe(false);
    expect(report.results[0]!.assertions[0]!.reason).toContain("did not report cost");
  });

  it("cost-under passes when reported cost is under the cap", async () => {
    const report = await runPromptEval({
      prompt: "hi",
      providers: [fakeProvider("p", "x", 0.005)],
      assertions: [{ type: "cost-under", maxUsd: 0.01 }],
    });
    expect(report.results[0]!.passed).toBe(true);
  });

  it("latency-under uses provider-reported latency when available", async () => {
    const report = await runPromptEval({
      prompt: "hi",
      providers: [fakeProvider("p", "x", undefined, 200)],
      assertions: [{ type: "latency-under", maxMs: 500 }],
    });
    expect(report.results[0]!.passed).toBe(true);
  });

  it("provider-thrown errors mark passed=false and capture the message", async () => {
    const report = await runPromptEval({
      prompt: "hi",
      providers: [throwingProvider("oops", "boom")],
      assertions: [{ type: "contains", value: "x" }],
    });
    expect(report.results[0]!.passed).toBe(false);
    expect(report.results[0]!.errorMessage).toBe("boom");
    expect(report.ranCount).toBe(0);
  });

  it("aggregates passCount + ranCount", async () => {
    const assertions: readonly EvalAssertion[] = [{ type: "contains", value: "ok" }];
    const report = await runPromptEval({
      prompt: "hi",
      providers: [
        fakeProvider("a", "ok"),
        fakeProvider("b", "no"),
        throwingProvider("c", "x"),
      ],
      assertions,
    });
    expect(report.passCount).toBe(1);
    expect(report.ranCount).toBe(2);
    expect(report.totalProviders).toBe(3);
  });

  it("serialize roundtrip is valid JSON", async () => {
    const report = await runPromptEval({
      prompt: "hi",
      providers: [fakeProvider("p", "ok")],
      assertions: [{ type: "contains", value: "ok" }],
    });
    const json = serializeReport(report);
    const parsed = JSON.parse(json);
    expect(parsed.results).toHaveLength(1);
  });

  it("uses the injected clock for latency timing", async () => {
    let tick = 0;
    const fakeNow = (): number => {
      tick += 100;
      return tick;
    };
    const report = await runPromptEval({
      prompt: "hi",
      providers: [fakeProvider("p", "x")],
      assertions: [],
      now: fakeNow,
    });
    expect(report.results[0]!.latencyMs).toBeGreaterThan(0);
  });
});
