---
name: doubt-driven-development
description: Use when about to commit, claim "done", or finalize an implementation — surfaces specific doubts about correctness, test coverage, edge cases, and assumptions BEFORE the work is closed out. Pairs naturally with verify-before-completion.
---

# Doubt-Driven Development

## When to invoke

- Before committing a non-trivial change
- Before claiming a feature is "done"
- Before merging a PR
- After a stretch of fast iteration where you stopped checking each step
- Whenever a teammate would ask "are you sure?"

## The doubt taxonomy

Walk through every category. For each, write down at least one specific
doubt — vague doubts ("might have bugs") don't count. If you genuinely
have no doubt, write "no doubt: [reason it's actually fine]".

### 1. Correctness doubts

- What input could make this produce a wrong answer?
- What boundary value did I not test?
- Is the off-by-one I didn't think about possible?
- Are there NaN / Infinity / negative-zero cases I assumed away?

### 2. Coverage doubts

- Which path through the code has zero test coverage?
- Which error branch is asserted only by happy-path tests?
- Did I test the failure mode, or only the success?
- If a downstream caller passes `undefined`, what happens?

### 3. Concurrency doubts

- What if two callers race on this state?
- What if the network response arrives after the timeout fires?
- Is there a check-then-act gap?

### 4. Assumption doubts

- What did I assume about the runtime that isn't enforced?
- What did I assume about the input shape?
- What did I assume about the user's intent?
- What did I assume the previous code did that I never verified?

### 5. Reversibility doubts

- If this is wrong, how does the user roll back?
- Does this mutate state that won't survive a restart?
- Did I add a migration that can't be reversed?

### 6. Observability doubts

- If this fails in production, can the user diagnose it?
- Are the logs informative or just noisy?
- Did I propagate enough context for the failure to be actionable?

## Output format

Use this in your response (or save as a comment block):

```
DOUBT REGISTER for <change description>
─────────────────────────────────────────
1. Correctness:   <specific doubt or "no doubt: …">
2. Coverage:      <specific doubt or "no doubt: …">
3. Concurrency:   <specific doubt or "no doubt: …">
4. Assumption:    <specific doubt or "no doubt: …">
5. Reversibility: <specific doubt or "no doubt: …">
6. Observability: <specific doubt or "no doubt: …">

ACTIONS BEFORE CLAIMING DONE:
- [ ] <what you'll do to resolve doubt #N>
- [ ] <…>
```

## Rules

- Doubts are not invitations to perfectionism. The output is a list of
  *concrete* checks worth running, not an excuse to keep iterating.
- After raising doubts, ACT on them: write the missing test, run the
  edge case, add the log line — don't just acknowledge them.
- "No doubt" is a valid line entry — but only with a reason that names
  the specific reason the category doesn't apply.
- Save doubts you couldn't resolve as `mem_save` entries with topic_key
  `known-issues/<area>` so the next session inherits the context.

## Source

Ported from the `doubt-driven-development` skill in
addyosmani/agent-skills (May 2026). Adapted for WOTANN's verify-before-
completion + memory-orchestration patterns.
