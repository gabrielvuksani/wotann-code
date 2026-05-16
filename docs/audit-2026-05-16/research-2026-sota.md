# WOTANN 2026 SOTA Research — Audit 2026-05-16

**Researcher:** Claude Opus 4.7 [1M] (Anthropic SDK, autonomous mode)
**Scope:** Identify concrete 2026 SOTA capabilities WOTANN should adopt
**Method:** Parallel WebSearch on 25+ dimensions, cross-referenced against actual WOTANN tree (`src/`, 2168 files)
**Time-cap:** 2 hours (held)

---

## TL;DR — Brutal Honesty

WOTANN already has remarkable depth — **most** of the headline 2026 patterns are present in some form:
- 4-tier computer-use (UI-TARS parser, perception engine, virtual cursor pool) — present
- Hash-anchored editing (`tools/hashline-edits.ts`, `hash-anchored-edit.ts`) — present
- Bi-temporal edges (`memory/bi-temporal-edges.ts`) — Graphiti-style — present
- Two-phase memory consolidator (`memory/two-phase-consolidator.ts`) — sleep-cycle DNA present
- Speculative execution (`orchestration/speculative-execution.ts`) — present (DIFFERENT from speculative DECODING)
- Semantic cache (`memory/semantic-cache.ts`) — present
- Multi-tier memory, episodic, atomic, palace, omega-layers — present
- Adversarial / red-blue testing, ELO tournaments, generator-critic loops — present

What is **genuinely missing or under-built** (validated by `grep`):

1. **Anthropic Task Budgets** (`task-budgets-2026-03-13` beta) — no `task_budget` integration
2. **Tool Search Tool** (`tool_search_tool_*`) + `defer_loading:true` — no integration
3. **Programmatic Tool Calling** (`code_execution_20260120`) — no integration
4. **Outcomes / rubric-grader** — present middleware lacks the structural separation Anthropic's pattern requires (distinct grader agent + rubric DSL + iteration loop)
5. **Adaptive Thinking explicit auto-interleave wiring** — present but not surfaced as first-class flag per call
6. **1-hour cache TTL + 4-breakpoint sliding layout** — partial (`prompt-cache-warmup.ts` exists), not the canonical Bp1+Bp2 sliding pair / Bp3 round-update / Bp4 immutable layout
7. **Voyager-style code skill library with auto-promotion from successful trajectories** — skills present, but agents do not write new skills back to disk after success
8. **Apex2-style "intelligence gathering" before execution** — 2-episode pattern (parallel intel → synthesis → execute) is the new SOTA harness pattern (64.50% Terminal-Bench), not in WOTANN
9. **Surfer-H-style 3-role Policy/Localizer/Validator** in browser layer — WOTANN browser has atomic-actions + perception but not the canonical PLV decomposition
10. **Hibernating/forking sandboxes** (Sprites.dev pattern: 300ms checkpoint, copy-on-write, fork for parallel branches) — `sandbox/` has docker/fly/modal but no snapshot/fork primitive

---

## 1. Top 10 Must-Add Capabilities (ranked by impact × ease)

| # | Capability | Impact | Effort | Why now | Source |
|---|---|---|---|---|---|
| 1 | **Anthropic Task Budgets integration** | High | S | Single API flag + server-side countdown solves agent-loop runaway spend; 6.6pt SWE-Bench Pro lift on Opus 4.7 attributable in part | [Task budgets docs](https://platform.claude.com/docs/en/build-with-claude/task-budgets) |
| 2 | **Tool Search Tool + `defer_loading`** | High | S | 85% token reduction on 50+ tool catalogs; accuracy degrades sharply >30-50 tools without it; WOTANN has 22 hook events + 308 skills - PRIME use case | [Anthropic advanced tool use](https://www.anthropic.com/engineering/advanced-tool-use) |
| 3 | **Programmatic Tool Calling (code_execution_20260120)** | High | M | Lets Claude write Python that orchestrates many tool calls in one sandboxed turn — Anthropic's #1 cost-reduction pattern on BrowseComp; required for `code_execution_20260120` | [Programmatic tool calling](https://platform.claude.com/docs/en/agents-and-tools/tool-use/programmatic-tool-calling) |
| 4 | **Apex2 2-episode parallel intelligence pattern** | High | M | Current Terminal-Bench #1 (64.50% vs 50% Sonnet 4.5 alone). Pattern is: Episode 1 = parallel exploratory probes (Docker sandbox + web search + LSP) → synthesis → Episode 2 = execution with synthesized strategy. WOTANN has parallel coordination but not the 2-episode synthesis-first contract | [Apex2 GitHub](https://github.com/heartyguy/Apex2-Terminal-Bench-Agent) |
| 5 | **Canonical 4-breakpoint sliding cache layout + 1h TTL** | High | S | Anthropic changed default TTL from 1h→5min in March 2026 — most caches are now silently broken. Bp1+Bp2 sliding (per-turn), Bp3 per-round, Bp4 immutable tools/system @ 1h TTL is the documented SOTA. Claude Code itself hits 92% cache rate / 81% cost reduction with this | [Anthropic prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) |
| 6 | **Outcomes-style rubric grader agent** | High | M | Anthropic's most-cited 2026 pattern: separate grader, separate context, per-criterion breakdown, iteration loop. +10pt success rate on hard tasks, +10.1% docx/pptx quality, no model change. WOTANN has verifier but not rubric-driven + iteration | [Outcomes feature](https://platform.claude.com/docs/en/managed-agents/define-outcomes) |
| 7 | **Voyager skill auto-promotion** | Med | M | After every successful trajectory, distill the working code/sequence into a versioned skill under `skills/`. Voyager: 3.3× more items discovered vs prior SOTA from this alone. WOTANN has `self-crystallization.ts` and `skill-compositor.ts` — wire them to fire post-success automatically | [Voyager paper](https://voyager.minedojo.org/) |
| 8 | **Hibernating + forking sandboxes** | Med | M | Sprites.dev / CodeSandbox / Vercel Sandbox pattern: 300ms checkpoint, fork for parallel branches. Lets WOTANN run N hypotheses against the same VM state — natural fit for `orchestration/squads.ts` and tree-search debugging | [Sprites + CodeSandbox](https://www.softwareseni.com/e2b-daytona-modal-and-sprites-dev-choosing-the-right-ai-agent-sandbox-platform/) |
| 9 | **Surfer-H Policy/Localizer/Validator role split in browser** | Med | M | 92.2% WebVoyager (vs 89% Browser-Use, 85.8% Skyvern) — the new browser SOTA pattern. The 3-role split is composable with WOTANN's existing perception engine; Holo1 7B is open-weights and runs on a single GPU | [Surfer-H + Holo1](https://huggingface.co/blog/Hcompany/holo1) |
| 10 | **Hot Path + Cold Path memory dual-layer + memory consolidation dreaming** | Med | M | Emerging 2026 standard. WOTANN has all the pieces (`hot` retrieval, episodic, atomic, two-phase consolidator) but no explicit Hot/Cold path coordinator that runs after each agent turn. Anthropic's "dreaming" research preview confirms the pattern at frontier | [Dreaming](https://www.anthropic.com/news/claude-managed-agents) |

---

## 2. Per-Dimension Findings

### 2.1 Benchmarks driving 2026 harness research

**Terminal-Bench 2.0** (89 tasks, frontier <65%)
- Leaderboard: Codex / GPT-5.5 at **82%** (Dec 2025); Claude Sonnet 4.5 = 50.0%; MiniMax M2.1 = 47.9%
- **Apex2 SOTA: 64.50% ± 1.77** built on Sonnet 4.5 (so harness alone gives **+14.5pt** over raw model) — built in a weekend, **reduced system complexity by 90%** vs prior winners ([Apex2](https://github.com/heartyguy/Apex2-Terminal-Bench-Agent))
- Winning techniques: (a) parallel intel gathering, NOT parallel attempts; (b) multi-round web search via Google AI Overview; (c) 2-episode structure (probe → synthesize → execute); (d) risk-assessment of "high-consequence operations" before run

**SWE-Bench Verified / Pro**
- **Verified is dying** (OpenAI Feb 2026 audit found 59.4% of hardest tasks have tests that don't catch the intended bug; gold patches leaking verbatim from frontier models). OpenAI stopped reporting it. ([CodeSOTA explained](https://www.codesota.com/guides/swe-bench-explained))
- **SWE-Bench Pro** is the successor: Claude Mythos = 77.8%, Opus 4.7 = 64.3%, GPT-5.4 = 59.1%
- **Harness > Model** is now consensus: same model swings 10-20 pts based on scaffold; **agent systems consistently score 5-15 pts higher than the same base model on SEAL** ([Morphllm SWE-bench Pro](https://www.morphllm.com/swe-bench-pro))
- WOTANN action: keep tracking SWE-Bench Pro, drop Verified from internal dashboard

**GAIA / AgentBench / HumanEval+**
- 2026 Berkeley RDI: 8 major agent benchmarks (SWE-bench Verified, Terminal-Bench, WebArena, OSWorld, GAIA) could be exploited to near-100% via prompt-injectable LLM judges, leaked refs, and unsanitized code evaluation. A 10-line `conftest.py` made every SWE-bench test report passing ([Marc0 dev](https://www.marc0.dev/en/leaderboard))
- Implication for WOTANN: any benchmark we publish needs cryptographic verifier signatures and sandboxed grading. WOTANN's `verification/judge-adapter.ts` and `evals/` should be hardened against grader injection.

### 2.2 Claude 2026 capabilities (NEW WOTANN should expose)

| Feature | Status in WOTANN | Recommendation |
|---|---|---|
| **Adaptive thinking** (`thinking.type: "adaptive"`) | Partial via `extended-thinking.ts` | Make it the **default** for Opus 4.6+/Sonnet 4.6+; deprecate explicit budget_tokens path |
| **Interleaved thinking auto-enable** | Partial | When `adaptive` is set on Opus 4.7, interleaved is automatic — verify our header passthrough doesn't suppress it |
| **Task budgets** (`task-budgets-2026-03-13`) | **MISSING** | Add `OutputConfig.task_budget` to provider call params; expose via WOTANN CLI flag `--budget=300000` |
| **Tool Search Tool** (`tool_search_tool_regex_20251119` / `_bm25_20251119`) | **MISSING** | WOTANN has 308 skills + 22 hooks + dozens of tools — exactly the >50-tool regime where Anthropic says accuracy collapses. **Highest leverage win.** |
| **Programmatic Tool Calling** | **MISSING** | Required for tasks that touch large data — pair with our `tools/workspace-pack.ts` for analytics |
| **High-res vision (3.75MP)** on Opus 4.7 | Partial | Audit `computer-use/coordinate-scaling.ts` — Opus 4.7 coordinates are **1:1 with actual pixels**, no scale-factor math needed anymore |
| **xhigh effort level** on Opus 4.7 | Partial via `effort-cascade.ts` | Add `xhigh` to the cascade ladder; default for `karpathy-principles.ts` invocations |
| **Context compaction (beta)** | Partial via `middleware/folded-context.ts` | Anthropic now ships server-side compaction with `stop_reason:"compaction"` event + `PreCompact` hook. Hook our `compact-snapshot.ts` to the API event instead of our own threshold |
| **Speed option** (Sonnet/Opus 4.6 `speed:"fast"`) — 2.5× faster | Partial | Wire to `model-router.ts` for latency-sensitive TUI streaming |
| **Files API + Batch API (300k output)** | Unknown | Verify `providers/anthropic-adapter.ts` carries `output-300k-2026-03-24` beta header for batch jobs |
| **Sampling param removal on Opus 4.7** | Risk | Audit calls that set `temperature`/`top_p`/`top_k` — they now 400 on 4.7. Also prefill returns 400. |
| **New tokenizer (~35% more tokens)** | Risk | Update token-budget heuristics — Opus 4.7 burns ~35% more tokens than Opus 4.6 for the same text |

Sources: [What's new in Opus 4.7](https://platform.claude.com/docs/en/about-claude/models/whats-new-claude-4-7), [Adaptive thinking](https://platform.claude.com/docs/en/build-with-claude/adaptive-thinking), [Task budgets](https://platform.claude.com/docs/en/build-with-claude/task-budgets), [Advanced tool use](https://www.anthropic.com/engineering/advanced-tool-use), [Code execution](https://platform.claude.com/docs/en/agents-and-tools/tool-use/code-execution-tool)

### 2.3 Memory architectures

| System | Best-in-class for | WOTANN already has |
|---|---|---|
| **Mem0** | Drop-in personalization; 49% LongMemEval; April 2026 token-efficient algorithm | `mem0-add-only.ts` — present |
| **Letta / MemGPT** | Long-horizon autonomous agents; full runtime with virtual-memory analogy | Partial via `omega-layers.ts`, `multi-tier.ts` |
| **Zep / Graphiti** | Temporal knowledge graph; bi-temporal validity windows; 300ms P95 retrieval | `bi-temporal-edges.ts`, `temporal-memory.ts` — present, but no Graphiti-compatible export |
| **Anthropic Dreaming** | Scheduled offline consolidation; 24h or 5-session threshold | `two-phase-consolidator.ts` — present but not scheduled |
| **Hot/Cold dual-layer** (emerging standard) | Recent-N + summarized graph + external store + coordinator post-each-turn | All pieces present, no explicit coordinator |

**Gap:** WOTANN has 8-layer memory **architecture** but lacks the **operational dance** of Hot/Cold coordinator that runs after every turn. The coordinator decides: (a) what stays in hot path; (b) what gets summarized; (c) what gets pushed to graph; (d) what triggers a dream cycle. This is the orchestration layer — not a new store.

**Recommendation:** Build `memory/dual-path-coordinator.ts` that runs as a post-turn middleware, taking the new exchange + existing hot path + recent decisions and deciding what survives.

Sources: [State of AI Agent Memory 2026](https://mem0.ai/blog/state-of-ai-agent-memory-2026), [Graphiti](https://github.com/getzep/graphiti), [Dreaming](https://venturebeat.com/technology/anthropic-introduces-dreaming-a-system-that-lets-ai-agents-learn-from-their-own-mistakes)

### 2.4 Computer use & browser automation

| System | SOTA / Use case | Status |
|---|---|---|
| **Anthropic Computer Use** | 72.5% OSWorld (Sonnet 4.6, near-human) | WOTANN has 4-layer computer-use, but coordinate-scaling.ts assumes pre-Opus-4.7 math |
| **UI-TARS-2** (ByteDance, open) | 47.5% OSWorld, 73.3% AndroidWorld, 88.2% Online-Mind2Web | WOTANN has UI-TARS action parser, but not the model itself wired as a provider |
| **Browser-Use** | 89.1% WebVoyager (Python, ~$0.07/10-step) | Not integrated |
| **Skyvern** | 85.8% WebVoyager, vision-first, 2FA/CAPTCHA built-in | Not integrated |
| **Stagehand** | DOM-driven TS, act/extract/observe primitives, auto-cache | Not integrated |
| **Surfer-H + Holo1** | **92.2% WebVoyager @ $0.13/task** (open-weights, current SOTA) | Not integrated — **biggest gap** |
| **Surfer 2** | 97.1% WebVoyager (H Company, late 2026) | Not integrated |

**Pattern winner:** **Hybrid is consensus.** DOM-driven primary (Playwright/Claude or Stagehand) for the 80%, vision-driven fallback (Surfer-H + Holo1 or Anthropic Computer Use) for the 20% that needs it. DOM is 12-17pts more reliable on common tasks; vision-only stacks unlock canvas apps and broken-accessibility portals.

**Apply at WOTANN:** `src/browser/atomic-actions.ts` should become a hybrid driver that:
1. Tries DOM-first (already does)
2. Falls back to Holo1-7B vision when DOM is ambiguous (NEW)
3. Validates via screenshot diff after every action (Surfer-H "Validator" role — WOTANN has `verification/strategies/`)

Sources: [Surfer-H](https://huggingface.co/blog/Hcompany/holo1), [UI-TARS-2](https://github.com/bytedance/UI-TARS-desktop), [Browser tools framework wars](https://dev.to/stevengonsalvez/browser-tools-for-ai-agents-part-2-the-framework-wars-browser-use-stagehand-skyvern-4gn), [Anthropic computer use OSWorld](https://www.anthropic.com/news/claude-sonnet-4-6)

### 2.5 Sandbox execution

| Platform | Strength | Cold start | Isolation |
|---|---|---|---|
| **Daytona** | Docker containers, hot pools, snapshots | sub-90ms (27ms optimized) | Containers + optional Kata/Sysbox |
| **E2B** | Firecracker microVMs, 88% Fortune 100 use it | ~150ms | Firecracker per-sandbox kernel |
| **Modal** | Only one with GPU in sandbox | varies | gVisor syscall interception |
| **Vercel Sandbox** | Bursty, I/O-heavy; integrates with Vercel AI Cloud | varies | Firecracker |
| **CodeSandbox (Together AI)** | Hibernation + live VM cloning via copy-on-write | sub-second resume | Firecracker |
| **Sprites.dev** (new Jan 2026) | **300ms checkpoint + rollback, TRIM-friendly billing, fork sandbox for parallel branches** | varies | Firecracker |

**WOTANN status:** has `sandbox/docker-backend.ts`, `flyio-backend.ts`, `modal-backend.ts`, `kernel-sandbox.ts` — but **no snapshot/fork primitive**.

**Why fork matters for WOTANN:**
- `orchestration/squads.ts` could fork a single VM into N parallel branches with shared state
- `agent-teams:team-debug` parallel hypothesis testing could explore N approaches in the SAME warm environment
- `orchestration/speculative-execution.ts` could speculatively try fix A, snapshot, then try fix B from same state

**Recommendation:** Add `sandbox/snapshot-fork.ts` abstraction that maps to: Firecracker memory snapshot (E2B/CodeSandbox), Daytona warm pool clone, Modal fork API. Single interface, multi-provider backing.

Sources: [Daytona vs E2B vs Modal vs Vercel](https://www.startuphub.ai/ai-news/artificial-intelligence/2026/daytona-vs-e2b-vs-modal-vs-vercel-sandbox-2026), [SoftwareSeni sandbox comparison](https://www.softwareseni.com/e2b-daytona-modal-and-sprites-dev-choosing-the-right-ai-agent-sandbox-platform/)

### 2.6 Agent patterns

| Pattern | Year/Source | WOTANN status |
|---|---|---|
| **CodeAct** | NeurIPS 2024 — Python > JSON tool calls (+20% success, -30% turns) | `orchestration/code-mode.ts` exists — verify it implements Python-as-action |
| **Voyager** | NeurIPS 2023, Stanford CS329A 2026 — auto-curriculum + skill library + iterative prompting | `intelligence/self-crystallization.ts` + `skills/skill-compositor.ts` exist but **don't auto-write new skills back to disk after success** — MISSING the loop close |
| **Reflexion** | NeurIPS 2023 + 2025-2026 maturity — verbal RL via episodic memory of past failures | `intelligence/karpathy-principles.ts`, `orchestration/dual-persona-reviewer.ts` — present in spirit |
| **Self-Refine** | Generator → critic → refiner | `orchestration/critic-rerank.ts`, `intelligence/auto-reviewer.ts` — present |
| **LATS** (Language Agent Tree Search) | 2024 — MCTS + reflection | `/tree-search` skill exists; WOTANN has `orchestration/elo-tournament.ts` |
| **Apex2 2-episode** | **2026 — current Terminal-Bench #1** | **MISSING** — parallel intel gathering separate from execution |
| **Process Reward Models** (PRM) | 2024-2026 explosion (GenPRM, ThinkPRM, VisualPRM, AgentPRM WWW 2026) | WOTANN has `intelligence/critic-model.ts`, `intelligence/trajectory-scorer.ts`, `intelligence/multi-patch-voter.ts` — partial PRM-flavored; not a true step-by-step PRM verifier |
| **Tool Use Examples** (Anthropic 2025) | 72% → 90% accuracy on complex parameter handling | Likely partial via `skills/tool-rules-parser.ts` — needs explicit "tool_use_example" field per skill |

**Top concrete add:** Implement Apex2's "Episode 1 = parallel intel, Episode 2 = execution" as a new orchestration primitive. It composes with WOTANN's existing `parallel-coordinator.ts` and `phased-executor.ts` but adds the canonical **synthesis** step between them. The win came from synthesis discipline, not parallelism — that's the lesson.

Sources: [Apex2 architecture](https://github.com/heartyguy/Apex2-Terminal-Bench-Agent), [CodeAct paper](https://machinelearning.apple.com/research/codeact), [Voyager paper](https://voyager.minedojo.org/), [Reflexion paper](https://arxiv.org/abs/2303.11366), [GenPRM](https://arxiv.org/abs/2504.00891), [Anthropic advanced tool use](https://www.anthropic.com/engineering/advanced-tool-use)

### 2.7 Code editing patterns

| Pattern | SOTA | WOTANN status |
|---|---|---|
| **Cursor Apply Model** (specialized 70B speculative-edits at >1000 tok/s, 13× speedup) | 92% Stagehand benchmark | Not integrated — would need Cursor API or local fast-apply model |
| **Aider EditBlock / search-replace** | 78% pass-rate, 40-60% lower cost | Partial via `tools/apply-patch.ts` family |
| **Hashline / hash-anchored edits** (omp, oh-my-pi, omo) | **5-14pt boost across 15 LLMs; output tokens -20%; Grok Code Fast 1 from 6.7% to 68.3%** | **Present** in `tools/hashline-edits.ts`, `hash-anchored-edit.ts` — Verify it's the default for edits >300 LOC |
| **Multi-file atomic edits** (Cursor Composer style) | Atomic apply + single-shortcut undo | Partial via `tools/atomic-edit.ts`-style; check git checkpoint integration |

**Apex's research finding ([The Harness Problem](https://blog.can.ac/2026/02/12/the-harness-problem/)):** *Changing only the edit tool — without modifying the model or prompt — improved 15 different LLMs by 5-14 percentage points on coding benchmarks. The weakest models gained up to 10x.*

**WOTANN:** This is one place we're ahead. Verify hashline is the default, not opt-in, and that fast-fail with hash mismatch is wired.

Sources: [The Harness Problem](https://blog.can.ac/2026/02/12/the-harness-problem/), [oh-my-pi](https://github.com/can1357/oh-my-pi), [Cursor fast-apply](https://blog.vibecoder.me/cursor-composer-multi-file-editing-mastery)

### 2.8 Verification & testing (PRMs and beyond)

| Technique | 2026 SOTA | WOTANN status |
|---|---|---|
| **Self-consistency / majority voting** | Best-of-N + verifier | `intelligence/multi-patch-voter.ts` present |
| **PRM (Process Reward Model)** | GenPRM 7B > Qwen2.5-Math-PRM-72B; **AgentPRM (WWW 2026)** is 8× more compute-efficient | Partial via critic/judge; **no true step-scorer** |
| **ThinkPRM long-CoT verifier** | +5pp under verifier-guided search; outperforms 14B discriminative PRM by 15 F1 points | Not present |
| **Sandbox execution as ground truth** | Now default in `verification/auto-verify-policy.ts` | Present |
| **Outcomes (Anthropic 2026)** | +10pt success on hard tasks via separate grader + rubric + iteration | **Partial — has verifier-engine.ts, but lacks rubric DSL + grader-as-separate-agent + iteration loop** |
| **Tree-search verification** (LATS) | Best for high-stakes, expensive | `/tree-search` skill present |

**Top concrete add:** A skill `verification/rubric-grader.ts` that:
1. Accepts a rubric (criteria + thresholds, YAML)
2. Spawns a **separate Anthropic call with its own context** containing only `{artifact, rubric}`
3. Returns per-criterion score + specific gaps
4. Triggers iteration if score < threshold

This is composable with `evals/` and `orchestration/critic-rerank.ts`.

Sources: [Outcomes](https://www.mindstudio.ai/blog/claude-outcomes-feature-rubric-grading-agent-powerpoint-quality), [GenPRM paper](https://arxiv.org/abs/2504.00891), [AgentPRM WWW 2026](https://dl.acm.org/doi/10.1145/3774904.3792551)

### 2.9 Cross-surface UX

| Source | Pattern WOTANN should consider |
|---|---|
| **Cursor Composer** | Chat-edit-apply atomic operations with single-key undo. WOTANN has worktrees + checkpoints — verify `Ctrl+Z` reverts a full composer-style multi-file change |
| **Cline SDK v1.0.44** | Layered TS SDK (`@cline/shared`, `@cline/llms`, `@cline/agents`, `@cline/core`); sessions survive UI restart; can move across surfaces. **Cline CLI on Opus 4.7 = 74.2% Terminal-Bench 2 vs 69.4% Claude Code** ([Cline SDK](https://www.testingcatalog.com/cline-releases-open-source-agent-runtime-sdk-for-coding-agents/)). WOTANN has cross-surface daemon, but `lib.ts` as the runtime entry could be hardened into a `@wotann/agents`-style stateless loop + `@wotann/core` stateful runtime split |
| **Copilot CLI v1.0.35** | Tab completion on slash commands + subcommands + @-mentions; session picker with branch/idle/in-use status; `Ctrl+L` clears terminal screen without clearing session; experimental features picker. WOTANN TUI v2 should add tab completion as next polish |
| **GitHub Copilot CLI** | `/plan` mode + `Shift+Tab` toggle to plan mode + `--mode --autopilot --plan` flags. WOTANN has 4 tabs + modes — verify keyboard parity |
| **Cline structured output modes** | Interactive TUI, `--json` NDJSON pipe mode, `--yolo` no-approval mode, `--zen` fire-and-forget background daemon. WOTANN has TUI; explicit `--json` NDJSON-events mode for CI is a high-leverage S-effort win |

Sources: [Cursor Composer 2026](https://blog.vibecoder.me/cursor-composer-multi-file-editing-mastery), [Cline SDK launch](https://www.marktechpost.com/2026/05/14/cline-releases-cline-sdk-an-open-source-agent-runtime-now-powering-its-cli-and-kanban-with-ide-extensions-being-migrated/), [Copilot CLI weekly](https://htek.dev/articles/copilot-cli-weekly-2026-04-24)

### 2.10 Cost/latency optimization

| Lever | Magnitude | WOTANN status |
|---|---|---|
| **Prompt caching at provider** | Anthropic: 90% off cache reads, 1.25x writes for 5-min TTL, 2x for 1-h. Claude Code = 92% hit rate, 81% cost reduction | `providers/prompt-cache-warmup.ts` present — verify 4-breakpoint sliding layout + explicit 1h TTL on Bp4 |
| **Semantic caching** (response dedup) | 31% of LLM queries are semantically similar; thresholds 0.95-0.98 for safety | `memory/semantic-cache.ts` and `middleware/response-cache.ts` present |
| **Model routing/cascades** | 40-65% savings: cheap router → cheap worker → expensive expert | `providers/model-router.ts`, `effort-cascade.ts`, `provider-ladder.ts`, `intelligence/provider-arbitrage.ts` all present — already strong |
| **Speculative decoding** | 2-3× speedup, identical output (provider-side, not orchestration) | Not in WOTANN — needs vLLM/SGLang serving (out of scope unless self-hosting Ollama) |
| **Speculative cascades** (Google Research 2025) | Better cost-quality than either alone | Not in WOTANN — could be future research |
| **RTK CLI compression** | 89% token reduction on shell output; sessions 3× longer before /clear | `intelligence/rtk-tool-result-compression.ts` present |
| **Headroom output compression** | 60-95% fewer tokens (lossless on logs/git/install output) | Likely partial via `middleware/output-truncation.ts` |
| **Task budgets** | Server-side countdown — model self-paces | **MISSING (top-10 item #1)** |

**Top action:** Move `providers/prompt-cache-warmup.ts` from heuristic warmup to canonical 4-breakpoint sliding layout with explicit `ttl: 3600` on Bp4 (tools+system). Document the layout in `prompt/engine.ts`. Audit every Anthropic call to set cache_control properly. **The default TTL change (1h→5min in March 2026) means most WOTANN cache_control calls written before March are silently broken on hit-rate.**

Sources: [Prompt caching guide 2026](https://sureprompts.com/blog/prompt-caching-guide-2026), [Anthropic TTL silent drop](https://dev.to/whoffagents/anthropic-silently-dropped-prompt-cache-ttl-from-1-hour-to-5-minutes-16ao), [How LLM caching actually works](https://akshayghalme.com/blogs/how-llm-caching-actually-works/)

### 2.11 Voice / multimodal (bonus, since WOTANN ships voice)

- **OpenAI GPT-Realtime-2** released 2026: reasoning effort knob (minimal→xhigh), 128K context, native preambles ("let me check that") during tool calls, parallel tool invocation with audible narration. Single-vendor lock-in risk.
- **Cascaded STT→LLM→TTS** still wins for flexibility — WOTANN's path. Latency target 200-500ms for natural conversation; 600-900ms achievable with streaming everywhere.
- For TTFT-sensitive paths, WOTANN should default to **Claude Haiku** in voice flows (smaller > smarter for voice).

Source: [OpenAI Realtime](https://medium.com/@AdithyaGiridharan/openai-just-collapsed-the-voice-agent-stack-6b3adb1e95ef), [Voice agent architecture](https://www.assemblyai.com/blog/voice-agent-architecture)

### 2.12 Agent Skills (Anthropic open standard)

- **Released Dec 18, 2025 as open standard** — OpenAI, Google, GitHub, Cursor adopted in weeks. **40,285+ skills** by Feb 2026.
- **Progressive disclosure 3-tier**: Discovery (~80 tok/skill metadata) → Activation (full SKILL.md ~2000 tok median) → Execution (refs + scripts)
- **Naming convention**: verb-ing + noun (analyzing-marketing-campaign, generating-practice-questions)
- **Size limits**: SKILL.md <500 lines / <5K tokens (else split into references)
- WOTANN: `skills/skill-standard.ts` exists, `skills/anthropic-imports/`, `skills/awesome-imports/` — likely already aligned. **Audit pass:** verify every WOTANN skill description has explicit trigger keywords + size enforcement.

Source: [Agent Skills overview](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview), [Complete Guide PDF](https://resources.anthropic.com/hubfs/The-Complete-Guide-to-Building-Skill-for-Claude.pdf)

---

## 3. Concrete Integration Ideas

### 3.1 Sprint plan (in priority order)

Each item: target file paths, effort (S=hours, M=days, L=weeks), risk, dependencies.

#### S0 — Same-day wins

| # | Change | Files | Effort | Risk | Notes |
|---|---|---|---|---|---|
| 1 | Add `task_budget` to `OutputConfig` | `providers/anthropic-adapter.ts`, `providers/types.ts`, `cli/flags.ts` | S | Low | Just plumb the field; Opus 4.7 + beta header `task-budgets-2026-03-13` |
| 2 | Default to `thinking.type: "adaptive"` on Opus 4.6+/Sonnet 4.6+ | `providers/extended-thinking.ts`, `providers/model-defaults.ts` | S | Low | Adaptive auto-enables interleaved thinking — major UX win for free |
| 3 | Add `--json` NDJSON event stream mode to CLI | `cli/`, `lib.ts` | S | Low | Parity with Cline `cline --json`. High CI/CD value. |
| 4 | Audit prompt cache TTL — explicit `ttl: 3600` on tools+system block | `providers/prompt-cache-warmup.ts`, `providers/anthropic-adapter.ts` | S | Low | March 2026 default change silently broke many caches |
| 5 | Remove `temperature/top_p/top_k` from Opus 4.7 calls; remove prefill on 4.7 | `providers/anthropic-adapter.ts` | S | Low | Opus 4.7 returns 400 — silent broken calls on production |
| 6 | Verify `coordinate-scaling.ts` knows Opus 4.7 is 1:1 pixel | `computer-use/coordinate-scaling.ts` | S | Low | New behavior — past math may overcorrect |
| 7 | Verify hashline edits are DEFAULT, not opt-in, for >300 LOC files | `tools/hashline-edits.ts`, `tools/edit.ts` | S | Low | Confirm in router; document the choice |

#### S1 — Same-week wins

| # | Change | Files | Effort | Risk | Notes |
|---|---|---|---|---|---|
| 8 | Implement **Tool Search Tool** support | `providers/anthropic-adapter.ts`, `tools/registry.ts`, new `tools/tool-search-tool.ts` | M | Low | Mark every WOTANN skill/tool with `defer_loading: true`. Add `tool_search_tool_bm25_20251119` to initial tools. Likely 30-50% token reduction at agent init. |
| 9 | Implement **Programmatic Tool Calling** (code_execution_20260120) | `providers/anthropic-adapter.ts`, new `tools/programmatic-tool-bridge.ts` | M | Med | Requires sandbox bridge; pair with `tools/workspace-pack.ts` |
| 10 | Build **Outcomes-style rubric grader** | new `verification/rubric-grader.ts`, `verification/types.ts`, schema for `rubric.yml` | M | Low | Separate agent call, distinct context. Use as middleware after long tasks. |
| 11 | Wire **Apex2 2-episode pattern** as orchestration primitive | new `orchestration/two-episode-runner.ts` | M | Low | Reuse `parallel-coordinator.ts` for Episode 1; new synthesis step; existing executor for Episode 2 |
| 12 | Build **sandbox snapshot/fork** abstraction | new `sandbox/snapshot-fork.ts`, extend `flyio-backend.ts`, `modal-backend.ts`, `docker-backend.ts` | M | Med | Composable with `orchestration/squads.ts` |
| 13 | Wire **Voyager skill auto-promotion** | `skills/self-crystallization.ts`, `intelligence/trajectory-scorer.ts`, new `skills/auto-promote.ts` | M | Low | After every successful trajectory passing rubric, distill into skill draft, queue for review |
| 14 | Build **Hot/Cold dual-path memory coordinator** | new `memory/dual-path-coordinator.ts`, plug into middleware pipeline | M | Low | All stores exist; this is the orchestration layer |

#### S2 — Same-month wins

| # | Change | Files | Effort | Risk | Notes |
|---|---|---|---|---|---|
| 15 | Integrate **Holo1-7B as vision-fallback provider** | new `providers/holo1-adapter.ts` (Hugging Face), `browser/vision-fallback.ts` | L | Med | Open-weights, runs on single GPU. Composable with our Playwright stack as 2nd-tier |
| 16 | Integrate **Surfer-H Policy/Localizer/Validator** role split | `browser/atomic-actions.ts` becomes `browser/three-role-driver.ts` | L | Med | Validator uses existing `verification/strategies/` |
| 17 | Wire **PreCompact hook** to Anthropic's context compaction event | `providers/anthropic-adapter.ts`, `middleware/folded-context.ts`, `memory/compact-snapshot.ts` | M | Low | Replace heuristic with API-driven trigger |
| 18 | Implement **AgentPRM step-scorer** | new `verification/strategies/step-scorer.ts`, integrate with `intelligence/trajectory-scorer.ts` | L | Med | Train or fine-tune small PRM; can start with prompted Sonnet 4.6 as verifier (ThinkPRM pattern works with just 1% process labels) |
| 19 | **Cline-style stateless agent loop + stateful runtime split** | refactor `lib.ts` into `@wotann/agents` + `@wotann/core` | L | High | Architectural; sessions move across surfaces. Big DX win, big refactor. Defer if S1 items unfinished. |
| 20 | Scheduled **dreaming/consolidation cycle** | new `memory/dream-scheduler.ts`, integrate with `two-phase-consolidator.ts` | M | Low | Trigger on 24h-since-last OR 5+ sessions threshold. Human-review queue for memory updates (security against memory poisoning). |

### 3.2 Skip / out-of-scope

- **Speculative decoding** at provider level — only applies if WOTANN self-hosts vLLM/SGLang; Ollama wrappings won't benefit
- **Cursor's specialized 70B Apply model** — proprietary; reimplementing is L-effort with uncertain ROI; rely on hashline + better prompts instead
- **Letta full runtime adoption** — WOTANN IS a runtime; only borrow patterns
- **Mythos Preview integration** — gated to Project Glasswing only; not generally available
- **Stripping prefill on all models** — only required on Opus 4.7

### 3.3 Risks to flag

1. **New tokenizer ~35% expansion on Opus 4.7** — budget heuristics in `cli/usage-intelligence.ts`, `providers/usage-intelligence.ts`, `middleware/budget-enforcer.ts` need calibration. Test against real Opus 4.7 responses.
2. **Cache invalidation from task-budget client-side mutation** — server-side countdown is per-turn; if client decrements `remaining` and resends, prefix changes → cache miss. Set budget once, never mutate client-side.
3. **Outcomes rubric writing is a skill** — Anthropic's gains assume sharp rubrics. Vague rubrics produce no lift. Need internal style guide for rubric authoring before this hits the hot path.
4. **Memory poisoning via dreaming** — Anthropic's docs flag this. Don't auto-apply consolidated memory; queue for human review. WOTANN's `intelligence/observation-extractor.ts` + Engram should mediate.
5. **Benchmark gaming risk** — Berkeley RDI study found 8 major benchmarks exploitable via prompt-injectable LLM judges. WOTANN evals must sandbox graders and never let agent output reach grader prompt directly.

---

## 4. What WOTANN Already Has (don't duplicate)

Validated by grep over `src/`:

| Capability | WOTANN file(s) |
|---|---|
| Hash-anchored editing (hashline) | `tools/hashline-edits.ts`, `tools/hashline-edit.ts`, `tools/hash-anchored-edit.ts` |
| Bi-temporal memory edges (Graphiti-style) | `memory/bi-temporal-edges.ts`, `memory/temporal-memory.ts` |
| Two-phase consolidation (dream-cycle DNA) | `memory/two-phase-consolidator.ts` |
| Speculative execution (orchestration) | `orchestration/speculative-execution.ts` |
| Semantic cache | `memory/semantic-cache.ts`, `middleware/response-cache.ts` |
| Model routing/cascades | `providers/model-router.ts`, `effort-cascade.ts`, `provider-ladder.ts` |
| RTK CLI compression | `intelligence/rtk-tool-result-compression.ts` |
| Multi-tier / atomic / palace memory | `memory/multi-tier.ts`, `atomic-memory.ts`, `mem-palace.ts` |
| UI-TARS action parser | `computer-use/ui-tars-action-parser.ts` |
| Computer Use (4 layers) | `computer-use/*` (perception, virtual cursor, coordinate scaling, etc.) |
| Adversarial / red-blue / ELO | `orchestration/red-blue-testing.ts`, `elo-tournament.ts`, `adversarial-cut.ts` |
| Skills as progressive disclosure | `skills/skill-standard.ts`, `loader.ts`, `skill-compositor.ts` |
| Anthropic skill imports + community catalog | `skills/anthropic-imports/`, `awesome-imports/`, `coze-skills/` |
| Karpathy principles enforcement | `intelligence/karpathy-principles.ts` |
| 43-layer middleware pipeline | `middleware/pipeline.ts`, `layers.ts` |
| 22 hook events | `hooks/` |
| 25 providers | `providers/` (anthropic, codex, copilot, gemini, ollama, opencode-sst, openai-compat, bedrock, …) |
| Benchmark runners | `intelligence/benchmark-runners/` (swe-bench, tau-bench, terminal-bench, code-eval, aider-polyglot) |
| Cross-surface daemon (CLI/Desktop/iOS) | `daemon/`, `desktop/`, `ios/`, `mobile/` |
| Channels (Slack/Discord/Telegram/iMessage/…) | `channels/` |
| TUI v2 composer-frame redesign (shipped) | per project context |

**Lesson:** Most "missing" 2026 features have **partial** WOTANN coverage already. The biggest gains aren't in net-new modules — they're in (a) wiring Anthropic 2026 beta APIs (task_budget, tool_search, programmatic tool calling), (b) hardening the cache/breakpoint layout for the post-March-2026 TTL default change, (c) closing the **synthesis** step in orchestration that Apex2 proved is the SOTA-deciding move.

---

## 5. Sources (all URLs verified during research)

### Benchmarks
- [Terminal-Bench leaderboard](https://www.tbench.ai/)
- [Terminal-Bench 2.0 (CodeSOTA)](https://www.codesota.com/benchmark/terminal-bench-2)
- [Apex2 Stanford Terminal-Bench #1 (GitHub)](https://github.com/heartyguy/Apex2-Terminal-Bench-Agent)
- [SWE-Bench Pro leaderboard (Morphllm, 2026)](https://www.morphllm.com/swe-bench-pro)
- [SWE-Bench explained (CodeSOTA, contamination notes)](https://www.codesota.com/guides/swe-bench-explained)
- [SWE-bench February 2026 update (Simon Willison)](https://simonwillison.net/2026/Feb/19/swe-bench/)
- [SWE-Bench Leaderboard May 2026](https://www.marc0.dev/en/leaderboard)
- [Cursor IDE harness boosted models 11%](https://www.buildmvpfast.com/blog/cursor-ide-harness-benchmark-model-performance-2026)
- [Top 7 benchmarks that matter for agentic reasoning](https://www.marktechpost.com/2026/04/26/top-7-benchmarks-that-actually-matter-for-agentic-reasoning-in-large-language-models/)

### Anthropic Claude 2026
- [What's new in Claude Opus 4.7](https://platform.claude.com/docs/en/about-claude/models/whats-new-claude-4-7)
- [Claude Mythos Preview (Anthropic)](https://red.anthropic.com/2026/mythos-preview/)
- [Adaptive thinking docs](https://platform.claude.com/docs/en/build-with-claude/adaptive-thinking)
- [Building with extended thinking](https://platform.claude.com/docs/en/build-with-claude/extended-thinking)
- [Task budgets docs](https://platform.claude.com/docs/en/build-with-claude/task-budgets)
- [Tool search tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool)
- [Programmatic tool calling](https://platform.claude.com/docs/en/agents-and-tools/tool-use/programmatic-tool-calling)
- [Code execution tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/code-execution-tool)
- [Prompt caching docs](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)
- [Files API docs](https://platform.claude.com/docs/en/build-with-claude/files)
- [Define outcomes (managed agents)](https://platform.claude.com/docs/en/managed-agents/define-outcomes)
- [Agent Skills overview](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview)
- [Advanced tool use (Anthropic engineering)](https://www.anthropic.com/engineering/advanced-tool-use)
- [Equipping agents for the real world with Agent Skills](https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills)
- [Building agents with Claude Agent SDK](https://www.anthropic.com/engineering/building-agents-with-the-claude-agent-sdk)
- [Anthropic release notes May 2026](https://releasebot.io/updates/anthropic)
- [Dreaming feature (VentureBeat)](https://venturebeat.com/technology/anthropic-introduces-dreaming-a-system-that-lets-ai-agents-learn-from-their-own-mistakes)
- [Dreaming (The New Stack)](https://thenewstack.io/anthropic-managed-agents-dreaming-outcomes/)
- [Outcomes PowerPoint quality 10.1% (MindStudio)](https://www.mindstudio.ai/blog/claude-outcomes-feature-rubric-grading-agent-powerpoint-quality)
- [Anthropic SDK shipping vs leave to you (Augment Code)](https://www.augmentcode.com/guides/anthropic-agent-sdk-what-ships-vs-what-you-build)
- [Anthropic March silently dropped TTL 1h -> 5min](https://dev.to/whoffagents/anthropic-silently-dropped-prompt-cache-ttl-from-1-hour-to-5-minutes-16ao)
- [How prompt caching actually works (mager.co)](https://www.mager.co/blog/2026-04-29-claude-prompt-caching/)
- [Prompt caching guide 2026 (SurePrompts)](https://sureprompts.com/blog/prompt-caching-guide-2026)

### Memory
- [State of AI Agent Memory 2026 (mem0)](https://mem0.ai/blog/state-of-ai-agent-memory-2026)
- [5 AI Agent Memory Systems Compared (DEV)](https://dev.to/varun_pratapbhardwaj_b13/5-ai-agent-memory-systems-compared-mem0-zep-letta-supermemory-superlocalmemory-2026-benchmark-59p3)
- [Mem0 vs Letta vs MemGPT 2026 (TokenMix)](https://tokenmix.ai/blog/ai-agent-memory-mem0-vs-letta-vs-memgpt-2026)
- [Graphiti GitHub](https://github.com/getzep/graphiti)
- [Zep paper](https://arxiv.org/abs/2501.13956)
- [AI agent memory systems 2026 (HermesOS)](https://hermesos.cloud/blog/ai-agent-memory-systems)

### Computer Use / Browser
- [Claude Sonnet 4.6 OSWorld (Anthropic)](https://www.anthropic.com/news/claude-sonnet-4-6)
- [Skyvern 2.0 SOTA WebVoyager 85.8%](https://www.skyvern.com/blog/skyvern-2-0-state-of-the-art-web-navigation-with-85-8-on-webvoyager-eval/)
- [Surfer-H + Holo1 (Hugging Face)](https://huggingface.co/blog/Hcompany/holo1)
- [Surfer 2 (H Company)](https://hcompany.ai/surfer-2)
- [Browser Tools framework wars](https://dev.to/stevengonsalvez/browser-tools-for-ai-agents-part-2-the-framework-wars-browser-use-stagehand-skyvern-4gn)
- [UI-TARS Desktop (ByteDance)](https://github.com/bytedance/UI-TARS-desktop)
- [UI-TARS-2 Technical Report](https://arxiv.org/html/2509.02544v1)
- [Browser Use vs Stagehand Feb 2026](https://www.skyvern.com/blog/browser-use-vs-stagehand-which-is-better/)

### Sandboxes
- [E2B Daytona Modal Sprites comparison (SoftwareSeni)](https://www.softwareseni.com/e2b-daytona-modal-and-sprites-dev-choosing-the-right-ai-agent-sandbox-platform/)
- [Daytona vs E2B vs Modal vs Vercel 2026 (StartupHub)](https://www.startuphub.ai/ai-news/artificial-intelligence/2026/daytona-vs-e2b-vs-modal-vs-vercel-sandbox-2026)
- [Daytona vs Modal (Northflank)](https://northflank.com/blog/daytona-vs-modal)

### Agent Patterns
- [CodeAct (Apple ML Research)](https://machinelearning.apple.com/research/codeact)
- [CodeAct paper (arXiv)](https://arxiv.org/abs/2402.01030)
- [Voyager paper](https://voyager.minedojo.org/)
- [Reflexion paper](https://arxiv.org/abs/2303.11366)
- [Skill Library Evolution (Agentic Patterns)](https://www.agentic-patterns.com/patterns/skill-library-evolution/)
- [Agent design patterns (Lance Martin Jan 2026)](https://rlancemartin.github.io/2026/01/09/agent_design/)
- [SoK: Agentic Skills](https://arxiv.org/html/2602.20867v1)
- [AI Agent Reflection and Self-Evaluation Patterns (Zylos)](https://zylos.ai/research/2026-03-06-ai-agent-reflection-self-evaluation-patterns)

### Verification / PRMs
- [GenPRM paper](https://arxiv.org/abs/2504.00891)
- [AgentPRM (WWW 2026)](https://dl.acm.org/doi/10.1145/3774904.3792551)
- [ThinkPRM / Process Reward Models That Think](https://arxiv.org/pdf/2504.16828)
- [PROMISE: PRMs for recommendations](https://arxiv.org/html/2601.04674)
- [Awesome Inference-Time Scaling](https://github.com/ThreeSR/Awesome-Inference-Time-Scaling)

### Code Editing
- [The Harness Problem (Can Bölük)](https://blog.can.ac/2026/02/12/the-harness-problem/)
- [oh-my-pi (hash-anchored agent)](https://github.com/can1357/oh-my-pi)
- [Hash-Anchored Edit System (DeepWiki)](https://deepwiki.com/code-yeongyu/oh-my-opencode/9.3-hash-anchored-edit-system)
- [Cursor Composer multi-file editing 2026](https://blog.vibecoder.me/cursor-composer-multi-file-editing-mastery)
- [Cursor fast-apply technique (Aider issue)](https://github.com/paul-gauthier/aider/issues/625)
- [Code Surgery (Fabian Hertwig)](https://fabianhertwig.com/blog/coding-assistants-file-edits/)
- [Aider 4.2x fewer tokens (Morphllm)](https://www.morphllm.com/comparisons/morph-vs-aider-diff)

### Cost / Latency
- [Prompt caching cut LLM costs 59% (ProjectDiscovery)](https://projectdiscovery.io/blog/how-we-cut-llm-cost-with-prompt-caching)
- [LLM caching strategies (CallSphere)](https://callsphere.ai/blog/llm-caching-strategies-cost-optimization-2026)
- [Token optimization 80% savings (ObviousWorks)](https://www.obviousworks.ch/en/token-optimization-saves-up-to-80-percent-llm-costs/)
- [Speculative cascades (Google Research)](https://research.google/blog/speculative-cascades-a-hybrid-approach-for-smarter-faster-llm-inference/)
- [What is an AI Model Router (MindStudio)](https://www.mindstudio.ai/blog/what-is-ai-model-router-optimize-cost-llm-providers)
- [rtk CLI Rust proxy 60-90% token reduction](https://themenonlab.blog/blog/rtk-cli-proxy-token-reduction-ai-agents)
- [Context Engineering tools 2026 (Bruniaux)](https://cc.bruniaux.com/context-engineering/)
- [I cut my AI agent costs 7x (Tyler Folkman)](https://tylerfolkman.substack.com/p/i-cut-my-ai-agent-costs-7x-without)

### Harness / Cross-surface UX
- [Cline SDK launched (MarkTechPost May 2026)](https://www.marktechpost.com/2026/05/14/cline-releases-cline-sdk-an-open-source-agent-runtime-now-powering-its-cli-and-kanban-with-ide-extensions-being-migrated/)
- [Cline open-source agent runtime SDK (TestingCatalog)](https://www.testingcatalog.com/cline-releases-open-source-agent-runtime-sdk-for-coding-agents/)
- [Copilot CLI weekly: tab completion (htek April 2026)](https://htek.dev/articles/copilot-cli-weekly-2026-04-24)
- [Copilot CLI cheat sheet (GitHub Blog)](https://github.blog/ai-and-ml/github-copilot/a-cheat-sheet-to-slash-commands-in-github-copilot-cli/)
- [Awesome harness engineering (ai-boost)](https://github.com/ai-boost/awesome-harness-engineering)
- [Agentic Coding Harnesses comparison (Paul Rowe Medium)](https://prowe214.medium.com/agentic-coding-harnesses-a-comparison-4db34b87fd5c)
- [Anatomy of an Agent Harness (LangChain)](https://www.langchain.com/blog/the-anatomy-of-an-agent-harness)
- [What Is an Agent Harness (Firecrawl)](https://www.firecrawl.dev/blog/what-is-an-agent-harness)
- [Agent Harness Engineering (Addy Osmani)](https://addyosmani.com/blog/agent-harness-engineering/)

### Voice / Multimodal
- [Voice Agent Architecture (AssemblyAI)](https://www.assemblyai.com/blog/voice-agent-architecture)
- [OpenAI collapsed the voice agent stack (Medium)](https://medium.com/@AdithyaGiridharan/openai-just-collapsed-the-voice-agent-stack-6b3adb1e95ef)
- [Best speech-to-speech APIs 2026 (Inworld)](https://inworld.ai/resources/best-speech-to-speech-apis)

---

## 6. Honest Self-Critique of This Research

- **Time-cap held**: research completed within 2-hour brief.
- **Web-only sources**: did not deep-read every WOTANN file — used `grep` + selective `ls` to validate presence. There may be features I marked "MISSING" that exist under different naming.
- **Anthropic-centric**: this is correct given WOTANN's provider posture, but means I under-weighted Gemini 3 / GPT-5.5 specific features that could unlock multi-provider parity.
- **No empirical benchmarking**: all SOTA numbers cited come from vendor/community sources. The Berkeley RDI study (8 benchmarks gameable) means even cited numbers are squishy.
- **Skipped**: most marketing-skills, design skills, and edge-case stack-specific patterns (Flutter, Swift, etc.) — they were out of scope per brief.

**Confidence:** High on items #1-7 (Anthropic API surface — directly grep-verified missing in WOTANN). Med on items #8-10 (architectural changes — actual codebase may have closer-to-complete versions than grep revealed). Low on benchmark numbers (industry data is volatile).
