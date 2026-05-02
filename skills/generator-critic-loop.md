---
name: generator-critic-loop
description: Run a generator-critic loop where one role drafts and another scores against a rubric, iterating until score crosses a threshold or budget exhausts. Use for high-stakes outputs (release notes, security advisories, customer-facing copy) where one-shot quality is unreliable. Pairs with critic-model and chain-of-verification.
type: workflow
---

# Generator-Critic Loop

One LLM produces output. A second LLM scores it against a rubric. The first revises. Repeat until the score is good enough or the budget is gone.

This is not a workflow for routine drafts — it is for outputs where the cost of "looks fine but is subtly wrong" is high.

## When to invoke

- Release notes that go to all customers.
- Security advisory text.
- A pull request description before opening a PR to a public repo.
- Marketing copy that anchors a campaign.
- Any output where a wrong claim is hard to retract.

## When NOT to invoke

- Internal Slack messages, scratchpad code, day-to-day commits.
- One-off scripts. The loop is overhead; for routine work it just slows things down.

## The loop

### Setup
1. Define a rubric: 3-7 dimensions, each scored 0-10. Examples: factual accuracy, tone fit, completeness, clarity, specificity.
2. Pick a passing threshold (e.g. average ≥ 8 with no dimension < 6).
3. Pick a budget: max iterations (typically 3-5), max tokens per iteration.

### Each iteration
1. **Generator** produces a draft, given the original task and (after iteration 1) the previous critique.
2. **Critic** scores against the rubric and writes specific feedback per dimension, not just a number.
3. **Decide**:
   - Score ≥ threshold → emit and stop.
   - Budget exhausted → emit best-so-far with a flag and stop.
   - Otherwise → return to step 1 with feedback prepended.

### After the loop
Always emit the best-scoring draft, even if the threshold was not hit. Do not silently emit a draft that failed the bar — surface the failure to the caller so they can decide.

## Rubric design

A rubric is the entire point. Bad rubrics produce bad loops.

- **Concrete dimensions**: "factually accurate against the source" beats "good".
- **Independent dimensions**: tone fit and accuracy should be scored separately, not bundled into "quality".
- **Dimension-specific feedback**: the critic must say *which dimension dropped* and *why*. "Score: 7/10" is useless; "Tone fit: 6/10 — too formal for a developer audience; suggest dropping 'utilize' and 'leverage'" is actionable.

## Anti-patterns

- **Generator and critic are the same model with the same prompt** — the loop just repeats itself. Use different models, or different prompts (critic gets the rubric, generator does not).
- **No budget cap** — runaway loops are real. Hard cap at 5 iterations.
- **Score without feedback** — the generator has no signal to improve on. Feedback per dimension is mandatory.
- **Emit on threshold without verification** — for high-stakes output, run a chain-of-verification pass on the final draft.

## Related

- `chain-of-verification` (existing intelligence module) — for verifying factual claims after the loop
- `critic-model` (existing intelligence module) — provides the LLM-as-judge primitive
- The `Critic-Refine` and `Generator-Critic` patterns in `agent-patterns/catalog.ts`
