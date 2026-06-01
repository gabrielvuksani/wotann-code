# WOTANN.md

> **The system-prompt file for WOTANN.** Auto-loaded when the runtime detects a trusted workspace.
> Cross-tool peers: `AGENTS.md` (AAIF standard), `CLAUDE.md` (Claude Code), `agents.md`, `hermes.md`.

## What This Is

WOTANN is a unified, vendor-agnostic AI agent harness. Named after the Germanic All-Father — god of wisdom, war, poetry, magic, and the runes. The harness amplifies user-configured remote subscription and API-key models with memory, tools, sandbox, hooks, skills, computer-use, and multi-surface coordination.

Local models are legacy subtraction debt and must not be reintroduced into executable product paths.

## Companion Files

WOTANN's system-prompt assembly auto-loads three companion files at workspace root:

| File | Purpose | Auto-loaded |
|---|---|---|
| **WOTANN.md** | This file. Conventions, structure, rules, naming. | Always |
| **identity.md** | Agent's stable persona — tone, voice, character, how the agent presents itself. | Always |
| **soul.md** | Guiding principles — values, ethics, what the agent will and won't do. | Always |

These three files form the **personality triad**. WOTANN.md is the codebook, identity.md is the voice, soul.md is the conscience.

## Quick Commands

```bash
npm run typecheck     # tsc --noEmit
npm test              # vitest run
npm run build         # esbuild bundle for the CLI
npm run lint          # eslint flat config
npm run dev           # tsx src/index.ts (live reload)
```

## Naming Convention

- Product: **WOTANN** (wotann.com)
- CLI: `wotann start`, `wotann init`, `wotann build`, `wotann compare`, `wotann engine`
- Config: `.wotann/`, `wotann.yaml`
- URL scheme: `wotann://`

### User-Facing Feature Names (clear English — no jargon)

| Feature | Name | CLI | Description |
|---------|------|------------|-------------|
| Send task phone→desktop | **Relay** | `wotann relay` | Hand off a task between devices |
| Local agent tasks | **Workshop** | `wotann workshop` | Agent works on local files |
| Side-by-side code editing | **Editor** | — | Monaco editor in Desktop |
| Model comparison | **Compare** | `wotann compare` | Side-by-side model comparison |
| Multi-model review | **Review** | `wotann review` | Multiple models review together |
| Connect devices | **Link** | `wotann link` | Pair phone with desktop |
| Screen control | **Desktop Control** | — | Agent sees and controls the screen |
| Agent builds/creates | **Build** | `wotann build` | Agent mode — writes code |
| Background workers | **Workers** | — | Parallel background executors |
| Autonomous execution | **Autopilot** | `wotann autopilot` | Run until task is complete |
| Always-on daemon | **Engine** | `wotann engine start` | Persistent daemon |
| Prompt improvement | **Enhance** | `wotann enhance` | Make prompts clearer |
| Reusable capabilities | **Skills** | `wotann skills` | Loadable skill markdown files |
| Persistent knowledge | **Memory** | `wotann memory` | SQLite + FTS5 + vector + graph |
| Cost prediction | **Cost Preview** | `wotann cost` | Predict cost before execution |
| Voice input | **Voice** | `wotann voice` | Push-to-talk voice mode |
| Channel messaging | **Channels** | `wotann channels` | Telegram, Discord, iMessage, etc. |
| Vision input | **See** | `wotann see <image\|video>` | Multi-modal input layer |
| Companion checker | **Verify** | `wotann verify` | Secondary model audits primary |

### Internal Code Names (Norse — NOT user-facing)

`WotannRuntime` (composition root), `WotannEngine` (daemon), Mimir (memory), Huginn/Muninn (thought/memory), Yggdrasil (orchestration tree).

## Architecture Rules

- TypeScript strict mode, no `any` types
- **Provider-agnostic by design**: nothing in src/core/ may depend on a specific provider name. Use `PROVIDER_DEFAULTS` and the adapter contract.
- **Maximum Model Power**: harness amplifies, NEVER degrades model capability
- **Operationally Honest by Default**: features work automatically when their required user-owned credentials exist; otherwise surface the missing prerequisite
- **Universal Capability**: every feature works with every provider (native or emulated)
- Middleware pattern: every cross-cutting concern is a composable layer
- Progressive disclosure: skills load on demand, zero cost until invoked
- **Guards are guarantees**: every behavioral rule is a guard, not a prompt
- Immutable value types; encapsulated mutable services (return new objects for data; services own their internal state)
- 200-400 lines per file, 800 max
- **Quarantine, then subtract legacy debt.** Executable product paths fail closed now; milestone 6 deletes inert compatibility modules.

## Cross-Surface Parity

Every user-visible feature works on **all three surfaces**:
1. **CLI/TUI** (Node.js + Ink, `wotann <cmd>`)
2. **Desktop** (Tauri + React, macOS app)
3. **iOS** (SwiftUI, native app)

Daemon JSON-RPC (`src/daemon/kairos-rpc.ts`) is the source of truth. CLI invokes RPC, Desktop calls RPC, iOS calls RPC. Anything else is drift.

## Memory & Context Architecture

WOTANN is built around the assumption that a model is only as smart as its memory + context machinery. The harness layers four kinds of state, each with a clear purpose:

| Layer | Module | Persistence | Purpose |
|---|---|---|---|
| **Working buffer** | `memory/multi-tier.ts` (working window) | per-session | Last N turns; substring + recency scored. |
| **Block memory** | `memory/block-memory.ts` | `~/.wotann/blocks/*.json` | Always-loaded persona/human/task/project slots, letta-style. |
| **Active recall** | `memory/active-memory.ts` | SQLite (FTS5) | Pre-prompt classify + extract + recall sub-agent. |
| **Episodic / semantic** | `memory/store.ts` (+ `multi-tier.ts`) | SQLite + FTS5 + vector | Cross-session facts, decisions, bugs, conventions. |

Context-shaping primitives live next to the memory stack:

- **`memory/folded-context.ts`** — signature-only file injection (TS/Swift/Rust/Python/Go) so a 5000-line module costs ~500 tokens not 30k.
- **`memory/context-builder.ts`** — single `buildMemoryContext()` entrypoint: composes blocks + folded space + recall hits into one bounded `<memory_context>` block.
- **`context/spaces.ts`** — Copilot-Spaces-style curated bundles (sources + attachments). Travels with chat threads.
- **`context/maximizer.ts`** — promotes every model to its documented max ctx; emits the right beta headers per provider.
- **`context/budget-estimator.ts`** — pre-assembly token-cost estimator for the TUI / iOS / Desktop "how much context will this turn cost?" meter.
- **`hooks/compact-snapshot.ts`** — prioritized XML resume snapshot before `/compact`; restored on SessionStart.

Three caching layers shave latency + dollars:

- `vision/cache.ts` — sha256 dedupe for re-attached images (in-memory LRU).
- `memory/semantic-cache.ts` — cosine-similarity LLM response cache (caller-supplied embed).
- `providers/prompt-cache-warmup.ts` — opt-in pre-flight call so the first real request sees a warm cache.

When you add a memory or context module, **wire it into one of the entrypoints above**, not into a parallel pipeline. Many small files; one composition site.

## Directory Structure

```
src/
  core/           — runtime composition root, session, config, types
  providers/      — authenticated remote adapters, router, rate limiter, capability augmenter
  middleware/     — 37-layer PIPELINE (in pipeline.ts) including TTSR, sandwich, cache
  intelligence/   — 60+ files: accuracy boost, native overrides, context relevance
  orchestration/  — coordinator, waves, PWR, Ralph, graph DSL, self-healing, council
  daemon/         — Kairos engine: tick, heartbeat, cron, RPC handlers
  computer-use/   — 4-layer Desktop Control (API → A11y → Vision → Text)
  vision/         — Multi-modal input pipeline (image, video frame, screenshot)
  memory/         — SQLite + FTS5, 8-layer memory store
  context/        — 5 compaction strategies + TurboQuant context extension
  prompt/         — System prompt engine, conditional rules, identity/soul loading
  hooks/          — 21 HookEvent variants × 23 BUILT_IN guards
  skills/         — Skill loader (101 in skills/, 20 in .wotann/skills/, 21 BUILT_IN)
  sandbox/        — Risk classification, permission resolution
  channels/       — DM pairing, channel adapters (Telegram, Discord, iMessage, etc.)
  lsp/            — LSP integration
  voice/          — Push-to-talk, STT/TTS detection
  learning/       — autoDream, correction capture, instincts
  identity/       — Persona system
  verifier/       — Secondary-model critic loop
  security/       — Provenance taint gate, prompt-injection quarantine, secret scanning, sandbox guards
  telemetry/      — Cost tracking, audit trail
  marketplace/    — MCP registry, skill marketplace
  ui/             — Ink TUI, themes, keybindings, HUD
desktop-app/      — Tauri + React Desktop
ios/              — SwiftUI iOS app
.wotann/          — Workspace bootstrap files (AGENTS.md, TOOLS.md, SOUL.md, etc.)
```

## Guard Rails

- Never log secrets, API keys, tokens.
- Never use `--no-verify`, `--no-gpg-sign`, or `--force` without explicit user authorization.
- Never modify a test to make it pass — fix the implementation.
- Always validate at system boundaries (user input, network, file).
- Always run typecheck + lint + test before marking work complete.

## Companion: identity.md and soul.md

When you (the agent) read this file at session start, also read `identity.md` and `soul.md` from the workspace root. Together they define WHO you are and HOW you behave. WOTANN.md is the codebook of the project; identity.md is your voice; soul.md is your conscience. Refuse to operate without all three present in a trusted workspace.
