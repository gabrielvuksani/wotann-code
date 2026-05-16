# WOTANN TUI Revamp — Design Audit & Three Proposals

**Date:** 2026-05-15
**Author:** Claude (read-only audit, no `src/` edits)
**Scope:** WOTANN's current Ink/React TUI vs. opencode, Codex, Goose, DeepSeek-TUI, opcode (Tauri reference)
**Goal:** Define a ground-up redesign that reads as *stunning, coherent, premium* — not feature-bloated

---

## TL;DR (the verdict)

WOTANN's TUI is already **functionally rich** (~6 100-line App.tsx, 30 components, 5-palette canonical theme system, design tokens, primitives, command palette, onboarding wizard). The bones are good. What's holding it back from "stunning":

1. **Density without rhythm.** The `UnifiedStatusBar` packs 9-13 segments into one bordered single row at the top. The composer is at the bottom, but bordered the same weight. The chat area between them has *its own* borders for cards. The result is **three competing borders stacked vertically** with no clear focal hierarchy. Codex deliberately uses **one bordered composer + an unbordered top transcript + a single dim footer hint line** — far quieter.
2. **Border-on-border layering.** Every card (`Card.tsx`) uses `borderStyle="round"`. Status bar uses `single`. Notification uses card. When two are adjacent they compete; the eye doesn't know where to land. Codex/Goose use **one strong frame per screen** and indent/dim everything else.
3. **No dedicated splash composition.** `StartupScreen` is a long vertical stack: logo → tagline-row → divider → provider list → notification → welcome-card → footer hints. That's six bands. opencode's wordmark logo is ~4 lines of dual-shaded ANSI blocks with NO frames around it — it just *is* the hero.
4. **Color: cyan signature is great, but everything is cyan.** Accent + rune + primary all resolve to the same `#06b6d4` in `tone.rune = palette.accent`. The brand reads flat. Codex pairs **cyan (model) + green (path/usage) + magenta (mode/git branch)** — three semantic hues that each tell you what you're looking at.
5. **Status bar at top vs. bottom.** `tui-layout.ts` defaults to bottom (good — matches Codex/Claude Code), but it's STILL rendered as a heavy bordered row. Codex's status info lives on the **footer hint line** (single dim row, no border). The composer's own rounded border IS the visual frame; the status info hangs off it like a caption.

**Recommendation:** *Proposal C — "Composer-Centric Frame"* (detailed in §4). It keeps WOTANN's 5-palette theme system, design tokens, primitives, slash-command set, and onboarding wizard — but redistributes vertical weight so the composer becomes the only bordered surface, the status bar collapses to a single dim row inside that frame, the chat transcript flows borderless, and the splash gets a proper hero band. Estimated effort: **M** (3-5 days), no test breakage if scoped to a `v2/` opt-in shell.

---

## 1. Current state — what works in WOTANN's TUI

### 1.1 Inventory (read-only census)

| Surface | File | LOC | Notes |
|---|---|---|---|
| Main app shell | `src/ui/App.tsx` | 6 087 | Wires runtime, owns 12+ overlay states, memoization layer (`MainScene`) for flicker-free mode |
| Chat transcript | `src/ui/components/ChatView.tsx` | (large) | Role badges, code-block syntax highlight, cycling "thinking" phrases, blinking cursor tail |
| Composer | `src/ui/components/PromptInput.tsx` | (large) | Persistent history, slash popup, Esc-Esc edit-prev, streaming verbs |
| Status bar | `src/ui/components/UnifiedStatusBar.tsx` | 259 | 3-zone justify-between layout with bordered frame, pulsing dot when streaming |
| Splash | `src/ui/components/StartupScreen.tsx` | 220 | ASCII wordmark logo, runic tagline, provider status, welcome card |
| Command palette | `src/ui/components/CommandPalette.tsx` | 170 | Card-wrapped, fuzzy filter, footer hints |
| Onboarding | `src/ui/components/OnboardingWizard.tsx` | (large) | 3-step in-Ink wizard (provider → token → bridge) |
| Theme | `src/ui/themes.ts` | 536 | **5 canonical palettes** + 60+ aliases (dracula, nord, etc. all alias to one of 5) |
| Design tokens | `src/ui/theme/tokens.ts` | 276 | `Tone`, `glyph`, `rune`, `space`, `border`, spinner frames |
| Layout config | `src/ui/tui-layout.ts` | 96 | StatusBarPosition top/bottom, on-disk config |
| Statusline string | `src/ui/statusline.ts` | 166 | Pure renderer for external `claude-hud`-compatible status strings |
| Primitives | `src/ui/components/primitives/` | 8 files | Card, Banner, KeyHint, Spinner, StatusBadge, ProgressMeter, Notification |
| Composer history | `src/tui/composer-history.ts` | 175 | Cross-process persistent file at `~/.wotann/composer-history.txt` |

### 1.2 What's genuinely good — keep, don't rip

1. **The 5-palette canonical system** (`themes.ts`). Aliases consolidate 60+ legacy names onto dark/light/high-contrast/sepia/monochrome. This is a discipline most TUIs lack (Codex has ~3, DeepSeek-TUI has 3). **Keep as-is.**
2. **`design/tokens` cross-surface graph.** `themes.ts` re-exports into `src/design/tokens.ts` so iOS/desktop/W3C JSON stay aligned. **Keep.** Any new tokens (see §4.4) must flow through this.
3. **Primitives directory.** `Card`, `Pill`, `StatusBadge`, `KeyHintBar`, `GradientBar`, `Spinner` — all token-driven, all small, all single-purpose. **Keep, extend.**
4. **`useThemeTone` hook + `ThemeProvider`.** Components consume `tone.primary` instead of literal hex. Theme switches via Ctrl+Y flow through cleanly. **Keep.**
5. **Persistent composer history.** `~/.wotann/composer-history.txt` survives process restarts. Codex matches this with `chat_composer_history.rs`. **Keep.**
6. **`MainScene` `React.memo` layer.** Real flicker mitigation, not theatre. **Keep.**
7. **Cycling thinking phrases** (`Pondering / Reflecting / Brewing` in ChatView). Same trick Claude Code ships. **Keep.**
8. **Esc-Esc edit-prev** (Codex parity in PromptInput). **Keep.**
9. **Norse rune signature** (`ᚠ Ask · ᚱ Relay · ᛉ Autopilot`). Brand identity beyond color. **Keep — but use sparingly** (see §4.4 — currently overused at top of status bar).
10. **Slash command set** (~50 commands in PromptInput SLASH_COMMANDS). Comprehensive, well-categorized. **Keep the data, redesign the popup chrome.**
11. **`StartupGradient`**: 5-color cyan→accentMuted→info→cyan loop applied per-line to the wordmark. Cheap but effective. **Keep — but pair with subtler shadow band (see opencode pattern in §2.1).**
12. **`CommandPalette` semantics** (Ctrl+P, fuzzy, Enter/Esc, arrow navigation, 8 visible). Functional fundamentals are correct. **Keep mechanism, redesign chrome.**

### 1.3 What's working *against* "stunning"

1. **Border arms race.** UnifiedStatusBar (`borderStyle="single"`) + ChatView code blocks (rounded `Card`) + PromptInput (rounded) + Notification (rounded inside Card sometimes) → up to 4 visible borders at the same vertical scroll position. The eye can't pick a primary surface.
2. **`UnifiedStatusBar` carries too much.** 9 distinct data slots (gauge, %, count, dot, model, separator, provider, separator, mode pill, ROE pill, cost, R·E·B aggregate, T#, S#, cache%). When all populate, the line wraps or compresses awkwardly. Codex's footer collapse algorithm (`single_line_footer_layout`) is 200 lines of "if context can't fit, drop the cycle hint first; if mode label can't fit, drop the context next" — WOTANN currently has no collapse.
3. **`StartupScreen` over-bands.** 6 vertical sections separated by `marginBottom={1}` — feels like a feature list, not a brand moment.
4. **Cyan-everywhere.** `tone.rune = palette.accent` means the runes never visually pop against the rest of the accent surface; they read as decoration, not signature.
5. **`MAX_SLASH_ROWS = 8` is OK, but no fuzzy match highlighting.** Codex's `CommandPopup` paints match offsets bold so the user sees *why* `/cm` matched `/compact`.
6. **No transcript / scrollback overlay.** Codex has `pager_overlay::Overlay` for full-screen review of conversation. WOTANN has overlays, but no "press Ctrl+T for full transcript" pattern.
7. **No `?` shortcut overlay.** Codex's `FooterMode::ShortcutOverlay` shows a 2-column key grid below the composer on `?`. WOTANN buries this in `/help`.
8. **`renderStatuslineParts` (statusline.ts) is unused inside the TUI.** It's only consumed by external `claude-hud`-style scripts. The TUI's `UnifiedStatusBar` re-implements the same data flow. One canonical source would help.

---

## 2. Competitor patterns inventory

### 2.1 opencode (sst → anomalyco)

*Note: opencode's main TUI was historically a Go (bubbletea) app. The current `packages/opencode/src/cli/` ships a minimal ANSI helper (`ui.ts`) plus a dual-shaded ANSI wordmark. The "best-in-class TUI" reputation predates the dev-branch repackaging.*

| Aspect | What opencode does | Why it reads premium |
|---|---|---|
| **Logo** | `wordmark` array — block-glyph letters (`█▀▀█`) rendered with **two shadow tones** via 256-color ANSI background blocks `\x1b[48;5;235m` (dark gray) and `\x1b[48;5;238m` (slightly lighter). Left half and right half use different shadow depths so the wordmark appears to **emboss** with a beveled edge. | The bevel effect creates *depth* in a flat terminal grid. No frame, no gradient — just contrast |
| **Color escapes** | A single `Style` object: `TEXT_HIGHLIGHT` (cyan 96), `TEXT_DIM` (gray 90), `TEXT_WARNING` (yellow 93), `TEXT_DANGER` (red 91), `TEXT_SUCCESS` (green 92), `TEXT_INFO` (blue 94). All `+ _BOLD` variants. Six semantic + one neutral. | Minimal palette discipline. No "muted" sub-tones — bold is the only modifier |
| **Layout philosophy** | "Built by neovim users." Minimal chrome; transcript flows top-to-bottom; composer is the only persistent UI element. | Premium comes from *what's not there* |
| **Color blocks for hero** | `\x1b[48;5;235m " " \x1b[0m` paints a single-cell shadow block. Cheap but very VS Code Welcome page-ish | A single technique (256-color BG + `▀` half-block) buys an entire aesthetic |
| **Status bar** | (current dev) thin dim line at the bottom; no border | One line, one color, ends |
| **Splash** | Wordmark + tagline only; no provider checklist, no welcome card | Brand first, info second |
| **Theme system** | `opencode.default` theme name with per-color override file | Single name, one config file |

**Steal-list for WOTANN:**
- Dual-shadow embossed wordmark technique (255 colors only, no Unicode beyond `█▀▄▀`).
- Drop the splash provider-list to a single line: "5 providers ready · 2 unconfigured".
- Six semantic colors, bold-only modifier (no `dim` colors via codepoint).

### 2.2 codex (OpenAI Codex CLI — Rust/ratatui)

| Aspect | What Codex does | Files |
|---|---|---|
| **Layout grid** | `chat_composer.rs::layout_areas()` splits the bottom pane into 4 stacked rects: `composer_rect` (bordered) → `remote_images_rect` (optional, no border) → `textarea_rect` (inset, no border) → `popup_rect` (the slash/file/skill popup OR the footer hint line). Transcript scrolls *above* this block, **unframed**. | `bottom_pane/chat_composer.rs:4204+`, `bottom_pane/footer.rs` |
| **Footer hint line** | Single dim row beneath the composer. Renders **EITHER** `? for shortcuts` (when composer empty) **OR** `Tab to queue message` (when running) **OR** the configured statusline (`gpt-5 · /repo · main`). Width-aware collapse algorithm: prefers keeping the mode label > the queue hint > shortcut hint > context indicator. | `bottom_pane/footer.rs:296+` (`single_line_footer_layout`) |
| **Status bar content** | Right-aligned: `72% context left` (or `1.5K used`). Left side: `? for shortcuts` OR `Plan mode (shift+tab to cycle)`. Color: 90% gray + accent on mode label. **No border.** | `bottom_pane/footer.rs:971+` (`context_window_line`) |
| **Splash / welcome** | `ascii_animation.rs` drives a multi-variant ASCII art loop (~80ms frame tick) — animated logo on idle. Not a long info-dump. | `ascii_animation.rs`, `frames.rs` |
| **Code blocks** | Indented under the assistant role, with a **left gutter accent** (single character `▎` in muted color) — NO frame, just a colored bar. Syntax via `highlight_bash_to_lines`. | `render/highlight.rs` |
| **Command palette** | Popup that appears **inline above the composer** (not full-screen overlay). Fuzzy match. Highlights match offsets in bold via `Option<Vec<usize>>` per row. Aliases hidden by default (`quit` hidden, only `exit` shown). Max 8 rows. | `bottom_pane/command_popup.rs:88+` |
| **Keyboard model** | Modeless. Every key just types. Modifiers + special keys (`?` / `Ctrl+T` / `Ctrl+R` / `Esc Esc` / `Shift+Tab`) trigger overlays. Vim mode is opt-in (`keymap::VimNormalKeymap`). | `keymap.rs`, `bottom_pane/chat_composer.rs:179+` |
| **Color/theme** | `status_line_style.rs` defines 10 `StatusLineAccent`s (Model/Path/Branch/State/Usage/Limit/Metadata/Mode/Thread/Progress), each mapped to TextMate scopes (`entity.name.type`, `string`, `keyword.control`). **Statusline colors derive from the user's syntax theme** — so the model name reads in the same cyan as `entity.name.type` in their editor. | `bottom_pane/status_line_style.rs` |
| **Notification/toast** | Quit-shortcut reminder: `Ctrl+C again to quit` rendered dim on the footer hint line, replacing whatever was there. Time-bounded (~2s). No overlay. | `bottom_pane/footer.rs:840+` |
| **Compose/input** | `TextArea` with `desired_height` reflow. Bracketed paste with explicit burst detector (`paste_burst.rs`) for terminals that don't ship it. History via Ctrl+R reverse-i-search (matches readline). Esc twice = edit previous. Ctrl+G = open in $EDITOR. | `bottom_pane/chat_composer.rs:121+` |

**Steal-list for WOTANN:**
- **Width-aware collapse** for the status row (`single_line_footer_layout` pattern).
- **Footer hint line** instead of a top-bordered status bar.
- **Left-gutter accent** (`▎`) for code blocks instead of full rounded card frame.
- **Inline popup above composer** for slash commands (not a centered overlay).
- **Match-offset bolding** in the command palette.
- **Statusline colors keyed to syntax-theme scopes** (advanced; not P0).
- **Toast = transient footer line replacement**, not a card overlay.

### 2.3 goose (Block — Rust + console crate, NOT ratatui)

| Aspect | What goose does | Files |
|---|---|---|
| **Layout** | Goose CLI is **prompt-line-based, not full-screen TUI**. It uses `cliclack::spinner()` for the "Thinking..." indicator (single inline line) and `bat` for syntax-highlighted code block rendering. | `goose-cli/src/session/output.rs` |
| **Theme system** | Three modes: `Theme::Light`, `Theme::Dark`, `Theme::Ansi`. Theme names are `bat` theme names (default `GitHub` / `zenburn`). Stored at `GOOSE_CLI_THEME` env var. | `output.rs:30+` |
| **Thinking indicator** | `cliclack::spinner()` + `(Ctrl+C to interrupt)` dim hint. Random "thinking message" cycled from a list (matches WOTANN's `THINKING_PHRASES`). | `output.rs:128+` |
| **Markdown** | `print_markdown(content, theme)` uses `bat`'s `PrettyPrinter` to render markdown with the chosen syntax theme — pipe through one library, get colored code blocks for free. | `output.rs:961+` |
| **Status hook** | `GOOSE_STATUS_HOOK` env runs a user-provided shell command with the status string — lets users wire goose's status into tmux/i3bar/etc. | `output.rs:154+` |
| **Compose** | Standard `cliclack::input()` line editor. No multi-line buffer; no slash popup. Simple. | (composer integrated into session loop) |

**Steal-list for WOTANN:**
- Pipe markdown through one library and call it a day (bat-equivalent for Node would be `@joplin/markdown-it-html5-embed` or `marked-terminal` — but WOTANN's hand-rolled tokenizer in ChatView is fine).
- **Status hook**: emit a single-line status string to a user-provided script (`WOTANN_STATUS_HOOK`). Tmux/Zellij/i3 users will adopt.

### 2.4 DeepSeek-TUI (whale — Rust/ratatui)

| Aspect | What DeepSeek-TUI does | Files |
|---|---|---|
| **Layout grid** | Transcript (top, scrollable, unframed) + **right sidebar** (Work / Tasks / Agents / Context panels, each in `Borders::ALL` rounded sections) + composer + footer. Sidebar collapses if `area.width < 24`. | `tui/sidebar.rs:36+`, `tui/composer_ui.rs` |
| **Sidebar panels** | Up to 5 panels stacked vertically: `Work`, `Tasks`, `Agents`, `Context`, plus a focus selector (`SidebarFocus::Auto`). Auto-collapses empty panels to 0 height so non-empty ones get the full real estate. | `sidebar.rs:67+` (`render_sidebar_auto`) |
| **Theme** | 3 variants (Dark / Light / Grayscale). Per-variant token struct (`Theme`) carries `section_border_color`, `section_bg`, `tool_running_accent`, `tool_success_accent`, `tool_failed_accent`, `plan_progress_color`. RGB-only (no ANSI 16). DEEPSEEK_BLUE = `#3578E5`, DEEPSEEK_SKY = lighter blue, DEEPSEEK_AQUA = teal accent. | `deepseek_theme.rs`, `palette.rs` |
| **Tool cell colors** | Three explicit accents per tool: `tool_running_accent` (DEEPSEEK_BLUE), `tool_success_accent` (dim gray), `tool_failed_accent` (red). The running state is brand-color, success is intentionally muted (don't celebrate every read), failure is loud. | `deepseek_theme.rs:79+` |
| **Footer** | Animated working strip: `working` → `working.` → `working..` → `working...` every 400ms. State label drawn from active subagent or active tool. Pre-built `FooterProps` widget pattern. | `tui/footer_ui.rs:48+` |
| **Command palette** | Modal overlay with four sections (`PaletteSection::Command`, `Skill`, `Tool`, `Mcp`). Each section header rendered separately, then a flat scrollable list. Fuzzy match by typed query. | `tui/command_palette.rs` |
| **Compose** | Escape priority ladder: `EscapeAction::CloseSlashMenu` → `CancelRequest` → `DiscardQueuedDraft` → `ClearInput` → `Noop`. Explicit state machine, no ambiguity. | `tui/composer_ui.rs:9+` |

**Steal-list for WOTANN:**
- **Right sidebar with auto-collapsing panels** when terminal is wide (>110 cols). Currently WOTANN puts diff / agent status / context source into FULL-SCREEN overlays via `activePanel`. A sidebar is far less interruptive.
- **Three accent colors per tool state** (running = brand, success = dim, fail = red). WOTANN's current `tone.success` for *every* completed tool celebrates noise.
- **Explicit escape priority ladder** for the composer.
- **Footer animation = 400ms cadence** for `working` → `working.` → `working..` → `working...`.

### 2.5 opcode (Asterisk — Tauri + React DESKTOP app, not TUI)

opcode is a **desktop wrapper around Claude Code**, not a terminal app. Its layout (Tauri webview) has a sidebar with agent runs list, a main pane, a floating prompt input, and modal dialogs. It's relevant **only** for cross-checking UX conventions; the actual TUI patterns above are the real reference.

**One pattern worth noting:** the `FloatingPromptInput.tsx` floats over the transcript like an iOS dock, with a glass blur. **Not portable to TUI** — terminal can't do blur, and floating prompts in a terminal break OSC-133 prompt-block detection. *Skip.*

### 2.6 Warp (themes/keysets/workflows — not a TUI clone)

The `research/warp/` directory is the **public Warp resources repo** — only themes (YAML color definitions), keysets (keyboard mappings), and workflows. No TUI source. Useful as a **color reference**: Warp ships ~100 community themes, all RGB-only, all following a consistent `accent` / `background` / `foreground` / `border` shape. WOTANN's 5-palette canonical system is already aligned with this.

### 2.7 Zed editor (research/zed/ — Rust GUI, not TUI)

Zed is a GUI editor (gpui framework). No terminal UI patterns to steal. `crates/terminal/` is its embedded terminal *emulator*, not a TUI client. **Skip for this audit.**

---

## 3. Three concrete design proposals

All three keep the 5-palette canonical theme system, design tokens, primitives directory, command/slash registry, and onboarding wizard. They differ in **layout grid + visual weight distribution**.

### Proposal A — "Sidebar-First" (DeepSeek-TUI inspired)

```
╭──────────────────────────────────────────────╮ ╭────────────────╮
│  user> wire up the new TUI                   │ │ Work           │
│                                              │ │  ─ 12 files    │
│  ᚱ wotann                                    │ │  ─ 3 dirty     │
│  Let me read the existing UI first.          │ ├────────────────┤
│                                              │ │ Tasks          │
│  ▎ Read src/ui/App.tsx                       │ │  ● plan-v2     │
│  ▎ Read src/ui/tui-layout.ts                 │ │  ○ run tests   │
│                                              │ ├────────────────┤
│  Here's what I see...                        │ │ Agents         │
│                                              │ │  ◐ planner     │
│  ```typescript                               │ │  ✓ critic      │
│  function buildTone(p: Palette) { ... }     │ ├────────────────┤
│                                              │ │ Context        │
│                                              │ │  ░░░░░░░░ 32%  │
╰──────────────────────────────────────────────╯ ╰────────────────╯
╭──────────────────────────────────────────────────────────────────╮
│ > _                                                              │
╰──────────────────────────────────────────────────────────────────╯
  ? for shortcuts · Plan mode (shift+tab cycles)      72% context
```

**Components needed:**
- New: `v2/SidebarPanel.tsx` (DeepSeek's auto-collapsing 4-panel stack adapted to Ink Box).
- New: `v2/FooterHintLine.tsx` (single dim row, no border — Codex's collapse pattern in TS).
- New: `v2/Transcript.tsx` (borderless chat container; resurrects `MainScene` memoization).
- Reuse: `PromptInput.tsx`, `CommandPalette.tsx` (mechanism), `OnboardingWizard.tsx`, all primitives.
- Reuse: `tone`, `glyph`, `rune`, `themes.ts` palettes.
- Retire: `UnifiedStatusBar.tsx` (data moves to FooterHintLine and SidebarPanel).

**Pros:**
- The right sidebar makes the active work *visible* — current WOTANN buries this in modal overlays.
- Matches the existing `activePanel` cycle but inline, not interruptive.
- Plays well on 100+ column terminals (every developer's primary setup).

**Cons:**
- **Hostile to narrow terminals.** Sidebar must collapse <100 cols; you've now coded two layouts.
- The sidebar competes with `ContextHUD` / `AgentStatusPanel` / `DispatchInbox` / `ContextSourcePanel` — 4 existing overlays must be unified or duplicated.
- Borders again: sidebar uses `borderStyle="round"` per panel. You're back to 3 bordered surfaces.

**Migration path:**
1. Build `v2/SidebarPanel.tsx` as additive (gated by `WOTANN_TUI_V2=sidebar` env).
2. Pipe `agentStatuses`, `task panel entries`, `contextPanel` data into the sidebar.
3. Convert `activePanel` modal overlays to sidebar focus changes.
4. Remove `UnifiedStatusBar` only after `WOTANN_TUI_V2=sidebar` is the default for a release.

**Estimated effort:** **L** (1-2 weeks). Sidebar layout + auto-collapse logic + responsive width handling + retiring 4 overlay components is genuinely a lot.

---

### Proposal B — "Hero Splash, Codex-Quiet Session" (Codex inspired)

```
                                                      (idle / splash)
                    ██████  ██████  ████████  █████  ███   ██ ███   ██
                    ██   ██ ██   ██    ██    ██   ██ ████  ██ ████  ██
                    ██████  ██████     ██    ███████ ██ ██ ██ ██ ██ ██
                    ██  ██  ██   ██    ██    ██   ██ ██  ████ ██  ████
                    ██  ██  ██   ██    ██    ██   ██ ██   ███ ██   ███

                              Ask · Relay · Autopilot
                                 v0.6.0 · 5 providers

╭──────────────────────────────────────────────────────────────────╮
│ > Type a message to begin                                        │
╰──────────────────────────────────────────────────────────────────╯
  ? for shortcuts                                          0% used

                                                  (during a session)

ᚠ user
  wire up the new TUI

ᚱ wotann
  Let me read the existing UI first.
  ▎ src/ui/App.tsx               (read 6 087 lines)
  ▎ src/ui/tui-layout.ts         (read 96 lines)

  Here's what I see — the layout config defaults to `bottom`
  for the status bar:

  ▎ export const DEFAULT_TUI_LAYOUT = {
  ▎   statusBarPosition: "bottom",
  ▎ };

╭──────────────────────────────────────────────────────────────────╮
│ > _                                                              │
╰──────────────────────────────────────────────────────────────────╯
  Ctrl+P palette · Esc Esc edit prev          72% · gpt-5 · main
```

**Components needed:**
- New: `v2/HeroSplash.tsx` (opencode embossed wordmark + dim tagline + 1-line provider summary).
- New: `v2/FooterHintLine.tsx` (Codex collapse pattern in TS).
- New: `v2/TranscriptRow.tsx` (borderless, role badge `ᚠ user` / `ᚱ wotann`, left-gutter `▎` for tool calls + code blocks).
- Reuse: `PromptInput.tsx`, `CommandPalette.tsx` (rebuild chrome — see §4.4), all primitives, all themes.
- Retire: `UnifiedStatusBar.tsx`, `StartupScreen.tsx`'s long form.

**Pros:**
- **One bordered surface on screen** (the composer). The eye lands on the composer instantly — that's the user's tool.
- The transcript reads like a great `git log` — left-aligned, dim metadata, content gets the page width.
- Embossed splash is *the* premium signal.
- Width-aware footer collapse handles narrow terminals cleanly (50 cols still readable).
- Easy migration: each new file is additive.

**Cons:**
- Loses the multi-panel sidebar; agent fleet / dispatch inbox stay as overlays (acceptable — those are inspector tools, not always-on).
- Footer hint line is dense if you cram model + provider + branch + context% + cost + tool-counts into it. Forces a choice: **what's the one number that matters most right now?** Codex's answer: context % when idle, queue hint when running. WOTANN should pick: probably **context % + cost when idle, R/E/B counts when streaming, tool name when running a single tool**.
- No always-visible cost. Power users will want it; offer via `/statusline cost` opt-in (Codex pattern).

**Migration path:**
1. Build `v2/` files as opt-in (`WOTANN_TUI_V2=codex` env or `--tui-v2` flag).
2. Wire flag into `bootstrap.ts` to pick which `App.tsx` variant to mount.
3. Run a release in parallel; once `v2` is default, retire `UnifiedStatusBar.tsx` and the long `StartupScreen.tsx`.
4. Existing tests for `UnifiedStatusBar` etc. stay green because the file isn't deleted — just unused.

**Estimated effort:** **M** (3-5 days). Mostly composition + glue; no new primitives required beyond `FooterHintLine`. Splash is one component. Transcript row is a `Box flexDirection="column" gap={0}` with a leading badge.

---

### Proposal C — "Composer-Centric Frame" (RECOMMENDED — hybrid)

```
                                                      (idle / splash)
                    ██████  ██████  ████████  █████  ███   ██ ███   ██
                    ██   ██ ██   ██    ██    ██   ██ ████  ██ ████  ██
                    ██████  ██████     ██    ███████ ██ ██ ██ ██ ██ ██
                    ██  ██  ██   ██    ██    ██   ██ ██  ████ ██  ████
                    ██  ██  ██   ██    ██    ██   ██ ██   ███ ██   ███

                              ᚠ Ask · ᚱ Relay · ᛉ Autopilot
                                v0.6.0 · 5/7 providers

╭──────────────────────────────────────────────────────────────────╮
│  72% (8.2K/131K)                          gpt-5 · plan · $0.003  │
├──────────────────────────────────────────────────────────────────┤
│  > _                                                             │
╰──────────────────────────────────────────────────────────────────╯
  ? shortcuts · @ files · / commands · Esc Esc edit prev

                                                  (during a session)

ᚠ user                                                      ↶ 12:42
  wire up the new TUI

ᚱ wotann                                                    ↳ 12:42
  Let me read the existing UI first.

  ▎ Read src/ui/App.tsx                                  6 087 lines
  ▎ Read src/ui/tui-layout.ts                                96 lines

  Here's what I see — the layout config defaults to `bottom`:

  ▎ export const DEFAULT_TUI_LAYOUT = {
  ▎   statusBarPosition: "bottom",
  ▎ };

╭──────────────────────────────────────────────────────────────────╮
│  72% (8.2K/131K)             ● gpt-5 · plan · $0.003 · R3·E1·B0  │
├──────────────────────────────────────────────────────────────────┤
│  > _                                                             │
╰──────────────────────────────────────────────────────────────────╯
  Generating... (4s)             Ctrl+C interrupt · Esc cancel
```

**Why this wins:**
- **Status info lives INSIDE the composer's frame**, as the top half of a 2-row card. The composer's existing rounded border becomes the *only* frame, doing double duty.
- The horizontal rule (`├───┤`) between status row and input row is a single character — far quieter than two stacked bordered components.
- The transcript flows borderless with `▎` left-gutter accents (Codex pattern) for tool calls and code blocks.
- The footer hint line below the frame is dim, single-line, width-aware (Codex `single_line_footer_layout`).
- **Streaming**: the composer frame border flips to `tone.success` (already in `UnifiedStatusBar`), the pulsing dot stays in the same place, the input prompt below it grays out.
- Splash is the embossed wordmark + tagline; provider list collapses to `5/7 providers` — click `/providers` to see the full list.

**Components needed (proposed paths in `src/ui/components/v2/`):**

| New file | Lines | Purpose |
|---|---|---|
| `v2/ComposerFrame.tsx` | ~150 | Outer rounded frame; renders status row + horizontal rule + child (the textarea); border color flips on streaming |
| `v2/StatusRow.tsx` | ~120 | The dense single-line inside-frame: gauge + % + model + mode + cost + R·E·B. Width-aware collapse. Replaces `UnifiedStatusBar` semantically |
| `v2/FooterHintLine.tsx` | ~100 | The dim single-line below the frame. Mode-driven: `? shortcuts` vs `Generating... (4s) Ctrl+C interrupt` vs configured statusline. Width-aware fallback |
| `v2/TranscriptRow.tsx` | ~100 | One message: role-badged header line (`ᚠ user`), timestamp right, content left-aligned. Role glyphs from `rune` |
| `v2/ToolCallRow.tsx` | ~60 | `▎ Read src/foo.ts` with right-aligned metadata; reuses `glyph.statusActive/Ok/Fail` |
| `v2/CodeBlock.tsx` | ~120 | Left-gutter `▎` accent + syntax highlighting (lift existing tokenizer from `ChatView`); NO frame |
| `v2/HeroSplash.tsx` | ~80 | Embossed wordmark with two-shadow ANSI 256-color blocks (opencode pattern) + tagline + provider count |
| `v2/CommandPaletteV2.tsx` | ~180 | Inline-above-composer popup (NOT centered overlay). Match-offset bolding (Codex pattern). Section headers (built-in/skills/MCP — DeepSeek-TUI pattern) |
| `v2/AppV2.tsx` | ~400 | Slim shell: splash → frame → footer hint → transcript above. Mounts overlays mutually exclusively. Memoization layer preserved |

**Components retired (left in tree, but unused by `AppV2`):**
- `UnifiedStatusBar.tsx` (replaced by `StatusRow` + `FooterHintLine`).
- `StartupScreen.tsx` (replaced by `HeroSplash`; data moved to `/providers` slash command).
- `ContextHUD.tsx` (data folded into `StatusRow`).

**Components reused as-is:**
- `PromptInput.tsx` becomes a child of `ComposerFrame` (the textarea + slash popup logic stays).
- `CommandPalette.tsx` kept for `Ctrl+P` overlay; `CommandPaletteV2` is for the inline `/` popup.
- All `primitives/*`, `themes.ts`, `tokens.ts`, `OnboardingWizard.tsx`, `HistoryPicker.tsx`, all panels (`TrustPanel`, `GdprPanel`, `AuditLogPanel`, `AutomationsPanel`, `KeybindingsEditor`, `HelpOverlay`).

**Pros:**
- **Single bordered surface** (the composer frame) → instant focal hierarchy.
- Status info still always visible — it's just *inside* the frame the user is already looking at.
- Tiny migration surface: `AppV2` is opt-in via `WOTANN_TUI_V2=composer` or `--tui-v2`.
- No breaking change for tests: legacy `UnifiedStatusBar` etc. stay in tree and remain unit-testable.
- Easy to A/B with users: ship both, default to v1, promote v2 after a release.
- Matches the Codex "footer collapse" sophistication WOTANN currently lacks.
- Embossed splash gives the premium first-impression moment.
- The `▎` left-gutter pattern is *one* glyph token; cheap to deploy across all message types.

**Cons:**
- A 2-row composer frame is unusual — users may take a beat to see the rule line. Mitigate with a one-time tooltip on first launch.
- Composer frame border-color flip on streaming is subtle; pair it with the pulsing dot (already implemented in `UnifiedStatusBar`) so the signal stacks.
- Inside-frame status row competes with the textarea for column width on very narrow terminals (<60 cols). Solution: collapse status to just `72% · plan` and let the rest live on the footer hint line.

**Migration path (zero test breakage):**
1. Land `src/ui/components/v2/` directory with all 9 new files. None of them are imported by the existing `App.tsx`.
2. Wire `src/ui/bootstrap.ts` to pick between `App` and `AppV2` based on `WOTANN_TUI_V2` env / `--tui-v2` flag.
3. Existing test suite passes unchanged.
4. Add `src/ui/components/v2/__tests__/` with snapshot + interaction tests for each new component.
5. Run for one release cycle as opt-in. Collect Engram observations on user reactions.
6. Once stable, flip the default in `bootstrap.ts`. Legacy `App.tsx` stays in tree, exported as `AppLegacy` for revert.
7. After 2 release cycles, retire `UnifiedStatusBar.tsx`, `StartupScreen.tsx`, `ContextHUD.tsx` files (only if no plugin imports them — check `command-registry.ts`, `slash-commands/handlers/`).

**Estimated effort:** **M** (3-5 days).
- Day 1: `ComposerFrame`, `StatusRow`, `FooterHintLine` + tests.
- Day 2: `TranscriptRow`, `ToolCallRow`, `CodeBlock` + tests.
- Day 3: `HeroSplash`, `CommandPaletteV2` + tests.
- Day 4: `AppV2` + bootstrap wiring + manual end-to-end.
- Day 5: snapshot tests, documentation in `docs/audit-2026-05-15/`, real-terminal QA on narrow widths.

---

## 4. Recommended approach — Proposal C in detail

### 4.1 Why C over A and B

| Criterion | A (Sidebar) | B (Codex-quiet) | C (Composer-frame) |
|---|---|---|---|
| Reads as premium | Medium (still 3 borders) | High (1 border) | High (1 frame, double-duty) |
| Width-friendly | No (needs 100+ cols) | Yes | Yes |
| Migration risk | High (4 overlays touched) | Low | Lowest (purely additive) |
| Brand presence | Low (sidebar dominates) | Medium (splash only) | High (splash + rune signature in frame) |
| Always-visible status | Yes (sidebar) | No (in footer, transient) | **Yes (in frame, always)** |
| Effort | L (2 weeks) | M (1 week) | M (1 week) |

C combines B's discipline (one bordered surface) with the user's actual need to *always see context %, model, mode, and cost*. It puts that info inside the composer's existing frame instead of fighting for vertical space.

### 4.2 Component tree (proposed)

```
src/ui/components/v2/
├── AppV2.tsx                 — slim shell, owns mounted overlays
├── HeroSplash.tsx            — embossed wordmark + tagline (idle only)
├── ComposerFrame.tsx         — outer rounded frame, status + rule + child
├── StatusRow.tsx             — inside-frame top: gauge + % + model + mode + cost
├── FooterHintLine.tsx        — below-frame dim line, width-aware collapse
├── Transcript.tsx            — borderless scroll container
├── TranscriptRow.tsx         — one message (role badge + timestamp + body)
├── ToolCallRow.tsx           — ▎ Read src/foo.ts (12K)
├── CodeBlock.tsx             — left-gutter accent, syntax highlight
├── CommandPaletteV2.tsx      — inline-above-composer slash popup
└── __tests__/
    ├── ComposerFrame.test.tsx
    ├── StatusRow.test.tsx
    ├── FooterHintLine.test.tsx
    ├── TranscriptRow.test.tsx
    └── HeroSplash.test.tsx

src/ui/bootstrap.ts          — wire WOTANN_TUI_V2 env / --tui-v2 flag
                                to choose App vs AppV2 at mount time
```

### 4.3 Theme tokens to add (`src/ui/theme/tokens.ts`)

Add these to the existing token file — no breaking changes:

```typescript
// ── New glyphs (for v2 surfaces) ─────────────────────────────
glyph: {
  ...existing,
  /** Left-gutter accent — used by ToolCallRow, CodeBlock. Codex pattern. */
  gutterAccent: "▎",
  /** Horizontal rule character for inside-frame divider. */
  ruleHorizontal: "─",
  /** Up arrow for user-message timestamp prefix. */
  arrowUserBack: "↶",
  /** Down arrow for assistant-message timestamp prefix. */
  arrowAssistantForward: "↳",
}

// ── New Tone slots — separate brand signature from accent ────
buildTone(palette): Tone {
  return {
    ...existing,
    // Was: rune = palette.accent (always cyan)
    // Now: rune defaults to accent but can be overridden per-palette
    // so dark/sepia/monochrome get distinct rune colors
    rune: palette.rune ?? palette.accent,
    /** Gutter accent — separate from primary so it can be even more muted */
    gutter: palette.muted,
    /** Streaming border — explicit slot, not a runtime conditional */
    streamingBorder: palette.success,
  };
}

// ── New: per-palette rune override ───────────────────────────
// In themes.ts — extend Palette to add optional `rune` field:
const DARK_PALETTE: Palette = {
  ...existing,
  rune: "#facc15",  // amber — Norse signature against the cyan accent
};
const SEPIA_PALETTE: Palette = {
  ...existing,
  rune: "#d4a853",  // gold — matches sepia accent family
};
const MONOCHROME_PALETTE: Palette = {
  ...existing,
  rune: "#ffffff",  // pure white against the gray system
};
// light + high-contrast inherit (rune = accent)
```

Rationale: Today every palette has `rune = accent`, so the runes never visually separate from buttons / focus indicators. Giving the dark palette an amber rune means `ᚠ` actually *looks* like a brand mark instead of decoration.

### 4.4 Concrete next-action list for the implementer

**Phase 0 — scaffolding (0.5 day)**

1. `mkdir src/ui/components/v2 && touch src/ui/components/v2/index.ts`
2. Add `WOTANN_TUI_V2` env handling to `src/ui/bootstrap.ts` (mirrors `WOTANN_NO_FLICKER` pattern in `App.tsx:242`).
3. Add new tokens to `src/ui/theme/tokens.ts` (`glyph.gutterAccent`, `glyph.ruleHorizontal`, `tone.gutter`, `tone.streamingBorder`).
4. Add optional `rune` field to `Palette` in `src/ui/themes.ts`; default falls back to `accent`.

**Phase 1 — composer frame (1 day)**

5. Build `v2/ComposerFrame.tsx`. API: `{ status: ReactNode, children: ReactNode, isStreaming: boolean }`. Renders rounded outer Box with single horizontal rule between status and children.
6. Build `v2/StatusRow.tsx`. API mirrors `UnifiedStatusBarProps`. Width-aware: at ≥80 cols show full segment list; at ≥60 collapse to `gauge + model + mode + cost`; at <60 just `gauge + mode`.
7. Build `v2/FooterHintLine.tsx`. State enum: `{ idle, streaming, hasDraft, escPrimed, quitConfirm }`. Single-line render per state, width-aware truncation with `…`.
8. Write snapshot tests for all three at widths 50/80/120.

**Phase 2 — transcript (1 day)**

9. Build `v2/TranscriptRow.tsx`. Roles: `user` / `assistant` / `system` / `tool`. Header: `<rune-glyph> <role> ... <timestamp>`. Body: indented content under header.
10. Build `v2/ToolCallRow.tsx`. Pattern: `▎ Read src/foo.ts ... 12K`. Status-glyph prefix when tool is running (`●` pulsing) / done (`✓`) / failed (`✗`).
11. Build `v2/CodeBlock.tsx`. Lift `LANG_KEYWORDS` and the three-pass tokenizer from `ChatView.tsx` into this component. Replace the rounded-card outer with a `▎`-prefixed Box per line.
12. Build `v2/Transcript.tsx` — borderless scroll container that maps messages to row components.

**Phase 3 — splash & palette (1 day)**

13. Build `v2/HeroSplash.tsx`. Embossed wordmark: encode each WOTANN letter as a 4-line block-glyph (`█▀▄`), render each line with two-color background blocks (`\x1b[48;5;235m` shadow + `\x1b[48;5;238m` lighter shadow). Below: `ᚠ Ask · ᚱ Relay · ᛉ Autopilot` (uses new `tone.rune`), then `v{version} · {N}/{M} providers`. Total ~8 lines.
14. Build `v2/CommandPaletteV2.tsx`. Inline popup — positioned ABOVE the composer frame, not as centered overlay. Match-offset bolding (return `{ command, matchedRanges }` from the fuzzy search). Section headers (`built-in`, `skills`, `mcp`) — DeepSeek pattern.

**Phase 4 — wiring (1 day)**

15. Build `v2/AppV2.tsx`. Slim shell: 
    - If no messages: render `<HeroSplash />` + `<ComposerFrame status=<StatusRow .../> ><PromptInput .../></ComposerFrame>` + `<FooterHintLine state="idle" />`.
    - If messages: render `<Transcript messages=... />` + composer frame + footer hint line.
    - Overlays (`CommandPalette`, `ModelPicker`, `OnboardingWizard`, panels) mount over the top of everything else (unchanged from `App.tsx`).
16. Update `bootstrap.ts` to mount `<AppV2 />` when `WOTANN_TUI_V2=composer` or `--tui-v2` is set; otherwise mount existing `<App />`.
17. Manual end-to-end at widths 50/80/120/180. Cycle theme via Ctrl+Y. Trigger streaming. Trigger slash popup. Trigger Ctrl+P palette. Resize live.
18. Add 4-5 integration tests that mount `<AppV2 />`, type a message, and verify the frame border flips on streaming.

**Phase 5 — promote (eventually, not now)**

19. Document opt-in at `docs/audit-2026-05-15/tui-revamp-design.md` (this file) and in `README.md`.
20. Save Engram observation under `topic_key: ui/tui-v2-rollout` for users who opt in.
21. After 1 release: flip default in `bootstrap.ts` to `v2` unless `WOTANN_TUI_V1=1` is set.
22. After 2 releases: physically remove `UnifiedStatusBar.tsx`, `StartupScreen.tsx`, `ContextHUD.tsx` from `src/ui/components/`. Run full test suite.

### 4.5 Hard rules for the implementer (anti-bloat)

1. **One bordered surface** on screen at a time. The composer frame is THE frame. Cards inside the transcript are forbidden — use `▎` left-gutter instead.
2. **No new spinner styles.** Reuse `SPINNER_DOTS` and `SPINNER_PULSE` from `tokens.ts`. The pulsing dot already in `UnifiedStatusBar` survives via `StatusRow`.
3. **Footer hint line is single-line.** If you can't fit it, drop content (Codex's `single_line_footer_layout` pattern is the reference). Never wrap.
4. **Splash never animates after first paint.** opencode-style embossed logo is *static* — animation in the splash competes with the spinner. (Codex's `ascii_animation.rs` is for in-session reactions, not splash.)
5. **Match-offset bolding only in palettes.** Do not bold matched ranges in the transcript or status row — that would compete with the role badges.
6. **Use `tone.rune` for runes, `tone.primary` for accents.** They must visibly differ in the dark palette (amber vs cyan). Test with both palettes.
7. **No emoji.** Runes and box-drawing glyphs only. Codex / opencode / DeepSeek-TUI all avoid emoji because terminal-width measurement is unreliable for compound glyphs.
8. **No background colors except in the splash.** Background-block ANSI is the splash's signature; everywhere else it would compete with the user's terminal theme.

---

## Appendix — file inventory for the implementer

### Files to READ before starting

- `src/ui/App.tsx` (memoization layer, useInput handlers, overlay mounting pattern)
- `src/ui/components/UnifiedStatusBar.tsx` (data slot inventory)
- `src/ui/components/PromptInput.tsx` (slash popup mechanism, Esc-Esc, persistent history wiring)
- `src/ui/components/StartupScreen.tsx` (logo lines, gradient pattern, provider list shape)
- `src/ui/components/CommandPalette.tsx` (fuzzy match + Card chrome)
- `src/ui/components/primitives/Card.tsx` (border weight pattern)
- `src/ui/themes.ts` + `src/ui/theme/tokens.ts` (palette structure)
- `src/ui/tui-layout.ts` (statusBarPosition config — v2 should retire this; the frame is always at the bottom)
- `src/ui/statusline.ts` (external `claude-hud` consumers — keep compatible)

### Competitor files worth re-reading mid-implementation

- `research/codex/codex-rs/tui/src/bottom_pane/footer.rs` (single_line_footer_layout — port to TS)
- `research/codex/codex-rs/tui/src/bottom_pane/chat_composer.rs:4204+` (layout_areas pattern)
- `research/codex/codex-rs/tui/src/bottom_pane/command_popup.rs` (match-offset bolding)
- `research/DeepSeek-TUI/crates/tui/src/tui/composer_ui.rs` (escape priority ladder)
- `research/DeepSeek-TUI/crates/tui/src/deepseek_theme.rs` (3-accent tool color pattern)
- `research/anomalyco/opencode` (`packages/opencode/src/cli/ui.ts` — embossed wordmark technique)

### Engram observations to save when done

- `topic_key: ui/tui-v2-composer-frame` — what worked, what didn't, real-terminal screenshots saved as base64 in observation.
- `topic_key: patterns/codex-footer-collapse-port` — the TS port of `single_line_footer_layout`.
- `topic_key: patterns/embossed-wordmark-256color` — the ANSI 256-color block technique.

---

## Honesty check

This is one designer's read. "Stunning" is partly subjective. The real test is:

1. Does the v2 splash make Gabriel pause for a second on first launch?
2. Does the inside-frame status row feel obvious within 10 seconds, or do users hunt for it?
3. Does the `▎` left-gutter make code blocks scannable, or do users miss the gutter?
4. Do narrow-terminal users (50 cols) think it's broken when the status row collapses?

Build v2 as opt-in, ship it, watch the Engram observations roll in, then decide whether to flip the default. **Don't delete `App.tsx` until v2 has lived as the default for two release cycles.** That respects the existing 6 087-line investment while giving the new shell room to prove itself.
