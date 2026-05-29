# WOTANN macOS Desktop GUI — Current-State Audit (Phase 0 Redesign)

> Audience: senior engineer deciding whether/how to redesign the Tauri + React desktop app.
> Method: read-only source audit. Every wotann claim is cited as `file:line`. Competitor claims cite their source. Unverifiable items are marked `UNKNOWN - could not verify`.
> Stack (verified `desktop-app/package.json`): Tauri v2 (Rust) + React **19** + TypeScript + Vite 6 + Zustand 4 + **Monaco** (`@monaco-editor/react`) + `@tanstack/react-virtual` (a dep, but see §3) + `isomorphic-dompurify`. North-star comparator: OpenAI Codex desktop app ("best-made GUI").

> CORRECTION NOTE (important for trust in this doc): an earlier draft of this audit was written against a *mis-enumerated* file tree (it claimed ~28 components, a 593-line `App.tsx`, a flat `components/` dir, CSS-only "glass" with no native vibrancy, no Monaco editor, and no message actions). All of that was WRONG. The real app is ~200 source files under `desktop-app/src/`, the component dir is deeply nested by feature, and several "missing" things actually exist. This version is rebuilt from direct file reads of the real files. Where the first draft's instinct still holds after verification, it is restated; where it was wrong, it is corrected explicitly.

---

## 0. File inventory (desktop-app/src) — VERIFIED

Real scale (from a recursive listing + `wc -l`): ~200 `.ts`/`.tsx` files under `desktop-app/src/`, organized by feature, not flat. The largest/most-central files:

- `components/settings/SettingsView.tsx` — **2446 lines** (the settings surface; a full view, not a modal)
- `styles/globals.css` — **2278 lines**
- `components/palette/CommandPalette.tsx` — 1432
- `components/onboarding/OnboardingView.tsx` — 1220
- `hooks/useTauriCommand.ts` — 1098 (the Tauri command/RPC client wrapper)
- `App.tsx` — **1070** (root: overlays + global event wiring; NOT the layout)
- `store/engine.ts` — 1051 (engine/daemon bridge)
- `components/build/BuildPanel.tsx` — 902
- `components/layout/AppShell.tsx` — **823** (the REAL layout shell + view router)
- `components/layout/Sidebar.tsx` — 738
- `components/chat/MessageBubble.tsx` — 654
- `daemon/sse-consumer.ts` — 570 (+ `sse-consumer.test.ts` 627), `daemon/event-bridge.ts` — 476, `daemon/automations.ts` — 816
- `components/editor/` — a full editor subsystem: `MonacoEditor.tsx`, `EditorPanel.tsx` (483), `FileTree.tsx` (472), `EditorTabs.tsx`, `EditorTerminal.tsx`, `SymbolOutline.tsx`, `DiffOverlay.tsx`, `InlineCompletion.ts`, `SearchReplace.tsx`
- Feature dirs (each with multiple components): `chat/`, `composer/`, `palette/`, `lsp/`, `verifier/`, `browse/`, `build/`, `editor/`, `settings/`, `workshop/`, `studio/`, `trust/`, `exploit/`, `canvases/`, `intelligence/`, `integrations/`, `connectors/`, `agents/`, `fleet/`, `computer-use/`, `companion/`, `cross-device/`, `memory/`, `notifications/`, `onboarding/`, `wotann/` (brand motifs), `cursor-overlay/`, and ~25 more.
- `src-tauri/src/` (Rust): `lib.rs`, `main.rs`, `commands.rs`, `tray.rs`, `hotkeys.rs`, `sidecar.rs`, `ipc_client.rs`, `state.rs`, `cursor_overlay.rs`, `input.rs`, `audio_capture.rs`, `localsend.rs`, `remote_control/`, `computer_use/`. `lib.rs` registers **~150 Tauri commands** (`desktop-app/src-tauri/src/lib.rs:71-269`).

MATURITY AT A GLANCE: this is a very large, ambitious desktop app with real editor/chat/agent subsystems and a genuine cross-surface daemon backend. The redesign problem is NOT "it's a thin shell" — it's the opposite: enormous surface-area sprawl (40+ routable views), inconsistent rendering quality between the polished editor and the hand-rolled chat markdown, and a few foundational gaps (chat virtualization, GFM completeness) hiding inside an otherwise mature app.

---

## 1. Window chrome (titlebar, traffic lights, vibrancy, sizing) — VERIFIED

### What it actually does
- **Native decorations ON, opaque window.** `tauri.conf.json` main window: `"decorations": true`, `"transparent": false`, `width:1200`, `height:800`, `minWidth:800`, `minHeight:600`, `resizable:true` (`desktop-app/src-tauri/tauri.conf.json:14-24`). So the app uses the **real macOS titlebar and real traffic-light buttons** — there is no custom-drawn window-control widget. (My first draft's claim of `decorations:false` + a custom titlebar + `titleBarStyle:Overlay` was entirely wrong — there is no `TitleBar.tsx`.)
- **Native macOS vibrancy IS applied.** On setup, Rust calls `apply_vibrancy(&window, NSVisualEffectMaterial::Sidebar, ...)` via the `window_vibrancy` crate (`desktop-app/src-tauri/src/lib.rs:274-279`), and `macOSPrivateApi: true` is set (`tauri.conf.json:50`). This is real `NSVisualEffectView` vibrancy, not just CSS blur. (Also wrong in draft 1.)
- **Traffic-light inset is honored in layout.** The header left-pads with `paddingLeft: "env(titlebar-area-x, 78px)"` to clear the macOS traffic lights (`desktop-app/src/components/layout/Header.tsx:57`). That `env(titlebar-area-x)` usage is the correct PWA/Tauri-overlay variable — implying the window is actually presented with an overlaid/inset titlebar area, and the app reserves space for the lights.
- **CSS glass sits ON TOP of native vibrancy.** `liquid-glass.css` + `globals.css` add `backdrop-filter` surfaces over the vibrant window (see §7). So the look is layered: OS vibrancy underneath, CSS frosted panels above.
- **Window-state persistence: still UNKNOWN/likely absent.** No `tauri-plugin-window-state` in `lib.rs` plugin list (`lib.rs:64-70`); window size/position likely resets per launch. (Layout *inside* the app IS persisted — see §2.) A second window (`cursor-overlay`, fullscreen transparent always-on-top) exists for the agent-cursor overlay feature (`tauri.conf.json:25-38`).
- **Crash + startup resilience is genuinely good.** Panic handler writes `~/.wotann/crash.log` (`lib.rs:26-57`); the daemon ("KAIROS") is spawned async with a watchdog so the app always opens even if the daemon is down (`lib.rs:298-340`); a friendly stderr message replaces raw panics on runtime init failure (`lib.rs:352-359`).

### Strengths
- Uses the platform correctly: real traffic lights, real vibrancy, correct titlebar-inset variable. This is genuinely "native-feeling" plumbing — much closer to Codex-class than draft 1 implied.
- Excellent shell resilience (panic log, daemon watchdog, graceful degradation).

### Weaknesses / gap vs Codex-class
- **CSP allows `https://cdn.jsdelivr.net` in `connect-src` and `script-src 'self' blob:` + `worker-src 'unsafe-eval' blob:`** (`tauri.conf.json:41`). The jsDelivr allowance is a leftover from Monaco's CDN path (now bundled — see `main.tsx:13-49`); `unsafe-eval` in worker-src is a real (if contained) hardening gap. Worth tightening in a redesign/security pass.
- **No window-state persistence** (size/position/zoom). Native apps remember this.
- **Layered vibrancy + heavy CSS blur risk over-compositing** (see §7 perf note) — the native vibrancy is good, but stacking many `backdrop-filter` panels on top of it can still cost during scroll.
- Vibrancy material is hardcoded to `Sidebar` for the whole window; no light/dark- or reduce-transparency-aware material switch in the Rust layer (the CSS layer does handle themes).

---

## 2. Overall layout (sidebar / panels / tabs / conversation area) — VERIFIED

### What it actually does
The composition is split across two files, and draft 1 attributed everything to the wrong one:
- **`App.tsx` (1070 lines)** is the *root overlay host*, not the layout. It mounts `<AppShell/>` once, then layers global overlays and wires ~12 `window`-event-driven modal sheets (Delivery, PatronSummoning, Verifier, LSPEditor, Composer, Agentless, Deploy, Offload, Recipe, SOP, ConversationBraids) plus brand overlays (Runering, RavensFlightAnimation, CursorTrailOverlay, McpAppOverlay) and the global stream-error recovery banner (`App.tsx:436-1068`). It also starts the daemon→window `event-bridge` (`App.tsx:328-333`).
- **`AppShell.tsx` (823 lines)** is the REAL layout + router (`desktop-app/src/components/layout/AppShell.tsx`):
  - Structure: `Sidebar` (left, collapsible, width 250) | `Header` + main workspace + bottom `TerminalPanel` + right `DiffPanel` | right `ContextPanel` | `StatusBar` (`AppShell.tsx:545-805`).
  - **A `WorkspaceContent` switch routes 40+ views** by a `currentView` string from the store (`AppShell.tsx:263-429`): chat, editor, workshop, exploit, compare, settings, memory, blocks, operations, snippets, teams, cost, intelligence, canvas, agents, connectors, projects, dispatch, approvals, plugins, design, playground, schedule, computer-use, council, training, trust/proofs, integrations, browse, build, clipboard, inbox, fleet, creations, studio, automations, audit, diagnostics, training-dashboard, self-improve, provider-presets, plan-act, multi-provider, tab-groups, spec-editor, code-outline, episodes, action-items, verifier, lsp, composer. Almost all are `React.lazy` code-split (`AppShell.tsx:88-177`).
  - **Primary nav is 4 pills in the Header**: Chat / Editor / Workshop / Exploit, mapped to Cmd+1–4 (`desktop-app/src/components/layout/Header.tsx:26-31, 88-114`). Everything else is reached via the command palette / sidebar / status bar.
  - **Resizable panes EXIST**: a `useResizable` hook drives a bottom terminal panel (Cmd+J) and a right diff/changes panel (Cmd+Shift+D), both independently toggleable on any view, with drag handles and `role="separator"` (`AppShell.tsx:181-239, 636-693`). (Draft 1's "no split/resizable panes" was wrong.)
  - **Layout persistence EXISTS** (partially): `useResizable` reads/writes panel sizes to `localStorage` (`wotann-terminal-height`, `wotann-diff-width`) (`AppShell.tsx:188-191, 226`). Sidebar width is a fixed 250 (not persisted/resizable). Onboarding completion persists to `localStorage` (`wotann-onboarded`).
  - **`data-space` drives per-mode glass tint** (chat/editor/workshop/exploit) (`AppShell.tsx:540-552`), wired to `liquid-glass.css` (§7).
  - First-launch shows `OnboardingView` instead of the shell (`AppShell.tsx:528-534`); a `?reset=1` query clears onboarding (`AppShell.tsx:521-525`).

### Strengths
- The shell anatomy is exactly right for an agentic IDE: collapsible sidebar, pill-tabbed spaces, independently-toggled resizable terminal + diff panels, context panel, bottom status bar, global command palette — this is Codex/Cursor-class structure, and it already supports conversation+editor+terminal+diff simultaneously.
- Aggressive code-splitting (40+ lazy views) is the right call for bundle size; there's an explicit comment about keeping `index.js` under a 500 kB budget (`AppShell.tsx:79-87`).
- `ErrorBoundary` wraps every routed view (`AppShell.tsx:270-427`) — robust.

### Weaknesses / gap vs Codex-class
- **Two overlapping routing/overlay systems.** Views go through `AppShell`'s `currentView` switch, but ~12 *other* surfaces (Verifier, LSPEditor, Composer, Delivery, etc.) are mounted as `window`-event-driven modal sheets in `App.tsx` — several of which (Verifier, LSP, Composer) ALSO exist as `currentView` cases in `AppShell`. So the same panel can be reached two different ways with two different chromes (full view vs modal sheet). This is sprawl/duplication a redesign should collapse. The `App.tsx` comments themselves admit most of these were "orphan components" wired in via events to satisfy audits (`App.tsx:34-66, 125-150`).
- **40+ views is too many primary destinations.** Codex keeps a small, sharp set. The IA here is "everything is a view," reachable by palette — discoverability and coherence suffer. A redesign should tier these (primary spaces vs. inline tools vs. settings sub-pages).
- **`view-enter` re-mounts the whole workspace on every tab switch** via `key={currentView}` to replay an entrance animation (`AppShell.tsx:632`). That throws away view state and re-runs lazy/Suspense on switch — janky for heavy views (editor, studio).
- **`App.tsx` mixes too many concerns** (global event bus, 12 modal toggles, brand overlays, error banner) in one 1070-line file with large inline-styled modal blocks. Not a god-*layout* (that's AppShell), but a god-*overlay-host*. Both files are extraction candidates.
- Sidebar width is fixed and not user-resizable/persisted (asymmetric with the terminal/diff panels which are).

---

## 3. Conversation / message rendering — VERIFIED (this is the weak spot)

### What it actually does
- **`ChatView.tsx`** (`desktop-app/src/components/chat/ChatView.tsx`) is the chat surface: a `WelcomeScreen` with quick-action grid when no conversation is active (`ChatView.tsx:49-254`), else a scroll container mapping `messages` → `<MessageBubble/>` (`ChatView.tsx:457-546`). There's also a "Focus mode" (Cmd+Shift+L) that collapses to a 3-line `FocusView` (`ChatView.tsx:411-508`), and a scroll-to-bottom FAB (`ChatView.tsx:548-572`).
- **`MessageBubble.tsx` (654 lines)** is genuinely rich: role-styled bubbles; collapsible `ThinkingBlock`; content split into text + tool-call segments (`splitToolCalls`, `MessageBubble.tsx:186-207`); shell/bash tools rendered as a Warp-style `Block` (command + output + **exit code** + rerun/share) (`MessageBubble.tsx:60-141, 504-536`); other tools as `ToolCallCard`; **diffs and code artifacts extracted and rendered via `DiffViewer`/`ArtifactCard`** (`MessageBubble.tsx:211-259, 553-575`); a `CapabilityChips` provenance strip (provider/model/cost/context-window) (`MessageBubble.tsx:330-364, 433-437`); and **message actions: Copy, Edit (user msgs, inline textarea), Retry (assistant), Fork** on hover (`MessageBubble.tsx:604-626`). (Draft 1's "no message affordances" was wrong — they're all here.)

### Strengths
- The bubble is feature-rich and ahead of a naive chat UI: thinking disclosure, tool-specific rendering with exit codes, inline diffs, provenance chips, and the full copy/edit/retry/fork action set. This is real Codex/Claude-class message anatomy.
- Focus mode + scroll-to-bottom FAB + empty/welcome states are all present.
- Per-message `key`, `useMemo` on parsing — reasonable.

### Weaknesses / gap vs Codex-class (THE core redesign target)
- **NO transcript virtualization, and it's explicit.** `ChatView` maps the full `messages` array directly with the comment `Messages — simple scroll, no virtualizer` (`ChatView.tsx:481, 509-523`). `@tanstack/react-virtual` IS in `package.json` but is NOT used here. Long, tool-heavy agent sessions will lay out and re-render everything. **#1 perceived-quality killer.** (This part of draft 1 was correct.)
- **Auto-scroll is naive / yanks the view.** An effect calls `bottomRef.scrollIntoView({behavior:"smooth"})` on every `messages.length` change AND on `messages[last].content` change (`ChatView.tsx:429-431`) — i.e. on every streamed token. The `showScrollBtn` logic tracks distance-from-bottom (`ChatView.tsx:433-438`) but does NOT gate the auto-scroll, so reading history mid-stream fights the scroll. Needs sticky-bottom-only.
- **Markdown is a hand-rolled parser and NOT GFM-complete.** `MarkdownRenderer.tsx` supports headings (#–####), bold/italic/inline-code, links, and unordered/ordered lists only (`MarkdownRenderer.tsx:59-225`). **No tables, no task lists, no blockquotes, no nested lists, no footnotes, no images, no strikethrough.** Code fences route to `CodeBlock` (good). For a developer-facing tool this GFM gap is very visible (model output routinely uses tables and nested lists). Note: the header docstring CLAIMS "GFM markdown renderer" — that's an overclaim vs. the implementation (`MarkdownRenderer.tsx:1-5`).
- **XSS posture is mixed.** The chat markdown path renders via React elements (safe-by-construction, no `innerHTML`) and `isomorphic-dompurify` is a dependency; a `SafeHtml` component exists and is used for *trusted static SVG* in the welcome grid (`ChatView.tsx:23, 178-189`). But confirm any path that does inject HTML uses `SafeHtml`/DOMPurify — the inline-markdown regexes don't escape, they rely on React. (Mostly OK; verify no raw `dangerouslySetInnerHTML` of model text elsewhere.)
- **Streaming correctness is fragile.** Token assembly lives in module-global buffers in `useStreaming.ts` (`sharedContentBuffer` etc., `useStreaming.ts:91-96`) with a string-`endsWith` de-dupe guard against double-fired chunks (`useStreaming.ts:134-139`) — a smell that the event stream double-delivers. No rAF/batching: every chunk calls `updateMessage` → store update → re-render of the non-virtualized list (compounds the perf problem).

---

## 4. Code blocks, file mentions, tool-use display — VERIFIED

### Code blocks — `components/chat/CodeBlock.tsx` (rendered by `MarkdownRenderer`)
- Fenced code routes from `MarkdownRenderer` to `<CodeBlock code language/>` (`MarkdownRenderer.tsx:232-235`). `globals.css` styles `pre:has(code)` with glass bg + border + blur (`globals.css:817-832`). Inline code gets accent-tinted chips (`globals.css:825-832`, plus `MarkdownRenderer.tsx:96-104`).
- UNKNOWN at this depth: whether `CodeBlock` does real syntax highlighting (Shiki/Prism) or just monospace + copy. It was NOT in the read set. ACTION: read `desktop-app/src/components/chat/CodeBlock.tsx`. (The Monaco editor, separately, has full TextMate-grade highlighting — see below — so the editor and the chat code blocks may be at different fidelity tiers, which is itself a consistency gap.)

### The Monaco editor (the real code surface) — `components/editor/MonacoEditor.tsx`
- This is a **real VS Code-engine editor**: `@monaco-editor/react`, a custom `wotann-dark` theme built from CSS variables at mount (`MonacoEditor.tsx:47-110`), 100+ languages via extension map (`MonacoEditor.tsx:19-32`), minimap, bracket-pair colorization, smooth caret, format-on-paste, etc. (`MonacoEditor.tsx:274-295`).
- **FIM (fill-in-middle) inline completions** are wired: a debounced `InlineCompletionsProvider` sends 50-line prefix/suffix context to the engine and renders ghost text, with Cmd+Right to accept-next-word (`MonacoEditor.tsx:120-247`). Monaco workers are bundled via Vite `?worker` imports (no CDN) (`main.tsx:13-49`).
- `EditorPanel.tsx` (483) is a full 3-column IDE: FileTree | Monaco + tabs + terminal + diff-overlay + shadow-git "Well" timeline | search/outline panels (`EditorPanel.tsx:238-468`), reading the real workspace via `readDirectory`/`readFile` (`EditorPanel.tsx:183-221`).

### Tool-use display — `components/chat/ToolCallCard.tsx` + `wotann/Block.tsx`
- Shell tools → Warp-style `Block` with command/output/**exit-code-derived status**/rerun/share (`MessageBubble.tsx:504-536`); other tools → `ToolCallCard` (collapsible, name + JSON input) (`MessageBubble.tsx:537-544`). Edits surface in the Changes panel via a `wotann:diff-update` event even before hunks arrive (`useStreaming.ts:157-170`).
- So tool rendering IS partly bespoke (shell gets special treatment; edits route to diff). Non-shell, non-edit tools fall back to a generic name+JSON card — that's the remaining gap vs Codex's fully tool-specific bodies.

### File mentions
- A `FileMention` concept exists in the composer's `@`-reference system (`components/chat/AtReferences.tsx`, 710 lines; `ComposerInput` parses chips). Whether rendered `@path` chips in assistant output are click-to-open was not confirmed at this depth. ACTION: verify `AtReferences.tsx` + any rendered-mention component.

### Diff rendering — `components/artifacts/DiffViewer.tsx` (used) + `components/editor/DiffOverlay.tsx`
- `MessageBubble` extracts `diff --git`/fenced diffs and renders `<DiffViewer original modified filename/>` (`MessageBubble.tsx:215-259, 556-563`). The editor has its own `DiffOverlay` with accept/reject hunk actions + write-back (`EditorPanel.tsx:148-159, 295-319`). So diffs are wired in BOTH chat and editor — good. (Draft 1's "confirm ToolUseCard→DiffViewer wire" — answer: artifact extraction handles it in the bubble; shell/edit tools have their own paths.)

### Strengths
- The editor is genuinely strong (Monaco + custom theme + FIM + diff-overlay + file tree + shadow-git timeline). This is a real differentiator and well above "viewer."
- Tool/diff/shell rendering in chat is thoughtfully special-cased.

### Weaknesses / gap vs Codex-class
- **Two code-rendering fidelity tiers**: Monaco (editor) vs. whatever `CodeBlock` is (chat). If `CodeBlock` is Prism/plain while Monaco is TextMate-grade, code looks inconsistent across surfaces. Confirm and unify (a redesign could use Shiki for chat to match Monaco's look).
- Non-shell/non-edit tool calls render as generic JSON — Codex gives most tools bespoke bodies (search→tree, web→preview, etc.).
- Inline approve/deny for risky tool calls lives in a separate `PermissionPrompt`/`ExecApprovals` surface rather than inline in the tool card. (`computer-use/AppApprovals.tsx`, `security/ExecApprovals.tsx` exist.)

---

## 5. Composer — VERIFIED

### What it actually does
There are MULTIPLE composer implementations (sprawl): `components/chat/ComposerInput.tsx` (573), `components/composer/ComposerPanel.tsx` (563, also mounted as a modal sheet), `components/input/PromptInput.tsx` (667), plus `chat/AtReferences.tsx` (710) for `@`-mentions.
- The active chat composer is `ComposerInput` via `ChatComposerBar` in `ChatView` (`ChatView.tsx:263-395, 575`). It's a multiline auto-grow input (`maxRows={8}`), parses chips, and routes submit through `useStreaming().sendMessage` (`ChatView.tsx:328-347, 359-366`).
- **Slash command support exists, partially**: `/research <topic>` is intercepted in the composer and routed to the `deepResearch` RPC instead of the chat stream (`ChatView.tsx:334-341`), and there's a dedicated Research button + a visible tip (`ChatView.tsx:367-391`). This is hardcoded, not a general slash-command menu.
- `@`-references: `AtReferences.tsx` (710 lines) is a substantial file/symbol mention system feeding the composer chips.

### Strengths
- Auto-grow + Enter/Shift-Enter + chip parsing + `@`-references + at least one real slash command is a strong baseline.
- `/research` short-circuit to a dedicated RPC (mirrors iOS) is a nice touch.

### Weaknesses / gap vs Codex-class
- **Composer sprawl**: ComposerInput vs ComposerPanel vs PromptInput vs MultiProviderChat's input — multiple overlapping implementations. A redesign should consolidate to one composer.
- **No general inline `/command` palette in the composer** — only the hardcoded `/research`. Codex/Claude composers autocomplete a full command set.
- `@file` autocomplete dropdown quality UNKNOWN (AtReferences exists but its UX wasn't read at depth).
- **No image/file attach or paste-to-attach** evident in the chat composer path (there's separate computer-use/file-inbox plumbing, but not composer attachments).
- **No per-session draft persistence** evident; **no live context-budget readout** in the composer (the StatusBar has a context meter — `globals.css:1864-1904` — but the composer itself doesn't show "tokens as you type").

---

## 6. Settings / theming UI + design-token system — VERIFIED

### Settings UI
- **It is a full VIEW, not a modal** (draft 1 was wrong): `components/settings/SettingsView.tsx` is **2446 lines**, reached via `currentView==="settings"` (Cmd+, / gear) (`AppShell.tsx:88, 297-298`; `Header.tsx:193-203`). It has its own CSS module (`SettingsView.module.css`, 525 lines) and sub-panels: `ProviderConfig.tsx` (621), `MCPServersPanel.tsx`, `MCPServerRow.tsx`, `ShortcutEditor.tsx`, `ProviderPresetSwitcher.tsx`, `SettingsAdvancedSection.tsx`. So the "settings won't scale as a modal" concern from draft 1 is moot — it's already a real settings surface (arguably *too* large at 2446 lines).

### Theming — `hooks/useTheme.ts` + tokens
- `useTheme.ts` applies theme via document classes (`theme-midnight`, `theme-true-black`, `theme-light`; default dark = no class) with `"system"` resolving to OS `prefers-color-scheme`, plus a live OS-change listener (`useTheme.ts:124-167`). It also applies a chosen **accent color** by setting ~15 CSS custom properties from a palette table (violet/blue/emerald/amber/rose/cyan) (`useTheme.ts:13-122`). So accent-color customization EXISTS (draft 1 said it didn't).

### Design-token system — and the cross-surface question (now ANSWERED)
- Tokens are **generated**: `design/tokens.generated.ts` and `design/tokens.generated.css` both carry the header `AUTO-GENERATED by src/design/token-emitters/desktop.ts ... Source: src/design/tokens.ts ... Regenerate: node scripts/generate-tokens.mjs` (`design/tokens.generated.ts:1-4`). So there IS a single source (`src/design/tokens.ts`) + a per-surface emitter (`token-emitters/desktop.ts`) + a `generate-tokens.mjs` script. The "emitter per surface" naming strongly implies TUI/iOS emitters exist alongside `desktop.ts` — i.e. **the token system is designed to be shared cross-surface, from one source.** (Confirm the iOS/TUI emitters exist; the desktop side proves the generator pattern.)
- `tokens.generated.ts` exports `WOTANN_TOKENS` (5 palettes: dark/light/high-contrast/sepia/monochrome; typography, spacing, radius, shadow, **motion incl. easing**) plus helpers `color()/space()/radius()/shadow()` returning `var(--wotann-*)` (`tokens.generated.ts:6-217`). Components consume `color()` etc. (e.g. `MessageBubble.tsx:10`).
- BUT there are **THREE overlapping token namespaces** in play: `--wotann-*` (from `wotann-tokens.css`, 5 *themes*: mimir/yggdrasil/runestone/bifrost/valkyrie — a DIFFERENT set than tokens.generated's 5 palettes!), the generated `tokens.generated.css`, AND a large legacy `--color-*`/`--surface-*`/`--glass-*` block in `globals.css:14-221` plus `.theme-*` overrides. The `useTheme` hook toggles the `globals.css` `.theme-*` classes, NOT the `[data-theme=...]` `wotann-tokens.css` themes. So **two parallel theme systems coexist** (the `globals.css` `.theme-midnight/true-black/light` set that's actually wired, and the `wotann-tokens.css` `[data-theme=mimir/...]` set that the brand/motif CSS reads). This is real drift/duplication.

### Strengths
- Real settings view with provider/MCP/shortcut/preset sub-panels — comprehensive.
- Generated tokens from a single source with a per-surface emitter is the right architecture and makes a re-skin tractable.
- Accent-color + 4 wired themes + system-detect + reduced-motion + high-contrast media queries (`globals.css:936-1006`) is strong a11y coverage.

### Weaknesses / gap vs Codex-class
- **THREE token/theme systems coexist** (`globals.css` legacy `--color-*` + `.theme-*` classes [wired]; `wotann-tokens.css` `--wotann-*` + `[data-theme]` themes [read by motifs]; `tokens.generated.*` [the supposed source of truth]). They define overlapping concepts with *different* palette/theme names. This is the single biggest theming liability and a top redesign-cleanup target: collapse to ONE generated source + ONE theme mechanism.
- `SettingsView.tsx` at 2446 lines is itself a monolith to break up.
- Monaco's theme is built from `--*` CSS vars at mount but falls back to hardcoded hex when vars are missing and can't use `var()` (Monaco limitation) (`MonacoEditor.tsx:52-77`) — a known token-bridging seam that will drift from the CSS themes.

---

## 7. "liquid-glass" + "norse-motifs" — what they actually render as — VERIFIED

### `styles/liquid-glass.css` (432 lines) — a serious glassmorphism system
- Not a couple of utility classes — it's a full "Apple Liquid Glass" system with: a 3-stop backdrop stack (`blur + saturate + brightness`) at subtle/medium/strong tiers (`liquid-glass.css:55-59`), an SVG `feTurbulence` **noise-grain overlay** via `::before` (`liquid-glass.css:40-46, 170-182`), a 4-stop iridescent **gradient border** via `::after` mask-compositing (`liquid-glass.css:76-84, 189-206`), specular+grounding shadow pairs (`liquid-glass.css:61-74`), a `data-glass-tier` attribute API (`liquid-glass.css:214-241`), and **space-driven dynamic tinting** keyed to `[data-space=chat/editor/workshop/exploit]` (`liquid-glass.css:122-140`). The file's own docstring says it replaced "78 flat `backdrop-filter: blur(40px)`" declarations (`liquid-glass.css:1-12`).
- It renders as: tiered frosted panels (chrome=subtle, panels=medium, palette/modals=strong) with a faint grain and an iridescent edge, tinted by the active space — sitting on TOP of the native macOS vibrancy from §1.

### `styles/norse-motifs.css` (490 lines) — the brand/cinematic layer
- Seven named motifs, all token-driven and namespaced `--norse-*` / `wotann-norse-*` (`norse-motifs.css:1-21`): **TwinRavenSplit** (Cmd+Shift+2 dual-pane Huginn/Muninn) (`norse-motifs.css:66-123`), **SigilStamp** (animated gold/moss/blood underline under edited files) (`norse-motifs.css:131-182`), **ConversationBraids** (multi-strand SVG conversation canvas) (`norse-motifs.css:190-240`), **RavensFlight** (parabolic-arc dispatch animation) (`norse-motifs.css:249-301`), **PatronCards** (tarot-style flip onboarding) (`norse-motifs.css:309-410`), **CostGlint** (specular sheen on paid-key cost) (`norse-motifs.css:418-461`). These are wired in `App.tsx`/`AppShell.tsx` (e.g. SigilStamp in the Creations strip `AppShell.tsx:730-760`; CostGlint in the accent row `AppShell.tsx:777-801`; RavensFlight + Braids in `App.tsx`).
- So the Norse theme is NOT just colors — it's a set of bespoke animated components that fire on real events (agent edits, dispatch, paid-key cost). Ownable and distinctive.

### Strengths
- A coherent, genuinely distinctive identity (native vibrancy + tiered liquid-glass + Norse cinematic motifs), centralized in two well-documented CSS files + brand components. Most agent tools look generic; this has a strong point of view.
- Both CSS files honor `prefers-reduced-motion` (`liquid-glass.css:422-432`, `norse-motifs.css:468-490`) and have `@supports not (backdrop-filter)` fallbacks (`liquid-glass.css:411-420`).

### Weaknesses / gap vs Codex-class
- **Compositing cost is real and stacked.** Native vibrancy (whole window) + per-panel tiered `backdrop-filter` (blur up to 44px + saturate + brightness) + noise `::before` + gradient `::after` on many surfaces, all live during transcript scroll where there's NO virtualization (§3). This is a concrete jank/fan-spin risk. The strong tier (`blur(44px) saturate(1.75)`) over a non-virtualized list is the worst case.
- **No `prefers-reduced-transparency` handling.** Both files handle reduced-motion, but neither drops the glass for macOS "Reduce transparency" users (who'd expect opaque surfaces). Native apps do this automatically; here it must be added.
- **Glass-over-text contrast** needs an audit — strong-tier frosted panels behind body text can fail WCAG depending on backdrop; native vibrancy auto-adjusts label colors, CSS glass does not.
- **Motif restraint risk**: 7 animated Norse motifs (flying ravens, flip cards, braids, glints) can tip from "crafted" into "gimmicky/distracting" if over-fired. The project's own `feedback_ui_design_polls.md` already cautions against shallow theming — keep these subtle/structural in the redesign.

---

## 8. Panels (Build, Browse, Verifier, LSP editor, …) — real vs stub — VERIFIED

Maturity: **REAL** = real data + actions; **PARTIAL** = real UI, daemon round-trip via honest-stub fallback; **THIN** = lightweight/parity-first.

| Panel | File | Maturity | Evidence |
|---|---|---|---|
| Chat | `chat/ChatView.tsx` + `MessageBubble.tsx` | **REAL** (polish gaps) | Full streaming loop, rich bubbles; gaps are virtualization/GFM/auto-scroll (§3). |
| Editor | `editor/EditorPanel.tsx` + `MonacoEditor.tsx` | **REAL** | Monaco + FIM + file tree + tabs + terminal + diff-overlay + shadow-git Well, reads real FS (§4). Strongest panel. |
| LSP editor | `lsp/LSPEditorPanel.tsx` (599) | **THIN (deliberate)** | A **plain `<textarea>`** (NOT Monaco) that routes cursor/keys to `lsp.symbols/hover/completion/definition` RPCs with honest error chips (`LSPEditorPanel.tsx:1-31, 342-389`). Docstring says it's a "parity-first" mirror of the iOS LSP surfaces, lightweight on purpose. So it's a REAL RPC consumer but a deliberately minimal editor — and it overlaps confusingly with the much better Monaco `EditorPanel`. (Draft 1's "is it a real editor?" — answer: it's intentionally NOT; the real editor is `EditorPanel`/`MonacoEditor`.) |
| Build | `build/BuildPanel.tsx` (902) | **PARTIAL** | prompt→variants→run UI over `build.run/status/cancel` JSON-RPC, with explicit `isNotImplemented`/`NotImplementedBanner` honest-stub fallback when the daemon hasn't registered the methods (`BuildPanel.tsx:1-22, 31-86`). Real UI, daemon side may be stubbed. |
| Browse | `browse/BrowsePanel.tsx` + `BrowseTab.tsx` (740) | **PARTIAL** | Agentic browse tab (was "ZERO callers" per audit, now routed `AppShell.tsx:133-134, 344-345`). Daemon wiring depth not read. |
| Verifier | `verifier/VerifierPanel.tsx` (438) | **PARTIAL** | Reads daemon verifier RPC state (enabled/lastVerdict/history) per `App.tsx:46-52`; mounted both as a view AND a modal sheet. |
| Memory | `memory/MemoryInspector.tsx` (600) + `BlockMemoryPanel.tsx` | **PARTIAL→REAL** | Memory CRUD; daemon has `memory_add/update/delete` commands (`lib.rs:96-103`). |
| Delivery | `components/Delivery.tsx` (498) | **REAL (small)** | Lists `delivery.pending`, acks via `delivery.acknowledge`, honest error banner, optional auto-poll (`Delivery.tsx:1-31, 121-180`). |
| Studio/Trust/Exploit/Canvas/Fleet/Intelligence/Connectors/Automations/Audit/Diagnostics/… | various | **MIXED** | Many were explicitly "orphan/zero-caller" components wired up in audit passes (`AppShell.tsx` comments throughout, e.g. :122-176). Several use the same honest-stub pattern; depth varies widely and was not individually verified. |

### Strengths
- Enormous breadth, and crucially most panels use an **honest-stub pattern** (`_shared/honestStub.tsx` → `NotImplementedBanner`) so an un-wired daemon method shows a truthful "not implemented" state rather than fake data (`BuildPanel.tsx:32-36`). That's a mature, honest choice.
- The editor and chat panels are genuinely deep.

### Weaknesses / gap vs Codex-class
- **Breadth ≫ focus.** 40+ views, many born as "orphan components" wired in to satisfy audits (the code comments say so repeatedly). The honest-stub pattern means some are real-UI-over-maybe-stubbed-daemon. Codex ships far fewer, fully-wired surfaces. A redesign's biggest IA decision: which 6–10 of these are first-class, and demote/hide the rest behind flags.
- **Two editor surfaces** (`EditorPanel`/Monaco vs `LSPEditorPanel`/textarea) is confusing duplication; consolidate (fold LSP RPCs into the Monaco editor).
- **Same panel reachable as both a view and a modal** (Verifier/LSP/Composer) — pick one.

---

## 9. State / streaming via the daemon SSE bridge — VERIFIED

### Architecture
- **Streaming is Tauri-event-based, not browser-SSE.** Frontend calls the Tauri command `send_message_streaming`; Rust emits `stream-chunk` events; `useStreamListener` (one global listener, mounted once in `App.tsx:84`) reduces them into the Zustand store (`hooks/useStreaming.ts:1-11, 107-297`). There is ALSO a `daemon/sse-consumer.ts` (570) + `daemon/event-bridge.ts` (476) for the daemon→window event bridge (creations/computer-session/tool-result) (`App.tsx:60-66, 328-333`). So "SSE" exists at the daemon layer; the chat hot-path is Tauri events.
- Store: `store/index.ts` (507) + `store/engine.ts` (1051, the daemon bridge) + `store/engine.ts` `initializeFromEngine`. `useTauriCommand.ts` (1098) wraps the ~150 Tauri commands.
- **Graceful browser fallback with NO mock data**: outside Tauri, `send_message` returns a real "engine not running" error chunk rather than faking output (`useStreaming.ts:60-89`).
- **Structured stream errors → recovery UX**: a `done`/`error` chunk carrying a `{kind:"wotann.error", code, message, detail, recoverable, provider}` envelope is parsed, clamped to 2 lines/240 chars (so a 401 traceback can't blow up the layout), rendered as an inline ⚠ notice, AND dispatched as a `wotann:error` window event that `App.tsx` turns into a dismissible provider-aware recovery banner ("Anthropic session expired", re-auth hint) (`useStreaming.ts:214-285`; `App.tsx:152-181, 440-520`). This is genuinely good error handling.

### Strengths
- **Right architecture: thin client over a shared local daemon** ("KAIROS"), same backend as TUI/iOS — feature parity is largely inherited, not re-implemented. Biggest structural strength.
- Daemon spawned with a watchdog; app always opens; reconnect via `restart_engine` from the disconnected banner (`AppShell.tsx:605-623`; `lib.rs:298-340`).
- Structured, clamped, provider-aware error surfacing with a recovery banner — no silent swallowing, no layout-blowing error dumps. Above Codex-baseline on error UX.
- No-mock browser fallback is honest.

### Weaknesses / gap vs Codex-class
- **Module-global stream buffers + string-`endsWith` de-dupe** (`useStreaming.ts:91-96, 134-139`) is fragile: it implies chunks double-fire, and module-globals risk cross-session bleed if two conversations stream (the active-conversation lookup uses `useStore.getState().activeConversationId` at chunk time — switching conversations mid-stream could misroute) (`useStreaming.ts:126-131`). Per-session/per-message keyed reducers would be safer.
- **No delta batching**: every chunk → `updateMessage` → store update → re-render of a non-virtualized list (§3). Concrete perf triad: per-token re-render × no virtualization × stacked glass.
- **Abort/stop**: `stopStreaming` only flips the local flag and clears buffers (`useStreaming.ts:310-322`) — it does NOT appear to tell the daemon to abort the underlying model turn (no AbortController / `cancel` RPC in that path). Verify; if so, "stop" leaves the daemon running.
- **Mid-stream disconnect / resume** not evidently handled (watchdog handles daemon-down at the process level, but an in-flight turn that drops isn't resumed).
- Auxiliary per-turn work (episodes, mem0 extraction) is fired per message via RPC (`useStreaming.ts:384-460`) — extra round-trips per turn; fine, but adds latency/failure surface (handled with `notifyAuxiliaryError`).

---

## 10. Comparison vs OpenAI Codex desktop (best-made GUI)

### Source note on Codex claims
Codex ships as a CLI, an IDE extension (VS Code/Cursor/Windsurf), and cloud surfaces; OpenAI's public docs (developers.openai.com/codex, openai.com/index/introducing-codex) describe the approval-based agentic IDE workflow. I do NOT have a separate first-party "Codex.app" feature manifest to cite line-by-line, so Codex-specific micro-interactions below are stated as **general best-in-class agent-GUI qualities** (the bar the user is pointing at), not verified Codex internals. (WebSearch returned no usable result text in this environment.)

### Element-by-element (corrected)

| Element | wotann today (verified, cited above) | Codex-class bar | Gap |
|---|---|---|---|
| Window chrome | Native traffic lights + **native vibrancy** + correct titlebar inset (§1) | Same | **Small** — already native-feeling |
| Layout | Real shell: sidebar + 4 pill-spaces + **resizable terminal/diff panes** + context panel + status bar; 40+ lazy views; partial layout persistence (§2) | One sharp primary axis, fewer destinations, full layout persistence | **Medium** (sprawl + view re-mount on switch, not missing capability) |
| Transcript | Rich bubbles WITH copy/edit/retry/fork, thinking, tool/diff cards — but **no virtualization, naive auto-scroll** (§3) | Virtualized, sticky-bottom, same affordances | **Medium-large** (perf, not affordances) |
| Markdown/code | Hand-rolled markdown, **NOT GFM-complete** (no tables/tasklists); chat `CodeBlock` fidelity vs Monaco unclear (§3,§4) | Full GFM + Shiki-grade highlight | **Medium-large** |
| Editor | **Real Monaco + FIM + diff-overlay + file tree + shadow-git** (§4) | VS Code-class | **Small** — genuinely strong |
| Tool-use | Shell→Warp Block w/ exit code, edits→DiffViewer; other tools→generic JSON (§4) | All tools bespoke; inline approve/deny | **Medium** |
| Composer | Auto-grow + `@`-refs + `/research`; but **multiple competing composers**, no general `/` menu, no attachments (§5) | One composer, full `/`+`@` autocomplete, attachments, drafts | **Medium** |
| Settings/theming | Real 2446-line settings view; accent + 4 themes + system; but **3 overlapping token/theme systems** (§6) | Coherent prefs; one token source | **Medium** (cleanup, not absence) |
| Visual identity | Native vibrancy + tiered liquid-glass + 7 Norse motifs (§7) | Restrained native feel; respects reduce-transparency | **Small-medium** (identity is a *strength*; perf + reduce-transparency are the gaps) |
| Panels | 40+ views, many ex-"orphans"; honest-stub pattern; editor/chat deep, others mixed (§8) | Fewer, fully-wired | **Large** (focus/IA, not capability) |
| State/streaming | Thin client over shared daemon; clamped provider-aware error+recovery banner; but **module-global buffers, no batching, abort may not reach daemon** (§9) | Batched, per-session isolation, true abort | **Medium** |

### Honest bottom line
wotann's desktop app is **far more mature and more native than a first glance (or a careless audit) suggests**: real macOS vibrancy + traffic lights, a real Monaco IDE, rich message bubbles with the full action set, a shared-daemon thin-client architecture, generated design tokens, and an ownable Norse-glass identity with reduced-motion support. It is NOT a teardown.

Its real problems are (1) **sprawl** — 40+ views, multiple composers, two editors, three token/theme systems, two routing/overlay mechanisms, much of it grown by wiring up "orphan" components to pass audits; and (2) **a few foundational chat gaps** — no transcript virtualization, naive auto-scroll, and non-GFM markdown — which are exactly the surfaces a user stares at most. The redesign is a **consolidation + chat-fidelity** effort on a strong base, not a rebuild.

---

## 11. Ranked deficiency list (corrected)

P0 = address first; P3 = polish. Citations point at verified files.

**P0 — highest leverage**
1. **Chat transcript has no virtualization + per-token re-render + naive auto-scroll.** `ChatView.tsx:481` ("no virtualizer"), auto-scroll on every token (`ChatView.tsx:429-431`), per-chunk `updateMessage` (`useStreaming.ts:132-142`), all under stacked glass (§7). The triad that will define perceived quality on real sessions. FIX: virtualize (the `@tanstack/react-virtual` dep is already installed), batch deltas (rAF), make auto-scroll sticky-bottom-only.
2. **Markdown is not GFM-complete.** `MarkdownRenderer.tsx:59-225` lacks tables, task lists, blockquotes, nested lists, strikethrough, images — and the docstring overclaims "GFM." For a dev tool this is very visible. FIX: adopt a real GFM pipeline (sanitized) and a Shiki-grade highlighter to match Monaco.
3. **Sprawl consolidation (the structural debt).** 40+ routable views (`AppShell.tsx:263-429`), ~12 of them ALSO mounted as event-driven modal sheets in `App.tsx:436-1068`; multiple composers (§5); two editors (Monaco `EditorPanel` vs textarea `LSPEditorPanel`, §8); **three token/theme systems** (§6). FIX: pick the primary 6–10 spaces, demote the rest; one composer; one editor; one token source + one theme mechanism.

**P1 — high impact**
4. **Three overlapping token/theme systems** (`globals.css` `--color-*`/`.theme-*` [wired] vs `wotann-tokens.css` `--wotann-*`/`[data-theme]` [motif-read] vs `tokens.generated.*` [intended source]) with mismatched palette/theme names (§6). FIX: collapse to the generated source; make `useTheme` and the motif CSS read the same mechanism.
5. **Streaming robustness**: module-global buffers + `endsWith` de-dupe (`useStreaming.ts:91-139`), no per-session keying (cross-conversation bleed risk, `useStreaming.ts:126-131`), and **stop may not abort the daemon turn** (`useStreaming.ts:310-322`). FIX: per-message keyed reducers, AbortController→daemon cancel, batching.
6. **`view-enter` re-mounts the whole workspace on tab switch** (`AppShell.tsx:632` `key={currentView}`), discarding view state + re-running Suspense for heavy views. FIX: animate without remount; preserve view state.
7. **Two file monoliths**: `App.tsx` (1070, overlay host) and `SettingsView.tsx` (2446). Both violate the project's own file-size rule and block clean redesign. FIX: extract.

**P2 — meaningful**
8. **Tool rendering**: only shell + edit are bespoke; other tools render generic JSON (§4). Add tool-specific bodies; move inline approve/deny into the tool card.
9. **Composer gaps**: no general `/command` menu (only hardcoded `/research`), `@file` autocomplete UX unverified, no attachments/paste, no draft persistence, no live context budget in-composer (§5).
10. **Two code-fidelity tiers** (Monaco vs chat `CodeBlock`) — confirm `CodeBlock`'s highlighter and unify with Monaco's look (§4).
11. **CSP hardening**: drop the jsDelivr `connect-src` allowance (Monaco is bundled) and the `unsafe-eval` worker-src if possible (`tauri.conf.json:41`).
12. **Window-state persistence** (size/position/zoom) is absent at the Rust layer (§1); sidebar width is fixed/unpersisted while terminal/diff are (§2). Make it consistent.

**P3 — polish / a11y**
13. **`prefers-reduced-transparency`**: neither glass file honors it (§7) — add opaque fallbacks for macOS "Reduce transparency."
14. **Glass-over-text contrast audit** on strong-tier panels (§7).
15. **Compositing budget**: cap stacked `backdrop-filter` tiers, especially over the (to-be-virtualized) transcript (§7).
16. **Norse-motif restraint review** — keep the 7 animated motifs subtle/structural (§7), per the project's own `feedback_ui_design_polls.md` caution.

---

## Appendix A — Remaining verification debts
Confirmed by reading real files this round: window chrome, vibrancy, AppShell routing, resizable panes, Monaco editor + FIM, MessageBubble actions, markdown limits, streaming path, token generation, glass + motif CSS, settings-as-view, ~150 Tauri commands. Still UNREAD at depth (would sharpen the redesign):
- `components/chat/CodeBlock.tsx` — confirm syntax-highlight engine (Shiki vs Prism vs plain) and whether it matches Monaco.
- `components/chat/AtReferences.tsx` (710) — `@file` autocomplete UX + whether rendered mentions are click-to-open.
- `store/index.ts` (507) + `store/engine.ts` (1051) — confirm per-session isolation and whether any draft/layout state persists.
- `daemon/sse-consumer.ts` (570) — the daemon-event reconnection/backpressure story.
- Whether `src/design/token-emitters/` actually contains iOS/TUI emitters (proving the cross-surface token claim end-to-end).
- A real `npm run build` + launch (not possible to confirm runtime here) to validate the 500 kB bundle budget and that the 40+ lazy chunks load.
- Per-panel daemon round-trips for the ex-"orphan" views (Studio/Trust/Exploit/Canvas/Fleet/Intelligence/…) — which are real vs honest-stub.
