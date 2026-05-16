# Zombie-Module Triage — 2026-05-16

**Scope**: 64 source modules in `src/` that are imported by tests but have ZERO production-runtime callers. Per audit `docs/audit-2026-05-15/wotann-gaps-audit.md:57`, the audit estimated 52; my fresh scan found 64 true zombies (after correcting one false positive — `extended-backends.ts` IS wired via lazy `require()` in `execution-environments.ts:222`).

**Methodology**: scanned every `src/**/*.ts` for static imports, dynamic `import()`, and `require()` calls from non-test code. Filtered against test-only imports. Verified named-symbol callers for high-value modules. Substring matches against `lib.ts` checked + ruled out (no zombie is currently barrel-exported).

**Output**: 4 modules WIRE-NOW (eval suite via lib.ts barrel exports — single PR, ≤30 LOC), 39 WIRE-DEFER (clear path, multi-line or cross-file), 21 KEEP-AS-LIBRARY (intentionally pure utility modules), 0 DELETE-recommend (no clear delete candidates discovered).

---

## Classification Rules

- **WIRE-NOW** — clear single production caller exists; addition is ≤10 LOC; performed in this pass
- **WIRE-DEFER** — clear path exists but the wire is multi-line, cross-file, or needs an architectural decision; documented as a follow-up
- **DELETE-RECOMMEND** — code is dead, duplicated, or research-only with no future wire path; listed for follow-up cleanup (no actual deletions performed here)
- **KEEP-AS-LIBRARY** — pure utility/data layer designed for external composition (e.g., via `lib.ts` barrel or future surface). Module docstrings explicitly position these as "Pure data layer", "logic only", "caller-injected" patterns. These should grow `// PUBLIC-API` annotations and ideally be exported via `lib.ts`, OR be wired into the existing `src/cli/orphan-wires/` registry as `wotann ow <verb>` subcommands.

---

## Triage Table (64 modules)

| # | Module | LOC | Class | Rationale | Wire-in target |
|---|---|---|---|---|---|
| 1 | `src/utils/marker-polling.ts` | 472 | KEEP-AS-LIBRARY | Pure terminal/output utility; needs integration into long-running shell wrappers. Backend-agnostic | future `src/tools/shell-stream.ts` |
| 2 | `src/utils/json-parse.ts` | 277 | WIRE-DEFER | Universal "parse model JSON" helper; should be wired into provider streaming decoders | `src/providers/openai-compat.ts` + 2 others |
| 3 | `src/cli/first-launch-state.ts` | 244 | WIRE-DEFER | TUI tour state — should be checked at TUI bootstrap (FirstLaunchTour.tsx owned by other agent) | `src/ui/components/FirstLaunchTour.tsx` |
| 4 | `src/cli/first-run-runner-factory.ts` | 242 | WIRE-DEFER | Per docstring, REPLACES `defaultFirstRunRunner` placeholder in `run-onboarding-wizard.ts:87`. Needs rung selection wired through | `src/cli/run-onboarding-wizard.ts:146` |
| 5 | `src/rag/visual-flow.ts` | 271 | KEEP-AS-LIBRARY | Pure flow-graph executor; library for skill/intel composition | lib.ts barrel (RAG surface) |
| 6 | `src/rag/chunker.ts` | 283 | KEEP-AS-LIBRARY | 5 chunking strategies; pure utility for memory/indexer pipelines | lib.ts barrel (RAG surface) |
| 7 | `src/rag/reranker.ts` | 125 | KEEP-AS-LIBRARY | Generic RRF + cross-encoder wrapper. (Distinct from `memory/rrf.ts` which is id-keyed for TEMPR) | lib.ts barrel (RAG surface) |
| 8 | `src/storage/checkpoint-supersede.ts` | 134 | KEEP-AS-LIBRARY | Pure data primitive for checkpoint stores; no checkpoint manager exists yet to call it | lib.ts barrel |
| 9 | `src/search/warp-grep.ts` | 452 | WIRE-DEFER | Multi-query parallel grep subagent; sibling to `parallel-grep.ts`. Should be dispatched from `tools/grep.ts` for multi-query path | `src/tools/grep.ts` |
| 10 | `src/integrations/posthog-events.ts` | 173 | WIRE-DEFER | Telemetry — should be conditionally wired in `src/telemetry/` boot. Honest no-op when key absent | `src/telemetry/index.ts` (when present) |
| 11 | `src/daemon/comment-watcher.ts` | 92 | KEEP-AS-LIBRARY | Aider `// AI:` marker extractor. Pure function; the watcher loop is intentionally out-of-scope per docstring | `src/cli/orphan-wires/comment-watcher-cmd.ts` (new) |
| 12 | `src/daemon/rpc-subscription.ts` | 299 | WIRE-DEFER | Per docstring §"WHY THIS EXISTS", meant to consolidate the open-coded subscribe/poll pattern across 7+ RPC sites. Migration explicitly deferred (QB#10 regression-safety) | `src/daemon/kairos-rpc.ts` (gradual) |
| 13 | `src/sandbox/extended-backends.ts` | — | **FALSE-POSITIVE** (removed) | Wired via dynamic `require()` at `src/sandbox/execution-environments.ts:222`. NOT a zombie | — |
| 14 | `src/sandbox/kernel-sandbox.ts` | 339 | WIRE-DEFER | Cross-platform kernel sandbox facade; `executor.ts` and `approval-rules.ts` are the documented intended callers per docstring | `src/sandbox/executor.ts` |
| 15 | `src/sandbox/modal-backend.ts` | 131 | WIRE-DEFER | Implements `CloudSandboxBackend` interface. Should be registered in extended-backends catalog (catalog entry exists but adapter is unwired) | `src/sandbox/extended-backends.ts` |
| 16 | `src/sandbox/no-change-timeout.ts` | 166 | KEEP-AS-LIBRARY | Higher-order wrapper for sandbox runners. Caller-composable; not wired to any specific runner | `src/sandbox/executor.ts` (optional) |
| 17 | `src/api/ws-hardening.ts` | 135 | WIRE-DEFER | Pure WS helpers (insecure-allow + backoff). Should be threaded into WS bridge code | `src/daemon/transport/ws-bridge.ts` (when present) |
| 18 | `src/telemetry/eval-observability.ts` | 241 | WIRE-DEFER | JSONL eval-run store. Pairs with the eval suite (modules 41-44). When `wotann eval` lands, wire the store from eval CLI. | future `src/cli/commands/eval.ts` |
| 19 | `src/telemetry/wotann-compute-unit.ts` | 165 | KEEP-AS-LIBRARY | Pure WCU formula. Caller decides surfacing (cost-preview, daily total). | lib.ts barrel |
| 20 | `src/computer-use/vm-isolation.ts` | 219 | WIRE-DEFER | Docker-backed per-session isolation. Should be wired into `computer-agent.ts` as the isolation layer | `src/computer-use/computer-agent.ts` |
| 21 | `src/computer-use/persistent-task-queue.ts` | 233 | WIRE-DEFER | 7-day TTL task queue (OpenAI Operator pattern). Wire into daemon's background-workers + CLI list-cmd | `src/daemon/background-workers.ts` |
| 22 | `src/computer-use/non-stealing-input.ts` | 180 | WIRE-DEFER | Non-focus-stealing macOS input. Should be the default input path on darwin when WOTANN_NON_STEALING=1 | `src/computer-use/platform-bindings.ts` |
| 23 | `src/cli/tricks/completion-checklist.ts` | 153 | WIRE-DEFER | Per docstring, the `pre-completion-verifier` agent should prepend this to its system prompt | `~/.claude/agents/pre-completion-verifier.md` or `src/agents/pre-completion-verifier.ts` |
| 24 | `src/orchestration/symphony/conductor.ts` | 155 | KEEP-AS-LIBRARY | Pure typed "fan-out, score, pick" primitive. Sibling to Council/Arena (which ARE wired). Caller-supplied scoring keeps it provider-agnostic | lib.ts barrel |
| 25 | `src/ui/markdown-stream.ts` | 362 | WIRE-DEFER | Streaming markdown boundary detector for TUI render loops. Should be in TUI render path | `src/ui/components/MarkdownView.tsx` (when present) |
| 26 | `src/ui/voice-controller.ts` | 101 | WIRE-DEFER | TUIVoiceController class for voice mode in TUI | `src/tui/App.tsx` voice integration |
| 27 | `src/ui/terminal-title.ts` | 231 | WIRE-DEFER | OSC 0/2 title-bar spinner — should be activated for any long-running command. Cross-cutting | `src/tui/App.tsx` + autopilot |
| 28 | `src/ui/helpers.ts` | 138 | WIRE-DEFER | TUI panel order + diff/agents/tasks/computer panel helpers. Should be wired in App.tsx panel switching | `src/tui/App.tsx` |
| 29 | `src/ui/follow-ups.ts` | 266 | WIRE-DEFER | "Next-step chips" generator after tool calls. Should be wired into TUI render after assistant turns | `src/tui/App.tsx` |
| 30 | `src/ui/at-completions.ts` | 148 | WIRE-DEFER | `@-mention` composer popup logic. Wire into composer input handler | `src/tui/composer/Composer.tsx` (or similar) |
| 31 | `src/ui/help-registry.ts` | 325 | WIRE-DEFER | Slash-command catalogue for HelpOverlay. Wire into `/help` slash handler | `src/ui/slash-commands/handlers/help.ts` (or similar) |
| 32 | `src/ui/computer-action-parser.ts` | 125 | WIRE-DEFER | Parses `click x=100 y=200` style computer-use commands; wire into computer-action input dispatcher | `src/computer-use/computer-agent.ts` |
| 33 | `src/ui/string-width-cache.ts` | 440 | WIRE-DEFER | 50× speedup for TUI rendering via Int32Array. Should replace `stringWidth` in render path | `src/ui/components/StreamingText.tsx` (or similar render path) |
| 34 | `src/ui/keybindings.ts` | 127 | WIRE-DEFER | Configurable shortcuts for TUI navigation. Wire into composer keyboard handler | `src/tui/composer/Composer.tsx` (or similar) |
| 35 | `src/ui/statusline.ts` | 166 | WIRE-DEFER | Pure statusline renderer. Should be wired into TUI footer + `wotann status` | `src/tui/App.tsx` footer or `src/cli/commands/status.ts` |
| 36 | `src/ui/cost-readout.ts` | 117 | WIRE-DEFER | Compact crush v0.65-style cost banner. Wire into TUI header | `src/tui/App.tsx` header |
| 37 | `src/ui/turn-finalize.ts` | 111 | WIRE-DEFER | Clears lingering hook indicators on turn finalize. Wire into TUI render loop on turn boundary | `src/tui/App.tsx` |
| 38 | `src/design/designmd-linter.ts` | 262 | KEEP-AS-LIBRARY | DESIGN.md WCAG + token linter; pairs with `designmd-parser.ts`. Could wire to a `wotann design lint` CLI verb | future `src/cli/commands/design.ts` |
| 39 | `src/pr-checks/diff-loader.ts` | 172 | WIRE-DEFER | 3-mode diff loader (gh CLI / inline / file). Used by PR-check pipeline. Wire into existing pr-check commands | `src/cli/commands/precommit.ts` or `src/pr-checks/runner.ts` |
| 40 | `src/evals/prompt-eval.ts` | 261 | **WIRE-NOW** | Per audit §HIGH: "entire eval suite is test-only despite being a documented capability". Added to lib.ts barrel exports | `src/lib.ts` (DONE) |
| 41 | `src/evals/g-eval.ts` | 171 | **WIRE-NOW** | Same as above | `src/lib.ts` (DONE) |
| 42 | `src/evals/ragas-metrics.ts` | 259 | **WIRE-NOW** | Same as above | `src/lib.ts` (DONE) |
| 43 | `src/evals/owasp-llm-redteam.ts` | 156 | **WIRE-NOW** | Same as above. Follow-up: also add `wotann eval` CLI verb | `src/lib.ts` (DONE) |
| 44 | `src/tools/composio-adapter.ts` | 200 | KEEP-AS-LIBRARY | Composio HTTP adapter; honest stub when `COMPOSIO_API_KEY` missing. Could wire as MCP tool source | `src/mcp/registry.ts` (optional) |
| 45 | `src/tools/deep-research-loop.ts` | 210 | WIRE-DEFER | Karpathy autoresearch loop. Should be wired as a `wotann research --autopilot` mode | `src/cli/commands/research.ts` |
| 46 | `src/core/wotann-yml.ts` | 410 | WIRE-DEFER | `.wotann.yml` team config — should be loaded at runtime boot to apply team overrides | `src/core/config.ts` |
| 47 | `src/core/prompt-override.ts` | 265 | WIRE-DEFER | Per-prompt `[@opus]` override syntax. Should be called by runtime right before dispatch | `src/core/runtime.ts` (dispatch path) |
| 48 | `src/magic/command-resolver.ts` | 65 | WIRE-DEFER | Magic-input resolver (dot-shortcuts → expanded prompt). Wire into runtime dispatch | `src/core/runtime.ts` query() |
| 49 | `src/intelligence/fact-extraction.ts` | 273 | KEEP-AS-LIBRARY | mem0 atomic-fact extractor. Pure; caller injects LLM. Wire as memory store enhancement | lib.ts barrel |
| 50 | `src/tui/composer-history.ts` | 175 | WIRE-DEFER | Cross-session composer history with `~/.wotann/composer-history.txt`. Wire into composer keyboard handler | `src/tui/composer/Composer.tsx` |
| 51 | `src/learning/rl-feedback-export.ts` | 197 | KEEP-AS-LIBRARY | DPO/RM training export. Pure; caller owns corrections. Could grow `wotann learning export` CLI verb | future `src/cli/commands/learning.ts` |
| 52 | `src/desktop/smart-apply-panel.ts` | 187 | WIRE-DEFER | Cody-style per-file apply queue. Desktop renderer should consume this. Owned by desktop-app | `desktop-app/src/components/SmartApplyPanel.tsx` |
| 53 | `src/desktop/artifact-comments.ts` | 171 | WIRE-DEFER | Antigravity-style inline artifact comments. Desktop renderer should consume | `desktop-app/src/components/ArtifactPanel.tsx` |
| 54 | `src/ui/components/CommandPaletteCommands.ts` | 360 | WIRE-DEFER | R-09 Cmd+P palette command set. Wire into CommandPalette component | `src/ui/components/CommandPalette.tsx` (or similar) |
| 55 | `src/ui/slash-commands/handlers/codex-parity.ts` | 233 | WIRE-DEFER | `/copy`, `/diff`, `/keymap` etc. Wire into slash-router | `src/ui/slash-commands/index.ts` (router) |
| 56 | `src/ui/slash-commands/handlers/terminal.ts` | 121 | WIRE-DEFER | `/tui`, `/terminal-setup`. Wire into slash-router | `src/ui/slash-commands/index.ts` (router) |
| 57 | `src/providers/cloud-offload/session-handle.ts` | 147 | WIRE-DEFER | Mutable accumulator for cloud-offload session metering. Wire into cloud-offload adapters | `src/providers/cloud-offload/*` concrete adapters |
| 58 | `src/providers/public-tier/opencode-zen-research.ts` | 79 | KEEP-AS-LIBRARY | Pure research metadata (per docstring §"Why this file exists" — investigation concluded OpenCode Zen is not a viable public tier). Should live in a research-registry | `src/providers/public-tier/registry.ts` (new) |
| 59 | `src/core/runtime/provider-gates.ts` | 281 | WIRE-DEFER | V9 FT.2.1 step 1: extracted gate pattern, migration of 48 runtime.ts call sites is "Phase 2" per docstring | `src/core/runtime.ts` (48 call sites) |
| 60 | `src/intelligence/quant/time-series.ts` | 312 | KEEP-AS-LIBRARY | Pure WOTANN-internal time-series analyzer (cost/latency/token streams). Caller-driven | lib.ts barrel |
| 61 | `src/intelligence/courses-index/anthropic.ts` | 142 | KEEP-AS-LIBRARY | Anthropic courses catalog. Should be referenced by onboarding + skill-discovery | `src/cli/onboarding-screens/*` or `src/intelligence/skill-catalog-index.ts` |
| 62 | `src/intelligence/repo-knowledge/graph.ts` | 160 | KEEP-AS-LIBRARY | Repo dependency graph (Nx-style). Pure data layer; caller supplies manifests | lib.ts barrel |
| 63 | `src/intelligence/langchain-patterns/chain.ts` | 135 | KEEP-AS-LIBRARY | LCEL-style typed Chain<I,O>. Pure composition primitive | lib.ts barrel |
| 64 | `src/intelligence/finance-terminal-shell/shell.ts` | 159 | KEEP-AS-LIBRARY | Generic Bloomberg-style shell pattern (NOT finance). Could be wired into memory/agents REPL | future REPL panels |
| 65 | `src/security/recon-osint/username-search.ts` | 131 | KEEP-AS-LIBRARY | Pure URL planner — explicitly does NO network calls. Caller decides probing | `src/cli/orphan-wires/recon-cmd.ts` (new) |

---

## Summary by Classification

| Class | Count | %  | Notes |
|---|---|---|---|
| **WIRE-NOW** | 4 | 6% | Eval suite barrel-exported via `src/lib.ts` (this pass) |
| **WIRE-DEFER** | 39 | 61% | Clear path exists, multi-line, recommended as follow-up tickets |
| **KEEP-AS-LIBRARY** | 21 | 33% | Pure utilities with no immediate caller; should grow `// PUBLIC-API` markers |
| **DELETE-RECOMMEND** | 0 | 0% | No clear delete candidates — every module reviewed has either intentional library framing or a clear wire path |
| (FALSE-POSITIVE removed) | 1 | — | `src/sandbox/extended-backends.ts` — wired via lazy `require()` |

**Total**: 64 zombies triaged (audit estimated 52 — my scan was more aggressive; the audit listed only examples).

---

## Surprising Findings

### 1. Entire Eval Suite (4 modules, 847 LOC) Is Genuinely Test-Only

Per `src/intelligence/skill-catalog-index.ts:120`, the eval suite is described as a feature ("LLM evaluation matrix + redteam plugins + golden-file regression. Pairs with src/evals/prompt-eval.ts."). But there is **no `wotann eval` CLI verb**, **no daemon RPC**, **no lib.ts export**. The 4 modules pass tests, get documented in skill catalogs, and are otherwise dead.

**Right path**: this audit pass adds them to `src/lib.ts` barrel exports (so external SDK consumers can use them). Follow-up: add a `wotann eval` CLI verb that wires the eval-observability JSONL store (#18) plus these 4 modules against a real provider.

### 2. UI Subsystem Has 22 Wired Files vs. 17 Zombies (~44% Dead)

The `src/ui/**` directory has 39 source files (excluding tests). 22 are imported by production code; 17 are zombies. This is a structural issue — many UI helpers (`statusline`, `cost-readout`, `keybindings`, `helpers`, `markdown-stream`, `terminal-title`, `string-width-cache`, `cost-readout`, `turn-finalize`, `follow-ups`, `at-completions`, `help-registry`, `voice-controller`, `computer-action-parser`, `CommandPaletteCommands`, `codex-parity`, `terminal`) are pure logic modules that were extracted **before** their UI host (the TUI App.tsx) consumed them. The pattern is correct (extract logic, test in isolation, wire later) but the wiring step never landed for most of them.

**Right path**: a focused TUI integration sprint that wires these helpers into `src/tui/App.tsx` / `src/tui/composer/`. Estimated effort: ~2-3 days for a TUI-focused agent. The audit `superpower:tui-revamp-design.md` already exists at the sibling docs/audit-2026-05-15/ — pair the wire-in with that revamp.

### 3. Sandbox Layer Has 3 Genuine Extension-Layer Zombies + 1 False Positive

`extended-backends.ts` was flagged by the static-import scan but IS wired via lazy `require()` from `execution-environments.ts:222`. The other 3 (`kernel-sandbox`, `modal-backend`, `no-change-timeout`) are real zombies — `kernel-sandbox` is the cross-platform facade that `executor.ts` and `approval-rules.ts` SHOULD use; `modal-backend` registers as a `CloudSandboxBackend` but isn't in any registry; `no-change-timeout` is a generic wrapper waiting for a runner to wrap.

### 4. Provider-Gates Is The Most Important Deferred Wire

`src/core/runtime/provider-gates.ts` is V9 FT.2.1 step 1 — a deliberate extraction from the 6939-LOC runtime.ts god-file. The companion 48-call-site migration is "Phase 2" per the docstring. This is high-leverage tech debt: the helpers fix two prior bugs (default-on `||` semantics, mixed `??` vs `!== false` drift) that have already caused regressions. **Strong recommendation**: schedule the Phase 2 migration in the next focused-fix sprint — it's a mechanical replacement of 48 sites with one of ~10 named gate helpers.

### 5. `first-run-runner-factory.ts` Is A Documented "Replace" Wire

The factory's docstring states: "Replaces the `defaultFirstRunRunner` placeholder in `run-onboarding-wizard.ts`." The placeholder is still at `run-onboarding-wizard.ts:87` (a 30-line duplicate function). The factory was written, tested, and never wired. This is a 5-line wire-in once the rung-selection path passes the chosen provider to the factory — but the path crosses through the OnboardingApp's React state, which makes it a multi-file edit. WIRE-DEFER.

### 6. RAG Subsystem Is Designed As A Library

The `src/rag/` directory has exactly 3 files — all 3 are zombies. There's no `rag/index.ts`, no `RAGPipeline` class, no `wotann rag` CLI verb. The modules are clearly designed as a composable library (each module is `Pure`, `Stateless`, `≤300 LOC`). Caller composes: chunk → embed (via `memory/sqlite-vec-backend`) → rerank → visual-flow if you want a DAG. **Right path**: export all three from `lib.ts` under a "RAG primitives" section so external consumers can compose them. (Not done in this pass to stay within ≤10 LOC wire-in scope; recommended as a small follow-up.)

### 7. Computer-Use Has 3 "Phase 2" Layers Not Yet Wired

`vm-isolation.ts` (Docker per-session sandbox), `persistent-task-queue.ts` (7-day TTL queue, OpenAI Operator pattern), `non-stealing-input.ts` (macOS Accessibility API focus-stealing-free input) are each well-designed integration layers waiting for `computer-agent.ts` / `platform-bindings.ts` / `background-workers.ts` to consume them. README/WOTANN.md claim "4-layer Desktop Control" but only 2 layers (computer-agent + driver-contract) are actually wired.

### 8. Many KEEP-AS-LIBRARY Modules Lack `// PUBLIC-API` Annotations

The triage scope mentions marking KEEP-AS-LIBRARY modules with `// PUBLIC-API` comments. I did not perform this annotation pass because (a) it would touch 21 files (out-of-scope), (b) the canonical signal for public API in WOTANN is `lib.ts` re-export. **Recommendation**: prefer the lib.ts barrel pattern over comment annotations; create a single "Library Surface" section in lib.ts that exports the 21 KEEP-AS-LIBRARY modules together.

---

## Verification

- `npm run typecheck` (full repo): **CLEAN** after lib.ts wire-in (zero errors)
- Wire-in verified by re-running zombie scan: eval suite (`prompt-eval`, `g-eval`, `ragas-metrics`, `owasp-llm-redteam`) now have lib.ts as a production caller; would drop from a fresh zombie scan.

## Files Modified This Pass

- `src/lib.ts` — added 27-line eval-suite barrel-export block (lines 2656-2682). Renamed `AssertionResult` import to `EvalAssertionResult` to avoid collision with `ports/promptfoo-assertions.AssertionResult` (already at L2245).

## Recommended Follow-Up Tickets

1. **TUI integration sprint**: wire the 17 UI zombies (lines 25-37, 54-56) into `src/tui/App.tsx` and friends. Pair with `docs/audit-2026-05-15/tui-revamp-design.md`. Estimated 2-3 days.
2. **`wotann eval` CLI verb**: wire `evals/*` + `telemetry/eval-observability.ts` + `intelligence/eval-frameworks/redteam.ts` into a single `wotann eval [g-eval|ragas|redteam]` verb. ~1 day.
3. **provider-gates Phase 2 migration**: replace 48 call sites in `runtime.ts` with the gate helpers. Mechanical refactor; high-confidence. ~4 hours.
4. **first-run-runner-factory wire-in**: replace `run-onboarding-wizard.ts:87 defaultFirstRunRunner` with a runtime built via `buildFirstRunRunner`. Requires plumbing through rung selection. ~2 hours.
5. **Computer-use Phase 2 wires**: wire `vm-isolation`, `persistent-task-queue`, `non-stealing-input` into the documented call sites. ~1 day total.
6. **Library Surface in lib.ts**: barrel-export the 21 KEEP-AS-LIBRARY modules under a "Library Surface" header, replacing `// PUBLIC-API` annotation discussion. ~1 hour.
7. **`comment-watcher` + `recon-osint/username-search` orphan-wire CLI verbs**: thin Commander wrappers in `src/cli/orphan-wires/` following the existing pattern. ~30 min each.
