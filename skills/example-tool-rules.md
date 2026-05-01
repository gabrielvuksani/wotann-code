---
name: example-tool-rules
description: Demonstrates the `tool_rules` frontmatter — declarative tool-flow shaping for skills and recipes.
context: fork
paths: []
category: example
tool_rules:
  # Init rule: a turn must START with `Read` so the agent gathers
  # context before acting.
  - type: init
    tool: Read

  # Terminal rule: once `complete` is called the turn must end. No
  # more tool calls allowed after it in the same turn.
  - type: terminal
    tool: complete

  # Continue rule (type-shaped): when `Read` is the current tool,
  # the only valid next tools are Edit/Write/Bash. Anything else
  # raises an advisory in `result.followUp`.
  - type: continue
    after: Read
    allowed: [Edit, Write, Bash]

  # Child rule: `Write` may only be called AFTER `Edit` has been
  # called at least once earlier in the turn — encourages
  # plan-before-create flow.
  - type: child
    parent: Edit
    child: Write
---

# Example: tool_rules frontmatter

This is a sample skill — it is NOT auto-wired into anything. It exists
as authoritative documentation of the `tool_rules` schema. Copy the
frontmatter into a real skill (or a recipe) and the WOTANN runtime
will register the rules per-session via the `SkillRulesProvider`. The
`tool-flow-gate` middleware then surfaces violations as advisory
diagnostics in `result.followUp` — the agent reads the diagnostic on
its next prompt and corrects course.

## Authoring tip

For `continue` rules you can also use the author-friendly form:

```yaml
tool_rules:
  - type: continue
    tool: Edit         # the tool whose flow you are shaping
    after: [Read]      # array of parents (single-element only)
```

This reads as "Edit may run after Read" — closer to how authors
think about flow than the type-shaped `{after, allowed}` form. Use
whichever feels clearer; both compile to the same `ToolRule`.
