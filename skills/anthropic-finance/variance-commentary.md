---
name: anth-fin-variance-commentary
description: Explain variances between actual and expected metrics over a materiality threshold — the driver explains WHY (from underlying activity), not WHAT (a restatement of the number). If the driver isn't clear from the data, write "driver unclear — flag for review" rather than inventing one. Generalizes to any anomaly-explanation report (performance regression, metric drift, cost variance, traffic anomaly). Imported from anthropics/financial-services.
triggers:
  - variance commentary
  - explain the variance
  - flux commentary
  - why is this off
  - actual vs budget
  - anomaly explanation
  - driver analysis
category: operations
---

# Variance commentary

Given current-period actuals, prior-period actuals, and budget for the same scope, produce a commentary table.

## Threshold

Flag a line for commentary if **either** is true:

- Absolute variance ≥ the firm's materiality threshold (use the provided value; default 5% of the line or a fixed floor, whichever is greater)
- The line is on the "always comment" list (revenue, headcount cost, cash)

## For each flagged line

| Column | Content |
|---|---|
| **Line** | Account or caption |
| **Current / Prior / Budget** | The three values |
| **Δ vs prior** and **Δ vs budget** | Amount and % |
| **Driver** | One sentence explaining the movement from underlying activity — not a restatement of the number |

A driver explains *why*, not *what*: "Cloud spend up $1.2M on incremental GPU reservations for the May launch" — not "Cloud spend increased $1.2M (18%)."

## Sourcing the driver

Look at the activity behind the line (journal-source breakdown, vendor mix, headcount delta, volume × rate) via the internal-gl MCP. If the driver isn't clear from the data, write "driver unclear — flag for controller" rather than inventing one.

## Output

The commentary table plus a short narrative (3–5 sentences) summarizing the period's biggest movers.
