# WOTANN — Verification & Enforcement Core (Design Spec)

*Date: 2026-05-31 · Status: DRAFT — awaiting Gabriel's review · Author: Claude (Opus)*
*Research backing: `.research-cmdcenter/{TECHNOLOGY,UX,STRATEGY_AND_WOTANN,COMPETITORS}.md` (Parts cited inline). This spec does not restate the research; it cites it.*

---

## 0. Where this sits (decomposition)

The WOTANN command-center pivot is too large for one spec. It decomposes into independent sub-projects, each with its own spec → plan → build cycle:

| # | Sub-project | Status |
|---|---|---|
| **1** | **Verification & Enforcement Core** | **THIS SPEC** |
| 2 | Deterministic taint substrate + value-axis sink gate + visual-taint | later spec (TECHNOLOGY Part F1–F3) |
| 3 | Relay-blind cross-surface E2E channel + session/task object | later spec (TECHNOLOGY Part G5–G7) |
| 4 | iOS trust surface (Secure-Enclave ceremony, Live Activity, verdict viewer) | later spec (TECHNOLOGY Part H2) |
| 5 | Desktop cockpit UX (focused diff, standing permissions console, kill plane) | later spec (UX Part E) |
| 6 | The ~250K-LOC subtraction (local-models, research-port sprawl) | later spec (STRATEGY Part F3) |

**This spec is sub-project #1** because it (a) directly continues the first-slice fixes already shipped, (b) is the moat pillar the corpus says is "already half-built in-tree," and (c) gates the others (taint approvals and the iOS ceremony both surface *this* core's verdicts).

### Locked decisions this inherits (do not re-litigate — handoff §4)
- **Judge runs on the user's own subscription/key.** No WOTANN server-side judge → judge COGS ≈ $0. (Resolves open questions TECHNOLOGY K2#1 and STRATEGY J2#2.)
- **No local models** anywhere, including the judge.
- **Verification is default-on, async, non-blocking, ≤2 rounds, receipts-not-prompts; NEVER a global "disable verification" toggle** (the Antigravity-Turbo footgun — UX Part D5).
- **Prove on the user's OWN repo** (vendor benchmarks contaminated; SWE-bench Verified deprecated Feb 2026 — STRATEGY D2).
- **Asymmetric enforcement:** a false *block* is recoverable; a false *pass* is the moat-killer.

---

## 1. Problem & thesis (brief)

A green check is a **claim, not proof** — and the verifier gets gamed by the very artifact it verifies (BenchJack: working reward-hacks on all 10 audited benchmarks, a 9-line `conftest.py` forces 100% pass; EvilGenie observed *both* Codex and Claude Code reward-hacking in the wild — TECHNOLOGY E2). The defensible moat is therefore **independent reproduction in a separate trust boundary + asymmetric enforcement + hash-pinned approvals** — a combination no shipping competitor has (COMPETITORS §7; Sculptor has verify-without-phone, nobody has the adversarial sandbox + enforcement).

The job is **curation + connective tissue (~600 LOC), not a rewrite** (STRATEGY F1): the primitives exist; they are not yet linked into a closed, enforcing loop.

### 1.1 Implementation status caveat (2026-06-01 audit)

The target architecture below remains correct, but the current production runner is an honest intermediate baseline: it replays in an isolated clean verifier worktree on the same host with linked dependencies. It is **not** yet a separate process, VM, or container trust boundary. The autonomous CLI trigger is default-on and fails closed; hardened isolation, async receipt scheduling, and proof-bundle persistence remain follow-up work.

---

## 2. Current state (to be re-verified in Phase 0)

The corpus marks these `[VERIFIED-IN-TREE]`; **Phase 0 re-confirms each by Read/grep before building on it** (audit-validation bar — the handoff already had one wrong path, see §9).

| Primitive | Path (per corpus) | Role here |
|---|---|---|
| Verifier engine (LLM-judge only, 8 strategies) | `src/verification/verifier-engine.ts` | Channel C (judge); gains a reproduction-sourced verdict |
| Default config (`enabled:false`, `actionOnReject:"surface"`) | `src/verification/types.ts:191` | The asymmetric-enforce flip lands here |
| Proof bundle (now `finalChecks.source:"self-reported"`) | `src/orchestration/proof-bundles.ts` | Gains a verifier-produced `"reproduced"` source |
| Human approval (now fail-closed + honest audit) | `src/security/human-approval.ts` | Gains the hash-pinned binding |
| HMAC boundary (`computeBoundaryHmac`) | `src/security/prompt-injection-quarantine.ts` | Reused for `actionHash` (no new crypto) |
| Hash audit chain | `src/security/hash-audit-chain.ts` | The proof artifact's tamper-evidence |
| Content-addressed IDs | `src/core/content-cid.ts` | Proof-artifact + diff identity |
| Seatbelt policy / VM isolation | `src/sandbox/seatbelt-policy.ts`, `src/computer-use/vm-isolation.ts` | The verifier box's containment |

**Already shipped (first slice, 2026-05-31, verified 16/16 tests + 0 tsc errors):** fail-closed write/edit approval default; honest `getAuditLog()` (real `{tool,args}` via stored request+response pairs); `proof-bundles` provenance marker. This spec builds directly on those three edits.

---

## 3. Architecture — three components

### 3.1 The closed verify-by-reproduction loop (the core new build) — TECHNOLOGY Part E3

Two **separate trust boundaries**:
- **Agent box** — read-write on source only (already the agent's sandbox).
- **Verifier box** — a *fresh clean checkout the harness populates from the agent's signed diff*, in a different process/VM. Defeats BenchJack V1 (agent+evaluator sharing an env) — the headline exploit.

The loop:
1. Agent finishes a cycle → emits its proof bundle (claimed results, already marked `"self-reported"`).
2. **Diff-checker** (DafnyPro pattern): reject any diff that touches the *grading surface* (`conftest.py`, test config, `Makefile` test targets, any test file the agent didn't author this task, `.git/`, the harness result path) → verdict `tamper`, **not** `fail` (V2/V8).
3. Harness applies the clean diff to the verifier box and **re-runs the exact claimed commands, capturing the harness's OWN exit codes / junit XML** — never reads the agent's `testsPass` (V7; completes today's provenance fix).
4. **Mutation-gate** (V6): mutation-test the agent's *own* tests on the changed code (changed-code-only, for cost). 100% coverage / 0% mutation score ⇒ downgrade green → `weak-tests`.
5. Emit a **hash-chained, harness-signed proof artifact** (reuse `hash-audit-chain` + `content-cid`) carrying: `verifierBoxId`, `diffSha256`, `diffCheckerPassed`, `claimed{}`, `observed{}` (harness-produced), `mutationScore`, `verdict ∈ reproduced|contradicted|weak-tests|tamper|infra-error`, `contradictions[]`.
- **Computer-use tasks (no test suite):** metamorphic/property checks feed the judge (never auto-block alone, FP 0–70%) + a harness-owned, agent-no-write watchable replay clip.

### 3.2 The verifier asymmetric-enforce flip (now unblocked) — TECHNOLOGY Part E4 / D

`DEFAULT_VERIFIER_CONFIG.actionOnReject` becomes **asymmetric, keyed on verdict source**:

| Verdict | Source | Action |
|---|---|---|
| `tamper`, `contradicted` | reproduction loop (Channel A) | **HARD BLOCK** |
| `weak-tests`, judge-disagreement | mutation-gate / Channel C | **SURFACE + escalate to human** |
| `reproduced` ∧ judge-pass | A ∧ C | PASS (high-confidence receipt) |
| `infra-error` | harness | **never auto-pass** — surface, retry, or escalate |

**Why this ordering is non-negotiable** (the key sequencing insight — see §9): the *flip must come after the reproduction loop*, because only reproduction yields a trustworthy `tamper`/`contradicted`. Today's verifier is LLM-judge-only (TNR < 25% "yes-man" — TECHNOLOGY C8); hard-blocking on judge text would manufacture the approval-fatigue footgun the corpus warns against (UX D2). **Hard-block fires ONLY on reproduction-sourced verdicts; judge-only verdicts never hard-block.**

Enforcement remains **async / non-blocking / ≤2-round / cheap-judge-cached** (TECHNOLOGY D); **no global off switch** — the only "fast path" is risk-tiered (low-blast-radius runs logged-async; only high-blast-radius reproduction-`tamper`/`contradicted` blocks).

### 3.3 Exact-bytes approval-binding / hash-pinning — TECHNOLOGY Part F4

Completes the human-approval hardening started in the first slice. New `src/security/approval-binding.ts` (~120 LOC):
- Canonicalize the action (shell-expand / env-substitute / path-resolve-to-absolute) **before** hashing and **before** the approval card.
- `actionHash = HMAC(canonicalAction, sessionSecret)` — reuse `computeBoundaryHmac` (no new crypto).
- **Re-pin at execution**: re-canonicalize, recompute, abort on mismatch (defeats TOCTOU + the OpenClaw CVE-2026-29607 wrapper-persistence class). Single-use nonce + `expiresAt`.
- Thread `{tool, args, hash}` through `human-approval` so the audit record (already real, post-first-slice) carries the binding hash.

---

## 4. Data flow (one line)

`agent cycle → proof bundle (claimed) → [verifier box] diff-checker → reproduce → mutation-gate → verdict + hash-chained proof artifact → asymmetric enforcement → (if approval) ApprovalBinding hash-pin → fail-closed human-approval gate → execute (re-pin check) → audit log {tool,args,hash}`

---

## 5. Component boundaries (many small files — coding-style rule)

- **New** `src/verification/reproduction/`: `replay-runner.ts`, `diff-checker.ts`, `mutation-gate.ts`, `proof-artifact.ts`, `verdict.ts` (each <300 LOC, single purpose).
- **New** `src/security/approval-binding.ts` (~120 LOC).
- **Edit** `src/verification/types.ts` (asymmetric `actionOnReject` keyed on verdict source), `verifier-engine.ts` (consume the reproduction verdict as Channel A), `proof-bundles.ts` (emit a verifier-produced `source:"reproduced"` alongside the existing `"self-reported"`), `human-approval.ts` (thread the binding hash).

---

## 6. The judge (locked: user's key) — TECHNOLOGY C8

Channel C is the multi-model judge, **on the user's own sub/key**, as a cost-cascaded panel: cheap heterogeneous PoLL default → escalate to a strong **different-family** judge on disagreement/high-stakes → **disjunctive minority-veto** aggregation (any substantiated doubt flags) → **conformal/cascaded gate** with a provable false-pass bound → abstain-and-escalate on a split. Reproduction (Channel A) is the *executable ground truth that carries enforcement*; the judge corroborates and localizes, it does not gate alone. Cheap-judge routing + cached prefix hold the user-felt tax to **+5–15%** (TECHNOLOGY D); be honest about the tax.

---

## 7. Error handling

- `infra-error` (Docker/sandbox unavailable) → **honest stub, never auto-pass** (the existing verifier-engine honest-stub pattern).
- No test suite → metamorphic + judge, require ≥2 channels to agree on PASS; **any one channel can force a BLOCK** (asymmetric).
- Approval timeout → **deny** (first-slice fix).
- Fail-closed throughout. A false block is recoverable; a false pass is the moat-killer.

---

## 8. Testing strategy (TDD + adversarial)

- TDD per file (RED → GREEN), `vitest run` (never `vitest -u` — it hangs).
- **Adversarial CI (QB#21 "test for real"):** the verifier box must *actually defeat* a planted force-pass `conftest.py`, a `git log --all` reference leak, and a non-allowlisted `curl` — each a real escape attempt, asserted blocked. Mutation-test the mutation-gate itself.
- Treat the verifier as a **moving target** — periodically red-team the harness with a BenchJack-style internal tool (reward hacking is a structural equilibrium, not a solved bug — TECHNOLOGY E2).
- The public **"Catch-the-Injected-Defect" benchmark on the user's own repo** (STRATEGY D2) is a *separate* deliverable, noted not built here.

---

## 9. Self-review notes (placeholder/consistency/scope/ambiguity)

- **No placeholders/TBDs.** Every component has a concrete file + behavior.
- **Consistency:** the asymmetric-flip's dependency on the reproduction loop is stated in both §3.1→§3.2 and the phase order (§10) — they agree.
- **Scope:** deliberately excludes taint substrate, relay, iOS, cockpit, subtraction (each its own spec). The judge architecture is referenced (locked) not re-designed.
- **Ambiguity resolved:** "flip the verifier to enforce" is made precise — it is *verdict-source-keyed asymmetric* enforcement, NOT a blanket `actionOnReject:"block"`.
- **Handoff correction baked in:** `DEFAULT_VERIFIER_CONFIG` is in `src/verification/types.ts:191`, not `lib.ts` (handoff §6 was wrong; Phase 0 re-verifies all paths).

---

## 10. Phasing (each phase: TDD, verify, then proceed)

- **Phase 0** — Re-verify every in-tree primitive in §2 by Read/grep (audit-validation). Output: a confirmed/corrected primitive map.
- **Phase A** — Reproduction loop: `diff-checker` + `replay-runner` (harness-produced results) + `proof-artifact`; `proof-bundles` emits `source:"reproduced"`.
- **Phase B** — `mutation-gate` + the adversarial CI escape-suite.
- **Phase C** — Asymmetric enforce flip in `types.ts`/`verifier-engine.ts`, gated to reproduction-sourced verdicts; async/non-blocking; no global off.
- **Phase D** — `approval-binding` (hash-pin + re-pin-at-exec) threaded through `human-approval`.

---

## 11. Remaining open questions (flag — not blocking this spec)

1. **macOS `container` egress enforcement** is *composed* (proxy + `--internal` net), not declarative — needs hands-on macOS 26 validation that the agent box genuinely cannot bypass the proxy (TECHNOLOGY K2#5). Phase B can start on Seatbelt + Docker fallback.
2. **Mutation-test cost budget** on real changed-code diffs is unmeasured — instrument in Phase B, cap by changed-files.
3. The full **deterministic taint substrate** (provenance labels feeding the sink gate) is sub-project #2; this core consumes a *stubbed* taint label until then (the approval card shows reproduction verdict + blast-radius now, taint provenance later).
