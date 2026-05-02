---
name: refactor-with-tests
description: Refactor with characterization tests written FIRST. Locks current behavior (including bugs) into tests so refactor regressions are detected immediately. Use when restructuring code that has missing or weak coverage. Distinct from refactor-safely — that one assumes tests exist; this one writes them first.
type: workflow
---

# Refactor With Tests — Characterization-First

## When to invoke

- The code you are about to refactor has weak or missing test coverage.
- The behavior is implicitly correct (users rely on it) but is not explicitly checked.
- Refactor would touch a public API and you cannot afford regressions.

## When NOT to invoke

- Tests already cover the code at >80% — use `refactor-safely` instead.
- The code is throwaway — skip the ceremony.

## Steps

### 1. Identify the seam

Pick the smallest unit you can call from a test without spinning up the whole system. A pure function is ideal; a class with one entry method is acceptable; a global script is not.

If you can't find a seam, pause and refactor enough to introduce one BEFORE adding tests. Do that as a single mechanical extraction commit with no logic changes.

### 2. Write characterization tests

For each input class you care about (happy path, edge case, error case):
1. Call the seam with a representative input.
2. Capture the output exactly as it currently behaves — including any bugs.
3. Assert on the captured output.

These tests are not specifications. They lock current behavior so the refactor doesn't change observable output.

### 3. Run the tests — they MUST be green

If a test you just wrote fails on first run, the test is wrong (you misread the code). Fix the test. Do NOT fix the implementation yet.

### 4. Refactor — one mechanical step at a time

After each step, run the full test suite. The tests must stay green.

If a test goes red:
- The refactor changed behavior. Either revert the step or update the test deliberately (and document why in the commit message).

### 5. After the refactor

Decide whether each characterization test is still valuable as a regression test, or whether it should be deleted because the new structure makes it redundant. Don't keep tests that test private implementation details.

## What success looks like

- Same external behavior before and after the refactor.
- Test count went UP, not down (you added characterization tests).
- Each commit is a single mechanical transformation.
- No commit changes both behavior and structure.
