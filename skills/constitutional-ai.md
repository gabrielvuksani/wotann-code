---
name: constitutional-ai
description: Self-critique drafts against a list of principles and revise until violations are resolved
context: fork
paths: []
---

# Constitutional AI

## When to Use
- Draft outputs need to satisfy a fixed set of rules (style guide, safety policy, brand voice)
- Reviewing your own output before sending — catch issues without an external critic
- Building skills that must conform to a project's CLAUDE.md or AGENTS.md
- Any time the rule "follow X principles" appears in the system prompt

## What It Does
Three-step loop:
1. Draft an answer
2. Self-critique against an explicit list of principles ("constitution")
3. Revise to resolve every violation, repeat until none remain or budget is exhausted

## Constitution Format
A constitution is a numbered list of principles. Each principle should be:
- Specific (not "be helpful" — "always cite a source for any factual claim")
- Testable (can be marked PASS/FAIL on a draft)
- Independent (one principle does not subsume another)

## Instructions

1. Load the constitution — typically from CLAUDE.md, AGENTS.md, or a `constitution.md` next to the skill.
2. Generate the initial draft from the user's task as normal.
3. For each principle, prompt: "Does this draft satisfy principle N? Answer PASS or FAIL with a one-sentence reason."
4. Collect all FAILs. If none, emit the draft.
5. If any, prompt: "Revise the draft to address every FAIL, preserving everything else." Repeat from step 3.
6. Cap iterations at 3 (after that, log unresolved violations and surface to the user — do not silently ship a violating draft).

## Tradeoffs
- Adds 2-4x latency vs. single-shot
- Catches policy violations that a single model pass misses
- Quality plateaus around iteration 3 — diminishing returns

## References
- Constitutional AI: Harmlessness from AI Feedback — https://arxiv.org/abs/2212.08073
- Self-Refine: Iterative Refinement with Self-Feedback — https://arxiv.org/abs/2303.17651
