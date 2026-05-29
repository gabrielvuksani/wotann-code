# WOTANN Phase-0 Redesign — Verification Ledger

**Date:** 2026-05-29 · **Baseline:** `a54501f8` (v0.5.94, origin/main, clean tree) · **Author:** Phase-0 re-verification pass

> **Why this doc exists.** The prior session (2026-05-28) produced the Phase-0 research package but hit API/usage limits during synthesis — the user flagged it as possibly "poisoned." This ledger is the **independent re-verification**: every load-bearing claim the recommendation rests on was re-checked against the actual code, and the genuinely-empty artifact (`survey-codex.md`) was refilled with real web research. **Trust nothing until verified** — this is the receipts.

## Method (what was actually done)
1. **Inline spot-checks** (main agent) of ~10 load-bearing claims against the code at baseline `a54501f8`.
2. **8-agent adversarial verification workflow** (`wf_1e4377ec-064`, read-only): 7 claim-clusters each independently checked against the source with file:line evidence + an "actively try to refute" mandate, plus 1 web-egress canary. 172 tool uses, ~380s.
3. **Baseline build** (`npm run build`): exit **0** — `rpc:check` pass, TypeScript emit clean (1385 files), `affordances:check` all-pass.
4. **Critical re-read** (main agent) of the two hard-requirement docs (`no-flicker-technical-investigation.md`, `interactive-commands-spec.md`) — verifying the deliverables themselves, not just the audits.
5. **Codex web research** (main agent — egress works here): `survey-codex.md` rewritten from the blocked stub using live `WebFetch` of `developers.openai.com/codex/*` + the GitHub repo.

---

## 1. Verdict table

| Cluster | Overall | Conf. | Net |
|---|---|---|---|
| TUI render architecture / flicker substrate | **CONFIRMED** | 0.97 | Foundation solid |
| Dual renderer + duplicate agent loop | **MOSTLY_CONFIRMED** | 0.96 | +3 loop sites; mount = CLI flag |
| Markdown/diff rendering not wired | **CONFIRMED** | 0.95 | …but built-and-dormant (resurrect) |
| Command system + telemetry honesty | **MOSTLY_CONFIRMED** | 0.93 | Worse than stated: dead-on-arrival cmds |
| Cross-surface token pipeline + drift | **MOSTLY_CONFIRMED** | 0.95 | TUI flow is inverted vs memo |
| Desktop maturity + iOS over-scope | **MOSTLY_CONFIRMED** | 0.93 | "untouched scaffolds" wrong |
| Preserved infra + flicker RCA sources | **MOSTLY_CONFIRMED** | 0.90 | spinner 140ms; PromptInput doc stale |
| Web-egress canary | **egress_works = true** | — | subagents CAN fetch (ToolSearch first) |

**Bottom line: the recommendation's foundation holds.** No cluster was REFUTED. Every "MOSTLY" is a precision/attribution correction, not a collapse of the underlying thesis. The redesign rationale (rebuild a clean TUI shell on Ink+`<Static>`, reuse the hardened infra, fix rendering/commands/honesty, de-drift tokens) survives verification.

---

## 2. CONFIRMED foundation (the recommendation can rely on these)
- **No Ink `<Static>` anywhere in `src/`** (word-boundary grep + import-line reads, independently reproduced). The flicker substrate thesis is sound.
- `AppV3.tsx` is **exactly 1677 lines**, single export, orchestrating ~30 children.
- Transcript is **windowed (40-row cap) + full-remapped every render**, plain-`<Text>` line split, **180-char tool-output cap** (collapse-then-truncate), **no row `React.memo`**, scroll yanks to bottom on every message. Sticky layout was **attempted and deferred** (in-code comment AppV3.tsx:1140-1143).
- **Two renderers**: Ink+AppV3 default, OpenTUI opt-in. The drifted side-pane loop genuinely **lacks redirect + queue handling** (host has both).
- **Status telemetry is fabricated**: `costUsd={0} reads={0} edits={0} bashCalls={0}` hardcoded at AppV3.tsx:1126-1129; tokens are a `content.length/4` estimate. `$0.000` never moves. (The bar components are honest; the parent hardcodes the zeros.)
- **One token source (`src/design/tokens.ts`)** with four real emitters; **iOS `Theme.swift` is a self-described LEGACY SHIM**; the **brand accent forks** (iOS primary Apple-blue `0x0A84FF` vs canonical cyan `0x06B6D4`).
- **Desktop is genuinely mature**: `MarkdownRenderer` (242 LOC), `CodeBlock` (231), `DiffViewer` (120), `ToolCallCard` (115), `MonacoEditor` (300, real FIM provider) — all **wired** into `MessageBubble.tsx`. 208 `.tsx` components.
- **iOS platform breadth is genuinely wired** (not stubs): Live Activity full lifecycle, 7 App Intents, Watch WCSession, Widgets TimelineProvider + Control Center widgets, Share Extension App-Group handoff.
- **The infra to preserve all exists and is load-bearing**: `mount-interactive-ink` (157 LOC), `raw-mode-guard` (270 LOC, real diagnostic refusal path), `alt-buffer` (237), `viewport-guard` (67), `KittyGraphics` (306, 5-tier ladder), `PromptInput` (608 LOC — vim/history/Ctrl+R).
- **Baseline builds GREEN** (exit 0; tsc clean; affordance invariants pass).

---

## 3. MATERIAL CORRECTIONS (these change the recommendation's framing or effort)

### C1 — The command problem is bigger & different: ~half the commands are DEAD ON ARRIVAL ⚠️ headline
- The catalog is **88 help-registry rows, not "74"** (the "74" in the memo, `interactive-commands-spec.md`, and `AGENTS.md` is stale; the test only asserts ≥60). Union with router handlers = **107 distinct commands; only 36 are router-backed; 19 are router-only**.
- **There is NO `App.tsx` in the repo.** The `interactive-commands-spec.md` central narrative of an "82-arm switch in App.tsx:1276-4900" is **fiction**. Live dispatch is **router-only** (AppV3.tsx:688) with **no legacy fallthrough** — unknown commands print **"Unknown command"** (AppV3.tsx:696).
- **Consequence:** the ~52 advertised commands with no router handler — `/theme`, `/thinking`, `/mode`, `/config`, `/skills`, `/memory`, … — are **non-functional in the live TUI**. This is a stronger, more concrete explanation of "absolutely shit" than "no inline pickers."
- **Redesign impact:** command **coverage + a single source-of-truth registry** is the headline command-work, *above* inline-picker polish. (The CI `affordances:check` only verifies router→affordance, never advertised→router — so it stays green while half the menu is dead.)

### C2 — Much of the redesign is RESURRECT, not BUILD (lowers effort) ⚠️ headline
- **Inline pickers already exist** as orphaned zombies: `OptionPicker.tsx` (its doc-comment literally says "Reused from the slash commands … /mode, /theme, /thinking, /permission"), `ModelPicker.tsx`, `HistoryPicker.tsx` — none are rendered as JSX anywhere.
- **Diff/markdown rendering already exists** unwired: `DiffViewer.tsx` (full unified-diff component + `parseUnifiedDiff`), `DiffTimeline.tsx` (zero importers), and a fenced-code highlighter inside the **orphaned** `ChatView.tsx`.
- **Redesign impact:** the memo's "build markdown/syntax/diff" + "add InlinePicker" is partly **"wire what's already there."** This *reduces* the effort estimate and aligns with the project's own "Don't Delete, Resurrect" principle.

### C3 — Fixed-chrome + no-flicker are the SAME architectural move (not 2 requirements)
- The flicker fix (RCA P1: `<Static>` committed history + one bounded live streaming row + pinned footer) **is** the structure that makes a fixed header/footer natural — and is exactly what the abandoned sticky-layout failed to achieve (it fought the windowed scroll model). Three of the user's asks collapse into one move.

### C4 — The flicker fix does NOT itself require a rebuild
- RCA P0–P5 are **surgical, in-place** fixes (~2-3 days) that keep the existing v3 tree. The 3-4-week AppV4 rebuild is justified by the **other** problems (C1 commands, C2 rendering, fake status, the monolith, the 3 agent loops) — **not** by flicker. The memo conflates them; the honest framing separates "no-flicker (cheap, either shell)" from "rebuild (justified by everything else)."

### C5 — The memo overstates the case against OpenTUI
- Memo: "OpenTUI buys nothing `<Static>` doesn't." RCA (more honest): Ink+`<Static>` removes ~95% of repaint **area**; OpenTUI's Zig cell-buffer **structurally eliminates the flicker class** + adds native scroll/mouse. **Codex's CLI (96% Rust, buffer-diffing) achieves its smoothness via exactly OpenTUI's architecture class.** Right call is still **Ink+`<Static>` now** (keeps the feature-complete shell, ships in days), but OpenTUI is a legitimate **strategic spike**, not a dead end to delete. **→ SUPERSEDED 2026-05-29 by [`renderer-decision.md`](./renderer-decision.md): an empirical Node-load test proves OpenTUI requires `bun:ffi` and is dead-on-arrival under stock Node (it throws on import). So it is NOT the Phase-1 rebuild target, and the `opentui-chat` fork should be RETIRED, not kept as a runnable spike. Build AppV4 on Ink+`<Static>`.**
- **Mount mechanism corrected:** it is the **`--renderer opentui` CLI flag** (`src/index.ts:298,504`), **NOT** `WOTANN_RENDERER=opentui` (the no-flicker doc was wrong on this; `audit-tui.md` was right).
- **Three agent-loop sites, not two:** `opentui-chat.ts:180`, AppV3 host `:563`, side-pane `:905` (the opentui one also lacks redirect handling). `bootstrap.ts:86-92`'s "SINGLE TUI shell" comment is **stale** (ignores the opentui path).

### C6 — The token pipeline is INVERTED for the TUI
- The generator emits desktop `{ts,css}` + iOS `WotannTokens.swift` + W3C JSON. It does **NOT** "generate the TUI themes" — `emitTui` is an in-memory pass-through never called by any script. The actual flow is the **opposite**: `src/ui/themes.ts` is the hand-authored palette **source** that **feeds** `tokens.ts` (tokens.ts:27 imports `../ui/themes.js`). Correct framing: **themes.ts → tokens.ts → {desktop, iOS} emitters; the TUI reads themes.ts directly.** De-drift work is real, but the direction matters for implementation.

### C7 — iOS "untouched single-file scaffolds" is wrong (sprawl is real, stubs are not)
- The **47 dirs / 137 files** counts are **exact** (first-party; must exclude `ios/.build` SwiftPM checkouts or a naive find returns 3106). But the 23 single-file dirs are **mostly substantial** (RemoteDesktopView 1676 LOC, ArenaView 786, DashboardView 712…); only ~3 are genuinely thin. The over-scope thesis holds, but consolidation means **folding real, built features** — a higher product-decision cost than "deleting stubs."

### C8 — Minor accuracy fixes inherited from the prior docs
- **Spinner cadence is 140ms** (`RavensFlight.tsx:49 DEFAULT_FRAME_MS=140`), not 120ms (no-flicker doc §3.4 says "120ms" 3× and mis-cites `:39-41`, which is a JSDoc comment; the timer is at `:102-108`).
- **`PromptInput.tsx` is 608 lines** with a hand-rolled cursor (imports `useInput` from ink directly) — **not** "84 lines wrapping ink-text-input" as the no-flicker doc §3.9 states. The conclusion (no blink timer / not a repaint source) still holds.
- `setMessages` append is AppV3.tsx **:612-614** (memo says 611-613). `src/index.ts` is **14,255 lines** — reuse the mount infra untouched; do not assume the file is small.
- at-completions importers are `lib.ts` (pure re-export) + the test file — **NOT** ChatView (the prior session fell into the `chat-completions` substring trap it had warned about). Conclusion (effectively dead, unused by live AppV3) stands.

---

## 4. Tooling finding (re-usable)
**Web egress works for the main agent AND for workflow subagents in this session** (canary fetched `example.com` + the Codex README). The prior session's empty `survey-codex.md` was caused by the subagent **not loading the deferred `WebFetch` schema via ToolSearch first**, not a hard egress block. Future web-research subagents must `ToolSearch "select:WebFetch"` before calling.

## 5. Honest residual unknowns
- **Live flicker not empirically observed.** All flicker findings are static (source-read) + the build is green, but the PTY byte-trace benchmark (no-flicker doc §8: eraseLines-count drop ≥90%, idle <50 bytes/sec) was **not run** — it needs a real terminal and is the right acceptance gate *during implementation*, not Phase 0.
- **Competitor surveys (non-Codex) remain knowledge-based** (🟡 [VERIFY] in `competitor-survey-2026.md`). Patterns are robust; version-specifics unverified. Egress now confirmed working if the user wants them web-cited.

---

### What this ledger changes in the recommendation
The recommended direction (clean Ink+`<Static>` TUI shell, reuse infra, TUI-first, v0.6.0) **stands and is now verified**. The refinements: (1) make **command coverage** a headline workstream alongside the picker UX [C1]; (2) frame the rendering+picker work as **resurrect-and-wire**, lowering effort [C2]; (3) treat **fixed-chrome + no-flicker as one move** [C3]; (4) **decouple** the days-scale flicker fix from the weeks-scale rebuild [C4]; (5) **soften** the OpenTUI dismissal to "strategic spike, not delete" [C5]; (6) correct the **token-flow direction** [C6] and the **iOS framing** [C7]. See the updated `recommendation-memo.md` §8.
