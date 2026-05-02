---
name: coze-flow-design
description: Design Coze-style flows. Use when the user wants to lay out a multi-step LLM workflow as a node-edge graph (start, llm, code, branch, end) before any execution.
---

# Coze Flow Design

Use this skill when the user is sketching a multi-step LLM workflow as a graph and wants help picking the right node kinds, params, and edge conditions BEFORE any execution.

## When to invoke

- User says: "design a coze flow", "lay out a node graph", "draw the flow for X", "what nodes do I need?"
- User pastes a partial flow JSON and asks for review or completion.
- User is migrating from a linear prompt to a branching workflow.

## What to produce

A **CozeFlow** value (TS-typed; defined in `src/orchestration/coze-flow/flow.ts`) consisting of:

1. **One** `start` node — the entry point.
2. One or more **work nodes**: `llm`, `code`, `tool`, `loop`, `subflow`.
3. Optional `branch` nodes — every outgoing edge MUST have a `condition`.
4. **At least one** `end` node.
5. Typed `params` — each with `name`, `type`, `required`.

## Design rules

- **Keep nodes small.** One responsibility per node. If a node has both an LLM call and a code transform, split it.
- **Name params after their meaning, not their type.** `userQuestion` over `q1`.
- **Branch only on classifications.** A `branch` node exists ONLY when downstream paths differ structurally — not for parameter routing.
- **Loops have an exit condition.** Every `loop` node's outgoing edge MUST have a `condition` that references a counter or a "done" flag in flow state.
- **Subflows over deep nesting.** If a section of the graph is reusable, lift it to a subflow.

## Validation

Run `validateFlow(flow)` from `src/orchestration/coze-flow/flow.ts` before handing the flow off to execution. The validator checks:

- Unique node and edge ids.
- Edges reference existing nodes.
- Exactly one start, at least one end.
- Branch nodes have outgoing edges, each with a condition.
- Param names are unique.

## Output format

Always return the flow as a **JSON object** matching the `CozeFlow` TS type, plus a short prose summary of the design choices ("why these nodes, why this branch").
