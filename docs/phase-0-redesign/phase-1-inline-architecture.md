# WOTANN AppV4 — Inline + `<Static>` Architecture Spec (Phase 1)

**Date:** 2026-05-29 · **Status:** BUILD SPEC (decision locked: Ink + `<Static>`, inline main-buffer) · **Branch:** `feat/tui-appv4-redesign`

> This is the concrete build plan for the AppV4 TUI rebuild, written after the Phase-0 verification + the renderer decision (`renderer-decision.md`) + the start of implementation (P0/P2/P4 shipped). It records the key architectural finding the no-flicker RCA missed and specifies how to finish the flicker + fixed-chrome work safely.

## 0. The finding that reframes everything (alt-buffer ⊥ `<Static>`)

The no-flicker RCA's P1 ("wrap committed history in Ink `<Static>`") is correct **only in the main screen buffer**. AppV3 runs in the **alternate screen buffer** (`alt-buffer.ts`, `\x1b[?1049h`), which **has no scrollback** — it's a single non-scrolling page (the reason `vim`/`less` restore your shell on exit). Ink `<Static>` works by writing committed rows *up into the terminal's scrollback, above the live frame*. In the alt buffer those rows scroll off-screen **irrecoverably** — strictly worse than today's in-app PageUp windowing.

**Consequence:** the complete streaming-flicker fix + scrollable history (the Claude-Code feel) requires **rendering inline in the MAIN buffer**, not the alt buffer. This is exactly what Claude Code does. It is a mount-path change — i.e. the AppV4 rebuild — not a surgical AppV3 edit. (Corollary, also verified: in the alt-buffer + Ink model `log-update` erase-rewrites the *entire* live frame on every state change, so you can only reduce flicker *frequency*, never eliminate it — which is all P2/P4 do.)

## 1. The target model (what AppV4 renders)

```
  [ committed history ]   ← Ink <Static>, written once → real terminal scrollback (mouse/trackpad scrolls it)
  ─────────────────────
  [ in-flight turn ]      ← dynamic: the streaming assistant row + its live tool blocks (the ONLY repainting region)
  [ fixed footer ]        ← composer + liveness triad (elapsed · tokens · "esc to interrupt") + statusline
```

- **Main buffer, inline** (no `\x1b[?1049h` for the chat surface). History → native scrollback.
- **Fixed header** (optional, thin): model · mode · context% — a single non-scrolling line, or fold into the footer (Claude-Code-minimal).
- **Fixed footer**: composer (pinned) + statusline. These are the trailing dynamic children; with history in `<Static>` the dynamic frame is just `[in-flight turn] + footer`, so it's small → minimal repaint.

## 2. The commit-boundary model (the core mechanic)

Track a **`committedCount`** (how many messages are finalized):
- **Idle (not streaming):** `committedCount = messages.length` → everything is in `<Static>`; dynamic region = just chrome. New slash-result/system messages append to `<Static>` (Static is append-only — appends render once).
- **Streaming:** capture `streamBoundary = messages.length` when a turn starts (the committed prefix). The current turn (user msg + streaming assistant + its tool rows) renders **live** (dynamic). `committed = messages.slice(0, streamBoundary)`.
- **On finalize** (`finally` in `startRuntimeTurn`): `committedCount` jumps to `messages.length` → the whole turn moves into `<Static>` at once (commits to scrollback). Dynamic region empties back to chrome.

Why a *turn* boundary (not per-message): the assistant row is mutated in place by `appendAssistantDelta` (so it must stay out of `<Static>` while streaming), and tool rows append *after* it — the in-flight turn is not a clean tail, so commit the whole turn atomically on completion. This matches Claude Code (tool calls render live, then commit).

P0 (shipped) is the prerequisite: committed rows now carry stable ids (`msg.id`), so `<Static>` keys them by identity, not array position.

## 3. Component changes

1. **Extract `TranscriptRow`** from `Transcript.tsx`'s inline row map (lines 151-211) into a `React.memo`'d component keyed by `msg.id`. Used in BOTH `<Static>` (committed) and the live region. (This also delivers RCA P3 for the rows.)
2. **`Transcript` becomes two-region**: `<Static items={committed}>{(m) => <TranscriptRow .../>}</Static>` + a dynamic `<Box>` mapping the live turn's rows. Retire `selectTranscriptWindow` / `visibleCount` / `scrollOffset` / the 40-row cap and the in-app PageUp paging (native scrollback replaces them).
3. **Live tool blocks**: render in-flight tool calls as foldable `●`/`⎿` rows in the live region (resurrect the dormant `DiffViewer` + wire `markdown-stream` here — see `recommendation-memo.md` C2). Remove the 180-char pre-truncation for the live render (keep full for the model; the screen render can fold).
4. **Fixed footer**: the composer + statusline as pinned trailing children (already are). Add the liveness triad (real elapsed timer + real token counter + "esc to interrupt") — the elapsed timer is the ONE place a per-second tick is fine, because with `<Static>` it only repaints the small footer.

## 4. Mount change (the risky part — do carefully, test on a real terminal)

- In `src/index.ts` / `alt-buffer.ts`: **default the chat surface to the main buffer** (skip `enterAltBuffer`). Keep the raw-mode-guard + viewport-guard + the PR #35-#38 hardening UNTOUCHED — only the alt-buffer *entry* decision changes.
- The multiplexer veto path (`alt-buffer.ts:131-141`) already stays in the main buffer under tmux/Zellij — so inline rendering is a *generalization* of an existing path, not net-new.
- **Overlays/command-palette in inline mode**: today they assume full-screen alt. Inline, they should render as bounded overlays in the dynamic region (or briefly enter the alt buffer just for a full-screen palette, then restore). Decide per-overlay; the common case (inline picker — see `interactive-commands-spec.md`) renders in the dynamic region, no alt needed.
- **`/clear`**: must reset the `<Static>` key (force a fresh Static instance) — Static only appends, so clearing requires a remount. **Theme change**: already-emitted Static rows keep their old color until the next clear (accept, or remount Static on palette change). This is the main implementation gotcha (flagged in the RCA §7).

## 5. Test strategy

- `ink-testing-library` (already a devDep): assert committed rows are NOT in the dynamic `lastFrame()` (they're in Static output), and the live turn + footer ARE. This is the cheap regression proxy for the boundary model.
- **PTY byte-trace** (`@lydell/node-pty`, devDep): the real acceptance gate — drive a scripted 800-token / 40-line stream, count `eraseLines`/cursor-move sequences. Targets (RCA §8): erase sequences drop ≥90% vs current; idle <50 bytes/sec; per-frame rewritten rows ≤ ~3 (the live tail).
- **Run on a physical terminal** (iTerm2 + Terminal.app + tmux-inline): the user tests on real devices, and inline/scrollback behavior differs from CI.
- ⚠️ **`vitest -u` HANGS in this environment** (the snapshot write-back path; `vitest run` works fine). Update inline snapshots by hand, or via a one-off un-hung run. (Discovered 2026-05-29.)

## 6. What's already banked (this session, on the branch)
- **P0** (`87a2696b`) — stable message ids (the `<Static>` prerequisite). ✅ verified.
- **P2+P4** (`d812c05f`) — idle clock → 10s + minute-uptime; contextTrend throttle. ✅ verified (frequency reducers; not the full fix).
- **Phase-0 docs + renderer decision** (`63ec103c`). ✅
- Baseline + all touched suites green; `tsc --noEmit` clean.

## 7. Deferred (with rationale)
- **RCA P3 (memo) / P5 (stable callbacks)**: in the alt-buffer model these cut React work, NOT Ink paints, so low *visible* value now. Fold into AppV4 (P3 comes free with the `TranscriptRow` extraction in §3.1).
- **Retire `opentui-chat` fork**: decision-mandated (`renderer-decision.md` §6) but it edits `src/index.ts` (the hardened mount file) — bundle with the §4 mount change, not as a standalone risky edit.

## 8. Sequencing for the rebuild
1. `TranscriptRow` extraction + `React.memo` (safe, testable, no behavior change). 
2. `committedCount` boundary + `<Static>` split in `Transcript`/AppV3 (behavior change; ink-testing-library assertions).
3. Mount → inline main buffer (§4) + retire the opentui fork (§7). **Test on a physical terminal.**
4. Live tool blocks + markdown/diff resurrection (§3.3) + the liveness triad (§3.4).
5. PTY byte-trace acceptance gate (§5).
6. Command-coverage + inline pickers + real telemetry (separate workstreams — `recommendation-memo.md` C1/C2, `interactive-commands-spec.md`).

### Bottom line
The flicker fix IS the AppV4 rebuild: **inline main-buffer rendering + `<Static>` committed history + a `committedCount` turn boundary + a pinned footer.** P0 (shipped) unblocks it; P2/P4 (shipped) reduce flicker frequency in the interim. The one hazard is the mount-path change (§4) — do it incrementally, keep the PR #35-#38 hardening intact, and verify on a physical terminal.
