# WOTANN — Surface-Family Redesign Options (Phase 0)

**Date:** 2026-05-29 · **Author:** Phase-0 synthesis (Claude Code, Opus 4.8)

> Inputs: [`current-surface-audit.md`](./current-surface-audit.md), [`competitor-survey-2026.md`](./competitor-survey-2026.md), [`no-flicker-technical-investigation.md`](./no-flicker-technical-investigation.md), [`interactive-commands-spec.md`](./interactive-commands-spec.md).
> Each option below specifies a **TUI**, **Desktop**, and **iOS** treatment plus the **cross-surface design-token** approach, effort, and risk. The recommendation is in [`recommendation-memo.md`](./recommendation-memo.md).

---

## The decision axes (what actually varies)

1. **TUI shell:** *evolve* the 1677-line `AppV3.tsx` vs *clean-rebuild* an `AppV4` shell (reusing the hardened infra either way).
2. **TUI renderer:** stay on **Ink** (`<Static>` fixes flicker — proven by the RCA and by Claude Code itself) vs migrate to **@opentui/react** (buffer-based).
3. **Sequencing:** TUI-first (fast visible win) vs design-system-first (max coherence, slower).
4. **iOS scope:** de-drift only vs de-drift + aggressive IA consolidation.

The four options below are coherent points in that space. **Option E** is a layering choice that composes with any of them.

---

## Option A — "Parity, evolve V3" (Ink, incremental, TUI-first)

**TUI:** Keep Ink + all V3 infra. Replace the *render layer* in place: introduce `<Static>` committed history + a fixed header + fixed footer + a single live streaming row; add markdown/syntax/diff rendering to the transcript; wire the liveness triad and real telemetry; collapse to one command system + inline pickers. Kill the OpenTUI fork. Leave `AppV3.tsx` as the shell (refactored, not replaced).
**Desktop:** Polish the conversation/message surface (the named weak spot) to Codex-class; route through generated tokens.
**iOS:** De-drift tokens only (kill `Theme.swift` shim, reconcile accent). Defer IA consolidation.
**Tokens:** Finish adoption opportunistically per surface.
**Effort:** ~Medium (TUI ~2-3 wk). **Risk:** Low. **Downside:** the monolith + dual agent loops largely survive; "evolution" may not feel like the clean reset the user wants.

## Option B — "Clean-slate TUI V4" (Ink, rebuild shell, reuse plumbing) ⭐ core of the recommendation

**TUI:** New `AppV4` shell built correctly from day one — `<Static>` history + fixed header/footer + live streaming row + markdown/diff/syntax + one command system + `InlinePicker` + liveness triad + real telemetry. **Reuse only the hardened infra** (`mount-interactive-ink`, `raw-mode-guard`, `alt-buffer`, `viewport-guard`, `KittyGraphics`, theme system, `PromptInput`). Delete the OpenTUI fork *and* the dual agent loops (single loop).
**Desktop:** Polish conversation surface against a **shared render contract** (message / tool-block / code-block / picker / status models defined once).
**iOS:** De-drift tokens; build new chat components against the same render contract.
**Tokens:** One contract, three implementations from the existing emitter pipeline.
**Effort:** ~Medium-High (TUI ~3-4 wk). **Risk:** Medium (must not regress PR #35-#38 hardening — mitigated by reusing that infra untouched). **Upside:** kills accretion; cleanest result; unified contract.

## Option C — "Design-system first" (tokens + contract before shells)

**Order:** Finish the token pipeline + author a shared component/render contract (specs for message, tool-block, code-block, inline-picker, status) *before* touching shells. Then rebuild each surface against it (TUI like B, desktop polished, iOS consolidated).
**Effort:** ~High. **Risk:** Low technical / High schedule. **Downside:** slowest path to the visible TUI win the user is waiting for. **Upside:** maximal long-term coherence — the "textbook right" order.

## Option D — "OpenTUI bet" (rebuild TUI on the buffer-based renderer)

**TUI:** Migrate to `@opentui/react`, whose double-buffered model structurally sidesteps Ink's whole-tree-repaint flicker class; rebuild the shell on it. Desktop/iOS as in A.
**Effort:** High. **Risk:** **High** — OpenTUI is `0.2.x` (immature), the existing fork is unmaintained, you lose the Ink ecosystem (`ink-text-input`, `ink-testing-library`), and **the flicker RCA shows Ink + `<Static>` already eliminates the flicker** — so the renderer risk is largely *unjustified*. Listed for completeness; **not recommended.**

## Option E — "Two-tier shell" (composes with A/B/C)

A *layering* choice, not a standalone: the **default** view is Claude-Code-minimal (single column, thin fixed header, fixed footer); a toggle reveals a **power pane** (tasks / agents / files / diff) for advanced use. Mirrors cross-surface: desktop = collapsible sidebar; iOS = the "Work" tab as the power surface. Keeps the default calm (the density verdict) while preserving wotann's power features. **Recommended as a layer on top of B.**

---

## Comparison matrix

| | A — Evolve V3 | **B — V4 rebuild ⭐** | C — Design-system first | D — OpenTUI |
|---|---|---|---|---|
| Time to visible TUI win | **Fast** | Medium | Slow | Slow |
| Flicker fully fixed | Yes (`<Static>`) | Yes (`<Static>`) | Yes | Yes (by renderer) |
| Kills accretion (monolith/dual loop) | Partial | **Yes** | Yes | Yes |
| Cross-surface coherence | Opportunistic | **Strong** | **Strongest** | Weak |
| Preserves PR #35-#38 hardening | Yes | Yes (reuse infra) | Yes | **At risk** |
| Renderer maturity risk | None | None | None | **High** |
| Effort | Medium | Med-High | High | High |
| Overall risk | Low | **Medium** | Low/sched. | **High** |

---

## Cross-surface design language (applies under A/B/C)

- **One token source, three emitters** (already built): finish adoption; reconcile the accent (cyan `0x06B6D4` recommended canonical) and kill the iOS `Theme.swift` shim.
- **Shared render contract** (define once, implement per surface): `Message`, `ToolBlock` (foldable `●`/`⎿`), `CodeBlock` (syntax-highlighted), `Diff`, `InlinePicker`, `StatusModel` (real telemetry).
- **Motion language:** `fast=120ms / base=200ms / slow=320ms` → spinner cadence (TUI), CSS transitions (desktop), `withAnimation` (iOS).
- **Density:** default-calm everywhere; power surfaces opt-in (Option E).

---

## Phasing (recommended sequencing, independent of option choice)

1. **Phase 0.5 — Shared contract + token de-drift** (small, ~3-4 days): define the render contract; finish token adoption; reconcile accent. Unblocks everything.
2. **Phase 1 — TUI rebuild** (the headline, ~3-4 wk): Option B core. Ships as **v0.6.0**.
3. **Phase 2 — Desktop conversation polish** (~1-2 wk).
4. **Phase 3 — iOS de-drift + IA consolidation** (~2-3 wk; needs product sign-off on the 47→~8 surface cut).

> Recommended option + rationale + open decisions → [`recommendation-memo.md`](./recommendation-memo.md).
