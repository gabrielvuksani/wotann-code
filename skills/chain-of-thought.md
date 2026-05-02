---
name: chain-of-thought
description: Make Claude show its reasoning step-by-step before producing the final answer
context: fork
paths: []
---

# Chain-of-Thought

## When to Use
- Multi-step reasoning problems (math, logic, planning)
- Tasks where final-only answers tend to be wrong on the first try
- Debugging assistant-output mistakes — visible reasoning is auditable
- Whenever you'd otherwise re-prompt for "show your work"

## What It Does
Instructs the model to produce its intermediate reasoning before the final answer, then separates the two cleanly so downstream tools see only the final answer.

## Output Shape
```
<reasoning>
Step 1: …
Step 2: …
Step 3: …
</reasoning>

<answer>
The final answer is …
</answer>
```

## Instructions

1. Identify the task type — pure reasoning vs. lookup. CoT helps the former, hurts the latter (added latency, no quality gain).
2. Prefix the user's task with: "Think through this step by step. Show each step clearly. Then give the final answer."
3. Wrap reasoning in `<reasoning>...</reasoning>` and the final answer in `<answer>...</answer>`.
4. When parsing, take ONLY what's inside `<answer>` for downstream consumption.
5. Reasoning is for humans — log it but do not feed it back into the model on the next turn (causes loop drift).

## Tradeoffs
- Adds 30-200% latency depending on task complexity
- Adds 30-300% token cost
- Improves correctness on multi-step problems by 10-40%
- Best paired with Self-Consistency (sample N traces, vote)

## References
- Chain-of-Thought Prompting Elicits Reasoning in LLMs — https://arxiv.org/abs/2201.11903
- Self-Consistency Improves CoT — https://arxiv.org/abs/2203.11171
