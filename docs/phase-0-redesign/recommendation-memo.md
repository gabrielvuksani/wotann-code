# WOTANN — Phase 0 Surface-Family Redesign: Recommendation Memo

**Date:** 2026-05-29 · **Commit baseline:** `a54501f8` (v0.5.94) · **Author:** Phase-0 synthesis (Claude Code, Opus 4.8)
**Status:** RECOMMENDATION — **re-verified 2026-05-29** (foundation CONFIRMED; framing refined — see §8 + [`VERIFICATION-LEDGER.md`](./VERIFICATION-LEDGER.md)). Awaiting user decisions before any implementation.

> Evidence base: [`current-surface-audit.md`](./current-surface-audit.md) · [`competitor-survey-2026.md`](./competitor-survey-2026.md) · [`surface-redesign-options.md`](./surface-redesign-options.md) · [`no-flicker-technical-investigation.md`](./no-flicker-technical-investigation.md) · [`interactive-commands-spec.md`](./interactive-commands-spec.md) · plus the per-surface sub-docs (`audit-*.md`, `survey-*.md`).

---

## 1. Recommendation in five sentences

Rebuild the **TUI shell as a clean `AppV4`** on **Ink** (Option B) — `<Static>` render-once history + fixed header/footer + a live streaming row + real markdown/syntax/diff rendering + a single command system with inline pickers + the Claude-Code "liveness triad" + *honest* telemetry — reusing the hardened mount/guard/alt-buffer/KittyGraphics/theme/`PromptInput` infrastructure untouched and **deleting the OpenTUI fork and the duplicate agent loop**. Precede it with a small **Phase 0.5** that defines a shared render contract and finishes cross-surface **token de-drift** (reconcile the accent to canonical cyan `0x06B6D4`, kill the iOS `Theme.swift` shim), so the desktop and iOS work inherits it. Ship the TUI rebuild as **v0.6.0** (a minor bump that signals a visible change), then phase desktop conversation-polish and iOS consolidation behind it. Do **not** bet on the OpenTUI renderer (Option D) — the flicker investigation proves Ink + `<Static>` already eliminates flicker, so that renderer risk is unjustified. Target **parity** with Claude Code's feel first (liveness, foldable tool blocks, inline pickers), then **surpass** it using wotann's unique strengths (multi-provider, verifier, memory, cross-surface continuity).

## 2. Why this option (the reasoning)

- **It attacks the user's exact words.** "Fixed header/footer," "shouldn't flicker," "interactive commands" map 1:1 to: fixed chrome, `<Static>` + targeted render fixes, and the `InlinePicker` spec. "Captivating/addictive" maps to the liveness triad + foldable tool blocks.
- **A clean shell, not another patch.** The TUI has been revised many times (Codex Phase 17, Phase H sticky-layout, minimal-chrome, ribbons) and the user still rejects it. The problems are structural — a 1677-line monolith with two drifting agent loops, no `<Static>`, fabricated status, dead `@`-completions. Evolving it (Option A) carries that debt forward; a clean `AppV4` render layer sheds it while **keeping the genuinely good plumbing** (the infra just hardened in PRs #35-#38, `PromptInput`'s vim/history, the slash router, the theme system).
- **The expensive cross-surface infrastructure already exists.** One token source + per-surface emitters (`src/design/token-emitters/*`) are built. Coherence is a *de-drift* job, not a build job — which is why Phase 0.5 is small.
- **Ink is sufficient and lower-risk than OpenTUI.** The flicker RCA enumerates every source (no `<Static>`, 1 Hz clock, per-token context resample, 120 ms spinner, index-based keys) and each has a known Ink fix. Claude Code — also Ink-family — proves zero-flicker is reproducible. OpenTUI (`0.2.x`, unmaintained fork, loses the Ink ecosystem) buys nothing the `<Static>` fix doesn't already deliver.
- **TUI-first respects the pain.** The user tested the TUI and called it "absolutely shit." Shipping a visibly-better TUI as v0.6.0 first delivers the win fastest; desktop/iOS follow.

## 3. What concretely CHANGES vs what STAYS

### TUI
**Changes:** new `AppV4` shell; `<Static>` committed history + live streaming row (kills flicker); **fixed header** (model · mode · context%) + **fixed footer** (composer + liveness triad: glyph · elapsed-seconds · token count · "esc to interrupt"); real **markdown/syntax/diff** rendering in the transcript (wire `markdown-stream.ts` + `diff-engine.ts`, add syntax highlighting); **one** command system + **`InlinePicker`** for `/model` `/effort` `/theme` etc.; **honest status** (real cost/token/effort telemetry or removed); foldable `●`/`⎿` tool blocks streamed live; remove dead `@`-completions or wire them; delete the OpenTUI fork + the side-pane duplicate agent loop.
**Stays:** `mount-interactive-ink`, `raw-mode-guard` (+ diagnostic refusal), `alt-buffer`, `viewport-guard`, `KittyGraphics`, theme system + 5 palettes + Ctrl+Y, `PromptInput` (vim/history/Ctrl+R/inline cursor), the slash router + honest unknown-command contract, capability-tier threading, OnboardingTour.

### Desktop (Tauri/React)
**Changes:** polish the conversation/message surface (the audit's named weak spot) to Codex-class; render against the shared contract; consume generated tokens fully.
**Stays:** Markdown/Monaco/`DiffViewer`/`ToolCallCard` rendering (already good — this is the bar), window chrome, daemon SSE bridge.

### iOS (SwiftUI)
**Changes:** kill the `Theme.swift` legacy shim and the ~20 hardcoded `TODO(ios-tokens)` literals; reconcile the accent to canonical cyan; **consolidate IA** from 47 view dirs / 4 tabs toward ~6-10 real surfaces (fold ≥10 "run agents" surfaces into one Tasks list+detail; fold Channels/Meet/Voice into Chat as modes; keep Editor + Settings); finish the `@Observable` migration; render against the shared contract.
**Stays:** the capable chat surface (debounced streaming, multimodal composer, inline artifacts), the genuinely-integrated platform breadth (Watch/Widgets/LiveActivity/Intents/ShareExtension), the generated `WotannTokens.swift`.

## 4. Effort & rollout

| Phase | Scope | Effort | Ships as |
|---|---|---|---|
| **0.5** | Shared render contract + token de-drift (accent, iOS shim) | ~3-4 days | (internal) |
| **1** | TUI `AppV4` rebuild (the headline) | ~3-4 wk | **v0.6.0** |
| **2** | Desktop conversation polish | ~1-2 wk | v0.6.x / v0.7 |
| **3** | iOS de-drift + IA consolidation | ~2-3 wk (needs product sign-off) | v0.7 |

Total ~7-10 weeks for the full family; the **headline TUI win lands in ~3-4 weeks**. Version strategy: **v0.6.0** for the TUI rebuild (minor bump = visible change; consider a `wotann tui-tour` to show it off), patch-increment desktop, v0.7 for iOS consolidation.

## 5. Decisions I need from you (these unblock implementation)

| # | Question | My recommendation |
|---|---|---|
| 1 | **Rebuild (V4) or evolve (V3)?** | **Rebuild** the shell (Option B), reuse the plumbing. |
| 2 | **Keep or kill the OpenTUI renderer fork?** | **Kill it.** Ink + `<Static>` is sufficient (per the flicker RCA). |
| 3 | **Canonical accent: cyan `0x06B6D4` or Apple-blue `0x0A84FF`?** | **Cyan** (the cross-platform canonical); fix iOS to match. |
| 4 | **Parity with Claude Code, or surpass it?** | **Parity first** on the feel triad; **surpass** via wotann-unique (multi-provider/verifier/memory/cross-surface). |
| 5 | **Which Codex surface is the "best-made GUI" you mean?** (CLI / IDE ext / cloud / ChatGPT-desktop) | Confirm so I can do a grounded screenshot/`WebFetch` pass for the desktop spec. **Is the Codex CLI also a reference? — I say yes.** |
| 6 | **iOS reference app for the chat surface?** | **Claude.ai iOS** (chat parity) + **Linear** (IA discipline). |
| 7 | **How aggressively to consolidate iOS IA?** (47 dirs → ~8) | The audit says **aggressively**; needs your product sign-off on what to cut/fold. |
| 8 | **Target version / sequencing?** | **v0.6.0** for TUI first, then desktop, then iOS — or tell me to do all three in parallel. |
| 9 | **Scope of first implementation slice?** | I recommend **Phase 0.5 + Phase 1 (TUI)** as the first approved chunk. |

## 6. Risks & mitigations
- **Regressing the PR #35-#38 mount hardening** → mitigate by reusing that infra *untouched*; `AppV4` is a render-layer rebuild, not a mount rebuild.
- **`<Static>` correctness needs stable message IDs** (flicker RCA §3.7) → fix index-based keys *before* introducing `<Static>`.
- **iOS consolidation is destructive** → do it behind product sign-off with `git` checkpoints per folded surface; nothing deleted without resurrect-or-delete review.
- **Schedule** → TUI-first guarantees a visible win even if desktop/iOS slip.

## 7. Honesty notes (provenance & what's still soft)
- The **Claude Code** survey is web-cited (24 URLs); the **Codex / field / GUI-mobile** surveys are **knowledge-based** — the WebFetch re-runs were killed by an account rate-limit (resets 10:40 pm Toronto). Decision-relevant *patterns* are robust; **version-specific claims should be re-fetched** before desktop implementation. None of the recommendation hinges on an unverified version number.
- This audit is **source-read**, not live-terminal — a final pass should run the built TUI and confirm flicker/scroll feel empirically (the flicker RCA includes a byte-level benchmark plan).

---

## 8. Verification update (2026-05-29) — re-audited; foundation CONFIRMED, framing refined

An independent re-verification (8-agent adversarial workflow `wf_1e4377ec-064` + a green baseline build + critical re-reads of the two hard-requirement docs) re-checked every load-bearing claim against the code at `a54501f8`. **Full receipts: [`VERIFICATION-LEDGER.md`](./VERIFICATION-LEDGER.md).** Outcome: **7/7 clusters CONFIRMED or MOSTLY_CONFIRMED — nothing refuted; this recommendation stands** — with these refinements:

- **[C1] Command coverage is a headline gap, not just inline-picker polish.** There is no `App.tsx` (the "82-arm switch" cited in the commands spec is fiction); live dispatch is router-only with **no fallthrough**, so ~half of the **88** advertised commands (`/theme` `/thinking` `/mode` `/config` `/skills` `/memory` …) print **"Unknown command"** today. The redesign needs a **single command registry + coverage**, above picker UX.
- **[C2] Much of this is RESURRECT, not BUILD — effort is lower than §4 implies.** Inline pickers (`OptionPicker`/`ModelPicker`/`HistoryPicker`) and diff/markdown renderers (`DiffViewer` + `parseUnifiedDiff`; a fenced-code highlighter in the orphaned `ChatView`) **already exist, unwired.** "Build markdown/diff + add InlinePicker" → mostly "wire what's there."
- **[C3] Fixed-chrome + no-flicker are ONE move** (`<Static>` history + a bounded live row + pinned footer) — the same move that resolves the abandoned sticky-layout.
- **[C4] The flicker fix ≠ the rebuild.** No-flicker is ~2-3 days of surgical fixes in *either* shell; the AppV4 rebuild is justified by C1/C2/honesty/de-accretion, **not** by flicker. You can ship "no flicker" fast and decide the rebuild separately.
- **[C5] Soften the OpenTUI verdict** to "strategic spike, not delete." Ink+`<Static>` is still right *now*, but OpenTUI's cell-buffer is *structurally* flicker-free and is the same architecture class as Codex's admired Rust CLI. Mount is the `--renderer opentui` flag; there are **3** agent-loop sites to consolidate (not 2). **→ SUPERSEDED 2026-05-29 by [`renderer-decision.md`](./renderer-decision.md): an empirical Node-load test proves OpenTUI needs `bun:ffi` and is dead-on-arrival under stock Node — so it is NOT the rebuild target; build AppV4 on Ink+`<Static>` and retire the fork.**
- **[C6] Token flow is inverted for the TUI:** `themes.ts → tokens.ts → {desktop, iOS}` emitters; the TUI reads `themes.ts` directly (it is **not** generated). De-drift accordingly.
- **[C7] iOS:** 47 dirs / 137 files is **exact**, but they are mostly **substantial** features, not "untouched scaffolds" — consolidation is a product-decision cost, not stub-deletion.
- **Codex survey refilled** ([`survey-codex.md`](./survey-codex.md)) with real web research: the "best-made GUI" = the desktop **Codex App** (sidebar · thread list · review pane · `Cmd+J` terminal drawer · 13-section settings); the CLI proves markdown+diff rendering and a **picker / toggle / execute** command grammar are table-stakes. New fork it surfaces: **`/effort` standalone (Claude Code) vs effort-inside-`/model` (Codex)**.
- **Baseline builds GREEN** (tsc clean; affordance invariants pass) — the redesign starts from a clean base.

**Net effort revision:** the flicker + fixed-chrome win is **days** (surgical P0-P5), separable from the **weeks-scale** rebuild whose real justification is command-coverage + rendering-resurrection + de-accretion. This yields a faster first visible win than §4's table implied.

---

### Bottom line
WOTANN doesn't need a from-scratch product — it needs a **clean TUI shell that finally matches its own desktop/iOS rendering and Claude Code's feel**, sitting on the **token pipeline and infra it already has**, with the **drift and accretion removed**. Approve **Phase 0.5 + Phase 1 (TUI `AppV4`, Option B)** and I'll begin with the shared render contract and the `<Static>`/fixed-chrome/markdown/inline-picker rebuild, shipping as v0.6.0.
