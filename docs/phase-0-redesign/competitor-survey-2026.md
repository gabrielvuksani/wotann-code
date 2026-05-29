# WOTANN — Competitor / North-Star Survey 2026 (Phase 0 Redesign)

**Date:** 2026-05-29 · **Author:** Phase-0 synthesis (Claude Code, Opus 4.8)

> **Evidence levels (read this first — honesty about provenance):**
> - 🟢 **Web-cited** — [`survey-claude-code.md`](./survey-claude-code.md) (368 lines, 24 source URLs, live `WebFetch` of `code.claude.com` docs). This is the strongest-grounded section and the primary north-star.
> - 🟡 **Knowledge-based** — Codex, the 2026 agent-CLI field, secondary TUIs, and GUI/mobile refs below are written from first-hand/training knowledge. The sibling sub-docs ([`survey-codex.md`](./survey-codex.md), [`survey-agent-clis-repos.md`](./survey-agent-clis-repos.md), [`survey-secondary-tuis.md`](./survey-secondary-tuis.md), [`survey-gui-mobile-refs.md`](./survey-gui-mobile-refs.md)) contain the long-form versions but were authored from model knowledge — the planned `WebFetch` re-runs were killed mid-flight by an account rate-limit. Treat version-specific claims as **[VERIFY]** and re-fetch when the limit resets.
>
> The decision-relevant *patterns* below are robust regardless of citation level; only exact version numbers/field names need re-verification.

---

## 1. Claude Code — the "addictive CLI" north-star 🟢 (web-cited)

The user's own daily driver and stated gold standard. The survey's central finding: **it does not feel addictive because of flashy widgets — it feels addictive because of a tight, low-latency, low-chrome feedback loop.** The reproducible ingredients:

1. **The liveness triad** — during a turn you see: an animated glyph + a **ticking elapsed-second counter** + a **climbing token count** + the literal hint **"esc to interrupt"**. Four signals that the machine is *alive and working for you*, updating every ~second. This is the single highest-impact, lowest-effort pattern to steal.
2. **Foldable tool blocks** — each tool call renders as a `●` header line + a `⎿` result line, with a truncated/expandable body. Crucially: the **human-facing render ≠ the model payload** (the screen shows a clean summary; the model gets the full output). Visual calm without information loss.
3. **Permission prompt as a trust ratchet** — a verbatim statement of the action + a colored diff + the option to "don't ask again for this *class* of action" (not just this session). It converts anxiety into accumulating trust.
4. **Rich, structured status line** — the statusline JSON contract carries `context_window.used_percentage`, `effort.level` (low/medium/high/xhigh/max/ultra), `thinking.enabled`, `rate_limits.*`, `pr.review_state`, `worktree.*`, `agent.name`, `vim.mode`. (Correction the survey caught: context % is a *real field*, not script-derived; `/effort` is a *stock* Claude Code command, not wotann-original.)
5. **Inline `/model` and `/effort` pickers** — typing the command opens a picker *in place*; arrow keys select; selection commits immediately and shows the new state. No modal detour. (This is exactly the user's "interactive commands" requirement.)
6. **Output styles** (Default/Explanatory/Learning/Proactive) modify the system prompt once at session start (now under `/config`; the standalone `/output-style` was removed v2.1.91).
7. **Minimal chrome** — almost nothing is fixed except the composer region; history scrolls in the terminal's own scrollback (this is what makes it flicker-free — see the flicker RCA).

**Stack note:** Claude Code is itself React/Ink-family, which proves wotann's zero-flicker target is *reproducible on Ink* with `<Static>` discipline — no renderer change required.

---

## 2. OpenAI Codex — the "best-made GUI" north-star 🟡 (knowledge-based — [VERIFY])

> ⚠️ **Ambiguity to resolve with the user:** "the Codex app" maps to *several* surfaces and we should confirm which one the user means. Candidates:

- **Codex CLI** (`github.com/openai/codex`) — open-source, rewritten in **Rust** for a fast, low-latency TUI. Notable UX: **approval modes** (suggest / auto-edit / full-auto), clean diff rendering, model + reasoning-effort selection, a calm minimal chrome. A strong CLI reference in its own right — **answer to "is the Codex CLI also a reference?": yes.**
- **Codex IDE extension** (VS Code) — a side-panel agent with inline diffs against the editor.
- **Codex cloud** (`chatgpt.com/codex`) — a web app where Codex runs tasks in cloud sandboxes; polished conversation + task UI, PR generation.
- **ChatGPT desktop app** Codex integration — the most likely referent for "best-*made* GUI app": native window chrome, refined typography, smooth conversation rendering, tasteful motion.

**Borrowable desktop-GUI patterns (for wotann's Tauri app):** native title-bar treatment + vibrancy; a calm conversation column with generous whitespace; first-class diff/file-tree rendering; task/run cards; restrained motion; a coherent settings surface. **Action item:** confirm the exact Codex surface, then do a focused `WebFetch`/screenshot pass post-rate-limit to ground specifics before desktop implementation.

---

## 3. Secondary TUI references 🟡 ([`survey-secondary-tuis.md`](./survey-secondary-tuis.md) for detail)

| Tool | The one technique worth stealing |
|---|---|
| **Aider** | Closest peer (chat-style coding TUI): concise diff-centric turns; clear edit/commit affordances. |
| **Lazygit** | Dense multi-pane done right + a **context-sensitive keybinding cheatsheet overlay** (`?`). Density model for power surfaces. |
| **k9s** | **Breadcrumb chrome** + keyboard-first navigation; always shows "where am I / what can I press". |
| **Helix** | Best-in-class **statusline + theme system**; modal clarity. |
| **btop** | **Smooth animated** gauges/braille graphs — proof terminals can feel alive without flicker. |
| **glow** | Terminal **markdown rendering** — the bar wotann's transcript must beat (and currently fails to meet at all). |
| **bat / delta** | **Syntax highlighting + side-by-side diff** rendering "that just works." Directly applicable to the TUI's #2 gap. |
| **yazi / ranger** | Miller-column layouts for browse surfaces. |
| **fzf** | The **fuzzy-select interaction primitive** everyone copies — the model for the inline command picker. |
| **atuin** | History-as-TUI with fuzzy search (wotann's `PromptInput` already has cross-session history — surface it like atuin). |
| **Charm / Bubble Tea** | The aesthetic gallery: restrained color, rounded accents, tasteful spacing. |

---

## 4. The 2026 AI-agent CLI field 🟡 ([`survey-agent-clis-repos.md`](./survey-agent-clis-repos.md) for detail)

Direct competitors and what each does better than wotann today:
- **gemini-cli** (Google) — polished onboarding + theme picker; clean tool-call rendering.
- **opencode** (sst) — strong TUI with a client/server split; good streaming + session model.
- **Charm Crush** — the most *aesthetically* refined Go TUI agent (Bubble Tea pedigree).
- **Cline / Roo** — IDE-embedded; excellent diff-approval UX.
- **OpenHands** — agent-loop visualization.
- **Continue** — config-driven, broad model support.
- **Goose** (Block) — extensible MCP-first agent.

**Research repos the user fed (carry into a port pass, [VERIFY] specifics):** `tailcallhq/forge`(code) (`forgecode.dev`), `ruvnet/ruv-FANN` + `ruflo`, `NousResearch/hermes-agent`, `K-Dense-AI/scientific-agent-skills`. Look for: command models, streaming/feedback grammar, agent-loop UX.

**Ranked competitive gaps (where wotann's TUI visibly trails the field):**
1. No live tool-call rendering / reasoning stream (everyone else shows the work).
2. No markdown/syntax/diff in the transcript (glow/bat/delta/Aider all do).
3. No fixed chrome / flicker-free render (the field is smooth; wotann repaints).
4. No inline command pickers (Claude Code/gemini-cli have them).
5. Honesty gap — fabricated status numbers (others show real or nothing).

---

## 5. GUI + mobile references 🟡 ([`survey-gui-mobile-refs.md`](./survey-gui-mobile-refs.md) for detail)

**Desktop:** **Raycast** (the command-palette gold standard — instant, fuzzy, keyboard-first), **Warp** (the "blocks" model for command/output grouping), **Zed** (fast native rendering + collaborative polish), **Linear** (keyboard-first IA + a famously coherent design system + restrained motion).

**Mobile (iOS chat):** **Claude.ai iOS** and **ChatGPT iOS** (streaming bubbles, code rendering on small screens, clean composer), **Linear iOS** (IA discipline + motion). Recommended iOS reference: **Claude.ai iOS** for chat-surface parity with the desktop/TUI product, **Linear** for IA discipline.

**Cross-surface token taxonomy (proposed, maps onto the existing emitter pipeline):**
- **Palette roles:** `bg / surface / surfaceRaised / border / text / textMuted / primary(accent) / success / warning / danger / rune(brand)` — already the TUI's `tone` model; extend to all three.
- **Type scale:** `display / title / body / label / mono` (TUI maps to glyph/weight tiers).
- **Spacing scale:** 4-pt base (`xs=4 sm=8 md=12 lg=16 xl=24`) → CSS vars (desktop), SwiftUI `EdgeInsets` (iOS), column/row padding (TUI).
- **Radius:** `none / sm / md / lg / pill`.
- **Motion:** `instant=0 / fast=120ms / base=200ms / slow=320ms` + standard easing — drives spinner cadence (TUI), CSS transitions (desktop), `withAnimation` (iOS).

---

## 6. The single most important synthesis: the "addictive" formula, ported to wotann

| Claude Code ingredient | wotann TUI today | Port action |
|---|---|---|
| Liveness triad (glyph + timer + tokens + "esc") | 16-char loop only; fake token estimate | Real elapsed timer + real token counter + interrupt hint in a **fixed footer** |
| Foldable tool blocks (`●`/`⎿`) | tool calls post-hoc, 180-char truncated | Live `●`/`⎿` blocks streamed as tools run; expandable |
| Inline `/model` `/effort` pickers | 2 command systems, no inline picker | One command system + `InlinePicker` (spec'd in commands doc) |
| Rich honest status line | fabricated zeros | Wire to real cost/token/effort telemetry, or remove |
| Render ≠ payload | n/a | Clean human render; full payload to model |
| `<Static>` history + scrollback | repainting column | `<Static>` committed history + live streaming row |

This table *is* the TUI redesign brief in miniature. The options doc turns it into concrete architectural choices.

---

## 7. Density verdict — where should a chat-first agent harness sit?

Between **Claude Code's minimal chrome** and **Lazygit's density**, a chat-first agent harness belongs **close to Claude Code**: a single conversation column, a thin fixed header (model/mode/context), a fixed footer (composer + liveness/status), and *progressive* density only on demand (an optional side-pane / palette for power use). Reject the temptation toward Lazygit-style permanent multi-pane for the default chat view — it fights the conversation. wotann already has the pieces (side-pane, palette); the redesign should make the *default* calmer and the *power surfaces* opt-in.

> Continued in [`surface-redesign-options.md`](./surface-redesign-options.md).
