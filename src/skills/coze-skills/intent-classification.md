---
name: coze-intent-classification
description: Build an intent-classification step for a Coze flow. Use when the entry point of a flow needs to decide which downstream branch handles the user query.
---

# Coze Intent Classification

Use this skill when the **first decision** in a flow is "what does the user actually want?", before any specialized handling.

## When to invoke

- User says: "classify the user's intent", "route the query to the right handler", "build a triage node", "decide which branch to take".
- The flow has a `branch` node right after `start` whose discriminator is the user's intent.

## Two patterns — pick by signal source

### Pattern A: zero-shot LLM classification
- One `llm` node + one `branch` node.
- LLM prompt asks for a single token from a closed set (e.g. `"answer"|"search"|"escalate"`).
- Config: low temperature, structured response schema with `intent: enum`.

### Pattern B: rule-then-LLM
- One `code` node applies regex/keyword rules.
- A `branch` node exits early on rule match.
- Falls through to an `llm` node for the residual cases.
- Use when ~30%+ of traffic is trivially classified by rules.

## Intent label rules

- **Closed set, lowercase, kebab-case:** `"answer-question"`, `"book-meeting"`, `"escalate-human"`.
- **3-7 labels.** More than 7, split into a hierarchical classifier (top-level + sub-classifier).
- **Include a sentinel:** `"unknown"` is mandatory. The flow MUST handle it.
- **No unbounded labels.** "other" is fine; freeform strings are not.

## Output format

Return:

1. The intent label set (closed enum).
2. The classifier node config (`llm` or `code`+`llm`).
3. The branch node + outgoing edges with `condition` set to the intent value.
4. A fallback path for `"unknown"`.
