# WOTANN — Current Surface-Family Audit (Phase 0 Redesign)

**Date:** 2026-05-29 · **Commit:** `a54501f8` (v0.5.94) · **Author:** Phase-0 synthesis (Claude Code, Opus 4.8)

> This is the **cross-surface synthesis**. The per-surface evidence (with `file:line` citations) lives in the sibling sub-documents — read those for the receipts:
> - [`audit-tui.md`](./audit-tui.md) — 269 lines, 100 file:line cites
> - [`audit-desktop.md`](./audit-desktop.md) — 321 lines, 66 file:line cites
> - [`audit-ios.md`](./audit-ios.md) — 212 lines, 68 file:line cites
> - [`no-flicker-technical-investigation.md`](./no-flicker-technical-investigation.md) — 585 lines, 93 cites
> - [`interactive-commands-spec.md`](./interactive-commands-spec.md) — 542 lines, 198 cites, 74 commands inventoried
>
> Method: source-read audit (not live-terminal observation — running the interactive TUI from this harness isn't possible). Every per-surface claim is backed by a `file:line` citation in the sub-docs. Where a claim could not be verified it is marked UNKNOWN there.

---

## 0. The one-paragraph verdict

WOTANN already has more good infrastructure than its surfaces show: a real **cross-surface design-token pipeline** (`src/design/token-emitters/{tui,desktop,ios,w3c-tokens}.ts` generating from one canonical `src/design/tokens.ts`), a capable iOS chat surface, a desktop app that genuinely renders markdown/code/diffs, and a 74-command slash system. The problem is not absence — it is **drift, accretion, and a TUI that fell far behind its own siblings**. The TUI (the surface the user actually tested and called "absolutely shit") is the weakest link by a wide margin: it repaints the whole screen on every token, renders the agent's output as undifferentiated monochrome text, shows *fabricated* status numbers, and advertises features that don't work. The desktop and iOS apps are markedly more mature but suffer from over-scope (iOS) and an unfinished conversation surface (desktop). A coherent redesign is therefore mostly a **consolidation + adoption + TUI-rebuild** exercise, not a greenfield.

---

## 1. Five cross-surface themes (these drive the recommendation)

### Theme A — The token pipeline EXISTS but adoption has drifted
There is a single source of truth (`src/design/tokens.ts`, 10.7 KB) with dedicated per-surface emitters (`src/design/token-emitters/tui.ts`, `desktop.ts`, `ios.ts`, `w3c-tokens.ts`). It generates `desktop-app/src/design/tokens.generated.{ts,css}`, `ios/WOTANN/DesignSystem/WotannTokens.swift`, and the TUI's `src/ui/themes.ts` / `theme/tokens-v3.ts`.
**The drift:** iOS routes tokens through `Theme.swift`, a self-described "LEGACY SHIM" with ~20 hardcoded `TODO(ios-tokens)` literals, and the **brand accent has forked** — iOS primary = Apple-blue `0x0A84FF` vs the canonical cyan `0x06B6D4`. So cross-surface visual coherence is a **de-drift job** (finish adoption, kill the shim, reconcile the accent), *not* a build-from-scratch job. This materially lowers the redesign effort.

### Theme B — Rendering quality is INVERTED (the TUI is the laggard, not the leader)
- **Desktop:** real `MarkdownRenderer`, `CodeBlock.tsx`, Monaco editor, `DiffViewer.tsx`, `ToolCallCard.tsx`.
- **iOS:** inline tool-use/artifacts (`MessageRow → ArtifactView → ToolCallCapsule`), regex syntax highlighting, multimodal composer.
- **TUI:** `Transcript.tsx:184-188` renders `content.split("\n")` as plain monochrome `<Text>`. `markdown-stream.ts` and `diff-engine.ts` are **not imported by the TUI** at all. The agent's code blocks and diffs render as flat gray text.
A coding agent whose terminal can't render code is a decisive quality gap — and it's the surface the user lives in.

### Theme C — "Fake/dead chrome" erodes trust (TUI-specific, but a discipline issue everywhere)
The TUI advertises capabilities it doesn't deliver: the splash promises "@ to reference files" but `@`-completions are **unwired** (`at-completions.ts` is imported only by the retired `ChatView` + `lib.ts`); the status bar shows **hardcoded `0`** for cost/reads/edits/bash and a `content.length/4` token *estimate* (so `$0.000` never moves). Chrome that lies is worse than no chrome — it reads as broken. Any redesign must wire status to real telemetry or remove it.

### Theme D — Accretion / over-scope (consolidation needed on two surfaces)
- **TUI:** `AppV3.tsx` is a **1677-line monolith** with **two near-duplicate agent loops** (host vs side-pane) that have already drifted (the side-pane lacks redirect/queue handling). Three overlapping slash UIs from two command sources.
- **iOS:** **47 view directories / 137 view files** behind 4 tabs, with ~18 untouched single-file scaffolds (many batch-created and never iterated) and ≥10 overlapping "run agents" surfaces. Verdict from the iOS audit: **consolidate aggressively** to ~6-10 real surfaces.

### Theme E — The streaming/tool-use feedback loop (the "addictive" quality) is weakest where it matters most
The Claude Code survey isolates *why* it feels captivating: a **liveness triad** (animated glyph + ticking elapsed-seconds + climbing token count + "esc to interrupt"), **foldable tool blocks** (`●` header → `⎿` result), and a permission prompt that acts as a **trust ratchet**. WOTANN's TUI shows only a 16-char looping "thinking" animation and surfaces tool calls *after* completion, truncated to 180 chars — no live tool status, no reasoning stream. The desktop/iOS render tool-use better but still lack the moment-to-moment liveness. This is the single biggest "feel" gap.

---

## 2. Per-surface scorecard

| Dimension | TUI (Ink/AppV3) | Desktop (Tauri/React) | iOS (SwiftUI) |
|---|---|---|---|
| **Maturity** | Weakest — repainting monolith | Strongest rendering, weak conversation surface | Most feature-complete, over-scoped |
| **Fixed header/footer** | ❌ none (whole column repaints) | ✅ window chrome fixed | ✅ native nav/tab |
| **Flicker** | ❌ severe (no `<Static>`, see RCA) | N/A (DOM) | N/A |
| **Markdown/code/diff render** | ❌ none (raw monochrome) | ✅ Markdown+Monaco+Diff | ✅ regex highlight + artifacts |
| **Tool-use visibility** | ❌ post-hoc, truncated | ✅ `ToolCallCard` | ✅ `ToolCallCapsule` |
| **Interactive commands** | ⚠️ 74 cmds, 2 systems, no inline pickers | ⚠️ partial | ⚠️ partial |
| **Token/theme system** | ✅ themes + 5 palettes | ✅ generated tokens | ⚠️ real tokens + legacy shim drift |
| **Status/telemetry honesty** | ❌ fabricated zeros | ⚠️ partial | ⚠️ partial |
| **Information architecture** | ⚠️ 1677-line shell, dual loops | OK | ❌ 47 dirs / 4 tabs (over-scope) |
| **Biggest single problem** | No `<Static>` + no markdown render + fake status | Conversation/message rendering is the weak spot | IA over-scope + accent/token drift |

Legend: ✅ good · ⚠️ partial/needs work · ❌ broken or absent

---

## 3. What is genuinely GOOD (must be preserved across the redesign)

- **The token pipeline** (`src/design/token-emitters/*`) — keep and *finish adopting*.
- **TUI infrastructure hardened in PRs #35-#38**: `mount-interactive-ink.ts`, `raw-mode-guard.ts` (+ diagnostic refusal), `alt-buffer.ts`, `viewport-guard.ts`, `KittyGraphics.tsx`. Load-bearing; do not break.
- **TUI `PromptInput`** (shared): real multiline, full vim mode, cross-session history + Ctrl+R search + Esc-Esc edit-prev, inline cursor, image paste.
- **TUI slash router** + honest unknown-command contract; **capability-tier threading**; **OnboardingTour** 4-step wizard; **5-palette theming** with live Ctrl+Y cycle.
- **Desktop**: Markdown/Monaco/Diff/ToolCall rendering is the bar the TUI should reach.
- **iOS**: capable chat surface (debounced streaming, multimodal composer, inline artifacts) and *genuinely integrated* platform breadth (Watch/Widgets/LiveActivity/Intents/ShareExtension all wired).

---

## 4. Ranked cross-surface problems (what the redesign must fix)

1. **TUI flicker** — no `<Static>`; whole transcript repaints every token (+ 1 Hz clock, context-trend resample, 120 ms spinner all forcing full-tree renders). *See the flicker RCA for the full source list.* **Hardest + highest-priority requirement.**
2. **TUI has no markdown/code/diff rendering** — the coding agent's output is illegible vs its own desktop/iOS siblings.
3. **No fixed header/footer in the TUI** — the explicit user requirement; AppV3 abandoned a sticky attempt because it conflicted with the hand-rolled scroll model.
4. **No inline command pickers** — `/model`, `/effort`, `/theme` etc. should open in place (Claude Code-style); today there are two command systems and three render surfaces that can disagree.
5. **Fabricated TUI status numbers** + **dead @-completions** — wire to real telemetry or remove.
6. **iOS IA over-scope** (47 dirs / 4 tabs) — consolidate to ~6-10 surfaces.
7. **Cross-surface accent/token drift** — reconcile Apple-blue ↔ cyan; kill the iOS `Theme.swift` shim; route every surface through the generated tokens.
8. **Desktop conversation/message surface** — bring to Codex-class polish (the audit's named weak spot).
9. **Dual TUI renderer fork** (Ink default + OpenTUI opt-in) — decide one path; the OpenTUI fork is an unmaintained parallel agent loop.
10. **Weak live feedback loop** across all surfaces — adopt the Claude Code "liveness triad" + foldable tool blocks.

---

## 5. Open questions surfaced by the audit (for the recommendation memo)
- TUI: **rebuild on a Claude-Code-shaped model** (bottom-pinned composer + `<Static>` render-once history + live streamed tool calls + real markdown/diff) vs incrementally patch the 1677-line `AppV3.tsx`?
- Keep or kill the **OpenTUI renderer fork**?
- iOS: how aggressively to **consolidate** the 47 view dirs (the audit says aggressively; needs product sign-off)?
- Is the cross-surface **accent** cyan (`0x06B6D4`) or Apple-blue (`0x0A84FF`)? (One must win.)

These are carried into [`recommendation-memo.md`](./recommendation-memo.md).
