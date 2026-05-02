---
name: incident-postmortem
description: Write a blameless postmortem that turns an incident into durable learning. Provides a strict template (timeline, impact, root cause, contributing factors, action items) and pushes back on hand-wavy "human error" conclusions. Use after a production incident is mitigated and the blast radius is understood.
type: workflow
---

# Incident Postmortem — Blameless, Specific, Actionable

Postmortems either compound learning or waste it. The difference is structure. This skill enforces a template that catches near-misses, separates root cause from contributing factors, and produces action items the team can actually finish.

## When to invoke

- An incident has been mitigated (users restored, alerts cleared) and the team is ready to write up.
- A near-miss happened (no user impact, but the system came close to a real outage).
- A recurring pattern of small incidents needs a synthesizing postmortem.

## When NOT to invoke

- Mid-incident — you should be running the incident commander runbook, not writing.
- For trivial fixes (one-line bug fixed in CI before deploy) — overkill.

## The template

Every postmortem MUST contain these sections, in this order. No subsections optional.

### Summary
2-3 sentences. What happened, who was affected, how long. No causes yet.

### Impact
- User impact: how many users, what fraction, what was broken.
- Revenue impact: estimate or "unknown but bounded by X".
- Reputation impact: was it visible? Did support tickets spike?
- Internal impact: pages, on-call hours, lost work.

Be specific. "Some users saw degraded performance" is not impact; "0.3% of API calls failed for 12 minutes during peak" is.

### Timeline
ISO-timestamped events from first signal to resolution.
- T+0: First user report / alert fired.
- T+N: Engineer paged.
- T+N: Hypothesis 1 disproven.
- T+N: Mitigation applied.
- T+N: Recovery confirmed.

This is the load-bearing artifact. Reconstruct it from logs, chat history, and PagerDuty.

### Root cause
ONE sentence describing the proximate cause. If you can't fit it in one sentence, you have multiple causes — split them.

Resist "human error" as root cause. Humans operate inside systems; the system is what makes errors recoverable or catastrophic. The right question is "why did the system allow this human action to cause this outcome?"

### Contributing factors
3-7 conditions that turned a small problem into an incident. Examples:
- Monitoring did not alert until 8 minutes after symptoms began.
- The deploy happened on a Friday afternoon with reduced staff.
- A previous incident's action item to add a circuit breaker was not completed.
- The runbook for this failure mode existed but referenced an outdated dashboard.

### What went well
At least 2 items. Something works in every incident; surface it. This is not optional — it builds team morale and reinforces good practice.

### What did not go well
At least 2 items, distinct from contributing factors. Things like: communication gaps, tool failures, lack of clear ownership.

### Action items
Format: `[OWNER] description (DUE: date) (PRIORITY: P0/P1/P2)`
- Each action item must have an owner and a due date.
- P0 items get tracked daily until done.
- Action items without owners are wishes, not work.

### Lessons learned
2-5 bullets. Pattern-level observations, not specifics. These are what other teams will read months from now to avoid the same trap.

## Blameless principle

Names appear in the timeline ("oncall paged Alice, who escalated to Bob") but never in causes ("Alice deployed the bug"). Always say "the deploy introduced", "the change caused", "the system allowed". The system is responsible — humans are part of it.

## Anti-patterns

- **"Should have been more careful"** — not a root cause, not an action item, not useful.
- **Action items without owners** — they don't get done.
- **Postmortem published, never read** — share in a review meeting; otherwise the learning evaporates.
- **One root cause for everything** — most incidents are 3-5 conditions co-occurring. Surface them.

## Related

- `incident-commander` — for running the live incident
- `incident-response` — broader runbook covering severity, comms, and mitigation
- `tech-debt-tracker` — when contributing factors point to long-standing debt
