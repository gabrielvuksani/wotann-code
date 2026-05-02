---
name: compare-providers
description: Side-by-side comparison of multiple providers on the same prompt. Surfaces deltas in cost, latency, and assertion-pass rate. Use when picking a default provider for a task type or auditing whether a cheaper provider can replace a premium one.
type: workflow
status: runtime
context: fork
paths:
  - src/evals/prompt-eval.ts
  - src/telemetry/eval-observability.ts
  - src/intelligence/skill-catalog-index.ts
category: research
triggers:
  - compare providers
  - which provider is best
  - benchmark providers
  - provider matrix
  - cost vs quality
---

# compare-providers

Run a fixed prompt across N providers and present the results as a
ranked comparison: who passed, who was cheapest, who was fastest,
and where the deltas matter.

## When to use

- You're choosing the default provider for a feature.
- A premium provider is over budget; you want evidence that a cheaper
  one is "good enough".
- You're investigating an outlier — one provider regressed on a real
  user prompt.

## How it works

1. Use the `evaluate-prompt` skill (this skill builds on it) to run
   the prompt across each provider.
2. Sort `report.results` by:
   - `passed` (true first)
   - then `costUsd` ascending
   - then `latencyMs` ascending
3. Print the matrix:
   ```
   provider          passed   cost    latency  notes
   claude-sonnet-4-7   ✓     $0.0021  1240ms   all 5 assertions
   gpt-5               ✓     $0.0030  980ms    all 5 assertions
   gemini              ✗     $0.0008  720ms    failed: cost-under
   ```
4. Persist the per-row outcome to `recordEvalRun(...)` so the
   dashboard accumulates a historical view.

## Picking a winner

Apply tie-breaks in priority order:
1. `passed === true` (correctness first; never trade)
2. `costUsd` (cheaper wins — same correctness)
3. `latencyMs` (faster wins — same correctness + cost)
4. Provider with the most-stable score across multiple runs (use
   `getEvalStats(runId)` for variance).

## Catalog hint

For prompt-engineering inspiration, search the
`skill-catalog-index` (e.g. `searchCatalog("eval")` returns the
promptfoo + RagaAI-Catalyst entries) and follow the URLs for richer
examples.
