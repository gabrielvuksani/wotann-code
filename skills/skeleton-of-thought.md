---
name: skeleton-of-thought
description: Generate a structured outline first, then expand each point in parallel for faster long-form responses
context: fork
paths: []
---

# Skeleton-of-Thought

## When to Use
- Long-form structured answers (essays, reports, proposals, design docs)
- Multi-section explanations where points are independent
- Whenever a single linear generation feels slow or unstructured
- Time-sensitive responses where parallel expansion saves wall-clock

## What It Does
Two-stage generation:
1. **Skeleton stage** — emit a numbered outline of N points (1-2 sentences each)
2. **Expansion stage** — expand each point INDEPENDENTLY (in parallel when possible) and concatenate

Because expansions are independent, they can run concurrently — total wall-clock approaches 1× a single point's expansion time, not N×.

## Output Shape
```
<skeleton>
1. Point about X
2. Point about Y
3. Point about Z
</skeleton>

<expansions>
1. [full expansion of point 1]
2. [full expansion of point 2]
3. [full expansion of point 3]
</expansions>
```

## Instructions

1. Identify whether the user's task fits — works best for structured long-form. Avoid for narrative prose where flow matters.
2. Stage 1 prompt: "Produce a numbered skeleton of N points (each 1-2 sentences) covering: <user's task>. Do not expand yet."
3. Pick N based on scope — typically 4-8.
4. Stage 2: for each skeleton point, prompt: "Expand point K into a full paragraph. Use only point K's topic; do not reference other points."
5. When a parallel-execution surface is available, fire all expansions concurrently.
6. Concatenate expansions in skeleton order. Add light transitions between points if narrative continuity matters.

## Tradeoffs
- 2-3x faster wall-clock when expansions run in parallel
- 1.0-1.2x token cost (slight overhead for the skeleton stage)
- Lower coherence between sections than a single linear pass — add a final pass-through edit if narrative flow is required

## References
- Skeleton-of-Thought: Large Language Models Can Do Parallel Decoding — https://arxiv.org/abs/2307.15337
