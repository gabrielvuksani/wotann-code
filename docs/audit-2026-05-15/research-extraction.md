# Research Extraction — 2026-05-15

**Scope**: 23 repos in `/Users/gabrielvuksani/Desktop/agent-harness/research/` evaluated against WOTANN's existing 1,165-file implementation.

**Methodology**: Read each repo's README, manifest, and `src/` tree. Cross-referenced against WOTANN's `src/{memory,orchestration,intelligence,browser,computer-use,channels,learning,skills,sandbox,providers,session,security,context,daemon}` for duplication. Effort scoring assumes WOTANN's strict architecture (≤800 LOC/file, no `any`, provider-agnostic in `core/`).

**Bias toward SKIP**: WOTANN already has agentic memory (62 files), orchestration (78 files), intelligence (94 files), 30+ channels, multi-runtime sandbox, kanban + cowork + crew + squads (`team-templates.ts`), dream cycles + self-evolution + skill-forge. Most repos overlap heavily.

---

## Per-Repo Analysis

### 1. open-agents (vercel-labs/open-agents)
**One-line**: Background coding agent that runs the LLM **outside** the sandbox VM (separation of agent from execution environment), with durable Workflow SDK runs and Vercel sandbox snapshot/hibernate.

**Top 3 integration ideas**:
1. **Sandbox-snapshot/hibernate lifecycle** — sandbox sleeps after inactivity, resumes on next turn from snapshot (`apps/web/SANDBOX-LIFECYCLE.md`). WOTANN's sandbox executor doesn't currently hibernate; this saves cost on long-running cloud runs.
2. **`aggressive-compaction-helpers.ts`** — clean separation of "tool call indexing → pending compaction candidate detection" pattern (well-typed `ToolCallIndex` / `PendingCompactionCandidates`). Useful sharper signature than WOTANN's `context/importance-compactor.ts`.
3. **Stream-resume pattern** — reconnect to existing workflow stream by ID after disconnect; WOTANN has `core/stream-resume.ts` but the open-agents pattern is workflow-step-based and survives restart.

**WOTANN files that already cover this**:
- `src/sandbox/{flyio-backend,modal-backend,docker-backend,kernel-sandbox}.ts` — multi-runtime sandboxing
- `src/orchestration/durable-execution.ts` — already has durable execution
- `src/core/stream-resume.ts` + `src/core/session-resume.ts` — resume patterns
- `src/context/{importance-compactor,compaction,compaction-floor}.ts` — compaction
- `src/orchestration/cowork.ts` — sandbox-style isolation already exists

**Effort**: M (3-5 files: hibernation hook, snapshot store, idle tracker)
**Rec**: **DEFER** — sandbox hibernation is high-value but only matters once cloud-runtime usage scales. Tier 3 priority.

---

### 2. earendil-pi (earendil-works/pi)
**One-line**: Self-extensible coding agent CLI with multi-provider LLM API and a custom **differential-rendering TUI** library (`@earendil-works/pi-tui`).

**Top 3 integration ideas**:
1. **`packages/tui` differential renderer** — Pi authors a from-scratch terminal UI library with autocomplete, fuzzy search, kill-ring (Emacs-style), undo-stack, and stdin buffer. WOTANN uses Ink; Pi's differential renderer is faster for streaming reasoning blocks. Concrete files: `tui.ts` (differential reconciler), `editor-component.ts`, `kill-ring.ts`, `undo-stack.ts`, `terminal-image.ts`.
2. **Session-publish-to-HuggingFace pattern** — `pi-share-hf` lets users publish OSS coding sessions to HuggingFace as training data. WOTANN's `learning/rl-feedback-export.ts` is the closest equivalent but doesn't have the HF push.
3. **`api-registry.ts` + `images-api-registry.ts`** — clean two-tier registry split (text vs image models). WOTANN's `providers/discovery.ts` could borrow this structure.

**WOTANN files that already cover this**:
- `src/cli/{components,onboarding-screens.tsx}` — Ink-based TUI exists
- `src/providers/{discovery,dynamic-discovery,cli-registry}.ts` — provider registry
- `src/learning/rl-feedback-export.ts` — RL trajectory export
- `src/cli/repl-mode.ts` + `src/tui/composer-history.ts` — TUI patterns

**Effort**: L (10+ files; rewriting Ink → custom differential renderer)
**Rec**: **SKIP-DUPLICATE** for TUI (Ink already works; differential renderer is a rewrite, not new capability). **DEFER** the HF-publish feature until WOTANN has user-facing community.

---

### 3. multica-fresh (multica-ai/multica)
**One-line**: Self-hostable Kanban-style platform that turns coding agents into **board-assignable teammates** with profiles, comments, blockers, and **Squads** (leader-led routing groups).

**Top 3 integration ideas**:
1. **Squad routing layer** — `@FrontendTeam` instead of `@alice-or-bob-or-carol`; the leader agent picks the right member. WOTANN has `agent-hierarchy.ts` and `team-templates.ts` but not stable-routing-via-squads.
2. **WebSocket real-time progress streaming + agent-board** — `server/internal/{daemonws,realtime}` patterns are clean. WOTANN's `daemon/` has JSON-RPC; adding agent-board WS subscriptions would complete cross-surface parity for "what is the agent doing right now."
3. **Workspace-level isolation model** — `packages/core/workspace/`: each workspace has its own agents, issues, settings. WOTANN has `core/workspace.ts` but no multi-workspace storage isolation.

**WOTANN files that already cover this**:
- `src/orchestration/{agent-kanban,worktree-kanban,team-templates,cowork,crew,coordinator}.ts` — kanban + crews exist
- `src/orchestration/agent-hierarchy.ts` — hierarchy concept exists
- `src/orchestration/task-delegation.ts` — delegation
- `src/daemon/{kairos-rpc,kairos-ipc,kairos.ts}` — JSON-RPC daemon
- `src/core/workspace.ts` — workspace concept

**Effort**: M (3-5 files: squads.ts, leader-routing.ts, ws-board-subscription.ts)
**Rec**: **INTEGRATE** Squad pattern only. Skip the rest as duplicate. Squads close a real gap (stable team-level routing).

---

### 4. gstack-garrytan (garrytan/gstack)
**One-line**: 23 specialist Markdown skills + 8 power tools as Claude Code slash commands (CEO reviewer, eng manager, designer, QA, security officer, release engineer).

**Top 3 integration ideas**:
1. **`/canary` post-deploy monitoring loop** — uses browse daemon to watch live app for console errors + perf regressions, takes screenshots, compares to pre-deploy baseline. WOTANN has `orchestration/canary-monitor.ts` but it's not wired to the browse daemon for screenshot diff.
2. **`/learn` learnings-search-by-project** — per-project learnings JSONL with `gstack-learnings-search` CLI. Auto-loads top 3 learnings on every skill invocation. WOTANN has `learning/cross-session.ts` but no per-project learnings injection.
3. **`/investigate` systematic root-cause workflow** — strict "no fix without investigation" gate. WOTANN's `intelligence/multi-patch-voter.ts` and `verification-cascade.ts` overlap but no enforced investigation-first gate.

**WOTANN files that already cover this**:
- `src/orchestration/{canary-monitor,council,dual-persona-reviewer,review-pipeline}.ts` — review/canary scaffolding exists
- `src/orchestration/spec-to-ship.ts` — equivalent of `/ship`
- `src/intelligence/auto-reviewer.ts` — code review
- `src/learning/{cross-session,decision-ledger}.ts` — cross-session learnings
- `src/intelligence/{verification-cascade,pre-completion-verifier}.ts` — verify-before-ship

**Effort**: M (3-5 files: canary-screenshot-diff.ts, learnings-injection-hook.ts, investigate-gate.ts)
**Rec**: **INTEGRATE** the 3 specific patterns above. **SKIP-DUPLICATE** the rest of the 23 skills (WOTANN has equivalents).

---

### 5. ppt-master-fresh (hugohe3/ppt-master)
**One-line**: AI-driven harness that generates **natively editable PPTX** (real shapes, text boxes, charts) from PDFs/Markdown/URLs, with optional voice narration + video export.

**Top 3 integration ideas**:
1. **Skill-as-harness pattern** — entire workflow lives in `skills/ppt-master/` with `workflows/`, `references/`, `scripts/`, `templates/`. Uses Claude Code as the engine; harness ships only the skill. Could inspire how WOTANN ships verticalized templates without baking them into core.
2. **Per-element animation generation as OOXML** — embedded animations as real XML, not video. Niche.
3. **Live-preview annotation bridge** — browser preview at `localhost:5050`, click element, write change, "apply my annotations." Pattern is interesting for WOTANN's design surface, but very vertical.

**WOTANN files that already cover this**:
- N/A — WOTANN doesn't generate PPTX

**Effort**: L (10+ files for full pipeline; truly out-of-scope for an agent harness)
**Rec**: **SKIP-OUT-OF-SCOPE** — PPTX generation is a vertical app, not a harness capability. The skill-pattern is interesting but WOTANN already supports `.agents/skills/` and `agentskills.io` standard.

---

### 6. oh-my-pi-can1357 (can1357/oh-my-pi)
**One-line**: Fork of Pi with Rust core (~27k LOC), 40+ providers, 32 built-in tools, 13 LSP ops, 27 DAP ops — "every tool benchmaxxed."

**Top 3 integration ideas**:
1. **27 DAP (Debug Adapter Protocol) operations** — full debugger in the agent's tool surface. WOTANN has LSP (`src/lsp/`) but no DAP. This is genuinely novel: an agent that can set breakpoints, step, inspect frames, evaluate in scope.
2. **Rust core for hot-path performance** — `pi-shell`, `pi-ast`, `pi-natives`, `pi-iso` (isolation) crates. WOTANN is TypeScript-first; not aligned with strategy.
3. **`packages/typescript-edit-benchmark`** — micro-benchmarks for edit-correctness. WOTANN has `src/intelligence/benchmark-harness.ts` but no edit-specific benchmarks.

**WOTANN files that already cover this**:
- `src/lsp/` — LSP integration
- `src/providers/` — 11+ providers (vs Pi's 40, but fundamentally same architecture)
- `src/intelligence/{apply-patch-dsl,apply-patch-executor}.ts` — patch application
- `src/intelligence/benchmark-harness.ts` — benchmarks

**Effort**: L (10+ files for DAP integration: dap-client.ts, dap-tools.ts, breakpoint-manager.ts, frame-inspector.ts, dap-protocol.ts, etc.)
**Rec**: **INTEGRATE** DAP support. This is a genuine new capability (debug-first agent) and complements WOTANN's existing LSP.

---

### 7. agentmemory (rohitg00/agentmemory)
**One-line**: Persistent agent memory server with 51 MCP tools, 12 auto-hooks, **8 plugin adapters** (Claude Code, Cursor, Gemini CLI, Codex, Hermes, OpenClaw, Pi, OpenCode), 95.2% retrieval R@5, 92% fewer tokens.

**Top 3 integration ideas**:
1. **Plugin adapter pattern** — each adapter (`integrations/{openclaw,pi,hermes,filesystem-watcher}/`) wires the same memory engine to a different agent harness. WOTANN currently expects users to bring their own memory; offering WOTANN-as-memory-server-for-other-agents would make it sticky.
2. **12 auto-hooks for memory capture** — pre-/post-tool, session-end, prompt-submit, compaction. WOTANN has hooks (`src/hooks/`) but agentmemory's catalog is more curated.
3. **Real-time viewer (`viewer/`)** — web UI for inspecting captured memories. WOTANN has Desktop but no per-session memory inspector with a graph view.

**WOTANN files that already cover this**:
- `src/memory/` (62 files!) — by far the most comprehensive memory system in the survey. WOTANN already has graph-rag, hybrid-retrieval, RRF, contradiction-detector, contextual-embeddings, persona-tree, mem-palace, episodic, atomic, two-phase-consolidator, omega-layers, etc.
- `src/mcp/` — MCP server present
- `src/hooks/` + `src/runtime-hooks/` — hook system
- `src/learning/{autodream,dream-pipeline,nightly-consolidator}.ts` — auto consolidation

**Effort**: S (1 file: agentmemory-mcp-adapter.ts to expose WOTANN's memory as an agentmemory-compatible MCP server)
**Rec**: **SKIP-DUPLICATE** for memory engine. **INTEGRATE** the adapter approach: expose WOTANN's memory as MCP server for other harnesses (S effort, high strategic value — WOTANN becomes infrastructure for the ecosystem).

---

### 8. openhuman (tinyhumansai/openhuman)
**One-line**: Personal "super intelligence" desktop agent with 118+ third-party integrations, **Memory Tree + Obsidian Wiki** (Karpathy-style), TokenJuice compression, mascot/voice, native Google Meet participant.

**Top 3 integration ideas**:
1. **TokenJuice token-compression layer** — runs every tool result through HTML→Markdown, URL shortening, non-ASCII strip, etc. before LLM. Claims 80% reduction. WOTANN has `context/token-juice.ts` (likely already inspired by this!) — verify it's implemented and not just a stub.
2. **Auto-fetch on connectors every 20 min** — every active connector pulls fresh data into memory tree without polling-loop wiring. WOTANN has `connectors/` but no auto-pull.
3. **Memory Tree → Obsidian-compatible vault** — same chunks land as `.md` files in an Obsidian vault. Lets users browse memory in Obsidian. WOTANN's memory is SQLite/binary; an Obsidian export would be high-value for power users.

**WOTANN files that already cover this**:
- `src/context/token-juice.ts` — already exists (verify implementation)
- `src/memory/{persona-tree,context-tree,mem-palace,wings-rooms-halls}.ts` — tree memory exists
- `src/connectors/{slack,jira,linear,notion,confluence,google-drive}.ts` — connectors exist
- `src/channels/` — 30+ messaging channels
- `src/voice/`, `src/computer-use/cursor-sprite.ts` — voice + cursor avatar

**Effort**: M (3-5 files: connector-auto-pull.ts, obsidian-export.ts, verify token-juice impl)
**Rec**: **INTEGRATE** auto-pull cadence + Obsidian export. **SKIP-DUPLICATE** the rest.

---

### 9. scientific-agent-skills (K-Dense-AI)
**One-line**: 135 ready-to-use scientific skills (genomics, drug discovery, proteomics, clinical research, ML, materials, astronomy, geospatial) following the open `agentskills.io` standard.

**Top 3 integration ideas**:
1. **Ingest the skills wholesale into WOTANN's skills registry** — they already follow `agentskills.io` standard. WOTANN has `src/skills/agentskills-registry.ts` and `wotann-skills-registry.ts`; pointing the loader at this repo as a source gives 135 free verticalized skills.
2. **Skill activation telemetry** — WOTANN has `src/skills/activation-telemetry.ts`; this corpus would let users measure which scientific skills get triggered in real research workflows.
3. **N/A** — the core value is the skills themselves, not patterns.

**WOTANN files that already cover this**:
- `src/skills/{loader,agentskills-registry,wotann-skills-registry,skill-source-adapter}.ts` — already supports external skill sources
- `src/skills/skill-standard.ts` — agentskills.io standard implementation

**Effort**: S (1 file: scientific-agent-skills-source-adapter.ts; or just a config entry pointing to the repo URL)
**Rec**: **INTEGRATE** as a skill source. Trivial effort, instantly useful for any researcher.

---

### 10. supervision (roboflow)
**One-line**: Python computer vision toolkit for object detection, zone counting, annotators, dataset utilities.

**Top 3 integration ideas**:
1. **Annotators API** — clean primitives (BoxAnnotator, MaskAnnotator, etc.) for visualizing model output. Could improve WOTANN's vision pipeline overlays.
2. **Zone counting + object tracking** — useful for computer-use feedback loop ("did the click happen in the right region?").
3. **Generally Python-only**; WOTANN core is TypeScript.

**WOTANN files that already cover this**:
- `src/vision/{ingest,keyframes,resize,size-policy}.ts` — basic vision pipeline (focused on ingestion, not detection)
- `src/computer-use/perception-engine.ts` + `perception-adapter.ts` — perception layer

**Effort**: L (Python ↔ TS bridge; or a separate Python sidecar process via stdin/stdout JSON)
**Rec**: **SKIP-OUT-OF-SCOPE** — supervision is a Python CV library, not aligned with WOTANN's TypeScript-first agent harness. WOTANN's vision pipeline is OCR/keyframe-focused, not object-detection. Out of scope.

---

### 11. telegraf (influxdata)
**One-line**: Go-based metrics agent with 300+ plugins (cloud, devices, logs, messaging, networking, system monitoring).

**Top 3 integration ideas**:
1. **Plugin architecture for input/processor/output** — telegraf's `plugins/{inputs,processors,outputs,aggregators}` model is clean. Could inspire WOTANN's connector plugin layout (which is currently flat, file-per-connector).
2. **`plugins/inputs/{exec,http,tail,file}`** — patterns for ingesting from arbitrary external sources. WOTANN's connectors are write-mostly; reading from arbitrary sources is less developed.
3. **TOML config UX** — clean and unambiguous; WOTANN uses YAML/JSON.

**WOTANN files that already cover this**:
- `src/connectors/` — connector layer exists (but bidirectional read+write, more sophisticated)
- `src/integrations/integration-manifest.ts` — manifest layer
- `src/observability/` — metrics export

**Effort**: M (refactor connectors → input/processor/output triad; high churn for low gain)
**Rec**: **SKIP-OUT-OF-SCOPE** — telegraf is a metrics collector, not an agent. WOTANN's connectors and observability are already richer for the agent use case.

---

### 12. CloakBrowser (CloakHQ)
**One-line**: Stealth Chromium with **49 source-level C++ patches** (canvas, WebGL, audio, fonts, GPU, screen, WebRTC, network timing, automation signals, CDP input behavior). Drop-in Playwright/Puppeteer replacement.

**Top 3 integration ideas**:
1. **Drop-in stealth Chromium binary** — WOTANN has `browser/camoufox-backend.ts` (Camoufox). CloakBrowser is fresher, claims to pass Cloudflare Turnstile + 0.9 reCAPTCHA v3 (human-level, server-verified). Adding it as a second stealth backend behind a simple flag closes the bot-detection arms race.
2. **`humanize=True` mouse curves + keyboard timing + scroll patterns** — WOTANN has `browser/humanize-input.ts`; CloakBrowser's `cloakbrowser/human/{scroll_async,keyboard_async}.py` is reference-quality.
3. **Auto-updating binary background check** — WOTANN's `browser/camoufox-backend.ts` should adopt this pattern for the camoufox binary.

**WOTANN files that already cover this**:
- `src/browser/camoufox-backend.ts` — Camoufox (stealth Firefox)
- `src/browser/humanize-input.ts` — humanization (verify quality)
- `src/browser/{adaptive-selectors,atomic-actions,chrome-bridge}.ts` — browser primitives

**Effort**: M (3-5 files: cloakbrowser-backend.ts, binary-fetcher.ts, fingerprint-rotator.ts; verify humanize-input parity)
**Rec**: **INTEGRATE** as second stealth backend. Cloudflare Turnstile pass is a real competitive moat; Camoufox alone isn't sufficient.

---

### 13. UI-TARS-desktop (bytedance)
**One-line**: Multimodal AI agent stack — **Agent TARS (CLI/Web UI for general multimodal)** + **UI-TARS-desktop (native GUI agent based on the UI-TARS vision-LLM model)**. Operators for ADB (Android), browser, AIO, nutjs (cross-platform input).

**Top 3 integration ideas**:
1. **`gui-agent/operator-{adb,browser,nutjs,aio}` adapter pattern** — clean operator abstraction for "thing you click/type into." WOTANN has `computer-use/{platform-bindings,driver-contract}.ts` — TARS's operator-per-target split is cleaner and includes ADB (Android) which WOTANN lacks.
2. **`gui-agent/action-parser`** — parses model output to actions reliably. WOTANN's `computer-use/{perception-adapter,non-stealing-input}.ts` is similar but action-parser handles model-format ambiguity better.
3. **Tarko `agent-snapshot` + `agent-ui-builder`** — visual replay + UI builder for agent runs. WOTANN has `telemetry/session-replay.ts` but no first-class visual replay UI.

**WOTANN files that already cover this**:
- `src/computer-use/{driver-contract,platform-bindings,computer-agent,perception-engine,perception-adapter}.ts` — full computer-use surface
- `src/computer-use/non-stealing-input.ts` — input dispatch
- `src/telemetry/session-replay.ts` — replay
- `src/desktop/` — Tauri desktop

**Effort**: M (3-5 files: adb-operator.ts, action-parser-tarko.ts, visual-replay-ui.tsx)
**Rec**: **INTEGRATE** the ADB operator (adds Android computer-use, fills genuine gap) + action-parser pattern. Skip the rest as duplicate.

---

### 14. DeepSeek-TUI (Hmbown)
**One-line**: Rust terminal coding agent for DeepSeek V4 with reasoning streams, approval gates, auto-mode that picks model + thinking-level per turn.

**Top 3 integration ideas**:
1. **`auto_reasoning.rs` per-turn model + thinking-level selection** — picks model + reasoning-effort per turn based on prompt complexity. WOTANN has `core/{effort-mode,mode-cycling}.ts` and `intelligence/auto-mode-detector.ts` but per-turn dynamic selection is less granular.
2. **Streaming reasoning blocks in TUI** — `crates/tui/src/tui` has agent_card widget patterns. WOTANN's Ink TUI doesn't render reasoning blocks distinctly.
3. **`composer_history.rs` + `composer_stash.rs`** — composer stash (set aside in-progress message). WOTANN has `tui/composer-history.ts`; no stash.

**WOTANN files that already cover this**:
- `src/core/{effort-mode,execution-modes,mode-cycling,mode-model-preference}.ts` — effort/mode systems
- `src/intelligence/auto-mode-detector.ts` — auto mode
- `src/tui/composer-history.ts` — composer history
- `src/cli/components/` — Ink components

**Effort**: M (3-5 files: per-turn-model-selector.ts, reasoning-block-renderer.tsx, composer-stash.ts)
**Rec**: **INTEGRATE** per-turn model selector + reasoning-block renderer + composer stash. Real polish gains for power users.

---

### 15. 9router (decolua)
**One-line**: Local router (`localhost:20128/v1`) that connects any AI CLI tool to 40+ providers / 100+ models, with **RTK token saver** (compress tool_result content), quota tracking, auto-fallback (subscription → cheap → free), multi-account round-robin.

**Top 3 integration ideas**:
1. **RTK Token Saver** — auto-compresses tool_result content before sending to model. Claims 20-40% token reduction. WOTANN has `context/{token-juice,tool-arg-truncator}.ts` but no compress-tool-result in the request path specifically.
2. **Auto-fallback subscription → cheap → free** — clean cascade pattern. WOTANN has `providers/{circuit-breaker,budget-downgrader,effort-cascade,account-pool}.ts` — these together do cover this, but a single `auto-fallback-orchestrator.ts` would be cleaner.
3. **Multi-account round-robin per provider** — WOTANN has `providers/account-pool.ts`; verify round-robin per-account semantics match.

**WOTANN files that already cover this**:
- `src/providers/{account-pool,credential-pool,circuit-breaker,budget-downgrader,effort-cascade,capability-augmenter,capability-equalizer,oauth-rotator}.ts` — comprehensive coverage
- `src/context/{token-juice,tool-arg-truncator}.ts` — context optimization
- `src/auth/oauth-rotator.ts` — token rotation

**Effort**: S (1 file: tool-result-compressor.ts; verify existing fallback cascade matches 9router's tier semantics)
**Rec**: **INTEGRATE** RTK tool-result compression only. **SKIP-DUPLICATE** the rest — WOTANN's provider stack is already richer.

---

### 16. andrej-karpathy-skills (multica-ai)
**One-line**: Single `CLAUDE.md` with 4 principles: Think-Before-Coding, Simplicity-First, Surgical-Changes, Goal-Driven-Execution.

**Top 3 integration ideas**:
1. **Bake the 4 principles into WOTANN's default system prompt** — Karpathy's observations on LLM coding pitfalls are the canonical reference. Effort is trivial.
2. **N/A** — single file, single concept.
3. **N/A**.

**WOTANN files that already cover this**:
- User has `karpathy-principles` skill in their global skills (already loaded). User-level only, not WOTANN-level.
- `src/intelligence/auto-enhance.ts`, `src/core/prompt-override.ts` — prompt enhancement systems

**Effort**: S (1 file: add `karpathy-principles.ts` to `intelligence/agent-patterns/` as a system-prompt overlay)
**Rec**: **INTEGRATE** as default system-prompt overlay. Trivial, high-leverage. Distinguish from user-level skill: this is harness-level enforcement.

---

### 17. addyosmani-agent-skills
**One-line**: 21 production-grade skills mapping the dev lifecycle (DEFINE → PLAN → BUILD → VERIFY → REVIEW → SHIP) with 7 slash commands and auto-activation hooks.

**Top 3 integration ideas**:
1. **Ingest the 21 skills wholesale** — `agent-skills/skills/{spec-driven-development,test-driven-development,context-engineering,debugging-and-error-recovery,frontend-ui-engineering,security-and-hardening,performance-optimization,...}` are clean Markdown skills. WOTANN's skill loader can ingest them as-is.
2. **`hooks/` patterns** — `sdd-cache-{pre,post}.sh`, `session-start.sh`, `simplify-ignore.sh`. The "simplify-ignore" pattern (skip simplification on certain paths) is a useful hook category.
3. **7-slash-command lifecycle** — `/spec → /plan → /build → /test → /review → /code-simplify → /ship`. WOTANN has equivalents scattered across orchestration; explicit lifecycle commands would simplify UX.

**WOTANN files that already cover this**:
- `src/skills/` (24 files) — skill loader supports external sources
- `src/orchestration/spec-to-ship.ts` — equivalent of `/spec → /ship` chain
- `src/cli/commands/` — slash commands
- `src/hooks/` — hook system

**Effort**: S (config entry pointing skill loader at this repo)
**Rec**: **INTEGRATE** as skill source (S effort). Skip lifecycle commands as duplicate.

---

### 18. ruflo (ruvnet) — formerly claude-flow
**One-line**: Multi-agent AI orchestration with 100+ specialized agents, swarms, federated comms, self-learning memory, **WASM kernels in Rust** for policy/embeddings/proof.

**Top 3 integration ideas**:
1. **Federation — agents on different machines talking securely without leaking data** — `plugins/ruflo-federation/`. WOTANN has `daemon/` (single-machine) and `channels/` (cross-channel) but no agent-to-agent federation across boxes.
2. **Plugin marketplace structure** — 32 plugins, each modular. WOTANN has `src/plugins/` but a marketplace registry/manifest would help.
3. **WASM kernels for policy enforcement + embeddings** — Rust WASM modules executed in-process. WOTANN's TypeScript core could use WASM for hot-path embedding generation.

**WOTANN files that already cover this**:
- `src/orchestration/` (78 files) — comprehensive multi-agent orchestration
- `src/orchestration/{cowork,crew,council,coordinator,team-templates,agent-hierarchy,agent-kanban}.ts`
- `src/learning/{self-evolution,skill-forge,darwinian-evolver,gepa-optimizer}.ts` — self-learning
- `src/plugins/` + `src/marketplace/` — plugin system
- `src/security/policy-language.ts` — policy

**Effort**: L (federation alone is 10+ files: federation-protocol.ts, peer-discovery.ts, capability-exchange.ts, federated-trust.ts, etc.)
**Rec**: **DEFER** federation (high-value but big lift; only matters once teams adopt WOTANN at scale). **SKIP-DUPLICATE** the rest.

---

### 19. local-deep-research (LearningCircuit)
**One-line**: Deep agentic research running fully local with citations. Reports ~95% SimpleQA / 77% xbench-DeepSearch on Qwen3.6-27B + RTX 3090.

**Top 3 integration ideas**:
1. **`advanced_search_system/{candidates,constraints,evidence,findings,questions,strategies}` modular search architecture** — clean separation of "candidate exploration" from "constraint checking" from "evidence accumulation." WOTANN has `intelligence/{deep-research,parallel-search,research-loops,research-strategies}.ts` but the LDR architecture is more decomposed.
2. **`citation_handlers/{precision_extraction_handler,forced_answer_citation_handler,standard_citation_handler}.py`** — three citation strategies. WOTANN doesn't have a dedicated citation handler.
3. **`followup_research/`** — explicit follow-up question generation loop. WOTANN's `deep-research.ts` may or may not do this; verify.

**WOTANN files that already cover this**:
- `src/intelligence/{deep-research,parallel-search-agent,parallel-search,research-loops,research-strategies,dev-grounded-search}.ts` — research stack
- `src/search/{adaptive-router,recipes,warp-grep}.ts` — search

**Effort**: M (3-5 files: citation-handler.ts, evidence-accumulator.ts, followup-question-generator.ts)
**Rec**: **INTEGRATE** the citation handlers + evidence accumulator. WOTANN's research is good but lacks formal citation tracking.

---

### 20. hermes-agent (NousResearch)
**One-line**: Self-improving agent with built-in learning loop. Creates skills from experience, improves them during use, FTS5 session search with LLM summarization, **Honcho dialectic user modeling**, scheduled automations, parallel subagents, 6 terminal backends (local, Docker, SSH, Daytona, Singularity, Modal).

**Top 3 integration ideas**:
1. **Honcho dialectic user modeling** — explicit user-personality model that deepens across sessions. WOTANN has `intelligence/user-model.ts`; verify if it's dialectic (Honcho-style) or static.
2. **6 terminal backends including Daytona + Singularity** — WOTANN has Docker/Modal/Fly.io; Daytona (serverless persistence with hibernation) and Singularity (HPC containers) would extend reach.
3. **`hermes-already-has-routines.md`** — the self-curating routine pattern. Distinct from cron — these are agent-curated automations the user didn't explicitly schedule.

**WOTANN files that already cover this**:
- `src/intelligence/user-model.ts` — user model
- `src/sandbox/{flyio-backend,modal-backend,docker-backend,terminal-backends}.ts` — terminal backends
- `src/scheduler/cron-scheduler.ts` — scheduling
- `src/learning/{skill-forge,self-evolution,sleep-time-agent,nightly-consolidator}.ts` — self-improvement
- `src/memory/conversation-miner.ts` — session search

**Effort**: M (3-5 files: honcho-dialectic-modeler.ts, daytona-backend.ts, singularity-backend.ts, agent-curated-routines.ts)
**Rec**: **INTEGRATE** Honcho dialectic + Daytona + agent-curated routines. Three separate, real gaps.

---

### 21. GenericAgent (lsdefine)
**One-line**: Self-evolving agent in **~3K LOC** with 9 atomic tools + ~100-line agent loop. Crystallizes execution paths into reusable skills. Token-efficient (<30K context).

**Top 3 integration ideas**:
1. **The minimalist agent loop pattern** — 100-line agent loop, 9 atomic tools, generator-based step dispatch. Reference architecture for WOTANN's `runtime.ts` (which is **338 KB**, way over 800 LOC limit per CLAUDE.md). This is a bone-deep simplicity reference.
2. **Skill crystallization on first task** — first run installs deps, writes script, debugs, **and saves the working version as a one-line skill** for next time. WOTANN has `learning/skill-forge.ts` and `skills/self-crystallization.ts`; verify the "first-run = expensive, second-run = one-line" pattern actually works.
3. **9 atomic tools as a target list** — browser, terminal, filesystem, keyboard/mouse, screen vision, ADB. Confirms ADB (mobile) as a real gap (matches UI-TARS finding).

**WOTANN files that already cover this**:
- `src/learning/{skill-forge,self-evolution,pattern-crystallizer}.ts` — crystallization
- `src/skills/self-crystallization.ts` — explicit
- `src/core/runtime.ts` (338KB!) — anti-example of the minimalist principle

**Effort**: L (refactor runtime.ts from 338KB to <800 LOC = massive surgery)
**Rec**: **DEFER** runtime refactor (already on user's radar per memories). **INTEGRATE** verification that skill-crystallization actually works (audit task, not new code).

---

### 22. financial-services (anthropics)
**One-line**: 10 reference financial-services agents (Pitch Agent, Market Researcher, GL Reconciler, KYC Screener, etc.) shipping as both Claude Cowork plugins and Claude Managed Agent templates.

**Top 3 integration ideas**:
1. **Same-source-two-deployments pattern** — `agent.yaml` + `managed-agent-cookbooks/` mean one source produces both a Cowork plugin and a Managed Agent. WOTANN should be able to ship the same agent definition to (a) Daemon JSON-RPC, (b) Desktop, (c) iOS, (d) external Managed-Agents API. Pattern overlap with cross-surface parity.
2. **Vertical agent templates** — Pitch Agent, GL Reconciler, etc. as starter recipes. WOTANN has `src/recipes/` — could absorb financial-services recipes wholesale.
3. **`managed-agent-cookbooks/<agent>/agent.yaml`** — schema for declarative agent definition. WOTANN's `core/wotann-yml.ts` is the equivalent; cross-pollinate field names.

**WOTANN files that already cover this**:
- `src/recipes/` — recipe system exists
- `src/core/wotann-yml.ts` — YAML schema
- `src/orchestration/{cowork,managed agents-equivalent patterns}` — exists

**Effort**: S (1 file: financial-services-recipe-importer.ts)
**Rec**: **INTEGRATE** as recipe source. Skip the yaml-schema cross-pollination unless WOTANN wants Managed-Agents API compat (then DEFER).

---

### 23. zed (zed-industries)
**One-line**: Multiplayer collaborative editor in Rust with full **agent_panel** (`crates/agent_ui/`), agent_servers, agent_skills, agent_settings, agent_diff (in-editor diff view).

**Top 3 integration ideas**:
1. **`agent_panel.rs` + `agent_diff.rs`** — in-editor agent UI with diff view. WOTANN's Desktop doesn't have a first-class agent panel inside an editor view — this is the inspiration for the Editor tab.
2. **`agent_servers/`** — adapter layer for different agent backends (matches WOTANN's `acp/` directory).
3. **`agent_skills/` crate** — Rust-native skill loader. WOTANN's TypeScript skill loader is fine; not aligned to port.

**WOTANN files that already cover this**:
- `src/desktop/` — Tauri desktop with editor surface
- `src/acp/` (in docs/) — Agent Communication Protocol (Zed pioneered ACP)
- `src/skills/` — skill loader

**Effort**: M (UI work in `src/desktop/`: agent-diff-pane.tsx, in-editor-agent-panel.tsx, plus copy-cat the layout)
**Rec**: **INTEGRATE** agent-diff-pane + in-editor agent panel UX patterns into Desktop. Pure UX inspiration; no code port (Rust → TypeScript). High visual-design value.

---

## Top 10 Must-Integrate (ranked by leverage / effort)

| Rank | Item | Source | Effort | Why |
|---|---|---|---|---|
| 1 | **Karpathy 4-principles overlay** in default system prompt | andrej-karpathy-skills | S | Trivial. Globally improves output quality on every turn. |
| 2 | **Scientific-agent-skills (135 skills) as a skill source** | scientific-agent-skills | S | Plug-and-play 135 verticalized skills via existing skill loader. |
| 3 | **Addyosmani 21 lifecycle skills as a skill source** | addyosmani-agent-skills | S | Same plug-and-play pattern, production-grade lifecycle skills. |
| 4 | **9router RTK tool-result compression** in request path | 9router | S | 20-40% token savings on every tool call. Already-compatible with WOTANN's context layer. |
| 5 | **Squad routing layer** (`@FrontendTeam` → leader picks member) | multica-fresh | M | Closes a real gap in WOTANN's team-templates: stable team-level routing. |
| 6 | **CloakBrowser stealth backend** (Cloudflare Turnstile pass) | CloakBrowser | M | Genuinely novel: passes detections Camoufox alone can't. Closes the bot-detection arms race. |
| 7 | **DAP (Debug Adapter Protocol) tools** (27 ops) | oh-my-pi-can1357 | L | First-of-its-kind: an agent that can set breakpoints, step, inspect frames. Complements WOTANN's existing LSP. |
| 8 | **ADB operator** (Android computer-use) + **action-parser pattern** | UI-TARS-desktop | M | Adds a whole platform (Android), confirmed gap by 2 sources (TARS + GenericAgent). |
| 9 | **Honcho dialectic user model + Daytona backend + agent-curated routines** | hermes-agent | M | 3 small wins: deeper user modeling, hibernating cloud backend, self-curating automations. |
| 10 | **Citation handlers + evidence accumulator** for research | local-deep-research | M | WOTANN's research is good but lacks formal citation tracking — needed for serious research workflows. |

### Honourable mentions (good-but-not-top-10)
- **gstack `/canary` + `/learn` + `/investigate` patterns** (M) — WOTANN has the building blocks; rewiring is medium effort with medium payoff.
- **Zed agent_panel + agent_diff UX** (M) — high design-value for Desktop's Editor tab; pure inspiration, no code port.
- **DeepSeek-TUI per-turn model selector + composer stash** (M) — polish for power users.
- **agentmemory MCP-adapter** (S) — expose WOTANN's memory engine over MCP for other harnesses; strategic positioning play.
- **financial-services recipe import** (S) — 10 production financial-vertical recipes free.

---

## Reasons for Skipping the Rest

| Repo | Reason for SKIP |
|---|---|
| **earendil-pi (Pi)** TUI library | DUPLICATE — WOTANN's Ink TUI already works. Pi's differential renderer is a rewrite, not new capability. HF session-publish is interesting but DEFER until WOTANN has a community to push to. |
| **ppt-master-fresh** | OUT-OF-SCOPE — PPTX generation is a vertical app, not a harness capability. Not what WOTANN does. |
| **supervision (roboflow)** | OUT-OF-SCOPE — Python CV library. WOTANN's vision is OCR/keyframe-focused, not object detection. Bridging Python ↔ TS for this is high effort, low fit. |
| **telegraf** | OUT-OF-SCOPE — metrics collector. WOTANN's connectors + observability are richer for the agent use case. Plugin pattern is interesting but refactoring connectors yields high churn for low gain. |
| **open-agents** sandbox hibernation | DEFER — high-value but only matters once cloud-runtime usage scales. Tier 3 priority. |
| **oh-my-pi Rust core** | OUT-OF-SCOPE — WOTANN is TypeScript-first. Rust rewrite is a strategic bet, not extraction. Only DAP from this repo is INTEGRATE. |
| **ruflo federation** | DEFER — federation is high-value but a 10+ file lift, only matters at team-scale adoption. |
| **GenericAgent runtime refactor** | DEFER — already on user's radar (`src/core/runtime.ts` is 338KB). Massive surgery; not new capability extraction. |
| **agentmemory engine** | DUPLICATE — WOTANN already has 62-file memory system that's strictly more comprehensive (graph-rag, hybrid retrieval, contradiction detection, 11 retrieval strategies). Only adapter is INTEGRATE. |
| **openhuman engine + 118 connectors** | DUPLICATE for engine; WOTANN already has TokenJuice (verify), connectors, voice, channels. Only auto-pull cadence + Obsidian export are INTEGRATE-worthy. |
| **multica-fresh** rest | DUPLICATE — WOTANN has kanban, crews, cowork, hierarchy, delegation. Only Squad routing closes a real gap. |
| **gstack** rest | DUPLICATE — WOTANN has equivalents of 20+ of the 23 skills (canary-monitor, council, dual-persona-reviewer, review-pipeline, spec-to-ship, auto-reviewer, verification-cascade, pre-completion-verifier). Only canary-screenshot-diff + learnings-injection-hook + investigate-gate close real gaps. |
| **9router** provider routing | DUPLICATE — WOTANN's `providers/` already does multi-account, circuit-breaker, budget-downgrader, effort-cascade, oauth-rotator, capability-equalizer. Only RTK token compression is INTEGRATE. |
| **financial-services** managed-agents schema | DEFER — only matters if WOTANN wants Managed-Agents API compatibility. Recipes are INTEGRATE. |

---

## Notes for the Implementer

1. **All "S effort" items can be done in a single sprint** (1-3 days). Suggest batching #1-#4 together as a quality-of-life PR.
2. **Items #5-#10 require design review.** Squad routing and DAP especially deserve `planner` + `critic` agent passes before coding.
3. **Cross-referenced gaps confirmed by ≥2 repos** (high confidence):
   - **ADB / Android computer-use** — UI-TARS, GenericAgent
   - **Skill source ingestion** — addyosmani, scientific-agent-skills, financial-services
   - **Stealth browser backend** — CloakBrowser explicit, Camoufox already in WOTANN
   - **Per-project learnings auto-injection** — gstack, hermes-agent
4. **What this audit didn't find**: nothing that radically changes WOTANN's architecture. The harness is mature; the gains are incremental polish + closing 5-10 specific gaps.
