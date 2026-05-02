---
name: code-review-deep
description: Comprehensive code review checklist covering correctness, security, performance, readability, testing, and operational risk. Use when reviewing a non-trivial PR, when stakes are high, or when the existing code-reviewer pass missed something. Stricter and more checklist-driven than the default code-reviewer skill.
type: workflow
---

# Code Review — Deep Pass

Most code reviews catch syntax. Deep reviews catch the things that bite in production: race conditions, missing input validation, eventual-consistency bugs, fragile tests that lock in the wrong behavior. This skill is a structured pass for when "looks good" is not good enough.

## When to invoke

- A PR touches authentication, money, data deletion, or shared infra.
- A junior author needs a worked example of what a thorough review looks like.
- A previous review missed a class of issue and the team wants a re-review.
- Pre-merge gate for security-sensitive code.

## The six-dimension pass

Run each dimension as a separate read of the diff. Do not interleave — that is how things get missed.

### 1. Correctness
- Off-by-one and boundary conditions on indices, slices, ranges.
- Edge cases: empty input, null, max int, unicode, concurrent calls.
- Error paths: what happens when a dependency fails? Is it silent?
- Idempotency: does retrying a failed call double-charge?

### 2. Security
- All user input validated at the system boundary (length, charset, schema).
- Parameterized queries — no string concatenation into SQL or shell.
- Authorization checks on every protected endpoint (not just authentication).
- Secrets not logged, not in error responses, not committed.
- CSRF protection on state-changing endpoints with cookie auth.
- SSRF protection on URL inputs that the server fetches.

### 3. Performance
- N+1 queries — does this loop trigger one DB call per iteration?
- Hot paths allocate the right structures (Map vs Object, Set vs Array).
- Cache invalidation: who invalidates this, and when?
- Big-O on the input the call is realistically given.
- Tail latency: p99 paths should not have unbounded retries.

### 4. Readability and design
- Names match what the function actually does.
- Functions are small (< 50 lines) and one-purpose.
- No deep nesting (> 4 levels) — extract or invert.
- Public API has type-level guarantees (branded types, discriminated unions).
- No mutation of inputs — return new objects.

### 5. Testing
- Tests assert on outcomes, not implementation details.
- Tests would fail if the implementation regressed.
- Tests cover the new behavior added by the diff, not just the happy path.
- Mocks reflect real external behavior; no `mock.expect_anything()`.
- Coverage is meaningful, not a number to satisfy CI.

### 6. Operational risk
- Migrations are backward compatible (expand-contract).
- Feature flag if the change is risky and reversible.
- Logging at decision points so on-call can debug at 3 AM.
- Metrics emitted on the critical path (latency, error rate, throughput).
- Rollback plan documented in the PR description.

## Severity rubric

For each finding, label with one of:
- **CRITICAL** — must block merge (data loss, security, broken auth).
- **HIGH** — should block merge unless author has strong rebuttal.
- **MEDIUM** — fix in this PR if cheap, or follow-up issue.
- **LOW** — nice to have; document but don't block.

## Anti-patterns

- **Drive-by nits** without higher-priority findings — wastes everyone's time.
- **Approving with "just one comment"** when the comment is a CRITICAL.
- **Reviewing the same file twice in one pass** — split your attention by dimension.

## Related

- `code-reviewer` — single-dimension review (lighter weight)
- `security-reviewer` — security-only deep dive
- `superpowers:requesting-code-review` — author-side prep before review
