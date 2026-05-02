---
name: evaluate-prompt
description: Run a single prompt across N providers with promptfoo-style assertions and produce a JSON report. Use when comparing how providers respond to the same prompt or when validating a prompt against contracts before shipping.
type: workflow
status: runtime
context: fork
paths:
  - src/evals/prompt-eval.ts
  - src/telemetry/eval-observability.ts
category: testing
triggers:
  - evaluate this prompt
  - test this prompt across providers
  - check the prompt against assertions
  - run prompt evals
  - run an eval matrix
---

# evaluate-prompt

Run one prompt across multiple providers and check each response
against a list of assertions. Produces a deterministic JSON report
suitable for CI gates, golden-file comparisons, or human review.

## When to use

- A prompt is about to ship and you want regression protection.
- You want to compare provider X vs provider Y for the same task.
- You need a typed `EvalReport` to feed into the dashboard.

## How it works

1. Caller assembles an `EvalRequest`:
   ```ts
   import { runPromptEval } from "wotann/evals/prompt-eval";

   const report = await runPromptEval({
     prompt: "Summarize this document in one paragraph...",
     providers: [claudeProvider, gpt5Provider, geminiProvider],
     assertions: [
       { type: "contains", value: "summary", caseSensitive: false },
       { type: "matches", pattern: "^\\w+", flags: "m" },
       { type: "json-schema", required: ["title", "body"] },
       { type: "cost-under", maxUsd: 0.01 },
       { type: "latency-under", maxMs: 5_000 },
     ],
   });
   ```
2. The harness calls each provider in parallel and grades every
   response.
3. The returned `EvalReport` has `passCount`, `ranCount`, and a
   per-provider breakdown of which assertions passed and why.
4. Optionally feed each per-provider result into the eval-observability
   sink (`recordEvalRun(...)`) so the dashboard sees historical trends.

## Assertion taxonomy

- `contains`: substring (case-sensitive flag).
- `matches`: regex with optional flags.
- `json-schema`: valid JSON object with required keys.
- `cost-under`: dollar ceiling.
- `latency-under`: ms ceiling.

## Tips

- Pair this with the `compare-providers` skill for matrix comparisons.
- Use `cost-under` + `latency-under` together to encode SLA contracts
  rather than just correctness.
- When assertions fail for the right reason (e.g. a model genuinely
  cannot produce the JSON shape), commit the assertion as the new
  baseline only after a code-review gate.
