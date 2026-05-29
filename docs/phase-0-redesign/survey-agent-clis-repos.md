# Competitor Survey — 2026 AI-Agent CLI/TUI Landscape + Research Repos

**For:** WOTANN phase-0 redesign
**Date:** 2026-05-28
**Method:** Live `WebFetch(url, prompt)` on each GitHub README / project site listed in **## Sources**. Every claim below carries the source URL it came from, or is marked **(first-hand)**. WebSearch was non-functional in this harness and was not used. `gh` CLI was unavailable (sandbox returned no output), so cross-checks were done by re-fetching with skeptical prompts.

> **Provenance caveat (important).** WebFetch summarizes pages with a small fast model that, on two GitHub *org/profile listing* pages, **hallucinated** repositories that do not exist (it invented `ruvnet/ruflo` with "56.1k stars" and `NousResearch/hermes-agent` with "171,630 stars"). A direct fetch of `github.com/ruvnet/ruflo` returned **HTTP 404**, proving the fabrication. I have therefore: (a) discarded all star counts (none are trusted), (b) discarded the two fabricated repos and redirected to the real tools, and (c) kept only facts that came back consistently across multiple clean README fetches. Where a single fetch made an unusual claim I could not re-confirm, it is tagged **[single-source]**.

**WOTANN baseline (from project memory, first-hand):** terminal-first AI agent with a TUI from Phase 0, 4 tabs (Chat / Editor / Workshop / Exploit), ~11 providers, free-tier-first, glass UI on companion (desktop/iOS) surfaces, MCP + hooks support, ShadowGit snapshotting, an Ink alt-buffer renderer, and a headless `--print`/`--output` path. Comparisons below are against that product.

---

## Part 1 — Agent CLIs / TUIs

For each: chrome philosophy, streaming/tool-use rendering, command UX, and the ONE thing it does better than wotann.

### 1. Gemini CLI — `google-gemini/gemini-cli`
Source: https://github.com/google-gemini/gemini-cli

- **Chrome philosophy.** "An open-source AI agent that brings the power of Gemini directly into your terminal," self-described as **"terminal-first… designed for developers who live in the command line,"** giving "the most direct path from your prompt to our model." Apache-2.0. Capability-forward; the README is light on visual-chrome detail but documents a `/theme` command and a Keyboard Shortcuts page exist.
- **Streaming / tool-use rendering.** Built-in tools render inline: file operations, shell command execution, web fetch, and **Google Search grounding**. Multimodal input (PDFs, images, sketches → apps). Non-interactive output modes include `--output-format json` and **`--output-format stream-json`** ("newline-delimited JSON events" for real-time/streaming consumption). Conversation **checkpointing** to save/resume sessions.
- **Command UX.** Slash commands (`/help`, `/chat`, `/bug`, plus custom commands), `@`-style references, interactive default (`gemini`) vs scripted (`gemini -p "…"`), model select via `-m`. Config in `.gemini/settings.json`; project context via `GEMINI.md`; `GEMINI_API_KEY`. MCP support for custom integrations. GitHub Action for PR review / issue triage.
- **Models / providers.** Gemini models with a **1M-token context window**; auth via Google OAuth, Gemini API key, or Vertex AI.
- **The ONE thing it does better than wotann:** **A large, zero-setup free tier tied to a consumer Google login** — "60 requests/min and 1,000 requests/day with a personal Google account," plus a real 1M-token context, no API key required. wotann is free-tier-first but depends on the keys a user brings; Gemini hands you a generous quota via OAuth out of the box.

### 2. opencode — `sst/opencode`
Source: https://github.com/sst/opencode

- **Chrome philosophy.** **"The open source AI coding agent,"** TUI-first and explicitly **"not coupled to any provider."** Built by the SST team; the terminal UI is the headline surface (Go client). Distributed as a one-line installer, npm, Homebrew/Scoop/Pacman/Nix, plus a **Desktop App (beta)** for macOS/Windows/Linux.
- **Streaming / tool-use rendering.** Renders agent responses and tool execution inline in real time; `[single-source]` it is described as having a thin TUI client over a server event stream. The README shipped to the fast model was thin on exact visual mechanics, but TUI-first responsiveness is its stated identity.
- **Command UX.** **Two built-in agents toggled with `Tab`** — a default **Build** agent (full access) and a read-only **Plan** agent ("for analysis and code exploration," "asks permission before running bash commands"); a `@general` subagent for multi-step searches. Keyboard-driven; one-line install (`curl -fsSL https://opencode.ai/install | bash`), then `opencode`.
- **Models / providers.** Provider-agnostic / model-agnostic (works with Claude subscriptions and bring-your-own-key); explicitly decoupled from any single provider.
- **The ONE thing it does better than wotann:** **A built-in read-only Plan agent you flip to with one keystroke (`Tab`), with permission-gated bash.** It bakes "think before you act" into the agent set itself, not just a prompt. wotann does not ship an equivalent first-class read-only mode toggle.

### 3. Crush — `charmbracelet/crush`
Source: https://github.com/charmbracelet/crush

- **Chrome philosophy.** **"Glamourous agentic coding"** — "Your new coding bestie, now available in your favourite terminal," built on the **Charm/Bubble Tea** ecosystem ("Industrial Grade: built on the Charm ecosystem"). Aesthetic terminal polish is the explicit selling point. **Works everywhere:** "first-class support in every terminal on macOS, Linux, Windows (PowerShell and WSL), … FreeBSD, OpenBSD, and NetBSD."
- **Streaming / tool-use rendering.** Session-based interface; tool execution is gated by a **permission queue** (you approve tool runs); shows busy state during agent turns.
- **Command UX.** **Sessions** — "maintain multiple work sessions and contexts per project." **Commands palette** of user-invokable skills via **Ctrl+P**. **LSP-Enhanced**: "Crush uses LSPs for additional context, just like you do." **Extensible**: "add capabilities via MCPs (http, stdio, and sse)." Config via `crush.json`.
- **Models / providers.** **Multi-Model**: "choose from a wide range of LLMs or add your own via OpenAI- or Anthropic-compatible APIs" (Anthropic, OpenAI, Groq, …).
- **The ONE thing it does better than wotann:** **Aesthetic terminal craft + LSP-as-context.** Crush is the bar for how a TUI agent should look and feel (Charm's whole reputation) and it feeds the model real LSP symbol data the way a human IDE does. wotann's polish lives mostly on its glass companion surfaces; Crush's in-terminal "good taste" plus LSP grounding is a higher TUI-craft bar.

### 4. Cline — `cline/cline`
Source: https://github.com/cline/cline

- **Chrome philosophy.** **"The open source coding agent in your IDE and terminal."** Primarily a **VS Code extension** (also JetBrains plugin, a CLI, and an SDK). Reads project structure and "makes coordinated changes across your codebase"; "monitors linter and compiler errors as it works, fixing issues … before you even see them." Identity = human-in-the-loop transparency + autonomy.
- **Streaming / tool-use rendering.** "Every edit shows up as a **diff** you can review, modify, or revert." Executes commands and "watches the output in real time," reacting to errors. **Every file edit and terminal command requires your approval** (toggleable auto-approve).
- **Command UX.** **Plan mode vs Act mode**: "In Plan mode, Cline explores your codebase, asks clarifying questions, and lays out a strategy. Once you're aligned, switch to Act mode." **Checkpoints**: "All changes are tracked with checkpoints, so you can easily undo the agent's work." Tracks token/API cost.
- **MCP & orchestration.** Connects to **MCP servers** (databases, APIs, infra; community-built servers). README also cites **Scheduled Agents** and **Multi-Agent Teams** for orchestration.
- **Models / providers.** Claude (Opus/Sonnet/Haiku), GPT, Gemini, **OpenRouter (200+ models)**, AWS Bedrock, Azure/GCP Vertex, local via Ollama, any OpenAI-compatible API.
- **The ONE thing it does better than wotann:** **Per-step checkpoints with one-click undo + a true Plan/Act split, wrapped in mandatory approval gates.** Cline lets you roll back any step and forces review of every edit/command by default. wotann has ShadowGit under the hood but does not surface step-level time-travel or a Plan/Act mode the same way.

### 5. OpenHands — `All-Hands-AI/OpenHands`
Source: https://github.com/All-Hands-AI/OpenHands

- **Chrome philosophy.** **"🙌 OpenHands: AI-Driven Development"** (formerly OpenDevin) — agents that "can do anything a human developer can: modify code, run commands, browse the web, call APIs." Multi-surface, not TUI-first. MIT-licensed (except the enterprise dir).
- **Streaming / tool-use rendering.** Surfaced through a **single-page React GUI** + REST API; agent actions (run command, edit file, browse) and their results stream as an event/conversation view alongside a workspace. (Action/Observation model.)
- **Command UX / interfaces (four).** (1) **CLI mode** — "the easiest way to start," "similar to Claude Code or Codex"; (2) **Local GUI** at a local React app; (3) **Cloud** (sign in with GitHub/GitLab, multi-user, RBAC, Slack/Jira/Linear integrations); (4) **Enterprise self-hosted** in a VPC via Kubernetes. There is also the composable **OpenHands Software Agent SDK** ("the engine that powers everything else") and an **agenthub** of agents.
- **Sandboxing.** Execution is **Docker-sandboxed** (dedicated runtime/containers in the repo) — commands run in an isolated runtime, not the host.
- **Models / providers.** "Claude, GPT, or any other LLM" (provider-flexible; Claude recommended).
- **The ONE thing it does better than wotann:** **Docker-sandboxed autonomy plus a code-first SDK that scales from one local agent to thousands of cloud agents.** A fully-capable SWE agent isolated from the host, embeddable in code and CI. wotann runs on-device with no equivalent sandbox-runtime or "scale to thousands of agents" SDK story.

### 6. Continue — `continuedev/continue`
Source: https://github.com/continuedev/continue

- **Chrome philosophy.** A **platform** for assembling AI code assistants, not one fixed agent: "create, share, and use custom AI code assistants." 2026 positioning leans into **"Source-controlled AI checks, enforceable in CI."**
- **Surfaces.** **VS Code** extension, **JetBrains** plugin, and a CLI named **`cn`** ("the open-source Continue CLI") that runs agents — including **on every pull request as GitHub status checks**, with checks living as markdown in `.continue/checks/` producing pass/fail verdicts and diffs in the PR.
- **Streaming / tool-use rendering.** In agent flows the model invokes tools and proposes changes as accept/reject diffs; on PRs the `cn`-driven checks render as status checks with diffs/verdicts. `[single-source]` finer terminal-streaming mechanics were thin in the fetched README.
- **Command UX.** Assistants are composed from reusable building blocks (models, rules, prompts, docs, context) shareable via the Continue hub; the CI-check workflow is the headline UX.
- **Models / providers.** Model- and provider-agnostic across the hub.
- **The ONE thing it does better than wotann:** **Source-controlled, CI-enforceable AI checks that run on every PR.** Continue turns the agent into a governance gate: checks are version-controlled files that pass/fail PRs in GitHub. wotann has no comparable "agent-as-CI-status-check" governance surface.

### 7. Goose — `block/goose`
Source: https://github.com/block/goose

- **Chrome philosophy.** **"codename goose"** — "a general-purpose AI agent that runs on your machine. Not just for code — use it for research, writing, automation, data analysis, or anything you need to get done." Tagline: "your native open source AI agent — desktop app, CLI, and API." Built in **Rust** "for performance and portability." A general on-machine automation agent, not just a coding assistant.
- **Surfaces.** **Native desktop app** (macOS/Linux/Windows) + a **full CLI** + an **API** to embed it.
- **Extensions / MCP.** "Connect to **70+ extensions** via the Model Context Protocol (MCP)" — integrates external tools through MCP (built-in + third-party). Recipe support is referenced (`CONTRIBUTING_RECIPES.md`, workflow recipes).
- **Streaming / tool-use rendering.** Autonomous loop that installs/executes/edits/tests; `[single-source]` the README was thin on exact reasoning-trace/streaming display.
- **Models / providers.** "Goose works with **15+ providers** — Anthropic, OpenAI, Google, Ollama, OpenRouter, Azure, Bedrock, and more." Provider-agnostic; supports local models (Ollama).
- **The ONE thing it does better than wotann:** **General-purpose on-machine automation via a Rust core spanning desktop + CLI + embeddable API.** Goose is positioned beyond coding (research/writing/data/automation) with the same agent embeddable anywhere via an API. wotann is a coding-centric terminal agent; Goose's "agent for anything, embeddable as a library" breadth is wider.

---

## Part 2 — The User's Research Repos

For each: what it is, and any TUI/UX / interaction patterns (command model, streaming/feedback, agent-loop UX) worth borrowing.

### A. Forge / forgecode — `tailcallhq/forge` → `antinomyhq/forge` (forgecode.dev)
Sources: https://github.com/tailcallhq/forge (**404 — repo moved/renamed**), https://github.com/antinomyhq/forge, https://forgecode.dev

- **What it is.** A **terminal-native, model-agnostic AI software-engineering agent** (brand: **forgecode**, site forgecode.dev). The `tailcallhq/forge` path the user gave now **404s**; the live project is reached via forgecode.dev and the **`antinomyhq/forge`** repo (the Tailcall team's org renamed to Antinomy). Install via `npx forgecode@latest`; runs an interactive REPL in the shell.
- **Interaction model.** Natural-language REPL + **slash commands** for session control + **operating agents/modes**, including a read-only **PLAN/analysis mode** vs an **ACT** mode that can edit/execute. Supports **custom agents** (roles + prompts + tools) and structured multi-step workflows.
- **Streaming / tool-use rendering.** Streams responses in real time and shows tool calls / shell execution inline as it reads and writes files.
- **Providers.** Model-agnostic — Claude, OpenAI, Gemini, and a large catalog via aggregators.
- **Patterns worth borrowing for wotann:**
  1. **Explicit PLAN vs ACT operating modes** — a hard, read-only "think first" gate as its own mode (Cline, opencode, and Forge all ship a variant; it is now table stakes).
  2. **Custom agents composed into reusable workflows** — first-class, shareable multi-step automation rather than one-off prompts; maps cleanly onto wotann's Workshop tab.
  3. **Slash-command session control** as the fast keyboard layer over natural language.

### B. ruv-FANN (and ruv-swarm) — `ruvnet/ruv-FANN`
Source: https://github.com/ruvnet/ruv-FANN

- **What it is.** "A blazing-fast, memory-safe neural network library for Rust" — a complete Rust rewrite of FANN. Tagline: **"Making intelligence ephemeral, accessible, and precise."** It anchors a small ecosystem of sub-projects: **Neuro-Divergent** (27+ Rust forecasting models, "100% Python NeuralForecast compatibility"), and the agent-facing **ruv-swarm** (multi-agent orchestration, described as the "crown jewel," citing a strong SWE-Bench solve rate). (The agent-orchestration *product* most people use day-to-day is its sibling `ruvnet/claude-flow`, see C.)
- **Command model (ruv-swarm).** CLI via `npx ruv-swarm@latest init --claude`, `npm install -g ruv-swarm`, `cargo install ruv-swarm-cli`. The model: pick a **topology** → spawn specialized agents → orchestrate a task → aggregate. Topologies named: **"Mesh, ring, hierarchical, star, custom"** (5). Plus **"7 Cognitive Patterns"** (convergent, divergent, lateral, systems thinking, …). **Native Claude Code integration** via an **MCP server** and the `--claude` init flag.
- **Patterns worth borrowing for wotann:**
  1. **Swarm topologies as a first-class concept** (mesh / ring / hierarchical / star / custom) — a richer multi-agent mental model than a flat "subagents" list, and a natural thing to *visualize* in a TUI.
  2. **Specialized agent roles + parallel execution + result aggregation** surfaced as live status.
  3. **Benchmark-forward presentation** (SWE-Bench numbers up top) — relevant to wotann's TerminalBench target as a trust/marketing signal.

### C. claude-flow — `ruvnet/claude-flow`  (this is the real "ruflo")
Source: https://github.com/ruvnet/claude-flow
**Navigation note:** the user's `ruvnet/ruflo` link is **404 — no such repo** (verified by direct fetch; an org-page summary that "found" `ruflo` was a WebFetch hallucination). The intended tool is **`ruvnet/claude-flow`**, "the leading agent orchestration platform for Claude Code."

- **What it is.** "The leading agent orchestration platform for Claude Code… deploy intelligent AI swarms in seconds." On top of Claude Code it adds **swarm intelligence**, **hive-mind coordination** (a **Queen**-led architecture directing **worker agents**), the **SPARC** methodology (**Specification → Pseudocode → Architecture → Refinement → Completion**) with quality gates, persistent **SQLite-backed memory**, and an automation **hooks** lifecycle.
- **Command UX (high-value, very borrowable).**
  - `npx claude-flow@alpha init --force` to initialize.
  - `npx claude-flow@alpha swarm "build me a REST API"` — fast, **single-objective** tasks.
  - `npx claude-flow@alpha hive-mind wizard` — an **interactive wizard** for guided setup; `hive-mind spawn "objective"` spawns a Queen + workers.
  - Explicit guidance: use **`swarm`** for quick one-offs, **`hive-mind`** for complex, multi-session projects needing persistent memory.
  - `memory query` / `memory stats`; MCP via `claude mcp add claude-flow npx claude-flow@alpha mcp start`.
- **Streaming / feedback / agent-loop UX worth borrowing:**
  1. **Queen + named-worker hierarchy** as a *visualized* live multi-agent status model — a strong TUI element (who is doing what, right now).
  2. **Interactive wizard onboarding** (`hive-mind wizard`) — guided setup beats raw flags for first-run UX.
  3. **Persistent cross-session memory with a queryable dashboard** (`memory stats`) — directly portable to a wotann memory panel.
  4. **Hooks lifecycle emitting coordination events** (pre-task / post-edit / post-task / session-end) → an ideal feed for live status/streaming feedback.
  5. **Two-tier task command** (`swarm` vs `hive-mind`) — a deliberate quick-vs-deep split in the command surface.

### D. Hermes-Function-Calling — `NousResearch/Hermes-Function-Calling`
Source: https://github.com/NousResearch/Hermes-Function-Calling
**Navigation note:** the user's `NousResearch/hermes-agent` reference is **not confirmed to exist** (a WebFetch org-page summary "found" it with an implausible 171k stars and several too-convenient sibling repos; this matches the same fabrication pattern as the `ruflo` case and is treated as unverified). The canonical, confirmed agentic/tool-use repo is **`Hermes-Function-Calling`**.

- **What it is.** The code, **prompt format**, and inference scripts for **structured function calling / tool use** with the Hermes models. It defines the agentic loop: prompt → model emits a tool call → host executes → result returned → model continues.
- **Tool-call wire format (the borrowable core).** Tools are declared in the system prompt inside **`<tools> … </tools>`** (JSON function signatures, e.g. Pydantic-derived schemas). The model emits **`<tool_call> … </tool_call>`** containing `{"name": <fn>, "arguments": <args>}`. Results return inside **`<tool_response> … </tool_response>`** (`{"name": …, "content": {…}}`). Hermes-3 adds an optional **`<scratch_pad>`** with Goal / Actions / Observation / Reflection. Messages use ChatML turns (`<|im_start|>system|user|assistant|tool`). The system prompt instructs the model to "return a json object with function name and arguments within `<tool_call></tool_call>` XML tags." Main loop script: **`functioncall.py`** (recursive: parse `<tool_call>` → execute → wrap output → feed back).
- **Patterns worth borrowing for wotann (rendering tool-use in a TUI):**
  1. **Clear delimited blocks** (`<tool_call>` / `<tool_response>`) make it trivial to **visually segment** reasoning vs invocation vs result — render each as its own styled panel/card.
  2. **Pretty-print `name` + `arguments`** as a labeled "calling tool X with args …" line, then render the response as a **collapsible result block**.
  3. **Stepwise, role-tagged agent-loop visibility** — render each call → execute → response → continue as a discrete step using the ChatML role markers.
  4. **Separate chain-of-thought from the actionable call** (`<scratch_pad>` vs `<tool_call>`) so reasoning is dimmable/collapsible and actions are prominent.
  5. **Schema-driven validation feedback** — surface argument-validation errors inline.

### E. scientific-agent-skills — `K-Dense-AI/scientific-agent-skills`
Source: https://github.com/K-Dense-AI/scientific-agent-skills

- **What it is.** A large library of **Agent Skills for science** (≈142 skills across bioinformatics/genomics, single-cell/RNA-seq, cheminformatics/drug discovery, clinical, imaging, materials/physics, data viz, lab automation, and scientific writing). Tagline: **"Turn any AI agent into an AI Scientist. The #1 Agent Skills library for science."** Built on the open **Agent Skills standard** (agentskills.io).
- **Skill structure.** One **folder per skill** under `skills/`, each with a **`SKILL.md`** (YAML frontmatter incl. `name`, `description`/when-to-use triggers, `metadata.version`) plus code examples, references, and optional `scripts/`. Uses **progressive disclosure** (agent reads `name`/`description` first, loads the body on trigger). A scanning script (`scan_skills.py`) validates SKILL.md and runs a security check (Cisco AI Defense scanner) for prompt-injection/exfiltration.
- **Targets / invocation.** Works with **Claude, Claude Code, Cursor, Codex** (and any Agent-Skills-compatible agent). Install via **`npx skills add K-Dense-AI/scientific-agent-skills`** or **`gh skill install …`** (with `--pin` for reproducibility); skills are **model-invoked** (auto-discovered by matching the task to `description`), or named explicitly in a prompt.
- **Patterns worth borrowing for wotann:**
  1. **Progressive disclosure** keeps the agent's context lean — a TUI can show a **searchable skill palette** (`name` + `description`) without loading bodies.
  2. **Surface which skill was triggered** ("using skill: X" status line) for transparency, and **stream the bundled script's output**.
  3. **YAML-frontmatter standard** enables a **skill browser/manager UI** (enable/disable, view triggers, categorized domain packs).
  4. **Security-scan-before-trust + version pinning** as a model for a trustworthy in-app skill/tool catalog.

---

## Part 3 — Ranked Competitive Gaps

Where wotann visibly falls short of the 2026 agent-CLI field, ranked by how widely the pattern has become table stakes and how consequential the gap is. Each gap cites the competitors that prove it.

### Gap 1 — No first-class read-only PLAN mode / PLAN↔ACT toggle
Evidence: Cline **Plan vs Act** (https://github.com/cline/cline); opencode ships a built-in read-only **Plan** agent toggled with `Tab`, with permission-gated bash (https://github.com/sst/opencode); Forge **PLAN vs ACT** operating modes (https://github.com/antinomyhq/forge). Three independent agents now ship this "think before you act" gate.
Adopt: a dedicated read-only PLAN mode (no writes, no shell side effects) with a single keystroke to ACT, and visibly distinct chrome per mode.

### Gap 2 — Weak step-level safety/time-travel + no sandbox option
Evidence: Cline takes **checkpoints** so you can "easily undo the agent's work" (https://github.com/cline/cline); OpenHands isolates execution in a **Docker sandbox runtime** (https://github.com/All-Hands-AI/OpenHands).
Adopt: surface wotann's existing ShadowGit as a **navigable step-checkpoint timeline** with one-key restore; add an opt-in **sandboxed execution** mode for untrusted/long runs.

### Gap 3 — No shareable, composable workflow/recipe distribution format
Evidence: Goose **recipes** (https://github.com/block/goose); claude-flow **SPARC + hive-mind spawn** workflows (https://github.com/ruvnet/claude-flow); Forge **custom agents + workflows** (https://github.com/antinomyhq/forge); Continue **shareable assistants/blocks via the hub** (https://github.com/continuedev/continue).
Adopt: a first-class, shareable recipe/workflow file (instructions + tools + params + model) with import/run UX — folds directly into wotann's Workshop tab.

### Gap 4 — No multi-agent orchestration model with a visualized status surface
Evidence: claude-flow **Queen + workers hive-mind** and `swarm`/`hive-mind` (https://github.com/ruvnet/claude-flow); ruv-swarm **5 topologies** mesh/ring/hierarchical/star/custom (https://github.com/ruvnet/ruv-FANN); OpenHands **agenthub** + SDK scaling to many agents (https://github.com/All-Hands-AI/OpenHands); Cline **Multi-Agent Teams** (https://github.com/cline/cline).
Adopt: a swarm/sub-agent orchestration mode with a **live status panel** (which agent, role, task, progress) — a high-impact, very TUI-native feature wotann can own visually.

### Gap 5 — Thinner provider breadth + no "agent-as-CI/governance" or large free tier
Evidence: opencode is **explicitly provider-agnostic** with a built-in read-only agent (https://github.com/sst/opencode); Cline reaches **OpenRouter's 200+ models** + Bedrock/Vertex/Azure/Ollama (https://github.com/cline/cline); Continue makes the agent a **source-controlled CI check on every PR** (https://github.com/continuedev/continue); Gemini CLI ships a **large zero-key free tier via OAuth** (https://github.com/google-gemini/gemini-cli).
Adopt: (a) widen the provider catalog (wotann ~11; field leaders reach hundreds via aggregators); (b) add an **agent-as-CI-check / PR-governance** path like Continue; (c) pursue a generous zero-key free path.

### Honourable-mention patterns to adopt (cross-cutting, lower-risk wins)
- **In-app MCP discovery + multi-transport (http/stdio/sse)** — Crush (https://github.com/charmbracelet/crush), Goose 70+ extensions (https://github.com/block/goose), Cline MCP servers (https://github.com/cline/cline).
- **Delimited, panelized tool-use rendering** (reasoning vs `<tool_call>` vs `<tool_response>` as distinct cards) — Hermes-Function-Calling format (https://github.com/NousResearch/Hermes-Function-Calling).
- **Progressive-disclosure skill palette + "using skill: X" status line + security-scanned, version-pinned catalog** — scientific-agent-skills (https://github.com/K-Dense-AI/scientific-agent-skills).
- **Interactive wizard onboarding** for first run — claude-flow `hive-mind wizard` (https://github.com/ruvnet/claude-flow).
- **Persistent memory dashboard with queryable stats** — claude-flow `memory stats` (https://github.com/ruvnet/claude-flow).
- **LSP-as-context** feeding the model real symbol data — Crush (https://github.com/charmbracelet/crush).
- **Command palette (Ctrl+P)** over slash-only command entry — Crush (https://github.com/charmbracelet/crush).
- **A marketed `stream-json` headless mode** for scripting/CI — Gemini CLI `--output-format stream-json` (https://github.com/google-gemini/gemini-cli). wotann already has `--print`/`--output`; market and harden it to this contract.

---

## Sources

Every URL below was fetched live via WebFetch during this survey (2026-05-28). WebSearch was non-functional and not used; `gh` produced no output and was not used.

**Agent CLIs/TUIs**
1. https://github.com/google-gemini/gemini-cli — Gemini CLI README (fetched multiple times with distinct prompts; consistent)
2. https://github.com/sst/opencode — opencode README (fetched multiple times; some fields [single-source])
3. https://github.com/charmbracelet/crush — Crush README
4. https://github.com/cline/cline — Cline README (fetched multiple times; consistent)
5. https://github.com/All-Hands-AI/OpenHands — OpenHands README (fetched multiple times; consistent)
6. https://github.com/continuedev/continue — Continue README
7. https://github.com/block/goose — Goose README

**Research repos**
8. https://github.com/tailcallhq/forge — **HTTP 404** (the user's link; repo moved)
9. https://github.com/antinomyhq/forge — Forge (forgecode) live repo
10. https://forgecode.dev — Forge product site
11. https://github.com/ruvnet/ruv-FANN — ruv-FANN / ruv-swarm README
12. https://github.com/ruvnet/ruflo — **HTTP 404** (the user's link; no such repo — confirmed by direct fetch)
13. https://github.com/ruvnet/claude-flow — claude-flow README (the real "ruflo")
14. https://github.com/orgs/ruvnet/repositories?type=all&sort=stargazers — ruvnet listing (used to locate claude-flow; **this fetch hallucinated a fake `ruflo` repo — discarded**)
15. https://github.com/NousResearch/hermes-agent — **unverified / likely nonexistent** (WebFetch claimed it real with implausible stats; treated as fabrication, see note in Part 2-D)
16. https://github.com/NousResearch/Hermes-Function-Calling — Hermes-Function-Calling README (the canonical agentic/tool-use repo)
17. https://github.com/orgs/NousResearch/repositories?type=all&sort=stargazers — NousResearch listing (**this fetch hallucinated repos/stars — discarded**)
18. https://github.com/K-Dense-AI/scientific-agent-skills — scientific-agent-skills README (fetched multiple times; consistent)

**Dead ends / fabrications caught**
- `https://github.com/ruvnet/ruflo` → **404**. Correct target: `ruvnet/claude-flow`.
- `https://github.com/NousResearch/hermes-agent` → unverified; the org-listing fetch that "found" it (with ~171k stars and several convenient sibling repos) matched the same hallucination pattern as `ruflo`. Correct target: `NousResearch/Hermes-Function-Calling`.
- `https://github.com/tailcallhq/forge` → **404** (repo now under `antinomyhq`, brand forgecode.dev).
- All **star counts** reported by WebFetch were discarded as unreliable (the summarizer invented them on org pages).
- Several `raw.githubusercontent.com/.../README.md` and `#readme` variants returned empty bodies via WebFetch; the canonical `github.com/<owner>/<repo>` HTML pages were used instead.
