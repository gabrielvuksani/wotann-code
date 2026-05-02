---
name: postmortem-template
description: Blameless postmortem template focused on systems, not people. Eight sections covering timeline, impact, root cause analysis with five-whys, contributing factors, action items with owners. Use after a production incident, near-miss, or significant outage. Distinct from incident-postmortem which is operations-team facing.
type: template
---

# Blameless Postmortem Template

A postmortem is a chance to make the system safer. It is NOT a chance to assign blame. The first principle is: any human action that contributed to the incident was the action a reasonable operator would have taken given the information they had at the time. If that statement feels wrong about an incident, the system has a feedback or training gap.

## When to use

- Any user-impacting outage.
- Any near-miss that could have been a major outage.
- Any data integrity incident, even if recovered cleanly.

## Template

```markdown
# Postmortem — [System / Incident name]

Date of incident: YYYY-MM-DD
Date of postmortem: YYYY-MM-DD
Authors: [names]
Status: draft / final
Severity: SEV-1 / SEV-2 / SEV-3

## 1. Summary

Three sentences. What happened, who was affected, how was it resolved.

## 2. Impact

- Users affected: number, percentage, and segmentation.
- Duration: detection to mitigation.
- Revenue / SLA / data implications.
- Public communication that went out.

## 3. Timeline

UTC timestamps. Include:
- First customer signal.
- First internal alert.
- First responder ack.
- Diagnosis steps.
- Mitigation applied.
- Resolution.

Use the system clock, not memory. Pull from logs and chat.

## 4. Root cause analysis

Use five-whys. Stop when "why" lands on a system or process gap, not on a person.

> Example:
> Q1: Why did the API return 500s? Because the database connection pool was exhausted.
> Q2: Why was it exhausted? Because a slow query held connections for >30s.
> Q3: Why was the query slow? Because an index was missing on a new column.
> Q4: Why was the index missing? Because the migration created the column but not the index.
> Q5: Why did the migration not create the index? Because the migration template did not require an index review.

## 5. Contributing factors

Things that made the incident worse or harder to detect. Examples:
- Alerts paged the wrong on-call.
- Dashboard did not surface the relevant metric.
- Runbook was out of date.

## 6. What went well

Specific actions that limited the impact. Naming individuals here is fine — that is recognition, not blame.

## 7. Action items

| ID | Action | Owner | Due | Severity |
|----|--------|-------|-----|----------|

Each action MUST have an owner and a due date. "TBD" is not an owner.

## 8. Lessons / open questions

Things you learned but cannot turn into a single action item. These often become themes for the next quarterly review.
```

## How to review one

- Section 4 must land on a SYSTEM gap, not a HUMAN failure. If it ends in "X should have been more careful", reject the postmortem and ask for another iteration.
- Section 7 must have at least one action that prevents the entire CLASS of the incident, not just this specific instance.
- If an action item from a previous postmortem was a prerequisite for THIS incident, call it out. Repeated incidents from un-shipped action items are the strongest signal something is wrong.
