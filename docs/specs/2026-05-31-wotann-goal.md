# WOTANN — The Goal (north star)

*The durable destination. The current handoff (`docs/specs/2026-06-01-codex-handoff.md`) is the map — where we are and what to do next. This is where we're going and why. Re-read it at the start of every session; it does not change as work progresses.*

---

## The mission (one sentence)

**Make WOTANN the trust layer for autonomous AI agents** — the cross-surface command center where a user delegates coding *and* general computer-use work to agents running on **their own machine** (their own subscriptions/keys, **no local models**), and can **actually trust the result, from anywhere.**

## What winning looks like (the product's definition of done)

A user can:
1. Run autonomous coding + computer-use agents on their own machine, authenticated with their own ChatGPT/Codex + Claude subscriptions or API keys.
2. Trust every consequential agent action because it is **independently verified** (verify-by-reproduction in a separate trust boundary), **data-flow checked** (taint-aware approvals), and **cross-examined** (multi-model judging) — async, default-on, surfaced as receipts, never blocking spam.
3. **Supervise, correct, and approve from anywhere** — a premium native macOS cockpit and a genuinely novel iOS app (a Secure-Enclave biometric approval *ceremony* — an unforgeable hardware signature, not a yes/no tap) — over a **relay-blind E2E channel** (we can't read your session even if subpoenaed; the labs can).
4. See the trust layer **proven on their own repository**, not asserted with marketing benchmarks.

## The moat (never lose sight of this)

The **uncontested triple**: taint-aware (data-flow) approvals · verify-by-reproduction · multi-model judging. No shipping competitor has even two of the three. **Out-trust, don't out-model** — the frontier-model arms race is a treadmill WOTANN sidesteps by running on the user's own subscription and winning on the trust layer instead.

## The milestones (six sub-projects → the goal)

1. **✅ Verification & Enforcement Core** — SHIPPED (PR #41, v0.5.97). The reproduction loop + asymmetric enforcement + approval-binding.
2. **✅ Taint substrate** — SHIPPED (PR #42 + Windows lifecycle hotfix PR #44, npm `0.5.98`). Deterministic lattice-based data-flow provenance + value-axis sink gates + cross-modal visual taint.
3. **⬜ Relay-blind cross-surface channel** + the canonical session/task object. **← recommended next.**
4. **⬜ iOS trust surface** — Secure-Enclave approval ceremony, Live Activity lock-screen approve/deny, multi-model verdict viewer.
5. **⬜ Desktop cockpit** — beat the Codex app: focused diffs, per-hunk control, standing permissions console, out-of-process kill switch, provably-local indicator.
6. **⬜ The subtraction** — cut ~250K LOC of research-port sprawl + the local-models subsystem down to the one core loop. Ship by deleting.

Each milestone is its own cycle: **spec → plan → TDD build → real-execution proof → merge + release.**

## The non-negotiables (the soul of the goal)

- **Never ship a moat that lies.** A verdict must be *earned* — real reproduction in a separate trust boundary, not asserted. (This rule already stopped three plausible-but-false wires in sub-project #1.)
- **The user pays the lab.** BYO subscription/key → ~88% contribution margin where inference-resellers lose money on indies. **No local models.**
- **Verification is async + default-on + receipts** — and there is **never a global "disable verification" toggle** (the Antigravity-Turbo footgun).
- **Build by subtracting.** WOTANN is over-built, not under-built.
- **Prove it on the user's own repo.** Every vendor benchmark is contaminated; SWE-bench Verified was deprecated Feb 2026.

## How to measure progress

The credibility metric — the one number that proves the moat is real, not theater:

> **The marginal defects the verification layer catches that a solo, same-family self-judge misses — measured on the user's own private / post-cutoff repository, with a bounded false-alarm rate.**

If that number is real and reproducible, WOTANN has the only trust layer in the category. Everything in the six milestones exists to make that number true and to put it one biometric tap away on a locked phone.

---

*This is the destination. Read the current map (`docs/specs/2026-06-01-codex-handoff.md`) for the route, the research corpus (`.research-cmdcenter/*.md`) for the terrain, and never confuse a green check for proof.*
