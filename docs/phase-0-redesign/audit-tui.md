# WOTANN TUI Audit — Phase 0 Redesign

> **Commit a54501f8 / v0.5.94.** This is a **source-read** audit (every claim is read off the TypeScript source), **not** live-terminal observation — no screenshots, no running process. For each element: file:line citations, what it does, strengths, weaknesses vs Claude Code. Unverifiable items are marked `UNKNOWN — could not verify`.
>
> **Files read in full:** `AppV3.tsx`, `Transcript.tsx`, `Composer.tsx`, `StatusBar.tsx`, `Statusline.tsx`, `CommandPaletteV3.tsx`, `TypedSlashPanel.tsx`, `SystemMessageCard.tsx`, `KittyGraphics.tsx`, `GradientBanner.tsx`, `OnboardingTour.tsx`, `SidePane.tsx`, `OverlayManager.tsx`, `WidthAwareLayout.tsx`, the shared `components/PromptInput.tsx`, `mount-interactive-ink.ts`, `markdown-stream.ts`, `animations.ts` (index), plus `bootstrap.ts` and the `src/index.ts` mount block (lines 298–595). **Skimmed via grep:** `themes.ts` palette inventory, `at-completions.ts`/`diff-engine.ts`/`opentui-chat.ts` consumers, `alt-buffer.ts` entry path.
>
> **Files NOT opened (minor residual UNKNOWNs):** `ModeCycle.tsx`, `ModelTierBadge.tsx`, `CapabilityTierIndicator.tsx`, `ProviderStrip.tsx`, `Splash.tsx`, `OSKeyLabel.tsx`, the full `themes.ts` palette colour values, `theme/tokens.ts`/`tokens-v3.ts`, `terminal-capabilities.ts` internals, `RavensFlight.tsx`/`SigilStamp.tsx` bodies, `capability-tier.ts`. None of these change the headline findings.

---

## 0. Architecture: which renderer actually runs, and is there a second one?

**There are TWO renderers, both real, selected by a CLI flag.**

- Default = **Ink** + `AppV3`. `src/index.ts` defines `--renderer <renderer>` defaulting to `"ink"` (`src/index.ts:298`), and the interactive `start` path mounts `AppV3` through `mountInteractiveInk` unconditionally for the ink case (`src/index.ts:535-560`). `bootstrap.ts:86-92` is explicit: *"WOTANN has a SINGLE TUI shell (V3) … src/index.ts mounts AppV3 unconditionally."*
- Opt-in = **OpenTUI**. `--renderer opentui` dynamically imports and mounts `opentui-chat.ts` (`src/index.ts:504-510`), which is a **completely separate** chat UI built on `@opentui/core` + `@opentui/react` (`opentui-chat.ts:1-3`, `createCliRenderer`, `createRoot`). It re-implements the agent loop independently (`opentui-chat.ts` imports `runAgent`, `executeAgentTool` directly).

**Implication for the redesign:** `opentui-chat.ts` (11KB) is a parallel, second-class renderer that duplicates the agent-loop wiring. It is reachable only via an undocumented flag. This is a maintenance fork — any redesign must decide to (a) kill it, or (b) make it the target. Right now it splits effort. `UNKNOWN — could not verify`: OpenTUI's feature parity / quality (only its mount header was read). But the strategic fact is clear: **two renderers, Ink is the one users get.**

**Alt-screen buffer: YES.** The Ink mount enters the alternate screen buffer (`[?1049h`, `alt-buffer.ts:12,51`) via the `onResolved` callback that fires after the raw-mode guard passes and before Ink's first paint (`src/index.ts:568-572`, `mount-interactive-ink.ts:138-143`). So WOTANN runs full-screen in the alt buffer and restores the main buffer on exit/refusal (`src/index.ts:574-588`). This matters for Section 1: the repaint is *contained* to the alt screen, but it does **not** give you a bottom-pinned composer.

---

## 1. Overall layout — header / chrome / transcript / composer / footer

### What it does
Root render (`AppV3.tsx:1137-1293`) is one top-level `<Box flexDirection="column">`. Top→bottom children:
1. Optional **top** StatusBar (`AppV3.tsx:1139`, gated `statusBarPosition==="top"`).
2. Body row `<Box flexDirection={sidePaneVisible && columns>=80 ? "row":"column"} gap={1}>` (`AppV3.tsx:1144`) → main surface (`:1145-1147`) + optional SidePane (`:1148-1166`).
3. **TypedSlashPanel** (only when draft starts with `/`, `:1172-1176`).
4. **RavensFlight** "thinking"/"companion" animation row (`:1180-1189`).
5. **SigilStamp + Statusline** row (`:1190-1206`).
6. **Composer**→`PromptInput` (`:1207-1222`).
7. **CommandPalette** overlay mount (`:1229-1269`).
8. **Footer hints** row (`:1276-1288`).
9. Optional **bottom** StatusBar (`:1291`).

`mainSurface` is the splash when `transcriptMessages.length===0` (`:400`, `:1056-1102`) else `<Transcript>` (`:1103-1113`).

### CRITICAL WEAKNESS — nothing is pinned; the whole UI is one flowing column
There is an **in-code admission** that sticky layout was attempted and abandoned (`AppV3.tsx:1140-1143`):
> *"Sticky-layout deferred to follow-up PR: naive height={rows}+flexGrow conflicted with Codex's Transcript visibleCount/scrollOffset scroll model. Need proper height-measurement coordination …"*

There is **no Ink `<Static>`** anywhere (verified: not in `AppV3.tsx` nor `Transcript.tsx`), no `height={rows}` viewport container, no bottom-anchored composer. The status bar/composer/footer are just trailing children of the column (`:1207`, `:1276`, `:1291`). Combined with the windowed transcript (Section 2), this means every state change (each streamed token) reconciles and repaints the column.

**vs Claude Code:** Claude Code pins the composer to the bottom and commits finished turns into render-once scrollback the terminal owns. WOTANN floats the composer after a variable-height transcript window inside the alt buffer. This is the single biggest structural gap and the most likely root of "feels janky."

---

## 2. Transcript / scrollback model

### What it does (now fully verified — `Transcript.tsx` read)
- **Full re-map every render:** `toTranscriptMessages(messages)` runs in a `useMemo` keyed on `messages` (`AppV3.tsx:399`, `:164-171`). Not append-only.
- **Windowed slice, NOT `<Static>`:** `selectTranscriptWindow` slices `messages.slice(start,end)` from a `visibleCount` capacity + `scrollOffset` (`Transcript.tsx:105-133`, applied `:146`). Visible window = `Math.max(3, Math.min(40, rows-7))` (`AppV3.tsx:401`) → **hard 40-row cap**.
- **Hidden-count affordances:** `↑ N earlier` / `↓ N newer` text markers at the window edges (`Transcript.tsx:150,212`).
- **Per-message render:** each message is a `<Box flexDirection="column" marginBottom={1}>` with an optional header (badge/label/time) then **content split on `\n` into plain `<Text>` lines** (`Transcript.tsx:166`, `:184-188`). Assistant rows are pure content, no gutter/badge (`:85`, `:174`). System slash-results route to `SystemMessageCard` (`:157-161`).
- **Scroll keys** (`AppV3.tsx:463-480`): PageUp/PageDown by `visibleCount`, Home→oldest, End→newest. **Resets to bottom (`offset=0`) on every new message** (`:416-418`) and re-clamps on resize (`:420-422`).

### Weaknesses vs Claude Code
1. **No `<Static>` → re-renders the visible window on every token.** Verified at both the parent (passes an explicit slice) and the child (re-slices each render, no memo on rows). Classic Ink flicker/perf trap for long output.
2. **Hard 40-row visible cap** (`AppV3.tsx:401`). User can never *see* more than 40 rows; older history requires in-app PageUp paging, not native terminal scrollback. Trackpad/mouse-wheel scroll and the terminal's own find/copy do not drive this window. Claude Code uses native scrollback.
3. **Scroll yanks to bottom on each new message** (`AppV3.tsx:416-418`) — reading history during a stream is interrupted.
4. **Tool output is pre-truncated to 180 chars** before it ever reaches the transcript (`AppV3.tsx:199-203`, `:585-594`), so the model is lossy by construction.
5. **No per-message memoization** — `Transcript.tsx` maps with no `React.memo` row component, so a re-render re-creates every visible row's element tree.

---

## 3. Composer / input — multiline, vim, @-completions, `/` trigger

The composer (`AppV3.tsx:1207-1222`) wraps the **shared** `components/PromptInput.tsx` (`AppV3.tsx:57`) — now read in full.

### What it does (verified)
- **Multiline: YES, two ways** (`PromptInput.tsx:239-260`): trailing-backslash continuation (`value.endsWith("\\")` → newline) and Shift+Enter (only when the kitty/CSI-u protocol is active; otherwise silently inactive, backslash is the fallback). Plain Enter submits.
- **Vim mode: YES** (`PromptInput.tsx:361-433`): normal/insert modes, `i/a/A/I/h/l/0/$/x/d` motions, Esc→normal. Threaded from `AppV3` `vimMode` (`AppV3.tsx:1324-1326`, toggled by a slash handler `:1460-1464`).
- **History: YES, cross-session** (`PromptInput.tsx:37-46`, `:300-348`): a module-level `ComposerHistory` singleton persists to `~/.wotann/composer-history.txt`; Up/Down walk combined in-memory+persistent history; Ctrl+R reverse-search (`:314-323`); Esc-Esc edit-prev (`:367-381`).
- **Cursor: real, manual** (`PromptInput.tsx:528-545`, `RenderedValue` `:551-589`) — a block-glyph cursor rendered inline at `cursorIndex`; inverse glyph in vim normal mode. Left/Right move it.
- **`/` slash popup: YES, built into PromptInput too** (`PromptInput.tsx:160-176`, render `:473-502`) — up to 8 rows, exact>prefix>substring rank, arrows navigate, Tab autocompletes. **This duplicates `TypedSlashPanel`** (Section 5).
- **Image paste: YES** (`PromptInput.tsx:438-446` → `AppV3.tsx:784-812`).
- **Bordered input box** with state-colored border (streaming=success, `/`=warning, idle=border) (`PromptInput.tsx:458-462`, `:507`). Note this contradicts the Composer header comment claiming "borderless" (`Composer.tsx:1-16`) — the border lives in `PromptInput`, so the input **is** bordered.

### CRITICAL WEAKNESS — `@`-completions are advertised but DEAD
The splash promises *"@ to reference files"* (`AppV3.tsx:1089`). But:
- `PromptInput.tsx` has **no `@` handler** — grep for `@`/`at-completion` in `PromptInput.tsx` and `AppV3.tsx` returns only the splash string. Verified.
- `at-completions.ts` exists but is imported only by `lib.ts` (public API) and the **retired** `ChatView.tsx` (and two provider files) — **never** by `PromptInput.tsx` or `AppV3`. Verified via grep.

So typing `@` in the live TUI inserts a literal `@` and nothing happens. **A promise in the UI with no backing — the same "zombie" anti-pattern the code elsewhere admits to (the OnboardingTour was a zombie until recently, `AppV3.tsx:1008-1011`).** Claude Code's `@` file-reference is a core affordance; here it's vaporware.

### Other weaknesses
- **Streaming input is patched, not designed:** a *second* `useInput` intercepts Enter during streaming to queue a turn (`AppV3.tsx:758-767`), plus a 50ms dedup gate (`:662-667`), plus PromptInput's own streaming branch (`PromptInput.tsx:230-237`). Three layers of input handling.
- **Shift+Enter multiline only works with kitty protocol** (`PromptInput.tsx:254`); on stock terminals users must learn the backslash trick — discoverable only via... nothing (no hint).
- **Ctrl+R is overloaded:** in `AppV3` Ctrl+R = mid-stream redirect (`AppV3.tsx:445-454`); in `PromptInput` Ctrl+R = history reverse-search (`PromptInput.tsx:314-323`). Same chord, two meanings depending on stream state — confusing.

---

## 4. Status bar / model strip / mode indicator

**THREE stacked status surfaces** near the bottom — a density problem in itself.

### What they do
1. **`StatusBar`** (`AppV3.tsx:1115-1135`, component `StatusBar.tsx`): a 4-tier width ladder (wide≥120 / standard / narrow / tight<60, `StatusBar.tsx:128-136`) showing a 12-cell context gauge + `%` (`:104-126,179-196`), streaming dot, compact model, provider, mode Pill, cost, optional `R{reads}·E{edits}·B{bashCalls}` (only on wide AND when >0, `:294-303`), a Sparkline of context trend, ModelTierBadge, and a CapabilityTierIndicator on the right edge.
2. **`Statusline`** (`AppV3.tsx:1192-1204`, component `Statusline.tsx`): a *separate*, user-configurable segment bar (`model·effort·sandbox·branch·tokens·cost·goal·uptime`, `Statusline.tsx:131-166`) persisted to `statusline.yaml`, with its own width-trim ladder (`:170-183`).
3. **`SigilStamp`** (`AppV3.tsx:1192`): success/error glyph stamp.

### CRITICAL WEAKNESS — the status numbers are fake
At the call site the most useful counters are **hardcoded** (`AppV3.tsx:1126-1129`):
```
costUsd={0}  reads={0}  edits={0}  bashCalls={0}
```
and the Statusline gets `cost={0}` (`:1200`). `usedTokens` is a **text-length approximation** (`Math.ceil(content.length/4)` summed, `:489-495`, with an explicit comment that it's provider-neutral until real usage is available `:486-488`); `maxTokens` falls back to `200_000` (`:496`). The components render these faithfully (`StatusBar.tsx:235`, `:291` render `$0.000`; the `R·E·B` cluster is hidden because all three are 0, `:165`,`:294`), so the user sees a context gauge that's an estimate and a `$0.000` cost that never moves.

**vs Claude Code:** Claude Code's status line shows real token accounting and real cost. A user who knows what these should do reads WOTANN's as "the status bar is fake," which corrodes trust in the whole UI. **This is verified and damning.**

### Other weaknesses
- **Redundancy:** StatusBar and Statusline both show model + tokens + cost (`StatusBar.tsx:252,235` vs `Statusline.tsx:133-156`). Two bars, two config systems (`tui-layout.json` for StatusBar position `AppV3.tsx:1342-1345`; `statusline.yaml` for Statusline segments `:1346-1348`). The code itself notes the user said the UI was "a bit too much" (`AppV3.tsx:1052-1054`).
- **Mode is binary + derived:** `currentMode = isStreaming ? "execute" : "ask"` (`AppV3.tsx:996`). The rich permission/plan/auto modes that `modeVariant` knows about (`StatusBar.tsx:77-97`) are never fed real values here; the real `ModeCycle` stepper is hidden behind `WOTANN_TUI_HEAVY=1` and only on the splash (`AppV3.tsx:1058-1063`).

---

## 5. Slash-command UX

### What it does (verified)
- **Typed:** Enter on `/cmd args` → `handleSubmit` detects `/` (`AppV3.tsx:668`), splits cmd/arg (`:672-674`), **echoes the command into the transcript as a `user` row** (`:683`), dispatches via `slashRouter.dispatch` (`:688`), renders the result as a `SystemMessageCard` (`:702-735`).
- **Modal palette:** Ctrl+K/Ctrl+P → `OverlayManager` opens `"palette"` (`AppV3.tsx:455-458`), mounted by `OverlayPaletteMount`→`CommandPaletteV3` (`OverlayManager.tsx:207-222`). The palette is a bordered box with fuzzy match, arrow nav, `(matched/total)` count, honest "No matching commands" empty state (`CommandPaletteV3.tsx:220-354`).
- **Inline suggest:** `TypedSlashPanel` mounts above the composer while drafting `/` (`AppV3.tsx:1172-1176`), bordered, color-coded by match state, with an "Enter dispatches / Tab autocompletes" hint (`TypedSlashPanel.tsx:119-147`).
- **Honest failure:** unknown command → visible `Unknown command … Type /help` card, never silent (`AppV3.tsx:692-700`, "QB#6").
- Router built once with a large bundle: intrinsics + terminal + codex-parity + cross-surface + side-pane + statusline + snippets + workspace + capabilities (`AppV3.tsx:1440-1516`).

### Strengths
This is the **strongest** part of the shell: dual invocation, broad catalog, honest unknown-command path, live suggest, exact-match Enter hint. Competitive with Claude Code's `/` menu.

### Weaknesses vs Claude Code
1. **THREE overlapping slash UIs.** `TypedSlashPanel` (inline, `AppV3.tsx:1172`), the modal `CommandPaletteV3` (Ctrl+K), AND `PromptInput`'s **own** built-in slash popup (`PromptInput.tsx:473-502`) all render slash suggestions, from **two different command sources** — `TypedSlashPanel`/palette use `slashRouter.list()` (`AppV3.tsx:397`) while `PromptInput` uses `buildSlashPromptSuggestions()` (`PromptInput.tsx:90`). So when you type `/` you can get the TypedSlashPanel *and* PromptInput's popup stacked, potentially listing **different** commands. This is a concrete inconsistency bug.
2. **Two divergent result-render paths.** Typed dispatch surfaces `mountOverlay` confirmations (`AppV3.tsx:711-723`); the palette-selected path silently drops them (`:1235-1266`). Inconsistent.
3. **Typed command echoed as a `user` message** (`AppV3.tsx:683`) — `/model sonnet` reads as if the user "said" it to the agent, muddying the transcript. Claude Code visually separates command invocations.

---

## 6. Streaming / token rendering + thinking + tool-use indicators

### What it does (verified)
- **Thinking indicator:** while streaming, a `<RavensFlight active label="thinking" width={16}>` animation row (`AppV3.tsx:1180-1184`). When idle and `petMode==="raven"`, the same animation runs as a "companion" (`:1185-1189`).
- **PromptInput streaming row:** a Spinner + cycling verb ("Streaming/Receiving/Generating…", every 2.4s) + "Ctrl+C aborts; typing queues" (`PromptInput.tsx:53-66`, `:596-608`).
- **Token streaming:** text deltas appended via `appendAssistantDelta` (`AppV3.tsx:611-614`) → mutates `messages` → re-renders the transcript window as **raw plain text** (Section 2/10).
- **Tool-use:** results arrive as `{kind:"tool_result"}` → pushed as a **one-line, 180-char-truncated** `tool` row (`AppV3.tsx:585-594`, `:199-203`). **No "tool running…" affordance** — only the result, after the fact.
- **Sigil + redirect breadcrumb + cancel:** success/error glyph on completion (`:512-515,616-639`); `↳ redirect queued` rows (`:595-607`); "Response cancelled." on abort (`:813-818`).

### CRITICAL WEAKNESS — watching the agent work is threadbare
1. **No reasoning/thinking-token stream.** The only "thinking" signal is a 16-char looping raven (`AppV3.tsx:1182`) and a cycling verb (`PromptInput.tsx:596`). Provider thinking output (if any) is never surfaced. Claude Code shows a live dimmed reasoning stream.
2. **Tool calls invisible until done, then truncated to 180 chars** (`AppV3.tsx:585-594`, `:199-203`). No "Running `bash: npm test`…", no per-tool spinner, no expandable I/O. For an agentic coding TUI — where watching the agent act is the core experience — this is the biggest functional gap.
3. **Streaming repaints the windowed transcript** (Section 2), so long/fast streams flicker.
4. **Two competing "working" animations:** RavensFlight (`AppV3.tsx:1180`) *and* PromptInput's Spinner+verb (`PromptInput.tsx:508`) both fire while streaming — redundant motion.
5. **Idle "companion raven"** (`AppV3.tsx:1185-1189`): decorative motion with zero task value when nothing is happening — reads as unserious next to Claude Code's restraint.

---

## 7. Onboarding / first-run

### What it does (verified — `OnboardingTour.tsx` read)
- Gate: `shouldShowOnboardingTour({providerCount, hasTranscript, sessionResolved, persistedOnboarded})` (`AppV3.tsx:1020-1025`) decides whether to mount `<OnboardingTour>` on the splash (`:1064-1073`).
- The tour is a clean **4-step wizard** (`OnboardingTour.tsx`): Trust dir → Auth picker → Capability check → Theme+keymap (`:94-99`, step renderers `:376-514`), with forward/back nav, arrow selection, Enter advance, Esc dismiss, immutable state updates, and an honest "(detection unavailable…)" fallback (`:459-461`). Bordered, step counter, footer hints per step (`:282-336`, `:516-542`).
- Completion persists onboarded flag + provider + vim keymap (`AppV3.tsx:1026-1041`); ESC-skip also persists `onboarded` so it never nags (`:1042-1047`).
- A separate `NoProviderHint` (`AppV3.tsx:298-312`, shown `:1091-1094`) lists registry-derived auth options when there's no provider and the tour is resolved.

### Strengths
The tour itself is genuinely solid: well-structured, immutable, honest fallbacks, persists choices. Gate logic is correct (don't nag after resolve; ESC counts).

### Weaknesses vs Claude Code
1. **Two parallel first-run surfaces** (`OnboardingTour` vs `NoProviderHint`, branched at `AppV3.tsx:1064` vs `:1091`) that can both talk about auth — risk of inconsistent first impressions.
2. **Capability step is informational only** — it tells the user what their terminal supports (`OnboardingTour.tsx:450-471`) but doesn't act on it.
3. The tour was a "551-LOC zombie" until recently wired (`AppV3.tsx:1008-1011`) — i.e. first-run was broken for a long stretch; trust that it's fully exercised end-to-end should be re-verified live (this is a source read).

---

## 8. Inline image rendering (KittyGraphics)

### What it does (verified — `KittyGraphics.tsx` read)
- Strategy ladder kitty→iterm2→sixel→unicode→none, selected by `terminal-capabilities.ts` (passed in as `capabilities.imageStrategy`, `KittyGraphics.tsx:205-211`).
- Escapes are emitted via `process.stdout.write` from a `useEffect` (because Ink strips control bytes from `<Text>`) (`:240-252`): kitty `_Ga=T,f=100;<b64>\` (`:89-100`), iTerm2 `]1337;File=inline=1:<b64>` (`:102-109`), sixel via `sharp` raw-pixel encode (`:117-165`).
- Wired from `Transcript.tsx:189-208`: image attachments with a `dataUri` render `<KittyGraphics rows={tier==="C"?3:5} columns={tier==="C"?28:40}>`.

### Weaknesses vs Claude Code
1. **Double-render hazard:** even when a real image protocol succeeds, the component **also** renders a unicode block-art placeholder box in the Ink tree "so the layout reserves vertical space" (`KittyGraphics.tsx:254-256`, `:271-289`). So a kitty/iTerm2 user sees BOTH the real image (written out-of-band) AND an ASCII box with a `[kitty]` label — visually messy, and prone to misalignment because the out-of-band image height won't match the reserved placeholder rows.
2. **Repaint corruption risk:** the escape is emitted in a `useEffect` keyed on `[strategy, source, write]` (`:242-252`), but the transcript around it re-renders on every token (Section 2). Out-of-band graphics + a repainting alt-screen region is a known terminal-corruption pattern (image artifacts, ghosting). Not verifiable without a live terminal, but the structure invites it.
3. **kitty is single-chunk only:** images >4096 bytes are not chunked (`:92-100` comment) — "large images are degraded to unicode art elsewhere," but the kitty emitter itself will still emit an oversized single payload if reached. Real-world screenshots are routinely >4KB.
4. **sixel depends on `sharp`** (`:147`), an optional native dep; if absent, sixel silently returns false → unicode fallback. Fine, but means image quality is environment-dependent.

---

## 9. Theming

### What it does (verified)
- `ThemeProvider` wraps the app (`AppV3.tsx:1628`); palette from a persisted `ThemeManager` (`ui-state.json`, `:275-281`, `:1316-1317`).
- **5 canonical palettes**: dark, light, high-contrast, sepia, monochrome (`themes.ts:15`, `:271-276`), plus a set of aliases (mimir→sepia, runestone→monochrome, monokai→dark, cyberpunk→high-contrast, etc., `themes.ts:352-411`).
- **Ctrl+Y cycles** themes (`AppV3.tsx:1595-1604`); tour can set one (`:1016-1019`).
- Components consume **semantic tones** (`tone.primary/muted/warning/success/text/rune/border`), never raw colors (e.g. `Transcript.tsx:164,185`; `StatusBar.tsx` throughout). Capability tier degrades glyphs (`glyphsForTier`, used across components).

### Strengths
Genuinely good foundation: semantic tokens + persisted manager + live cycling + tier-aware glyph fallback. **Keep this.**

### Weaknesses
- `UNKNOWN — could not verify`: contrast quality and attractiveness of the default "dark" palette (I read the palette *names/keys*, not the hex values in `DARK_PALETTE` etc.). A solid theming *architecture* doesn't guarantee the *default look* is good.
- Alias sprawl (Norse names + editor-theme names mapping onto only 5 real palettes, `themes.ts:344-411`) is surface area that may confuse more than it helps.

---

## 10. Markdown / code-block / diff rendering quality

### THE decisive finding — there is effectively NO rich rendering in the transcript
- `Transcript.tsx` renders message content as **raw lines**: `msg.content.split("\n")` → one plain `<Text color={tone.text}>` per line (`Transcript.tsx:166`, `:184-188`). No fenced-code detection, no syntax highlighting, no diff coloring, no tables, no inline emphasis.
- **`markdown-stream.ts` is NOT used by the TUI.** It is a fence-boundary detector / nested-fence normalizer only (`markdown-stream.ts:1-41`) — and grep shows its only importers are `lib.ts` (public API surface) and itself. **`Transcript.tsx`/`AppV3.tsx` import neither it nor any highlighter** (verified by grep: no `markdown-stream`, `marked`, `highlight`, `cli-highlight` in either).
- **`diff-engine.ts` is NOT used by the TUI** either — its only importer is `core/runtime.ts` (verified). So diffs the agent produces are not rendered with +/- gutters in the chat view; they appear as plain text lines like everything else.
- `SystemMessageCard` (slash results) is also plain-text lines (`SystemMessageCard.tsx:129-141`).

**vs Claude Code:** Claude Code renders fenced code with syntax highlighting and diffs with colored gutters inline. WOTANN renders the assistant's markdown — code blocks, diffs, tables, bold — as **undifferentiated monochrome text**. For a coding agent this is a glaring quality gap and, alongside the fake status bar, a prime "this looks unfinished" trigger. **Verified, high-confidence.**

---

## Cross-cutting observations

- **Feature accretion in one 1677-line file.** `AppV3.tsx` (64KB) holds two full agent loops, side panes, pet/companion mode, banner `.`-cycling, three status surfaces, a 12-bundle router, image paste, redirects, vim, two onboarding paths. Violates the project's own "many small files, 200-400 lines" rule.
- **Two near-identical agent loops:** host `startRuntimeTurn` (`AppV3.tsx:559-641`) vs side-pane `handleSidePaneSubmit` (`:902-968`). The side-pane copy silently lacks the redirect channel, sigil stamping, and queued-prompt handling the host has — drift waiting to bite.
- **Triple slash UI / dual command source** (Section 5) and **dual "working" animation** (Section 6) and **dual status bar** (Section 4): the same capability is implemented 2–3 times with different code paths.
- **Repeated UI thrash without a layout model:** sticky deferred (`:1140-1143`), onboarding was a zombie (`:1008-1011`), heavy chrome hidden behind an env var because the user said it was "too much" (`:1049-1054`), `@` advertised but unwired (`:1089`). The shell has been iterated many times without converging.
- **Decorative motion is prominent** (RavensFlight thinking + idle companion, SigilStamp, PromptInput Spinner+verb, banner `.`-cycle `:481-483`) — ornamentation that reads as "trying too hard."

---

## Ranked: Most-likely reasons the user called this "absolutely shit"

> Each cites the strongest **verified** evidence.

1. **The assistant's output is rendered as raw monochrome text — no markdown, no syntax highlighting, no diff coloring.** `Transcript.tsx:184-188` renders `content.split("\n")` as plain `<Text>`; `markdown-stream.ts` and `diff-engine.ts` are not imported by the TUI at all (verified by grep). For a coding agent, code blocks and diffs looking like flat gray text is an instant "this is broken/ugly" verdict. **(Highest confidence.)**

2. **The status bar shows fake data.** `costUsd/reads/edits/bashCalls` hardcoded `0` (`AppV3.tsx:1126-1129`), Statusline `cost=0` (`:1200`), tokens are a `length/4` estimate (`:489-495`). A `$0.000` that never moves + an approximate gauge reads as non-functional chrome and poisons trust. **(Highest confidence.)**

3. **Nothing is pinned; the whole UI is one repainting column (sticky explicitly abandoned).** `AppV3.tsx:1140-1143` admits the deferral; no `<Static>`, no bottom-anchored composer, windowed transcript re-renders on every token. Produces the jumpy feel that most separates a bad TUI from Claude Code. **(High confidence.)**

4. **Watching the agent work is threadbare: no live tool status, no reasoning stream, tool output truncated to 180 chars.** Only a looping 16-char raven (`AppV3.tsx:1180-1184`) + a post-hoc one-line tool blip (`:585-594`, `:199-203`). The core agentic experience is missing. **(High confidence.)**

5. **An advertised core affordance is dead: `@` to reference files.** Splash promises it (`AppV3.tsx:1089`); `PromptInput.tsx`/`AppV3` wire no `@` handler; `at-completions.ts` is only used by the retired `ChatView`/`lib.ts` (verified by grep). Typing `@` does nothing — an immediate "this is broken" moment. **(High confidence.)**

6. **Conflicting, duplicated UI everywhere.** Three slash popups from two command sources (`AppV3.tsx:1172` TypedSlashPanel + `OverlayManager`/`CommandPaletteV3` + `PromptInput.tsx:473-502`, sources `slashRouter.list()` vs `buildSlashPromptSuggestions()`), two "working" animations (RavensFlight + PromptInput Spinner), two status bars. Stacked/duplicate suggestions when you press `/` look amateurish. **(Medium-high — verified.)**

7. **Too much chrome / decoration; the user already said so.** Three status surfaces + pet/companion raven + banner `.`-cycling; heavy chrome is hidden behind `WOTANN_TUI_HEAVY=1` precisely because the user called it "too much" (`AppV3.tsx:1049-1054`) — yet decorative motion remains in the default path. **(Medium-high — verified, partly the user's own prior feedback.)**

8. **Hard 40-row transcript cap + in-app paging instead of native scrollback; scroll yanks to bottom on new messages.** `visibleCount=min(40,rows-7)` (`AppV3.tsx:401`), PageUp/Home offset (`:463-480`), reset-to-bottom (`:416-418`). Trackpad scroll and native copy of long history don't behave as Claude Code users expect. **(Medium — verified.)**

---

## Redesign implications (what to keep, what to rebuild)

**Keep:** the slash-command router + honest-failure contract (`AppV3.tsx:688-735`); the capability-tier profile threading (`:51`); the semantic theme tokens + 5 palettes + Ctrl+Y (`themes.ts`); the OnboardingTour wizard (`OnboardingTour.tsx`); the cross-session ComposerHistory + vim mode in `PromptInput.tsx`; the mid-stream Ctrl+R redirect and queued-prompt-while-streaming ideas.

**Rebuild (from the Claude Code model):**
- Bottom-pinned composer + commit completed turns to render-once scrollback (`<Static>`), replacing the windowed re-rendering slice (`AppV3.tsx:401`, `:1140-1143`).
- A real markdown/code/diff renderer in the transcript (wire up or replace `markdown-stream.ts`+`diff-engine.ts`, add syntax highlighting), replacing `Transcript.tsx:184-188`.
- Live, named, streaming tool-call rendering with expandable I/O, replacing the 180-char post-hoc blip (`:199-203`/`:585-594`).
- Real token accounting + cost/edit/read counts from the runtime, or omit the fields — never render hardcoded zeros (`:1126-1129`).
- Collapse to ONE slash UI, ONE working-animation, ONE status surface; delete the idle companion raven and `.`-cycling; resolve the `opentui-chat.ts` fork (kill or commit).
- Either implement `@`-completions or remove the splash promise (`:1089`).

---

## Residual UNKNOWNs (small, do not change the headlines)
- Default palette **hex values**/contrast quality — read `themes.ts` `DARK_PALETTE` etc.
- `ModeCycle.tsx`, `ModelTierBadge.tsx`, `CapabilityTierIndicator.tsx`, `ProviderStrip.tsx`, `Splash.tsx`, `OSKeyLabel.tsx` bodies (all small; gated/peripheral).
- `RavensFlight.tsx`/`SigilStamp.tsx` exact frame rate/subtlety.
- `opentui-chat.ts` full feature set/quality (only mount header read).
- Live-terminal behavior (flicker, image corruption, scroll feel) — this is a source-read audit; a live capture would confirm severities for #3, #6, #8 and Section 8.
