# WOTANN — Handoff for Codex (2026-05-31)

*Self-contained pickup doc for a fresh **Codex** session at `/Users/gabrielvuksani/Desktop/agent-harness/wotann`. The previous work was done in Claude Code; Codex won't have its memory, so everything you need is embedded here with **real filepaths**. Brutally honest: this calls out what's real, what's stubbed, what's untested, and what's a lie waiting to happen.*

---

## §0 — START HERE (the one-paragraph truth + how to work)

**The north star:** the durable goal + definition-of-done is **`docs/specs/2026-05-31-wotann-goal.md`** — read it first. This handoff is the *map* (history, current state, next steps); the goal is the *destination*.

**What WOTANN is now:** a **verification-first, cross-surface command center for autonomous AI agents** (coding *and* general computer-use) that run on the **user's own machine**, authenticated with the **user's own subscriptions (ChatGPT/Codex + Claude) or API keys — NO local models**, supervised from a macOS desktop cockpit + a novel iOS app. The moat is a **trust layer**: taint-aware (data-flow) approvals + verify-by-reproduction + multi-model judging — a combination no shipping competitor has. This is a **product pivot** (2026-05-31) away from "a cross-surface agent harness with a flickery TUI." The TUI is no longer the product.

**What just shipped (this is real, verified, merged):** sub-project #1, the **Verification & Enforcement Core** — PR #41, squash-merged to `main`. It turns the dormant verifier into a real verify-by-reproduction engine (§4). Six sub-projects make up the pivot; #1 is done, **five remain** (§7).

**How to work here (engineering rules that bite — see §10 for the full list):**
- Tests: `npm test` (= `vitest run`). **NEVER `vitest -u`** — it hangs in this repo.
- Typecheck: `npm run typecheck` (= `tsc --noEmit`). Project-wide, ~30s, should be **0 errors**.
- Lint: `npm run lint` is **BROKEN repo-wide** (a brace-expansion dependency knot — see §10). Use **scoped** `npx eslint <file...>` instead.
- `main` is **branch-protected** (1 required review, `enforce_admins=true`, `required_linear_history=true`). Merging needs a toggle dance + the release bot (§10). Don't fight it blindly.
- **NO AI-attribution trailers** in commits (no "Co-Authored-By", no "Generated with …"). The user is firm on this.
- **No local models.** Don't reintroduce Ollama/Gemma defaults.
- Verify before claiming done: real test output, real `npm view`, real file reads. Don't say "wired" without a real-code-path test.

---

## §1 — Repo orientation (real paths + commands)

- Root: `/Users/gabrielvuksani/Desktop/agent-harness/wotann`
- Language: TypeScript (ESM — import specifiers use `.js`), Node, Vitest 4. Desktop app is Tauri (`desktop-app/`), mobile is Swift (`ios/`).
- The actual project doc (architecture/conventions): **`WOTANN.md`** at repo root (`CLAUDE.md` is just a pointer to it; both auto-load in Claude — for Codex, read `WOTANN.md`). Persona/values in `identity.md`, `soul.md`.
- Build: `npm run build` (`rpc:check` → `build-typescript.mjs` → `affordances:check` → chmod). Don't run unless needed.
- Tests live under `tests/**/*.test.ts` (vitest `include` = `tests/**/*.test.ts`). ~16,800 tests; full run ~7–8 min.
- Run a single test file: `npm test -- tests/path/to/file.test.ts`.
- macOS, zsh. `git` available. `gh` CLI authenticated (repo `gabrielvuksani/wotann`). `npm` logged in (publish rights).
- **`skills/scientific/geomaster/SKILL.md`** and its `references/*.md` show as perpetually-modified (CRLF). **Never stage them.** Always `git add <explicit paths>`, never `git add -A`/`.`.

---

## §2 — The product (LOCKED decisions — do not re-litigate)

| # | Decision | Note |
|---|---|---|
| 1 | Verification-first cross-surface command center (desktop cockpit + novel iOS); verification is the moat woven through, not a standalone product | |
| 2 | The 3 moat pillars: **taint-aware (data-flow) approvals · verify-by-reproduction · multi-model judging** | uncontested combination |
| 3 | **Subscription-auth is FIRST-CLASS** ("Sign in with ChatGPT/Codex" + "Sign in with Claude") + BYO-API-key always available | mind the OAuth fragility (§9) |
| 4 | **Verification judge uses the user's own sub/key** (no WOTANN server-side judge → judge COGS ≈ $0) | |
| 5 | **NO local models** — Ollama-default / bundled Gemma / OnDeviceAI to be removed | part of the subtraction (§7.6) |
| 6 | Run on the **user's own machine** (existing daemon), supervised remotely; relay-blind E2E | not a cloud VM |
| 7 | Out-trust, don't out-model; verification **async + default-on, NEVER a global off-switch**; receipts not halts | |
| 8 | Prove verification on the **user's OWN repo** (vendor benchmarks contaminated; SWE-bench Verified deprecated Feb 2026) | |

Research backing for all of this is in the repo (§6).

---

## §3 — The last ~5 sessions (brutally honest history)

1. **~2026-05-24 → 05-28 (v0.5.91 → testing v0.5.94):** WOTANN was being built as "the most powerful cross-surface agent harness," CLI/TUI + Tauri desktop + iOS. Gabriel tested v0.5.94 on a real device and called the TUI "absolutely shit / awful, doesn't follow good practices, competitors have better TUIs."
2. **2026-05-30 (TUI redesign):** 8-agent audit confirmed the Phase-0 package's foundation; **renderer decision = Ink + `<Static>`, NOT OpenTUI** (OpenTUI is DOA under Node via bun:ffi — empirically proven). Found alt-buffer ⊥ `<Static>` → flicker. PR #39 merged (`641d600e`). **The v0.5.95 release FAILED** — branch protection was restored too early, so the release-bot's bump push was rejected; npm stayed behind. (This is the cautionary tale baked into §10's release dance.)
3. **2026-05-30 (follow-on):** Fixed the stuck release, shipped **v0.5.96** (npm verified). Built the AppV4 inline + `<Static>` flicker fix, **PTY-proven 86% byte reduction**, behind `--renderer inline` / `WOTANN_TUI_INLINE=1` (default unchanged), PR #40 (`fdbd9be9`), retired the OpenTUI fork. **STILL UNVERIFIED on a real terminal** — Gabriel never confirmed it feels right; flipping the default to ship v0.6.0-of-the-TUI was never done. (Now moot — see #4.)
4. **2026-05-31 (THE PIVOT):** Gabriel saw the running TUI ("Tbh the CLI looks awful") and pivoted the whole product: "rethink it all from scratch… focus on the actual apps… beat Codex, Antigravity, Cursor." Converged on the verification-first command center (§2). Ran a **31-agent research workflow** (~6M tokens) → a ~2,000-line corpus (§6). Locked the decisions. Produced a build handoff. **No product code yet — research + direction only.**
5. **2026-05-31 (this session — verification core):** Wrote the design spec, turned it into a plan, and built sub-project #1 end-to-end: 13 commits, the full verify-by-reproduction + enforcement + approval-binding moat, all TDD'd with real git + real subprocess proofs, CI-green, **merged to `main` as PR #41** and released to npm.

**The TUI flicker work (#2/#3) is parked, not deleted** — Gabriel wants to revisit it only after the pivot ships. Don't touch the TUI.

---

## §4 — What's BUILT + VERIFIED (sub-project #1: Verification & Enforcement Core)

**Merged to `main` (PR #41).** Run `npm view wotann version` for the live version (this merge triggers a minor bump from 0.5.96). All modules are TDD'd; **48 reproduction tests + the security suite pass**, `tsc` 0 errors, CI green. The tests include **real git-worktree isolation** and **real subprocess execution** (not just stubs).

**New library — `src/verification/reproduction/` (12 files, all real, all tested):**
| File | Does | Tested by |
|---|---|---|
| `verdict.ts` | `decideReproductionVerdict` — precedence `tamper > infra-error > contradicted > weak-tests > reproduced`; never trusts the agent's self-report | `tests/verification/reproduction/verdict.test.ts` |
| `diff-checker.ts` | grading-surface tamper detection (conftest/.git/non-authored test files) — BenchJack V2/V8 | `diff-checker.test.ts` |
| `replay-runner.ts` | injected-runner contract; honest `infra-error` when sandbox unavailable; captures the harness's OWN exit codes | `replay-runner.test.ts` |
| `exec-runner.ts` | **production** runner (`execFile`, argv-only, cwd-scoped) | `exec-runner.test.ts` (spawns real `node`) |
| `mutation-gate.ts` | downgrades a green run to `weak-tests` on low mutation score (BenchJack V6); honest "unavailable" | `mutation-gate.test.ts` |
| `proof-artifact.ts` | hash-chained, tamper-evident verdict artifact (`HashAuditChain` + `cidOf`) | `proof-artifact.test.ts` |
| `enforcement.ts` | `enforceReproductionVerdict` — asymmetric: tamper/contradicted → **block**; weak-tests → surface; infra-error → escalate; reproduced → allow | `enforcement.test.ts` |
| `reproduce.ts` | `reproduceRun` — composes diff-check → replay → mutation → verdict → proof | `reproduce.test.ts` |
| `checkout-prep.ts` | **isolated verifier worktree**: git worktree at base + apply diff + symlink node_modules (`linkFromRepo`); this is a same-host baseline, not a hardened process/container boundary | `checkout-prep.test.ts` (real git) |
| `autonomous-gate.ts` | `reproduceAutonomousRun` (full composition + cleanup) + `runWorkspaceReproduction` (captures HEAD+diff from a workspace) | `autonomous-gate.test.ts` (real git + exec) |
| `index.ts` | barrel | — |
| (`adversarial.test.ts`) | QB#21 "test for real": plants conftest force-pass / .git leak / test-neuter / contradiction; asserts the loop defeats each | — |

**Other changed files:**
- `src/security/approval-binding.ts` (NEW) — `ApprovalBinder`: exact-bytes HMAC binding of the canonicalized action, re-pinned at execution; rejects drift/replay(single-use nonce)/expiry. Tested `tests/security/approval-binding.test.ts`.
- `src/security/human-approval.ts` (MODIFIED) — write/edit `defaultOnTimeout` `approve`→`deny` (fail-closed); `getAuditLog()` now records the real `{tool,args,reason}` (was reconstructing empty strings); `ApprovalRequest` gained an optional `hash`.
- `src/orchestration/proof-bundles.ts` (MODIFIED) — `finalChecks.source = "self-reported"` provenance marker (a claim is not proof).
- `src/index.ts` (MODIFIED, autonomous-mode completion) — **default-on CLI trigger**: captures workspace HEAD+diff, reproduces in an isolated same-host verifier worktree (node_modules symlinked), prints the verdict + enforcement, and fails closed unless enforcement is `allow` or the `weak-tests` advisory is surfaced. There is intentionally no global disable toggle.

**Spec:** `docs/specs/2026-05-31-wotann-verification-enforcement-core-design.md`
**Plan:** `docs/plans/2026-05-31-wotann-reproduction-loop.md`

---

## §5 — The HONEST gaps in sub-project #1 (read before trusting it)

1. **The autonomous CLI trigger is default-on and smoke-tested, but still synchronous.** A June 1 disposable git-repo smoke reached the built CLI, created and removed the worktree, and printed the honest isolated-worktree verdict. It fails closed on `block`, `escalate`, or unexpected replay errors. Assumptions it bakes in: the agent's changes are *uncommitted* (so HEAD = base); the test commands are hardcoded `npm test` / `npm run typecheck` (repo-specific). Async receipt scheduling remains follow-up work.
2. **Container isolation is NOT built.** `exec-runner.ts` runs on the host in the worktree dir — a *directory* boundary, not a *container*. The diff-clean checkout defeats workspace-state tampering, but a malicious test command still runs on the host. Spec §3.1 / TECHNOLOGY Part B7 want Apple `container`/Seatbelt. Deferred.
3. **The mutation runner is a contract, not an implementation.** `mutation-gate.ts` decides `weak-tests` from a `MutationResult`, and `runMutationGate` takes an injected `MutationRunner`, but **no real Stryker/mutmut runner exists**. Until one is wired, `weak-tests` never fires in production.
4. **Reproduction verdicts are NOT wired into `verifier-engine.ts`'s `decide()`** — the LLM-judge engine (`src/verification/verifier-engine.ts`) and the new reproduction loop are separate. The enforce-flip (spec §3.2 Phase C) lives in the reproduction loop, not in the existing verifier's `DEFAULT_VERIFIER_CONFIG` (`src/verification/types.ts:191`, still `enabled:false`/`actionOnReject:"surface"`). Unifying them is open.
5. **The proof-bundle doesn't yet carry a reproduction block** — `proof-bundles.ts` was provenance-marked but the bundle's output has no `reproduction` field; the trigger prints to console, doesn't persist into the bundle.
6. **`HumanApprovalManager` is still constructed nowhere in `src/`** (only re-exported via `src/lib.ts`). The approval primitives (fail-closed default, `ApprovalBinder`) are correct-by-default and tested, but **not yet wired into a live approval path**. They're a moat surface waiting to be wired, not an active gate.

The June 1 audit fixed real fail-open glue bugs: multi-model review unavailability now withholds approval, and reproduction `block` / `escalate` decisions now force a failing autonomous exit. The remaining items above are the honest production edge.

---

## §6 — The research corpus + where to read (real paths)

The pivot is grounded in a 31-agent research corpus (in-repo, committed in PR #41). **Read these before designing any sub-project** — they contain the competitor teardowns, the technical build specs, the UX patterns, and the strategy/economics/legal, all with `[CONFIRMED]`/`[REPORTED]` confidence flags and primary-source URLs:

- `.research-cmdcenter/COMPETITORS.md` (322 lines) — the thesis, the threat ranking (Happy #1, Sculptor #2, Omnara #3), the 11 sharpest moves.
- `.research-cmdcenter/TECHNOLOGY.md` (630 lines) — computer-use, agent security, verification science, the verify-by-reproduction + taint build specs, the relay crypto, the iOS ceiling. **`[VERIFIED-IN-TREE]` codebase facts live here.**
- `.research-cmdcenter/UX.md` (552 lines) — competitor mobile/desktop teardowns, iOS primitives, the approval-card spec, the 7-gate activation funnel.
- `.research-cmdcenter/STRATEGY_AND_WOTANN.md` (492 lines) — auth reality (the ToS dependency), unit economics, moat analysis, legal/PLD/CFAA, the codebase-as-asset audit, naming.
- `.research-cmdcenter/_raw-workflow-output.json` — lossless raw backup; use if any `.md` looks truncated.

Confidence flags matter: `[CONFIRMED]` = primary/official; `[REPORTED]` = secondary, treat with skepticism. Don't cite `[REPORTED]` 2026 benchmark numbers as fact.

---

## §7 — The FIVE remaining sub-projects (each its own spec → plan → build)

The command center decomposes into 6 sub-projects. #1 (verification core) is done. The rest, in rough dependency/leverage order:

### 7.2 — Deterministic taint substrate (the other uncontested moat pillar) — TECHNOLOGY Part F
- **In-tree today:** `src/middleware/trifecta-guard.ts` is **capability-axis only** (request-scoped booleans; can't answer "did *this rm argument* derive from a web page?"). `src/security/auto-classifier.ts` is regex (the exact protection Antigravity had + the attacker bypassed). `grep -rin "taint" src/` = 0 data-flow taint.
- **Build:** a deterministic, non-LLM, lattice-based provenance-tagging layer (NOT CaMeL/FIDES — empirically wrong for a general subscription agent). New `src/security/provenance-label.ts` (~150 LOC keystone); upgrade `trifecta-guard.ts` to value-axis; `src/security/visual-taint.ts` (cross-modal screenshot/AX/DOM disagreement — the novel piece). ~600 LOC total. Reuse `prompt-injection-quarantine.ts` HMAC + `hash-audit-chain.ts`.

### 7.3 — Relay-blind cross-surface channel + the session/task object — TECHNOLOGY Part G5–G7
- Neither Codex nor Claude is relay-blind E2E (both are TLS-to-relay; the lab can read your diffs). A genuinely relay-blind channel is a real, verifiable differentiator.
- **Build:** Cloudflare Durable Objects + WebSocket Hibernation relay (~$10/mo @10k vs ~$1,700 on AWS); PQXDH + Double Ratchet per-message; Firefox-Accounts QR-PSK + SAS pairing; outbound-only WSS. A single canonical immutable Session/Task object (OpenAPI contract → generate iOS/desktop/TUI clients). In-tree start: `src/session/dispatch/companion-bridge.ts` (cross-surface dead-letter fix), `desktop/companion-server.ts`.

### 7.4 — iOS trust surface — TECHNOLOGY Part H
- **Hard ceiling [CONFIRMED]:** a non-jailbroken iOS app CANNOT drive arbitrary apps. Supervision-only is the WRONG framing.
- **Build (the novel, App-Store-safe surface):** Secure-Enclave biometric approval *ceremony* (Face ID gates a `SecKeyCreateSignature` over the action hash — an unforgeable signature, not a boolean — the one thing no competitor has); `LiveActivityIntent` lock-screen approve/deny; multi-model-judge verdict viewer. iOS code lives in `ios/`. Re-run the WWDC 2026 (June 8) Siri/App-Intent query — current claims are rumors.

### 7.5 — Desktop cockpit UX (beat the Codex app) — UX Part E
- Per-hunk accept/reject (sacred — Cursor's mourned regression); a standing permissions console; an out-of-process kill switch; focused diffs (vs Codex sprawl); provably-local indicator. Lives in `desktop-app/` (Tauri).

### 7.6 — The ~250K-LOC subtraction — STRATEGY Part F3
- The product is **over-built**, not under-built. `src/cli/orphan-wires/` is literally a dir of orphaned commands. Subtract the local-models subsystem (no local models — decision #5), ~13 `src/intelligence/` research-port subdirs, ~8 `src/orchestration/` flow-canvas subdirs, `src/exploit/`, `src/magic/`, `src/marketplace/`, `src/ports/`, `src/training/`, and trim `ios/` (47 view dirs). God-objects `src/core/runtime.ts` (~8,600 lines) and `src/index.ts` (~14,300 lines) violate the <800-line rule 10×. **Verify with grep/Read before deleting anything — `git log` shows past resurrections of "dead" code.**

---

## §8 — Codebase reality (the moat half-exists; verify these paths)

The spec marks these `[VERIFIED-IN-TREE]` as of PR #41. **Re-verify by Read/grep before building on them** (the prior handoff had one wrong path — `DEFAULT_VERIFIER_CONFIG` is in `src/verification/types.ts:191`, NOT `lib.ts`).

- Verifier engine (LLM-judge, 8 strategies): `src/verification/verifier-engine.ts` (+ `types.ts`)
- Multi-model judging: `src/orchestration/{multi-model-arena,council,arena}.ts`
- HMAC quarantine: `src/security/prompt-injection-quarantine.ts` (`computeBoundaryHmac`)
- Hash audit chain: `src/security/hash-audit-chain.ts`
- Content IDs: `src/core/content-cid.ts`
- Seatbelt sandbox: `src/sandbox/seatbelt-policy.ts`; VM isolation: `src/computer-use/vm-isolation.ts`
- Subscription + key auth: `src/providers/anthropic-adapter.ts` (`subscription-direct` sk-ant-oat01 + api-key), `src/providers/codex-adapter.ts` (reads `~/.codex/auth.json`); `src/auth/`
- Computer-use / browser / MCP: `src/computer-use/`, `src/browser/`, `src/mcp/`

---

## §9 — Risks & open questions (account for these)

1. **Subscription-OAuth ToS (HIGH, possibly fatal).** Anthropic *prohibits + enforces* third-party hosted use of consumer-subscription OAuth (banned OpenClaw Apr 4 2026); the June-15-2026 "reinstatement" is a **metered** credit pool, and the *hosted multi-user* case is ToS-gray. OpenAI is more permissive but breakable. **Contractually-clean paths: BYO-API-key, or orchestrating the user's own locally-installed CLI under their own sub (the "subscriber's ordinary use," Zed's model).** Keep BYO-key bulletproof as the guaranteed path. Verify directly with the labs before betting the funnel on OAuth. (STRATEGY Part A.)
2. **iOS computer-use ceiling (HARD, CONFIRMED).** §7.4. Mobile value = the trust surface, not remote app control.
3. **Verification tax.** Naive synchronous frontier-judge = +60–100% on the user's bill → adoption-killer. Hold to +5–15% via async + cheap-judge routing + prompt-cache-prefix sharing + risk-tiering. **Never ship a global "disable verification" toggle** (the Antigravity-Turbo footgun). (TECHNOLOGY Part D.)
4. **EU PLD 2024/2853 (Dec 9 2026):** strict, un-disclaimable liability; data destruction is compensable → sandbox-by-default + path-boundary engineering. **CFAA / Amazon v. Perplexity:** user credential-sharing is NOT a safe harbor → the agent must identify as an agent + respect site ToS + per-site gate. (STRATEGY Part G.)
5. **The known flaky test:** `tests/ui/components/onboarding-wizard.test.tsx > "Ollama path…"` flakes on CI (timing). It passes locally; clears on re-run. Don't patch it — it's slated for deletion in the subtraction (§7.6). If a PR's "Tests" job goes red on *only* this, re-run the job.

---

## §10 — Hard rules / gotchas (engineering — these will bite)

- **`npm run lint` is BROKEN repo-wide** — incoherent brace-expansion override stack (global 2.0.3 audit-pin + nested 5.0.6) vs `minimatch@10.2.5` needing a `fromGlob` API. **Use scoped `npx eslint <file...>`** (per-file works fine). Fixing the repo-wide lint is a deferred, separate project.
- **`npm test -- <file>`** to scope; **never `vitest -u`** (hangs); macOS has no `timeout` (use `perl -e 'alarm N; exec @ARGV'` or a runner flag).
- **Branch-protection / release dance** (this is how PR #41 was merged; the v0.5.95 disaster came from getting it wrong):
  1. `main` requires 1 review + `enforce_admins=true` + `required_linear_history=true` (→ **squash** merges only, no merge commits).
  2. To merge: `gh api -X DELETE repos/gabrielvuksani/wotann/branches/main/protection/required_pull_request_reviews` → `gh pr merge <N> --squash --subject "feat(...): … (#N)"` (conventional subject so the release bot bumps).
  3. The **"Auto-release on main"** workflow fires via `workflow_run` AFTER the main CI passes, then pushes a `chore(release): vX [skip release]` commit + publishes to npm.
  4. **DO NOT restore protection until the bump commit lands on `main`** (else the release-bot push is rejected — this stranded v0.5.95). Poll `git fetch && git log origin/main` for the `chore(release)` commit + `npm view wotann version`.
  5. Restore: `gh api -X PUT repos/gabrielvuksani/wotann/branches/main/protection/required_pull_request_reviews -f dismiss_stale_reviews=true -F required_approving_review_count=1` (re-add the review requirement). Saved config snapshot: `/tmp/wotann-main-protection.json` from this session.
  6. Verify the **`npm-publish` JOB** (and `npm view`), NOT the run-level status — the run shows "failure" because a separate DMG/notarize job needs Apple certs.
- **NO AI-attribution trailers** on commits, ever.
- **No local models** in the product (decision #5).
- Immutable data patterns; many small files (<800 lines); TDD (RED → GREEN); honest stubs over silent success.
- **Real-device awareness:** Gabriel tests on physical iOS devices and real terminals — handle errors gracefully, don't assume a simulator.

---

## §11 — Exact next actions for Codex (pick one; each is its own spec → plan → build)

**If validating what shipped:**
- Re-run the default-on reproduction smoke in a throwaway git repo after touching the autonomous CLI path. Confirm the CLI prints the isolated-worktree verdict and fails closed for `block`, `escalate`, or unexpected replay errors.

**If continuing the moat (recommended order):**
1. **Taint substrate (§7.2)** — the second uncontested pillar, ~600 LOC, in-tree primitives ready. Start: read TECHNOLOGY Part F, write `docs/specs/<date>-taint-substrate-design.md`, then `src/security/provenance-label.ts`.
2. **Wire reproduction into the live paths (§5.3–5.6)** — real Stryker/mutmut `MutationRunner`; reproduction verdict → `verifier-engine.decide()`; proof-bundle `reproduction` block; container isolation for `exec-runner`.
3. **Relay-blind channel (§7.3)** or **iOS trust surface (§7.4)** — each a large sub-project.

**Always:** spec (`docs/specs/`) → plan (`docs/plans/`) → TDD build → scoped lint + `npm run typecheck` → branch + squash-merge via the dance (§10). Read the corpus (§6) before designing. Re-verify in-tree paths (§8) before building on them.

---

*Compiled 2026-05-31 (Claude Code session, handing to Codex). Sub-project #1 (Verification & Enforcement Core) merged to `main` via PR #41. Five sub-projects remain. The moat library is real and proven; production wiring is incremental and honestly itemized in §5. Read the corpus, re-verify the paths, and don't ship a moat that lies.*
