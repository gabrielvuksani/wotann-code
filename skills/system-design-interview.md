---
name: system-design-interview
description: Walk through a system-design interview question step-by-step. Forces clarification, capacity estimation, API contract, data model, and scaling tradeoffs in order. Use when a user asks to design a system at scale (URL shortener, news feed, ride-share dispatcher, etc.) or when interview-style structure is requested. Complements the broader system-design skill with a stricter step order.
type: workflow
---

# System Design — Interview Walkthrough

System-design interviews fail not from missing knowledge but from skipped steps. The grade is mostly about *order*: clarify before estimating, estimate before designing, design before optimizing. This skill enforces the order.

## When to invoke

- Interview practice with a classic prompt (URL shortener, Twitter feed, Uber dispatch, etc.).
- A real product needs a high-level architecture sketch before code.
- A teammate asks "how would we scale this?" — the answer needs structure.

## The seven-step order

### 1. Clarify (5 minutes)
Ask 3-5 specific scoping questions before anything else:
- Who is the user? Read-heavy or write-heavy? Mobile, web, both?
- What is the scale? DAU, peak QPS, data size?
- What is in scope? Auth, payments, search? What is explicitly out?
- Any non-functional constraints? Latency budget, consistency requirements, regions?

Resist designing during clarification. Just take notes.

### 2. Estimate (5 minutes)
Convert clarifications into rough numbers:
- DAU -> peak QPS (rule of thumb: peak ≈ 5× average)
- Average request size -> bandwidth per second
- Stored object count × size -> data growth per year
- Read/write ratio

These shape every later decision. Get them on the whiteboard.

### 3. API contract (5-10 minutes)
List the 3-7 endpoints (or RPC methods) the system exposes. For each:
- Verb + path
- Input shape
- Output shape
- Errors

This forces you to be concrete about what the system does, not just how it works.

### 4. Data model (5-10 minutes)
Sketch the core entities and relationships. Mention which fields are indexed and why. Call out any denormalization choices. If you reach for SQL vs NoSQL, justify with one sentence ("read-heavy with simple lookups -> KV store" not "NoSQL because it scales").

### 5. High-level architecture (10-15 minutes)
Boxes and arrows. Client -> CDN -> LB -> service tier -> data tier. Cache layer. Async queue. Each box should map to a clear ownership boundary, not "stuff that does database things".

### 6. Drill into one component (10 minutes)
Pick the part the interviewer leans toward — usually the trickiest. Go deep: replication strategy, consistency model, hot-path optimization, failure modes.

### 7. Scaling and tradeoffs (5-10 minutes)
Present 2-3 scaling levers and pick one with reasoning. Examples: read replicas vs. cache, sharding by user vs. by time, eventual vs. strong consistency. The grade is in the tradeoff articulation, not in picking the "right" answer.

## Common pitfalls

- **Designing before clarifying** — almost every fail starts here.
- **Hand-waving capacity** — "we'll just scale it horizontally" is not a plan.
- **Microservices by default** — start with a monolith and split when justified.
- **Ignoring failure modes** — what happens when the cache is cold? When a replica lags?

## Related

- `system-design` — broader, less interview-shaped
- `architecture-designer` — when the design is for a real production system
- `software-architecture` — quality-focused architectural reasoning
