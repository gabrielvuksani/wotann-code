# WOTANN Gap Audit — 2026-05-15

**Cutoff commit**: `da5881f` (HEAD on `main`)
**Methodology**: 7 dimensions (A-G), parallel grep over `src/`, fresh re-scans of stale inventories, line-by-line verification of prior audit ship-blockers.
**Hard caps applied**: confidence ≥ 80% per finding, similar issues consolidated, false positives suppressed (e.g. honest stubs ARE intentional and not flagged).

## Headline Numbers

| Metric | Reality | Doc Claim | Drift |
|---|---|---|---|
| Source files | 1,176 | 835 (README) | +341 |
| Test files | 976 | 584 (README) | +392 |
| RPC handlers | 311 | 156 (Apr 18 deep-read) | +155 |
| Cross-surface (3 surfaces) RPCs | 16 / 311 (5.1%) | "Daemon JSON-RPC is the source of truth … all three surfaces" | Cross-surface parity is mostly aspirational |
| RPCs with ZERO consumers | 64 / 311 (20.5%) | n/a | Many are zombie endpoints |
| True orphans (no src + no test imports) | 4 modules | 0 (per "no stubs" rule) | 4 dead modules |
| Modules orphan to runtime but tested only | 52 modules | 0 | 52 zombie modules |
| Production source files with no tests by import | 195 | (no claim) | n/a |
| Middleware PIPELINE entries | 39 | 37 (WOTANN.md) / 34 (README) | drifted both ways |
| HookEvent variants | 22 (10 real + 12 advisory) | 21 (10 + 11) | +1 advisory undocumented |
| Provider entries in `PROVIDER_DEFAULTS` | 23 | 22 / 19 (README inconsistent) | both wrong |

---

## CRIT (must fix this session)

- **`src/sandbox/execution-environments.ts:219`** — bare `require("./extended-backends.js")` inside ESM module (`"type": "module"` in package.json). Will throw `ReferenceError: require is not defined` the first time `listAllEnvironments()` is invoked from a Node-run path (e.g. `wotann sandbox list`). The try/catch wraps a load failure of `extended-backends`, but `require` itself being undefined is a `ReferenceError` thrown synchronously; it WILL be caught by the surrounding `try`, so the path silently degrades — the orchestration list will never include extended backends in production. Why CRITICAL: violates "guards are guarantees" — a feature is silently absent because of this. Fix: replace with `await import()` and lift the function to `async`, or add `import { createRequire } from "node:module"; const require = createRequire(import.meta.url);` at module top.

- **`src/daemon/kairos.ts:817, 2493, 3353`** — same bare-`require` anti-pattern inside ESM. `kairos.ts:817` is on the **daemon-boot path** (workspace watcher init); `kairos.ts:2493` is on the monitor-agents path; `kairos.ts:3353` is the atomic-io path used by config writes. Why CRITICAL: daemon boot already throws and the surrounding try wraps the whole block, so the daemon boots WITHOUT a workspace watcher every time — a key feature is silently degraded. The `wotann engine` log will show `appendLog` for this branch failing but never the actual root cause.

- **`src/daemon/kairos.ts:1853`** — `// TODO(channels.setPolicy RPC)` left without an issue ref or owner; the richer `RoutePolicy` type was promised then deferred without tracking. Why CRITICAL (per QB#5): violates "no stubs/scaffolds/placeholders" — every TODO must be either resolved or have an explicit issue link.

- **`src/daemon/kairos-rpc.ts` — 64 RPC handlers with ZERO consumers across all three surfaces** (`/tmp/rpc_zero.txt` / report appendix). High-value dead handlers include: `voice.stream.*` (4 methods), `computer.driver.{execute,observe}`, `computer.session.{requestApproval,safeStep,stream}`, `liveActivity.{step,subscribe}`, `repo.map`, `research.run`, `screen.stream`, `search.parallel`, `session.rewind`, `shell.precheck`, `skill.optimize_description`, `skill.telemetry_*` (3 methods), `watch.{templates,dispatch}`, `carplay.*` (3 methods), `companion.{devices,sessions,unpair,session.end}`, `automations.status`. Why CRITICAL: these are the "WOTANN works on every surface" promise — instead they're dead RPC pipes. Each represents either a removed feature (delete handler), a missing surface call (wire it), or a pre-3-surface design that never landed. Recommend an explicit triage pass.

- **DOC DRIFT — `README.md:206-216` "By the Numbers" section is wildly stale**:
  - Claims `1 419 TypeScript files (835 src · 584 tests)` — actual `2,148` (`1,176 src` + `976 tests`)
  - Claims `34 PIPELINE layers` — actual 39
  - Claims `19` providers (with augmentation) — `PROVIDER_DEFAULTS` has 23
  - Claims `9 512 passing · 33 failing` — most recent project memory shows 8378-9398 passing, 0 failing
  - Why CRITICAL: the README is the public face. A new visitor seeing "33 failing tests" loses trust immediately. The "835 src files" claim contradicts every other doc (`docs/WOTANN_INVENTORY.tsv` lists 482 paths; the project memory says 1165). Pick one source of truth and regenerate.

---

## HIGH

- **22 more bare `require()` sites in ESM source** beyond the daemon: `src/index.ts:2627`, `src/tools/markitdown-bridge.ts:312`, `src/tools/tool-timing.ts:178-179`, `src/core/runtime-tool-dispatch.ts:916`, `src/memory/sqlite-vec-backend.ts:93,98,137`, `src/memory/onnx-cross-encoder.ts:121,698`, `src/intelligence/verification-cascade.ts:285`, `src/learning/self-evolution.ts:260,278`, `src/claude/hardening/feature-flag.ts:156`, `src/storage/sqlite-node-backend.ts:142,153`, `src/sandbox/extended-backends.ts:216`, `src/orchestration/workflow-dag.ts:273`, `src/orchestration/canary-screenshot-diff.ts:194`, `src/orchestration/auto-commit.ts:238`, `src/daemon/start.ts:138`, `src/channels/terminal-mention.ts:102`. Each is a latent `ReferenceError` waiting for the first cold-path execution. Only `src/utils/sqlite-kv-store.ts:45` correctly uses `createRequire(import.meta.url)`. Fix: standardize on `createRequire` or convert to dynamic `import()`.

- **`docs/COMPETITOR_EXTRACTION_LANE8_STRATEGIC.md:713`** — Claude attribution leak: explicitly instructs `Sign with `Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>``. Violates the rule documented in `AGENTS.md:129` and personal feedback (`feedback_no_claude_trailers_ever.md`). This file is committed and grep-able. Fix: remove the line or rewrite as "do NOT sign with Co-Authored-By: Claude".

- **4 truly dead modules** (no source imports, no test imports, no lib.ts re-export, no dynamic import):
  1. `src/cli/test-provider.ts` (104 LOC) — dev-only script per its docstring (`Usage: npx tsx src/cli/test-provider.ts`); should move to `scripts/` or be deleted. Currently wastes inventory + grep noise.
  2. `src/core/execution-modes.ts` (file mentions resurrection: "restored in round 63 after audit found desktop-app/src/components/status/ExecutionModeSelector.tsx still cited this file by path" — but a fresh grep shows no current consumers).
  3. `src/providers/bedrock-eventstream.ts` (~570 LOC, hand-rolled AWS event-stream codec) — no consumers, no tests; a serious unread piece of vendor-neutral plumbing.
  4. `src/ui/tui-layout.ts` (TUI layout config helper).
  Why HIGH: all four were probably intended to be wired or were wired and then unwired without cleanup. Audit each: wire OR delete.

- **52 zombie modules** (in `src/`, used only by tests, never by production code) — full list at `/tmp/check_with_tests.sh` output. High-leverage examples:
  - `src/evals/{prompt-eval,owasp-llm-redteam,ragas-metrics,g-eval}.ts` — entire eval suite is test-only despite being a documented capability.
  - `src/sandbox/{extended-backends,kernel-sandbox,modal-backend,no-change-timeout}.ts` — sandbox extension layer is test-only despite README "production-grade sandbox" framing.
  - `src/computer-use/{vm-isolation,persistent-task-queue,non-stealing-input}.ts` — Computer Use is "4-layer Desktop Control" per docs, but key isolation/queue layers are not wired.
  - `src/rag/{visual-flow,chunker,reranker}.ts` — RAG is documented but the chunker/reranker aren't called from any production path.
  - `src/intelligence/courses-index/anthropic.ts`, `src/intelligence/quant/time-series.ts`, `src/intelligence/finance-terminal-shell/shell.ts`, `src/intelligence/fact-extraction.ts` — intelligence modules with tests but no callers.
  - `src/security/recon-osint/username-search.ts`, `src/learning/rl-feedback-export.ts`, `src/storage/checkpoint-supersede.ts`, `src/api/ws-hardening.ts`, `src/orchestration/symphony/conductor.ts`, `src/telemetry/eval-observability.ts`, `src/telemetry/wotann-compute-unit.ts`.
  Why HIGH: each test that "passes" gives a false signal of production readiness. Resurrect-or-delete pass needed.

- **140 RPC methods (45.0%) consumed by exactly ONE surface** out of 311 — cross-surface parity is fictional. The 16 truly cross-surface RPCs are: `autonomous.run, clipboard.{consume,history,inject,share}, computer.session.step, doctor, dream, file.{list,receive,send}, hooks.list, precommit, research, self.improve, status`. WOTANN.md claims "every user-visible feature works on all three surfaces." This is materially false. Fix: pick a small set of features to actually parity-wire OR rewrite the doc to reflect reality (e.g., "iOS-first features tracked separately from Desktop-first features").

- **Provider count inconsistency across docs**:
  - `README.md` opening table says "**22 providers**"
  - `README.md` "By the Numbers" says "Providers: 19"
  - `WOTANN.md` says "22 adapters in registry"
  - Reality: `src/providers/model-defaults.ts` has 23 keyed entries; only 7 distinct adapter `.ts` files exist (`anthropic, codex, copilot, gemini-native, ollama, openai-compat, opencode-sst`). Fix: pick the metric (PROVIDER_DEFAULTS keys = 23) and unify across docs.

- **Skills count drift** — `WOTANN.md:136` says "101 in skills/" but `skills/` has only **126 top-level `.md` files** (108 if we exclude meta files like SKILL.md inside subdirs). The number is stale. Audit said "142 total" earlier; AGENTS.md probably needs update too.

- **Critical-path test gaps** (modules NEVER imported by any test file):
  - **Providers**: `bedrock-eventstream.ts`, `claude-cli-backend.ts`, `provider-brain.ts`, `model-discovery.ts`, `dynamic-discovery.ts`, `usage-intelligence.ts`, `model-performance.ts`, `codex-{detector,models}.ts` (9 files)
  - **Security**: `intent-verifier.ts`, `archive-preflight.ts`, `human-approval.ts`, `origin-validator.ts`, `privacy-router.ts`, `auto-classifier.ts`, `write-audit.ts` (7 files; security-critical)
  - **Daemon**: `cron-utils.ts`, `transport/replay-registry.ts`, `automations.ts`, `event-triggers.ts`, `start.ts`, `background-workers.ts` (6 files; daemon-boot critical)
  - **Sandbox**: `cloud-sandbox-types.ts` (only 1, but full sandbox stack relies on type discipline)
  - **Middleware**: `verification-enforcement.ts`, `plan-enforcement.ts`, `auto-install.ts`, `non-interactive.ts`, `sandbox-audit.ts`, `stale-detection.ts`, `pre-completion-checklist.ts` (7 files; the "TerminalBench accuracy" PIPELINE additions all lack dedicated tests)
  - **Core**: `default-provider.ts`, `session-fork.ts`, `execution-modes.ts`, `config-migration.ts`
  Why HIGH: the project's own rule (`rules/testing.md`) is "Minimum Test Coverage: 80%" with "Unit Tests required". These critical-path files have ZERO direct unit-test imports.

---

## MED

- **`README.md:185-191` ASCII architecture diagram contains stale numbers** that do not match the doc's own "By the Numbers" section ("63 intel" vs "63 modules" vs reality 127). Fix: regenerate from authoritative counts script.

- **`HookEvent` taxonomy off-by-one** — `src/core/types.ts:214-255` declares 22 variants (10 producer-wired + 12 advisory). Docs uniformly claim "21 (10 + 11)". The advisory list has `PostToolUseFailure | SubagentStop | Notification | SubagentStart | PermissionRequest | Setup | TeammateIdle | TaskCompleted | ConfigChange | WorktreeCreate | WorktreeRemove | VerifierGate` = 12, plus `mcp_tool` is real. Fix: update README + WOTANN.md + AGENTS.md to "22 events (10 producer-wired · 12 advisory)" or remove `WorktreeRemove` from the advisory list.

- **`src/lib.ts` follow-ups left in public API barrel** without owner or issue refs:
  - L210-213: `onCostEntry` lands in a follow-up — for now callers can poll
  - L310-312: `M2 verifier strategies (plan-action-match, hallucination, four-perspective, cove) land in a follow-up`
  - L2484: "follow-up — so for now we surface it via the public lib.ts barrel"
  Why MED: lib.ts is the public package API (`"./lib": "./dist/lib.js"`). Half-shipped surfaces in a public barrel break SemVer assumptions. Either ship the rest or remove the partial surface.

- **`src/index.ts:3868`** — comment says "skill_load, session_end, approval_request: dep injection requires touching runtime internals not yet exposed via public method. Adapter returns honest unavailable until those getters land in a follow-up." This is THE MCP server adapter — three named surfaces are deliberately broken. No tracking issue cited.

- **`src/middleware/pipeline.ts:335`** — comment "follow-ups (backward-compatibility for any consumer watching for…)". Loose follow-up note in core middleware composition.

- **`src/lib.ts:2167`** — `// ── Round 63 — CLI-Anything scaffold-only port (HKUDS/CLI-Anything) ──`. `src/skills/cli-anything.ts` admits "scaffold-only port"; `src/cli/orphan-wires/cli-anything-cmd.ts` says "Round 63 scaffold-only port of HKUDS/CLI-Anything." Per QB and WOTANN.md "no stubs/scaffolds/placeholders": delete or finish.

- **`src/sandbox/backends/windows-jobobject.ts:141, 221`** — explicit `"windows-jobobject backend NOT IMPLEMENTED in this WOTANN build (native addon deferred to v0.7+)"`. Honest but means Windows users have no kernel-level sandbox. Worth tracking under v0.7 milestone.

- **`src/core/runtime.ts:2433`** — `// setProgressiveAdapters() (future work). Honest empty when no adapter is set.` Real "future work" placeholder; OK as honest stub but should be tracked.

- **`src/intelligence/benchmark-runners/{swe-bench,aider-polyglot}.ts`** — both admit real harness integration is deferred ("real integration with the `aider-chat` pip package is deferred behind a flag"). README and v8 audit both claim WOTANN runs SWE-Bench in CI. Verify whether the deferred path is the actually-running path; if so, the benchmark numbers in `docs/BENCHMARKS.md` may be stub-output.

- **37 skipped tests across 11 test files** — including `tests/storage/sqlite-node-backend.test.ts` (12 skips), `tests/memory/sqlite-vec-backend.test.ts` (10 skips), `tests/middleware/file-type-gate.test.ts` (2). High concentration of skips in storage/memory layers suggests the SQLite-vec/sqlite3 native deps don't load reliably in CI. Investigate whether these are gating real bugs.

- **3 `wotann://stub/` URL strings** still in production paths: `src/index.ts:6280`, `src/index.ts:11660`, `src/daemon/kairos-rpc.ts:4904`. These are search-result stubs (`{ url: wotann://stub/${q}, title: q }`) for the honest-stub-search backend. Comments mark them intentional, but the `wotann://stub/` scheme has no handler — clicking these would 404. Fix: register a handler that explains "no real search backend configured" or replace with explicit empty array.

- **`src/middleware/desktop` cross-surface typing** — `src/desktop/desktop-store.ts` reported as orphan in `docs/WOTANN_ORPHANS.tsv` but inventory is from 2026-04-20 and is structurally stale. Inventory should be regenerated automatically (via a script) on every PR merge so it doesn't drift.

---

## LOW

- **`docs/WOTANN_ORPHANS.tsv` and `docs/WOTANN_INVENTORY.tsv` are 25 days stale** (last touched `2026-04-20`). My fresh re-scan shows ~76 of the listed 88 orphans have been wired since (task-tool, reflection-buffer, memory-tools, darwinian-evolver, etc.). The TSVs say `STILL_ORPHAN` for modules that are wired in production paths. Fix: add a CI job that regenerates these TSVs and fails the build on drift.

- **`docs/MASTER_PLAN_V8.md` is from 2026-04-20** and references "Phase 1 execution once user rotates Supabase key." Supabase has been rotated (per Engram memory and `docs/MASTER_PLAN_V8.md:505`). The plan is partly closed but the doc still reads as in-flight. Fix: archive to `MASTER_PLAN_V8.archived.md` or insert a `**STATUS UPDATE 2026-05-15**:` block at the top.

- **`src/orchestration/code-mode.ts`, `src/orchestration/parallel-coordinator.ts`, `src/orchestration/speculative-execution.ts`** — listed as orphans in 2026-04-20 inventory; my scan now shows 1-2 imports each. Borderline — could be promoted to "wired" with one more consumer or culled.

- **`src/connectors/{notion,linear,jira,confluence,google-drive}.ts`** — each is wired by a single import (probably the registry). Each is ~150-340 LOC of vendor-specific code without user-facing CLI commands. If the connectors aren't shipping in this release, defer them out of `dist/` to reduce binary size (Tier-K compliance per v9 audit).

- **`src/voice/edge-tts-backend.ts`** is dynamically imported from voice CLI commands but never wire-tested. A regression in the Edge TTS path would be invisible until a user tries voice mode.

- **`src/middleware/forced-verification.ts`** — listed as orphan but pipeline.ts wires it via `forcedVerificationMiddleware` (named export style). My orphan scan missed this because the file basename match is overly strict. False positive in my own scan; flagged so a future automated scan can be improved.

- **`docs/internal/REPO_PORT_AUDIT_2026-05-08.md` lists 9 "Yes" port items** (~110h work, 0 done). Caveman output mode (top pick), OSV malware check, effort-cascade probe, doom-loop hash, final_output tool, description-trainer, overnight manifest, Chrome perf, session rewind, research strategies. Backlog in flight; OK to defer.

- **`src/desktop/companion-server.ts:3274`** — `// but this stub will never execute via the WebSocket transport.` Stub kept for type symmetry; honest stub OK but should be deleted if truly unreachable.

- **`src/utils/process-handlers.ts:11`** — comment-only mention of QB#6 honest stubs; not a real issue.

- **`src/vision/types.ts:13`** — `Out of scope for v1 (deferred to v2 per ADR-1)`. Tracked in DECISIONS.md presumably; OK.

- **`identity.md:73`** mentions "Claude is still on contributors" as an example of past user feedback. Internal context only, not a leak. OK.

---

## Top 20 quick wins (under 30min each)

Numbered, ranked by effort × impact (impact = compounding value, dropping silent failures, reducing repo entropy):

1. **Standardize ESM `require()` pattern** — add `import { createRequire } from "node:module"; const require = createRequire(import.meta.url);` at the top of every file in the 26-line list, OR convert each `require()` to `await import()`. Single PR, ~30min, kills 26 latent ReferenceErrors.

2. **Fix `docs/COMPETITOR_EXTRACTION_LANE8_STRATEGIC.md:713`** — flip the `Co-Authored-By: Claude` instruction to a `do NOT sign` instruction, matching `AGENTS.md:129`. 5min.

3. **Resolve `src/daemon/kairos.ts:1853` TODO** — either implement `RoutePolicy` here or replace TODO with a tracking issue ref + grep-friendly comment. 15min.

4. **Delete the 4 truly-dead modules** OR move `src/cli/test-provider.ts` into `scripts/test-provider.mjs`; delete `src/core/execution-modes.ts`, `src/providers/bedrock-eventstream.ts`, `src/ui/tui-layout.ts` if the `git log` confirms no callers since wiring. 20min.

5. **Update `README.md:206-216` "By the Numbers"** — regenerate counts from a small script (`find src -name '*.ts' | wc -l`, `wc -l < tests/`, etc.) and fix every stale number. 25min.

6. **Bump `WOTANN.md:80, 136` and `README.md` provider count to 23** (the actual `PROVIDER_DEFAULTS` count). Either pick one number and unify, or document why README and WOTANN.md disagree. 10min.

7. **Bump middleware claim from "37-layer" → "39-layer"** in WOTANN.md and `README.md:208` to match `src/middleware/pipeline.ts`. 5min.

8. **Bump HookEvent count from 21→22** in 3 docs (`AGENTS.md`, `WOTANN.md`, `README.md`) to match `src/core/types.ts:214-255`. 5min.

9. **Add a CI job to regenerate `docs/WOTANN_INVENTORY.tsv`, `docs/WOTANN_ORPHANS.tsv`, `docs/WOTANN_TESTS_INVENTORY.tsv` weekly** and fail the PR if the on-disk TSV diverges. 30min, prevents future inventory drift.

10. **Triage `cron.list`-style "best-effort with degradation" handlers** — pick 5 highest-traffic (`creations.list`, `connectors.list`, `agents.list`, `cron.list`, `automations.list`) and verify each surfaces an `ok:false` envelope when the underlying subsystem is missing, not silently `[]`. 30min.

11. **Add a one-liner doc in `WOTANN.md` Cross-Surface section** acknowledging that of 311 RPCs, only 16 are tri-surface today, and the goal is to grow it. Honesty over false-claim. 10min.

12. **Add minimum `verification-enforcement.test.ts`, `plan-enforcement.test.ts`, `auto-install.test.ts`, `non-interactive.test.ts` smoke tests** — even just one test asserting the middleware export shape, so the next refactor doesn't silently delete them. 30min for all four.

13. **Annotate `src/lib.ts` follow-ups (L210, L310, L2484) with explicit `[follow-up: <ticket>]` markers** so they grep deterministically for triage. 15min.

14. **Delete or finish `cli-anything.ts` scaffold port** — `src/skills/cli-anything.ts` and `src/cli/orphan-wires/cli-anything-cmd.ts` are explicit "scaffold-only" entries violating the "no scaffolds" rule. Either implement or remove. 20min if delete.

15. **Replace `wotann://stub/${q}` URL strings** with `null`/`undefined` returns to remove the unhandled URL scheme from honest-search-stub return values. 15min.

16. **Audit `src/sandbox/backends/windows-jobobject.ts` deferral** — convert the inline error message to point at a tracking issue (`https://github.com/gabrielvuksani/wotann/issues/<n>`) instead of "deferred to v0.7+". 10min.

17. **Delete `src/desktop/companion-server.ts:3274` stub** — comment confirms unreachable. 10min.

18. **Mark `MASTER_PLAN_V8.md` complete with a `**STATUS UPDATE 2026-05-15**:` block at the top**, OR rename to `MASTER_PLAN_V8.archived.md` per the docs/internal/CLEANUP_PLAN_2026-05-08.md convention. 15min.

19. **Add `dist/` Pre-publish lint** that fails if `require(` appears in any `.js` file under `dist/` whose containing `package.json` has `"type":"module"`. Catches the pattern at build time. 30min.

20. **Verify `swe-bench.ts` and `aider-polyglot.ts` deferred-harness flags** — confirm whether nightly `docs/BENCHMARKS.md` numbers come from real runs or stub fallback; if stub, mark all benchmark numbers in README as "honest stub" until real harness lands. 30min audit.

---

## Methodology

- **Dimension A (TODO/FIXME/etc.)**: 65 markers in `src/`; almost all are inside guard/policy code (e.g. `verification-enforcement.ts`, `auto-reviewer.ts`, `forgecode-techniques.ts`) detecting TODOs in user/agent text. **Only 1 real `// TODO()` annotation** survives outside policy code: `src/daemon/kairos.ts:1853`. Strong signal that QB#5 enforcement works.
- **Dimension B (zombie modules)**: I scanned every `src/**/*.ts` for non-self imports (production + test + lib.ts re-export), then cross-checked against dynamic `import()`. 56 true orphans → 4 truly dead, 52 zombie-with-tests. Inventory `docs/WOTANN_ORPHANS.tsv` (Apr 20) is stale.
- **Dimension C (cross-surface parity)**: extracted 311 unique RPC methods from `this.handlers.set(...)` in `kairos-rpc.ts`. For each, counted string-literal references in `src/cli + src/index.ts`, `desktop-app/src/`, `ios/**/*.swift`. Counts in `/tmp/rpc_parity.tsv`.
- **Dimension D (test gaps)**: scanned every src file for any test importing it (basename match across `tests/**/*.{ts,tsx}`). 195 truly untested by import.
- **Dimension E (doc drift)**: read `WOTANN.md`, `README.md`, `AGENTS.md`, `ROADMAP.md`, then verified every counted claim with `find` / `grep -c` / `wc -l`.
- **Dimension F (memory of deferred items)**: read `docs/MASTER_PLAN_V8.md`, `docs/AUDIT_2026_04_26_BRUTAL_v9.md`, `docs/AUDIT_2026_04_25_*.md`, `docs/internal/CLEANUP_PLAN_2026-05-08.md`, `docs/internal/REPO_PORT_AUDIT_2026-05-08.md`. Verified prior ship-blocker list against current source — most CRIT items (SB-NEW-1/3/5) were closed; SB-NEW-2 closed (qwen3.5 hardcode); SB-NEW-7 closed (CANONICAL_FALLBACK now empty defaults); SB-NEW-8 closed (azure/bedrock pricing added).
- **Dimension G (CLAUDE attribution)**: 1 leak in `docs/COMPETITOR_EXTRACTION_LANE8_STRATEGIC.md:713`; zero in source code, zero in commit messages, zero in personality triad.

## Out of Scope (deliberately not flagged)

- "Honest stubs" with QB#3/QB#5 annotations — these are intentional design (`src/middleware/sandbox-audit.ts`, `src/middleware/verifier.ts`, `src/search/adaptive-router.ts:honestStubBackend()`, etc.). Not flagged.
- Style preferences (e.g. naming, single-letter variables in math contexts).
- 4 `// follow-up` annotations in non-public src files (`src/memory/reflector.ts`, `src/middleware/pipeline.ts`, `src/daemon/kairos.ts:497`, `src/acp/stdio.ts:105`) — internal notes, not public-API surface drift.
- Issues in unchanged code unless CRITICAL (per agent contract).
- Deep security audit — defer to **security-reviewer** agent (recommended next step given the bare-`require` pattern would crash before security middleware fires).

