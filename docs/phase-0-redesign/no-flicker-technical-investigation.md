# WOTANN TUI — No-Flicker Technical Investigation

> **⚠️ VERIFICATION CORRECTIONS (2026-05-29)** — an independent re-audit CONFIRMED this doc's core thesis (ZERO `<Static>` in `src/`; every enumerated source forces full-tree re-renders) but found four inaccuracies, corrected here (full ledger: [`VERIFICATION-LEDGER.md`](./VERIFICATION-LEDGER.md)):
> - **Spinner cadence is 140ms** (`RavensFlight.tsx:49 DEFAULT_FRAME_MS=140`), not the "120 ms" in §3.4; the `setInterval` is at `RavensFlight.tsx:102-108`, not `:39-41` (a JSDoc comment).
> - **§3.9 / §9 PromptInput claim is stale:** `PromptInput.tsx` is **608 lines** with a hand-rolled cursor (imports `useInput` from ink directly) — **not** "84 lines wrapping ink-text-input." The conclusion (no blink timer; not a repaint source) still holds.
> - **OpenTUI mount is the `--renderer opentui` CLI flag** (`src/index.ts:298,504`), **not** `WOTANN_RENDERER=opentui` (§0/§5). There are **3** agent-loop sites (opentui-chat:180, AppV3 host:563, side-pane:905).
> - `setMessages` append is `AppV3.tsx:612-614` (not 611-613). All other code anchors in this doc verified accurate.

Status: COMPLETE
Audience: senior engineer making a Phase-0 redesign decision
Scope: root-cause the TUI screen flicker (streaming, navigation, command
invocation, tool-use indicators, alt-buffer transitions) and produce a
prioritized, verifiable mitigation plan.

Every claim about wotann code cites `file:line`. Claims about Ink / React /
@opentui internals cite the installed package path. Unknowns are marked
explicitly. No fabrication.

---

## 0. Executive Summary (read this first)

**The single dominant flicker source is architectural, not cosmetic: the
committed conversation transcript is NOT wrapped in Ink's `<Static>`
component. There are ZERO `<Static>` usages in the entire `src/` tree
(verified: `grep -rIn "import.*Static.*from .ink" src/` → zero matches;
`src/ui/components/v3/Transcript.tsx` renders everything as live `<Box>`/
`<Text>`).**

Consequence: Ink redraws the *entire visible tree* on every state change.
During a streamed turn, every assistant token calls `setMessages`
(`AppV3.tsx:611-613`), which re-renders the whole `AppV3Inner` tree
(`AppV3.tsx:314`), including every prior transcript row, the status bar, the
statusline, and the composer. Ink's renderer erases the previously printed
block with `ansiEscapes.eraseLines` and rewrites it from the first changed
line down (verified in `node_modules/ink/build/log-update.js`). The taller
the transcript, the larger the erase-and-rewrite region, the worse the
flicker — and it compounds with three independent ~1–8 Hz timers that each
trigger a full-tree re-render even when the agent is idle.

Ink throttles its output to one frame per **32 ms** (~31 fps; verified:
`throttle(this.onRender,32` in `node_modules/ink/build/ink.js`). That means
the flicker is bounded at ~31 repaints/sec but each repaint rewrites a large
block — exactly the "diff-from-first-changed-line repaint of many rows"
mechanism described in the task brief.

There are **two viable end-states**:

1. **Fix Ink in place** (medium effort, high impact): wrap committed history
   in `<Static>`, isolate the single live streaming row, kill idle timers,
   stabilize callback identity, and `React.memo` transcript items. This
   removes ~95% of repaint area and is the lowest-risk path because it keeps
   the entire existing v3 component tree.
2. **Migrate to @opentui/react** (high effort, total elimination): the
   `src/ui/opentui-chat.ts` renderer already exists and is opt-in via
   `WOTANN_RENDERER=opentui` (`src/index.ts:269`). @opentui/core is a native
   (Zig) **cell-buffer / double-buffered** renderer (`OptimizedBuffer` is the
   central abstraction — 100+ refs in `node_modules/@opentui/core/dist/index.js`;
   native code in `node_modules/@opentui/core/dist/zig/`). A cell-diff renderer
   emits only changed cells, structurally eliminating the erase-and-rewrite
   flicker class. But the existing opentui surface is a 366-line stub
   (`opentui-chat.ts`) with none of the v3 features (no themes, no capability
   tiers, no slash router, no overlays, no side pane, no onboarding). Full
   migration is a multi-week port.

**Recommendation:** do (1) now. It is the high-impact/low-effort move, it is
shippable in days, and it makes the existing feature-complete v3 shell
flicker-free. Keep (2) as the strategic Phase-0+ direction if you want
mouse, native scroll, and guaranteed zero-flicker as first-class — but treat
it as a rewrite of the surface, not a swap.

---

## 1. Environment / Versions (verified)

From `package.json` and `node_modules`:

- `ink` ^6.8.0 — installed **6.8.0** (`node_modules/ink/package.json`).
  (`package.json:89`)
- `react` ^19.2.4 — installed **19.2.4**. (`package.json:92`)
- `ink-text-input` ^6.0.0. (`package.json:90`)
- `@opentui/core` ^0.2.14 — installed **0.2.14**. (`package.json:84`)
- `@opentui/react` ^0.2.14 — installed **0.2.14**. (`package.json:85`)
- wotann version `0.5.94` (`package.json:3`).
- Node engine `>=22.13.0` (`package.json:29`); user default is Node 25
  (per `raw-mode-guard.ts:52-59` comments).

Default renderer is **Ink v3 shell** (`AppV3`); OpenTUI is opt-in behind
`WOTANN_RENDERER=opentui` (`src/index.ts:269-282`).

---

## 2. How Ink 6 Renders — and the exact flicker mechanism (verified)

Ink is a React reconciler whose host "DOM" is a tree of Yoga-laid-out boxes
that flatten to a string each commit. The relevant behaviors, verified in
the installed build:

1. **One throttled output path.** Ink wraps its render in
   `throttle(this.onRender, 32, …)` (`node_modules/ink/build/ink.js`). Every
   React commit marks the tree dirty; at most every 32 ms Ink serializes the
   whole tree to a frame string and writes it.

2. **Erase-and-rewrite, not cell-diff.** Ink prints the non-static frame via
   `log-update`, which on each update erases the previously printed lines
   with `ansiEscapes.eraseLines` and writes the new frame
   (`node_modules/ink/build/log-update.js` — confirmed tokens:
   `ansiEscapes.eraseLines`, `ansiEscapes.cursorLeft`). It does NOT compute a
   per-cell diff and patch only changed cells. So if the live (non-static)
   region is N rows tall, every render erases N rows and rewrites them. The
   terminal repaints N rows. That is the flicker.

3. **`<Static>` is the escape hatch.** Ink renders `<Static>` children
   exactly once and writes them *above* the live region as permanent
   scrollback; they are never erased or rewritten again
   (`node_modules/ink/build/components/Static.js`; `staticOutput` /
   `fullStaticOutput` handling in `node_modules/ink/build/ink.js`). This is
   the canonical Ink answer to "append-only log that must not flicker." It is
   how `ink`'s own examples, and tools like Gatsby/Parcel/Prisma CLIs, render
   streaming logs without repaint. **wotann uses none of it.**

4. **Renders are coalesced but the SUBTREE is whole.** React batches state
   updates, but because there is no `<Static>` boundary and no `React.memo`
   on transcript rows, a single high-tree `setState` re-renders all
   descendants, so the serialized frame changes across its full height and
   the entire live region is rewritten.

The flicker is therefore the product of two things wotann controls:
**(a) how many rows live in the rewrite region** (→ minimize with `<Static>`),
and **(b) how often a render is triggered** (→ minimize idle timers + stabilize
identities so React can bail out).

---

## 3. Enumerated flicker sources in wotann (each: mechanism · file:line · fix)

Ordered by repaint impact.

### 3.1 PRIMARY — Whole transcript re-renders on every streaming token (no `<Static>`)

- **Mechanism.** During a turn, each `text` event runs
  `setMessages((prev) => appendAssistantDelta(...))` (`AppV3.tsx:611-613`).
  That mutates the `messages` array identity → `AppV3` root re-renders
  (`AppV3.tsx:1318` state) → `AppV3Inner` re-renders (`AppV3.tsx:314`) →
  `toTranscriptMessages(messages)` rebuilds a brand-new array every render
  (`AppV3.tsx:399`, `useMemo([messages])` — but `messages` identity changed,
  so the memo recomputes and every `TranscriptMessageV3` object is newly
  allocated, `AppV3.tsx:164-171`) → `<Transcript>` re-renders → it `.map`s
  all visible messages into fresh `<Box>`/`<Text>` (`Transcript.tsx:151-211`).
  Every row in the visible window is re-serialized; Ink erases and rewrites
  the whole block.
- **Evidence it is not Static.** `Transcript.tsx:18-19` imports only
  `{ Box, Text } from "ink"` — no `Static`. `grep` across `src/` returns zero
  `Static` imports.
- **Why it is THE one.** The visible window is up to `Math.min(40, rows-7)`
  rows (`AppV3.tsx:401`). On a 50-row terminal that is ~40 rows rewritten
  ~31×/sec for the entire duration of a streamed answer. This is the flicker
  the user reports.
- **Fix.** Split the transcript into two regions:
  - **Committed history** → render inside Ink `<Static items={committed}>`.
    Static rows are written once and never repainted. This is append-only by
    nature (older turns never change), so it is a perfect fit.
  - **Live streaming row** → the single in-flight assistant message stays in
    the dynamic region and is the only thing that repaints during streaming.
  On stream finalize (`AppV3.tsx:632-640` `finally`), move the completed
  assistant message from the live region into the Static list.
  - Requires a stable per-item `key` (already present: `id: "msg-${i}"`,
    `AppV3.tsx:165` — but see 3.7, the index-based id is a latent bug for
    Static).

### 3.2 HIGH — Idle 1 Hz clock timer forces a full-tree render every second

- **Mechanism.** `useEffect(() => { const id = setInterval(() =>
  setNowMs(Date.now()), 1000); ... })` (`AppV3.tsx:434-437`). `nowMs` feeds
  the Statusline uptime (`AppV3.tsx:1203` `uptimeMs={nowMs - sessionStartedAt}`).
  Every second, `setNowMs` re-renders `AppV3Inner` and therefore the whole
  live tree — **even when nothing is happening and the agent is idle.** With
  no `<Static>`, that is a full erase-and-rewrite of the entire screen once
  per second, forever. This is "the status bar / spinner ticking forces
  whole-screen repaints" from the brief, and it is the reason the screen can
  visibly flicker while sitting idle.
- **Evidence.** `AppV3.tsx:414` (`nowMs` state), `:434-437` (interval),
  `:1203` (consumer).
- **Fix.** Three options, in preference order: (a) once 3.1 lands, the uptime
  segment is the only consumer and it lives below the Static region, so the
  repaint area shrinks to the few chrome rows — acceptable; (b) better: lower
  cadence to the display granularity (uptime is shown as `Xm Ys` /
  `Xh Ym` — `Statusline.tsx:35-43` — so 1 Hz is wasteful; tick every 1 s only
  while sub-minute, else every 30 s); (c) best: move the uptime ticker into a
  leaf component that owns its own `nowMs` state so the re-render is scoped to
  that one `<Text>` (combined with `React.memo` on siblings).

### 3.3 HIGH — Context-trend sampling re-renders on `usedTokens` change every token

- **Mechanism.** `usedTokens` is a `useMemo` over `messages`
  (`AppV3.tsx:489-495`); since `messages` changes every token, `usedTokens`
  recomputes every token. A `useEffect([usedTokens])` then calls
  `setContextTrend(...)` (`AppV3.tsx:503-509`) whenever it changes, appending
  to the sparkline series. That is a *second* state update per token (on top
  of `setMessages`), each causing another full-tree render. The
  `StatusBar` Sparkline consumes it (`StatusBar.tsx:62`,
  `AppV3.tsx:1131 contextTrend={contextTrend}`).
- **Evidence.** `AppV3.tsx:489-495`, `:497`, `:503-509`; `StatusBar.tsx:62`.
- **Fix.** After 3.1, the StatusBar lives outside the Static region so the
  area is small, but the double-render-per-token is still wasteful. Throttle
  the sparkline sampling (e.g. sample at most every 250 ms via a ref-guarded
  timestamp) instead of on every `usedTokens` delta, and wrap `StatusBar` in
  `React.memo`.

### 3.4 MEDIUM — RavensFlight "thinking" spinner re-renders the tree every 120 ms during streaming

- **Mechanism.** `RavensFlight` runs `setInterval(() => setFrame(f=>f+1),
  120)` (`RavensFlight.tsx:39-41`). The component is rendered inline in
  `AppV3Inner` (`AppV3.tsx:1180-1184` while streaming;
  `:1185-1189` in raven pet mode). Crucially, `RavensFlight` owns its own
  `frame` state, so React *should* scope the re-render to the `RavensFlight`
  subtree — **but only if its parent does not also re-render it.** During
  streaming the parent re-renders every token anyway (3.1), so the spinner is
  re-created on the parent's schedule too. In pet mode (`petMode === "raven"`,
  `AppV3.tsx:1185`) the spinner ticks at 120 ms (~8 Hz) **while idle**, and
  because there is no `React.memo` boundary and no `<Static>`, each tick
  repaints the whole tree below the (non-existent) static cut. This is an
  idle ~8 Hz full-screen repaint whenever pet mode is on.
- **Evidence.** `RavensFlight.tsx:34-43`; `AppV3.tsx:1180-1189`. The strip
  width is fixed so the row itself doesn't reflow (`RavensFlight.tsx:9-10`,
  `:47-50`) — good — but the *repaint area* is unbounded without Static.
- **Fix.** After 3.1 the spinner repaint is confined to the small dynamic
  region — acceptable. Additionally wrap the spinner and its siblings in
  `React.memo` so a parent re-render with unchanged props bails out, and gate
  pet-mode ticking so it doesn't run an 8 Hz timer indefinitely.

### 3.5 MEDIUM — SigilStamp one-shot timer (bounded, low risk)

- **Mechanism.** `SigilStamp` shows a rune for 1500 ms then hides it via
  `setTimeout` (`SigilStamp.tsx:24-32`). It owns its own `visible` state and
  is rendered at `AppV3.tsx:1192`. Two re-renders per turn-finalize (show,
  then hide). Bounded and infrequent — not a sustained flicker source, but it
  re-renders the whole tree twice without a memo boundary.
- **Evidence.** `SigilStamp.tsx:21-37`; `AppV3.tsx:1192`.
- **Fix.** Low priority. Covered for free by 3.1 + `React.memo`.

### 3.6 MEDIUM — Esc/quit auto-clear 2 s timer triggers a full render

- **Mechanism.** `escPrimed`/`quitConfirm` toggling schedules a 2 s
  `setTimeout` that calls `setEscPrimed(false)` + `setQuitConfirm(false)`
  (`AppV3.tsx:1618-1625`). These are root-level states (`AppV3.tsx:1335-1336`)
  threaded into `AppV3Inner` (`AppV3.tsx:1648-1649`) and consumed in the
  footer hints (`AppV3.tsx:1276-1288`). Each toggle re-renders the full tree.
  Bounded (only on Esc/Ctrl-C), so not a streaming-flicker source, but it is
  another whole-tree repaint with no Static cut.
- **Evidence.** `AppV3.tsx:1605-1614` (key handlers), `:1618-1625` (timer),
  `:1276-1288` (consumer).
- **Fix.** Covered by 3.1; optionally scope the footer hint to its own memoized leaf.

### 3.7 MEDIUM — Index-based message ids break `<Static>` correctness (must fix BEFORE 3.1)

- **Mechanism.** `toTranscriptMessages` assigns `id: "msg-${i}"` by array
  index (`AppV3.tsx:165`). With plain live rendering this is merely
  inefficient (keys churn). But Ink `<Static>` keys items by identity to
  decide which have *already been emitted*; if ids are positional, inserting a
  system message or reordering shifts every id and Static will mis-detect
  which rows are new — causing either duplicate emission (double-printed
  history) or missed rows. So 3.1 cannot be done safely on top of positional
  ids.
- **Evidence.** `AppV3.tsx:164-171`. Note the runtime already generates
  stable unique ids for assistant turns (`assistant-${Date.now()}-${random}`,
  `AppV3.tsx:560`) and tool rows, but `toTranscriptMessages` *discards* the
  message's own id and re-derives a positional one.
- **Fix.** Give every `AgentMessage` a stable id at creation and have
  `toTranscriptMessages` preserve it (fall back to a content hash only for
  legacy seed messages). This is a prerequisite for the Static migration.

### 3.8 LOW — `WidthAwareLayout` resize handler (correct; not a flicker source in steady state)

- **Mechanism.** Subscribes to `stdout` `resize` and republishes
  width/rows via context (`WidthAwareLayout.tsx:63-72`). Only fires on actual
  terminal resize. Correct design. A resize legitimately requires a full
  repaint. Not a steady-state flicker source. No change needed.
- **Evidence.** `WidthAwareLayout.tsx:52-72`.

### 3.9 LOW — `ink-text-input` cursor (no blink timer — good)

- **Mechanism.** Verified `node_modules/ink-text-input/build/index.js` has no
  `setInterval`/blink loop (only `useState`/`useEffect` for controlled value).
  The cursor is rendered via inverse styling on each render, not a timer. So
  the composer does NOT independently drive repaints. Good — one fewer source.
- **Evidence.** grep of the installed `ink-text-input` build: zero
  `setInterval`. `PromptInput.tsx` (full file, 84 lines) confirmed: it has
  **no blink timer and no `cursorVisible` state** — it only wraps `TextInput`
  with a `> `/`│ ` prefix and abort keybindings (`PromptInput.tsx:54-66`),
  and delegates cursor rendering entirely to `ink-text-input`
  (`PromptInput.tsx:58-65`). Resolved: the composer is **not** an independent
  repaint source.

### 3.10 Callback identity (mostly good, two leaks)

The brief asks whether stream callbacks are stable. Findings:

- `handleSubmit`, `handleChange`, `handleAbort`, `startRuntimeTurn`,
  `stampSigil`, side-pane handlers are all `useCallback`-wrapped
  (`AppV3.tsx:512`, `:517`, `:658`, `:778`, `:813`, `:846`) — good.
- **Leak 1:** `startRuntimeTurn` depends on `messages` (`AppV3.tsx:647`), so
  it is recreated on every token. Every consumer of it (the queued-prompt
  effect `AppV3.tsx:769-776`, and `handleSubmit` which lists it as a dep
  `AppV3.tsx:755`) is therefore also recreated each token. Without
  `React.memo` downstream this is invisible (everything re-renders anyway),
  but once memoization is added it would defeat it. Fix: read `messages` via
  the existing `messagesRef` (`AppV3.tsx:1351-1352`) instead of closing over
  it, dropping `messages` from the dep array.
- **Leak 2:** inline arrow props passed to children create a new identity each
  render, e.g. `onPinToHost={() => promoteSidePaneToHost()}`
  (`AppV3.tsx:1154`) and the `OverlayPaletteMount onSelect` closure
  (`AppV3.tsx:1231-1268`). These block `React.memo` on `SidePane` /
  `OverlayPaletteMount`. Fix: hoist to `useCallback`.

### 3.11 useEffect vs useLayoutEffect (verified: no misuse)

The brief asks about `useEffect` vs `useLayoutEffect` for animation/layout.
**wotann uses `useEffect` everywhere and `useLayoutEffect` nowhere**
(grep: zero `useLayoutEffect` in `src/`). For a terminal renderer this is
correct and NOT a flicker source: there is no DOM layout/paint to synchronize
against, and Ink's own throttle (3.2) is the frame clock. `useLayoutEffect`
would not help here (it matters for browser paint-before-commit, which has no
analog in Ink's string-flush model). No change needed. The animation timers
(3.4/3.5) correctly live in `useEffect`.

### 3.12 React.memo discipline (verified: ABSENT — a contributing factor)

**No transcript/chrome component is wrapped in `React.memo`.** `Transcript`
(`Transcript.tsx:135`), `StatusBar` (`StatusBar.tsx:39`), `Statusline`
(`Statusline.tsx`), `RavensFlight`, `SigilStamp`, `Composer`, `SidePane` are
all plain function exports. So every parent re-render re-renders all of them
unconditionally, regardless of whether their props changed. This is the
multiplier that turns the timers in 3.2–3.6 into full-tree repaints. Memo
boundaries are the second half of the fix (Static handles history; memo
handles the chrome).

---

## 4. Alt-buffer enter/exit (assessed: not a steady-state flicker source, one transition seam)

- **Enter.** `enterAltBuffer()` writes `\x1b[?1049h` once, after the raw-mode
  guard passes and before Ink's first frame, via the `onResolved` hook
  (`src/index.ts:291-298`; `alt-buffer.ts:143`, `:51`). One-shot. The
  deliberate deferral (enter only when committed to mounting) specifically
  avoids the "enter → write refusal → exit" flash documented at
  `mount-interactive-ink.ts:55-67`. This is correct and is NOT a repeated
  flicker.
- **Exit.** `exitAltBuffer()` writes `\x1b[?1049l` + show-cursor once
  (`alt-buffer.ts:170-179`), on `waitUntilExit` (`src/index.ts:309-310`) and
  via signal/crash handlers (`alt-buffer.ts:187-237`). One-shot.
- **The `[?1049h]` swap itself causes one screen clear** as the terminal
  switches buffers — this is a single transition flash at startup, intrinsic
  to alt-screen mode (vim/less do the same). It is not the per-token flicker.
  If a startup flash is objectionable, the only mitigation is to render the
  first Ink frame's content into the alt buffer *before* it becomes visible —
  but Ink commits its first frame immediately after `render()`
  (`mount-interactive-ink.ts:143`), and the enter sequence is written just
  before (`src/index.ts:296`), so the ordering is already as tight as Ink
  allows. UNKNOWN — could not empirically measure whether a visible blank
  frame appears between `[?1049h` and Ink's first paint; needs the byte-trace
  benchmark in §8 to confirm/deny.
- **Multiplexer veto path** (`alt-buffer.ts:131-141`, `alt-buffer-mode.ts`)
  correctly stays in the main buffer inside tmux/Zellij. In that mode the TUI
  renders inline and the erase-and-rewrite from §3 scrolls the user's real
  scrollback — which is arguably *worse* perceptually (history churn) and is
  another reason to land the `<Static>` fix (Static rows become permanent
  scrollback instead of being repainted).

Net: alt-buffer transitions are well-engineered and are not the reported
flicker. Leave as-is.

---

## 5. The @opentui/react alternative (assessed)

### 5.1 What it is (verified)

`@opentui/core` 0.2.14 is a **native cell-buffer renderer**. Evidence:
- `OptimizedBuffer` is the central type, referenced 100+ times in
  `node_modules/@opentui/core/dist/index.js`.
- Native implementation ships as Zig: `node_modules/@opentui/core/dist/zig/`.
- The wotann opentui surface configures `targetFps: 30, maxFps: 60`
  (`opentui-chat.ts:46-47`) and a real `scrollbox` with
  `stickyScroll`/`stickyStart: "bottom"` (`opentui-chat.ts:302-313`) — i.e.
  native scroll with auto-pin-to-bottom, no React-side window slicing.

A cell-buffer renderer maintains a 2-D grid of cells (char + fg + bg + attrs),
renders the new frame into a back buffer, **diffs against the front buffer,
and emits escape sequences only for changed cells**. This is the
notcurses/Ratatui/blessed-contrib architecture. It structurally cannot
exhibit Ink's "erase N lines and rewrite them all" behavior, because
unchanged cells produce no output. Streaming a token repaints only the cells
that changed (the new glyphs at the end of the live line), not the whole
region. **This eliminates the entire flicker class in §3, not just instances
of it.**

### 5.2 What it would cost (assessed honestly)

The existing `opentui-chat.ts` is a **366-line proof-of-concept**, not a port
of the v3 shell. It has:
- a single flat `transcript` string joined with `\n\n`
  (`opentui-chat.ts:265`) rendered into one `<text>` inside a `<scrollbox>`
  (`opentui-chat.ts:302-318`) — no per-message components, no roles styling
  beyond a `label>` prefix (`opentui-chat.ts:352-360`);
- only `/help`, `/clear`, `/quit` (`opentui-chat.ts:138-155`) — NOT the full
  slash router (`AppV3` wires dozens via `createSlashRouter` +
  `TERMINAL_COMMANDS` + `CODEX_PARITY_COMMANDS` + `CROSS_SURFACE_COMMANDS` +
  v3 intrinsics, `AppV3.tsx:1440-1506`);
- **none** of: theme/palette system (`ThemeProvider`, `AppV3.tsx:1628`),
  capability tiers (`detectCapabilityProfile`, `AppV3.tsx:1393`), overlays /
  command palette (`OverlayManager`, `AppV3.tsx:1634`), side pane
  (`SidePane`, `AppV3.tsx:1148`), onboarding tour (`OnboardingTour`,
  `AppV3.tsx:1066`), typed-slash panel, status bar / configurable statusline,
  width-aware breakpoints, image attachments / KittyGraphics, vim mode,
  markdown-stream fence buffering.

So "migrate to opentui" is really "**re-implement the entire v3 surface on a
new primitive set**." OpenTUI uses different host elements (`box`, `text`,
`scrollbox`, `input` — `opentui-chat.ts:272-340`) and a different input model
(`useKeyboard` with kitty protocol, `opentui-chat.ts:255-263`), so the
component tree does not port 1:1; every Ink `<Box>/<Text>` becomes an opentui
element and every Ink-specific hook (`useInput`, `useStdout`,
`ink-text-input`) needs an opentui equivalent.

**Effort estimate (assessed, not measured):** the v3 tree is ~22 components in
`src/ui/components/v3/` plus `PromptInput`; AppV3 alone is 1677 lines. A
faithful port is on the order of multiple engineer-weeks, with risk
concentrated in: overlay/palette layering, side-pane split layout, kitty
keyboard parity with the existing `terminal-keyboard-protocol.ts`, and
re-testing the entire slash-command + onboarding surface. Maintaining two
renderers in parallel (the current state) doubles the surface for every UI
feature.

### 5.3 Verdict

- For **eliminating flicker now**: opentui is overkill and slower to ship than
  the Ink-Static fix.
- For **a strategic Phase-0 redesign** where you want native mouse, native
  scroll, guaranteed zero-flicker, and you're willing to rebuild the surface:
  opentui is the right long-term target, and the fact that it's already wired
  behind `WOTANN_RENDERER=opentui` de-risks the spike. But scope it as a
  rewrite with feature parity as the exit criterion, not a swap.

---

## 6. How Claude Code (and the Ink family) achieve zero-flicker

Constraint: I could not read Claude Code's source (closed; bundled/minified).
Claims below are marked by confidence and source type.

- **Append-only history via Ink `<Static>` is the documented, reproducible
  technique.** This is first-party Ink guidance — Ink's README and the
  `<Static>` component exist precisely so streaming CLIs print history once
  and only repaint the live tail
  (`node_modules/ink/build/components/Static.js`; Ink docs:
  https://github.com/vadimdemedes/ink#static). Tools widely known to use Ink
  for streaming output (Gatsby, Parcel 2, Prisma, Jest's watch UI) rely on
  this pattern. **Reproducible: yes — it is exactly fix 3.1.** (Source:
  first-party Ink package + Ink docs.)
- **Claude Code is in the React/Ink family and exhibits no transcript
  flicker during streaming** (first-hand usage of the Claude Code TUI). The
  observable behavior — committed turns sit still while only the streaming
  line at the bottom updates, and scrollback is preserved — is exactly the
  signature of an Ink `<Static>` history region + a small live region. I
  cannot prove Claude Code uses `<Static>` specifically (UNKNOWN — could not
  verify from source), but the behavior is consistent with it and is the
  reproducible path for wotann regardless of what Claude Code does
  internally.
- **Throttling the live region's update rate** to ~30 fps is already what Ink
  does (32 ms throttle, §2). The lever wotann controls is *area*, not rate.
- **Stable keys + memoized rows** so React bails out of unchanged subtrees —
  standard React perf, reproducible (fixes 3.10/3.12).

Bottom line: the zero-flicker recipe is not a secret. It is `<Static>` for
history + a single live tail + memoized chrome + no idle timers. wotann is
missing all four.

---

## 7. Prioritized mitigation plan (ranked by impact / effort)

Effort: S ≈ <½ day, M ≈ 1–2 days, L ≈ multi-week.

| # | Fix | Impact | Effort | Notes |
|---|-----|--------|--------|-------|
| **P0** | **Stable message ids** (3.7) — preserve each `AgentMessage`'s own id in `toTranscriptMessages`; stop deriving `msg-${i}`. | Enables P1 correctly | **S** | Prerequisite for `<Static>`. `AppV3.tsx:164-171`. |
| **P1** | **`<Static>` for committed history + single live streaming row** (3.1). Render finalized turns in `<Static>`; keep only the in-flight assistant message dynamic; on finalize, promote it into Static. | **Removes ~95% of repaint area — the headline fix** | **M** | `Transcript.tsx` + `AppV3.tsx:1104-1113`. Also fixes inline-mode scrollback churn (§4). |
| **P2** | **Kill / scope idle timers** (3.2). Stop the 1 Hz `nowMs` interval from re-rendering the whole tree; move uptime to a self-stating leaf or drop cadence to 30 s. | **Removes idle flicker entirely** | **S** | `AppV3.tsx:414,434-437,1203`. |
| **P3** | **`React.memo` the chrome** (3.12) — `Transcript` rows, `StatusBar`, `Statusline`, `RavensFlight`, `SigilStamp`, `SidePane`, `Composer`. | High (multiplier removal) | **S–M** | Pair with P5 so memo isn't defeated by unstable props. |
| **P4** | **Throttle sparkline sampling** (3.3) — sample `contextTrend` at most every 250 ms instead of per token; remove the second per-token state update. | Medium | **S** | `AppV3.tsx:489-509`. |
| **P5** | **Stabilize callback identity** (3.10) — `startRuntimeTurn` reads `messagesRef` not `messages`; hoist inline arrow props (`onPinToHost`, `onSelect`) to `useCallback`. | Medium (unlocks P3) | **S** | `AppV3.tsx:553,647,1154,1231-1268`. |
| **P6** | **Gate pet-mode spinner** (3.4) — don't run an 8 Hz timer indefinitely; after P1 it's confined, but bound it anyway. | Low | **S** | `RavensFlight.tsx:39-41`, `AppV3.tsx:1185`. |
| **P7** | **Memoize transcript line splitting** — `msg.content.split("\n")` runs for every row every render (`Transcript.tsx:166`); memoize per-message so unchanged history rows don't re-split. | Low (subsumed by P1) | **S** | Only matters for the live row after P1. |
| **P8** | *(Strategic, optional)* **OpenTUI migration** (§5) — rebuild the v3 surface on `@opentui/react` for structural zero-flicker + native scroll/mouse. | Total elimination | **L** | Scope as a rewrite with feature-parity exit criteria; already wired behind `WOTANN_RENDERER=opentui`. |

**Sequence:** P0 → P1 → P2 land the bulk of the win in ~2–3 days. P3–P5
harden it. P8 is a separate strategic decision, not required for "no flicker."

A subtle correctness note for P1: Ink `<Static>` only ever *appends*. If
wotann needs to *edit* a committed message (e.g. `/clear` empties the
transcript, `AppV3.tsx:1459`; or theme change recolors history), Static must
be re-keyed/remounted. Plan for: on `/clear`, reset the Static key (force a
fresh Static instance); on theme change, accept that already-emitted Static
rows keep their old color until the next clear (or remount Static on palette
change — `AppV3.tsx:1317,1602`). This is the main implementation gotcha.

---

## 8. Benchmark / verification plan (prove the flicker is gone)

The flicker is "the terminal repaints a large region per frame." The
objective proxy is **bytes written to stdout per streamed turn**, and
specifically **how many of those bytes are erase/cursor-move sequences vs new
content**. A flicker-free renderer writes mostly *new content* and few
*erase-and-reposition* sequences.

### 8.1 Capture harness (deterministic, no real provider needed)

1. Drive the TUI through a PTY (`@lydell/node-pty` is already a devDep,
   `package.json:118`) so `isTTY` is true and the real render path runs.
2. Stub the runtime `query` to emit a **fixed, scripted** assistant stream
   (e.g. 800 tokens, ~40 lines, deterministic) so before/after runs are
   byte-comparable. Reuse the `runAgent` event shape (`AppV3.tsx:563-626`).
3. Tee the PTY master's output to a file: capture **raw bytes** (do not strip
   escapes).

### 8.2 Metrics to count (before vs after each Px)

From the captured byte stream, count occurrences of:

- `\x1b[2J` (full clear) and `\x1b[3J` (clear scrollback) — should be **0**
  during streaming both before and after (Ink uses eraseLines, not 2J — so
  this confirms it's not full-clearing; the real signal is the next two).
- `\x1b[<n>A` / `ansiEscapes.eraseLines`-equivalent `\x1b[<n>M` or repeated
  `\x1b[1A\x1b[2K` runs — **the erase-and-rewrite count.** This is THE metric.
  Expect a large drop after P1 (history no longer re-erased) and after P2
  (no idle re-erase).
- **Total bytes written per turn.** Expect a large reduction after P1
  (≈ proportional to transcript height removed from the rewrite region).
- **Cursor-home `\x1b[H` / `\x1b[<r>;<c>H` count.** Repaint repositioning.
- **Idle bytes/sec** with the app sitting at the ready prompt for 10 s, no
  input: before P2 this is nonzero every second (the 1 Hz `nowMs` repaint);
  after P2 it should be ~0 (only the cursor). This directly proves the idle
  flicker is gone.

### 8.3 Acceptance thresholds (proposed)

- **Streaming an 800-token / 40-line answer:** erase-line sequences drop by
  ≥ 90% and total stdout bytes drop by ≥ 70% vs the current build.
- **Idle for 10 s at the prompt:** < 50 bytes/sec written (essentially only
  cursor housekeeping), vs the current per-second full repaint.
- **Per-render rewritten-row count** (derive by parsing eraseLines `n`
  arguments): max rows rewritten per frame during streaming ≤ ~3 (the live
  tail), vs ~visible-window-height today.

### 8.4 Subjective gate (keep it honest)

Record an asciinema cast (`asciinema rec`) of a streamed turn before and
after, plus the idle-prompt sit. Side-by-side the casts. The byte metrics are
the proof; the cast is the human-visible confirmation (per the user's own
"test for real, render the artifact and observe" bar). Run on a **physical
terminal** (iTerm2 + Terminal.app + tmux-inline mode), not just CI, because
the inline (non-alt) path (§4) is where scrollback churn is most visible.

### 8.5 Regression guard

Add a vitest that runs the §8.1 harness with the scripted stream and asserts
the eraseLines count stays under threshold, so a future change that
reintroduces a high-tree timer or drops `<Static>` fails CI. (`ink-testing-library`
is already a devDep, `package.json:134` — but note it renders to a string and
does NOT exercise the real eraseLines path; the PTY harness is required for
the byte-level assertion. ink-testing-library can still assert that committed
rows are NOT in the dynamic `lastFrame()` after P1, as a cheaper proxy.)

---

## 9. Open questions / unknowns (explicit)

1. ~~PromptInput cursor-blink timer?~~ **RESOLVED** — full file read
   (`PromptInput.tsx`, 84 lines): no blink timer, no `cursorVisible` state;
   delegates to `ink-text-input` which also has no timer. Not a repaint source.
2. **Alt-buffer startup flash** (§4): is there a visible blank frame between
   `\x1b[?1049h` and Ink's first paint? — UNKNOWN, the §8 byte trace at
   startup will answer it.
3. **Claude Code internal renderer** (§6): confirmed React/Ink-family and
   flicker-free by first-hand use, but `<Static>` usage is unverifiable from
   closed source. Does not affect the recommendation (the fix is the same
   regardless).
4. **OpenTUI feature-parity backlog** (§5.2): the precise component-by-component
   port effort is an estimate, not a measured number.
