---
name: coze-node-design
description: Design individual Coze flow nodes. Use when the user is sizing one node — picking its kind, shaping its config, choosing inputs/outputs.
---

# Coze Node Design

Use this skill when the focus is **one node**, not the whole graph: which `kind`, what `config` shape, which inputs and outputs.

## When to invoke

- User says: "what kind of node should this be?", "design an llm node for X", "shape the config for a tool node", "should this be a code or llm node?"
- User has a flow already and wants to expand or refactor a single step.

## Node-kind decision tree

1. **`start`** — exactly one per flow; entry point. Config: just the entry params.
2. **`end`** — terminal node. Config: how to format the result.
3. **`llm`** — call a model. Config: `model`, `systemPrompt`, `userPromptTemplate`, optional `responseSchema`.
4. **`code`** — pure transform (JS/TS expression). Config: `expression` over flow state.
5. **`tool`** — invoke an external tool/MCP. Config: `toolName`, `argsTemplate`.
6. **`branch`** — typed split. Config: `discriminator` expression. Each outgoing edge supplies a `condition`.
7. **`loop`** — bounded iteration. Config: `maxIterations`, `exitCondition`.
8. **`subflow`** — reusable nested flow. Config: `subflowId`, `paramMapping`.

## Pick the smallest kind that works

In order of preference: `code` > `llm` > `tool` > `branch` > `loop` > `subflow`. Reach for the more powerful kind only when the simpler one cannot express the step.

## Config-shape rules

- **No string interpolation in config keys.** Templates live in `*Template` fields; fixed keys stay literal.
- **Every field has a default OR is required.** Half-specified configs are a smell.
- **Type-narrow config values.** Use TS literal unions over freeform strings (`"pass"|"fail"` not `string`).
- **No side-effects in `code` nodes.** They are pure transforms over flow state.

## Output format

Return a single `CozeNode` object (id, kind, label, config) plus a one-line justification ("chose `code` over `llm` because the transform is deterministic").
