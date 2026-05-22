# WOTANN Agent Definitions

WOTANN supports two portable agent definition formats.

## WOTANN YAML overrides

Project-local overrides live in `.wotann/agents/<id>.yaml` and can pin a model or required reading for built-in agents:

```yaml
name: security-reviewer
model:
  provider: openai
  name: gpt-5.5
  thinkingTokens: 64000
required_reading:
  - docs/security.md
```

## Claude Code-compatible Markdown agents

WOTANN also loads Claude Code-style Markdown agents from:

- `<project>/.claude/agents/*.md`
- `~/.claude/agents/*.md`

Each file uses YAML frontmatter plus a Markdown body. The body becomes the agent system prompt.

```markdown
---
name: code-auditor
description: Audits code for correctness
tools: Read, Grep, Bash
model: openai/gpt-5.5
---

You are a precise code auditor. Report only correctness, security, and reliability issues.
```

`tools` may be comma-separated or an inline list. `model` uses `provider/model-id`; omit it to use WOTANN's default fast agent tier.
