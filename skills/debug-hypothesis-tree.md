---
name: debug-hypothesis-tree
description: Multi-hypothesis breadth-first tree debugging. Generates 3-5 distinct hypotheses for a bug, expands each one node deeper before committing to a path, and prunes branches as evidence accumulates. Use when a bug has multiple plausible causes and you don't yet know which is correct.
type: workflow
---

# Debug Hypothesis Tree — Breadth-First Causal Search

When you cannot tell which of several causes is responsible, the wrong move is to commit to one and dig. The right move is to expand all of them one level — then prune.

## When to invoke

- A test fails for the first time and you have 3+ plausible causes.
- A production bug surfaces and the symptom is consistent with multiple subsystems.
- You have already tried one hypothesis and it dead-ended.

## When NOT to invoke

- You have a single high-probability hypothesis. Use `superpowers:systematic-debugging` instead.
- The bug is already reproduced and isolated to one function. Skip straight to the fix.

## Procedure

### Step 1: enumerate
List 3 to 5 hypotheses. Each must be specific enough to test in less than 10 minutes. "Maybe the database is wrong" is not specific. "The migration ran on staging but not on prod" is.

### Step 2: rank by likelihood
Use prior knowledge. The cheap-to-test hypothesis often beats the most-likely hypothesis — try the cheap ones first.

### Step 3: expand one level
For EACH hypothesis, write down ONE concrete check that would either confirm or refute it. Run all the checks before committing to a single path. A check that takes more than 10 minutes is too big — break it down.

### Step 4: prune
After running the checks, mark each hypothesis as:
- CONFIRMED — go to step 5.
- REFUTED — drop the branch.
- INCONCLUSIVE — schedule a deeper check.

If 0 are CONFIRMED, expand the INCONCLUSIVE branches one more level.

### Step 5: dig into the confirmed branch
Now use systematic-debugging on the confirmed hypothesis.

## What to write down

For each hypothesis, record:
1. Statement (one sentence, falsifiable).
2. Check (concrete command or observation).
3. Result (CONFIRMED / REFUTED / INCONCLUSIVE).
4. Evidence (output, line number, screenshot reference).

Keep this in `findings.md` so the next session can pick it up.

## Cap

If you expand to 3 levels with no CONFIRMED hypothesis, STOP. The bug is more complex than this skill's mental model. Hand off to `tree-search` (agentic BFTS) or escalate.
