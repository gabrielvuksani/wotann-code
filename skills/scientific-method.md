---
name: scientific-method
description: Apply the scientific method to debugging and investigation. Force a hypothesis-first, evidence-driven loop instead of guess-and-check. Use when a bug is non-obvious, a system is misbehaving in production, or three quick attempts to fix have already failed. Hard-stops gut-feel patches that work locally but mask the real defect.
type: workflow
---

# Scientific Method — Hypothesis-Driven Debugging

Bugs are scientific puzzles. Treat them that way: observe, hypothesize, predict, test, conclude. Every step has a written artifact you can revisit when the hypothesis falls apart.

## When to invoke

- A failing test reproduces locally but the cause is non-obvious.
- Production behavior diverges from staging in a way that "should not be possible".
- Three different patches in a row have failed to fix the same symptom.
- A flaky test that "passes when I rerun" — chasing it requires discipline.

## When NOT to invoke

- Trivial typo, missing import, off-by-one. Just fix it.
- Linter / type-check error with a clear message — fix and move on.

## The five-step loop

### 1. Observe
Write down what you see in the failure. No interpretation yet, just facts: stack trace, exact error message, when it started, who reported it, what changed recently. Keep this neutral — interpretation is step 2.

### 2. Hypothesize
List 2-4 plausible causes. For each, write one sentence: "The bug is caused by X, which produces the observed Y." Rank by prior probability. Resist the urge to commit to one too early.

### 3. Predict
For each hypothesis, write the prediction it makes that would distinguish it from the others. Example: "If hypothesis A is true, log line N will appear; if B is true, it will not." A hypothesis with no distinguishing prediction is a wish, not a hypothesis.

### 4. Test
Run a minimal experiment that observes the predicted distinguisher. This may be: adding a single log line, running with a minimized input, attaching a debugger, or a one-line test. Keep the experiment small enough to run in under five minutes.

### 5. Conclude
Either the hypothesis survives or it falls. If it falls, mark it dead in the ledger and return to step 2. If it survives, keep testing — surviving one prediction is not proof. Only a surviving hypothesis with multiple confirmed predictions and a reproducible fix counts as solved.

## The evidence ledger

Maintain a running list of `(hypothesis, evidence-for, evidence-against, status)` tuples. Statuses are `OPEN`, `DEAD`, `CONFIRMED`. When you write the postmortem, this ledger is the artifact.

## Anti-patterns

- **Whack-a-mole**: trying random changes until the symptom stops. Stop. Go to step 2.
- **Confirmation bias**: testing only what proves your favorite hypothesis. Always test what would falsify it.
- **Premature conclusion**: declaring "fixed" on first success without re-running the failure conditions. The bug may still be present and just hidden.

## Related skills

- `superpowers:systematic-debugging` — formal hypothesis ledger format
- `tree-search` — when 4+ causes are plausible and you need parallel exploration
- `trace` — when the bug is "why did X happen" rather than "what is wrong"
