---
name: design-doc-template
description: Lightweight design-doc template for non-trivial features and architecture changes. Eight sections - context, goals, non-goals, alternatives, decision, risks, rollout, open questions. Use when a change is large enough that getting the API wrong is expensive.
type: template
---

# Design Doc Template

A design doc is the cheapest way to surface alignment problems before you write code. It is NOT a spec, NOT a PRD, NOT a postmortem. It is a "here is what I am about to build and why" memo aimed at your future self and any reviewer.

## When to use

- Multi-week feature work.
- Cross-team API or schema change.
- Architecture choice with hard-to-reverse consequences (database engine, message bus, serialization format).

## When NOT to use

- One-line config changes.
- Bug fixes.
- Refactors with no public-API impact.

## Template

```markdown
# [Title — verb + noun, e.g. "Add per-user rate limit"]

Author: [name]
Date: [YYYY-MM-DD]
Status: draft / in-review / accepted / superseded
Reviewers: [names]

## 1. Context

What system are we changing? What does it do today? Two paragraphs max.
A reader who has never seen the codebase should be able to follow.

## 2. Goals

Bulleted, measurable. "Reduce p99 from 800ms to 200ms" — not "improve performance".

## 3. Non-goals

Explicit list of things this work does NOT do. Saves review cycles.

## 4. Alternatives considered

For each alternative:
- Sketch (one paragraph).
- Why it was not chosen.

Two alternatives minimum. "Do nothing" is always an alternative — say why it loses.

## 5. Decision

The chosen design. Include:
- Public API / schema sketch (signatures, not implementation).
- Sequence diagram if multiple actors are involved.
- Storage model if data shape changes.

## 6. Risks

What could go wrong? Three rows minimum.
| Risk | Likelihood | Mitigation |
|------|------------|------------|

## 7. Rollout

How will this ship? Behind a flag? Migration plan? Backout plan?

## 8. Open questions

Anything you have not resolved yet. Reviewers expect to see this filled.
```

## How to review one

For each section, ask: "could a reasonable person disagree with this and we just don't know?" If yes, that section needs more clarity.

If section 4 has only one alternative, send the doc back. The author has not actually decided — they have just written down what they were going to do anyway.

If section 6 has zero risks, the author is overconfident. Even trivial changes have risks.
