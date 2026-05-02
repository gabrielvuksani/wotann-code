---
name: find-missing-tests
description: Identify untested or under-tested code paths and propose targeted tests. Combines coverage gaps, mutation-style reasoning, and dependency-graph signals to prioritize where to add tests for maximum risk reduction.
type: workflow
status: runtime
context: fork
paths: []
category: testing
triggers:
  - find missing tests
  - what's untested
  - coverage gaps
  - which functions need tests
  - prioritize tests
---

# find-missing-tests

Surface the highest-impact code paths that lack test coverage and
propose concrete tests for each, ordered by blast radius.

## When to use

- Before a release, to plug coverage gaps in new code.
- After a bug fix, to confirm a regression test exists for the same
  failure mode in nearby code.
- During an audit, to map untested public APIs at the system boundary.

## How it works

1. **Run coverage with `npm run coverage`** — produces a per-file
   line + branch coverage map.
2. **Filter out gated paths** that intentionally aren't tested
   (smoke-only paths, vendor code under `vendor/`, etc.).
3. **Rank uncovered functions by blast radius**:
   - public exports (large ripple) before private helpers
   - functions called from many sites > leaf utilities
   - error/cleanup paths > happy paths (silent failure is most
     dangerous)
4. **For each top candidate, propose a test sketch**:
   ```
   File: src/evals/prompt-eval.ts:201
   Function: runPromptEval
   Risk: provider rejects request; the fallback path emits
         passed=false but currently has no assertion coverage.
   Suggested test:
     - mock provider that throws Error("rate limit")
     - assert report.results[0].errorMessage === "rate limit"
     - assert report.results[0].passed === false
   ```
5. **Open the test in TDD mode**: write the failing test, watch it
   fail, implement / verify the production code path, watch it pass.

## Heuristics

- A function with branches but only line coverage isn't well-tested —
  prioritize **branch coverage** over **line coverage**.
- Fixture-only test runs (no actual code path through the SUT) are a
  red flag — grep for tests that import the module but don't call any
  exported function.
- `try { ... } catch` blocks with no assertion covering the catch path
  are quiet bombs.

## Output

A markdown table:
```
| Priority | File | Function | Branches uncovered | Suggested test |
|----------|------|----------|--------------------|-----------------|
| 1        | a.ts | doX      | error / retry      | mock throw, assert retry |
| 2        | b.ts | mapY     | empty input        | pass [], assert []       |
```

Pair with the **test-engineer** agent to actually write the tests in
TDD order.
