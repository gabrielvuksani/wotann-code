# TUI Redesign — Aurora + Night-Drive Hybrid (2026-05-16)

## Background

The current v3 TUI (`src/ui/components/v3/`) bundles a six-line ASCII WOTANN banner, a four-page welcome modal, an empty right-side "Diff" column, a bulleted provider list with mixed ✓/○ chrome, and a heavy boxed composer. Visual reception: "looks awful." See the user-submitted screenshot in conversation 2026-05-16.

Competitor TUIs in 2026 show convergent patterns the current design ignores:

- claude-hud (Jarrod Watts, 18k stars) — compact bottom statusline with model badge, git branch, context/usage bars (green→yellow→red), tools/agents/todos activity lines, all left-justified.
- GitHub Copilot CLI — model name above input, ≤20% context warning, Shift+Tab cycle between Plan / Execute / Autopilot modes.
- OpenCode — 4-zone layout (messages, input, status, optional sidebar), leader key `Ctrl+X`, `@` file refs, `!` shell prefix.
- Codex CLI — Plan / Pair / Execute via Shift+Tab, `/theme` picker with live preview, Vim mode in composer, theme-aware colors plus PR/branch summaries in the status footer.

The user wants a hybrid of two earlier proposals: "Aurora" (gradient cinema strip at top) + "Night-Drive" (HUD mode-cycle), LEFT-justified throughout. No functional changes — all commands, keybindings, skills, providers, and runtime wiring preserved.

## Scope

In scope (visual primitives only):
- `src/ui/components/v3/AppV3.tsx` — composition root
- `src/ui/components/v3/Splash.tsx` — boot splash
- `src/ui/components/v3/Composer.tsx` — input field
- `src/ui/components/v3/StatusBar.tsx` — bottom statusline
- `src/ui/components/v3/Transcript.tsx` — message rendering
- New: `src/ui/components/v3/GradientBanner.tsx` — top gradient + identity
- New: `src/ui/components/v3/ModeCycle.tsx` — mode-cycle dots row
- New: `src/ui/components/v3/InfoRow.tsx` — conditional above-composer row
- New: `src/ui/components/v3/ProviderStrip.tsx` — ready-state provider chips

Out of scope (no functional changes, per user directive):
- Slash command set, keybindings, leader-key, command palette behavior
- Runtime hooks, daemon RPC, provider registry, public-tier fallback
- Memory subsystem, MCP host, ACP, LSP integration
- iOS app, macOS desktop app, daemon
- Skills, marketplace, plugins
- The `WidthAwareLayout` + `OverlayManager` orchestration logic — only their rendered output changes

## Design

### Chrome contract

Every screen reserves exactly four anchor rows in the same positions:

| Row | Content | Width contract |
|---|---|---|
| 1 (top) | Gradient strip + `WOTANN` + tagline + right-edge legend | gradient = 8 chars LHS; legend hides if width < 80 |
| 2 (top) | Mode-cycle: `● ─ ● ─ ○ ─ ○ ─ ○ ask plan execute verify done` | row hides if width < 60 |
| above composer | Conditional info row (model · mode · context-warning · slash-keys) | 1 row max, only shown when relevant |
| composer | `> ` + cursor, no box, no border | full width minus column-2 indent |
| last (bottom) | claude-hud condensed statusline (model ▏ mode ▏ Context bar % ▏ $ ▏ tools) | segments drop right-to-left as width shrinks |

Body rows (transcript, ready hint, overlay) fill the gap. **Nothing centered.** Vertical separator is always `▏` (U+258F), never `│`. No rounded corners (`╭╮╰╯`).

### Mode-cycle behavior

Mode-cycle dots reflect the agent's actual position in the work loop:

| Position | Filled when | Trigger |
|---|---|---|
| ask | agent reading/answering without writing | default mode |
| plan | agent drafting multi-step plan | `/plan` command OR model emits "let me plan…" pattern |
| execute | agent has begun mutating tool calls | first Edit / Write / shell tool fires |
| verify | secondary verifier checking primary | `verifier-engine` runs after `enablePreCompletionVerify` |
| done | agent finished | model emits `stop_reason: end_turn` |

`Shift+Tab` manually overrides (locks current dot until next submit). Passed dots stay filled — the row reads as a progress trail.

### State catalog

30+ states identified, all composed from the chrome contract:

Lifecycle (12): splash, onboarding wizard, ready, composing, composing multiline, composing with paste, streaming text, streaming with tool, streaming with subagent, approval gate, verifier check, done with suggestions.

Overlays (8): `/` slash popup, `@` file refs popup, model picker (`Ctrl+O`), command palette (`Cmd/Ctrl+P`), history picker (`Ctrl+R`), settings/theme picker, help (`?`), voice recording.

Error / edge (6): daemon disconnected, provider rate-limited, context ≥80% warning, context ≥95% block, sandbox approval, resume picker.

Responsive (4): narrow (<80 col), short (<24 row), 16-color fallback, no-color (`NO_COLOR=1`).

Accessibility (3): reduced motion, color-blind-safe palette, screen-reader role announcements.

Representative mockups for the six load-bearing states (splash, ready, streaming with diff, approval gate, verifier check, context warning) are inlined in the design discussion in the brainstorming transcript and reproduced in the implementation plan.

### Responsive ladder

| Terminal size | Collapse |
|---|---|
| width ≥ 80, height ≥ 24 | full layout |
| width 60–79 | gradient shrinks to 4 chars, right-edge legend hides, statusline drops `tools` segment |
| width < 60 | mode-cycle row hides; mode shown in statusline only |
| height < 24 | gradient + mode-cycle merge to 1 row; provider strip omitted from ready state |
| height < 12 | bottom statusline collapses to model name only |

Resize triggers SIGWINCH → immediate re-layout, no redraw flash.

### Color / accessibility ladder

| Capability detected | Gradient | Mode dots | Context bar | Status bar |
|---|---|---|---|---|
| truecolor (`COLORTERM=truecolor`) | 8-step RGB lerp cool→warm | accent color current, dimmed others | green→yellow→red threshold | full color |
| 256-color (`TERM=*256color`) | 8-step 256-palette gradient | 256-color accent | 6 color steps | yes |
| 16-color ANSI | `█▇▆▅▄▃▂▁` fg-cyan only (no bg) | white = current, gray = others | 3-step green/yellow/red | bold for emphasis |
| `NO_COLOR=1` | ASCII `####....` instead of half-blocks | `[X]--[X]--[ ]--[ ]--[ ]` | `[####.....]` | plain `|` separators |
| `WOTANN_REDUCE_MOTION=1` | static gradient (no pulse) | static dots (no slide) | static bar | static `◐` tool spinner |

Every status encoded by **glyph AND color** so signal survives `NO_COLOR` and color-blindness.

### Animation rules

- Gradient pulse: 60-frame slow loop, brightness ±5% over 2s, pauses on terminal blur (OSC focus reporting).
- Mode-cycle dot transition: 4-frame slide when dot advances.
- Tool spinner: 8 fps `◐→◓→◑→◒` while a tool is running.
- Streaming text: clean append, max 16 chars per render frame.
- Cursor style by mode: bar in ask, block in execute, underline in verify (via DECSCUSR).
- Approval gate entry: top gradient tints amber 200ms then settles.
- Nothing blinks faster than 2 Hz.

### Cross-OS detection

```
on launch:
  query $COLORTERM           → truecolor / 256-color / 16-color path
  query $TERM                → terminfo capabilities (cursor style, OSC support)
  send kitty graphics probe  → Kitty/iTerm2 inline raster path
  fall back to sixel probe   → secondary raster path
  fall back to halfblocks    → universal text-only fallback
  query window size          → initial layout
  install SIGWINCH handler   → re-layout on resize
  install OSC focus reporter → pause animations when unfocused
  detect NO_COLOR env        → disable color path
  detect WOTANN_REDUCE_MOTION → disable animation path
```

Tested for: macOS Terminal.app, iTerm2, Kitty, Alacritty, Wezterm, Windows Terminal, tmux passthrough, SSH narrow sessions.

## Implementation plan

Phase 1 — primitives (new files):
1. `GradientBanner.tsx` — renders row 1 (gradient + identity + tagline + right-edge legend). Accepts `tagline` prop that morphs by state. Reads `CapabilityProfile` for color path.
2. `ModeCycle.tsx` — renders row 2 (dots + labels). Accepts current mode (`ask | plan | execute | verify | done`). Auto-hides if `width < 60`.
3. `InfoRow.tsx` — conditional row above composer (model · mode · context warning · contextual keys).
4. `ProviderStrip.tsx` — inline provider chips for the ready state (single row).

Phase 2 — rewrite existing components against the chrome contract:
1. `StatusBar.tsx` — collapse current 293 LOC into one-row claude-hud condensed layout. Segments: `model ▏ mode ▏ Context [bar] % ▏ $cost ▏ tools/agents`. Responsive drop right-to-left.
2. `Composer.tsx` — strip the box border, render bare `> ` + cursor.
3. `Transcript.tsx` — left-justify all turns, no center indent, dashed-rule diff blocks.
4. `Splash.tsx` — 2-row gradient + "initializing…", fades into ready after 500ms.

Phase 3 — composition:
1. `AppV3.tsx` — wire the new primitives in the chrome contract order: GradientBanner → ModeCycle → (Transcript | overlay body) → InfoRow → Composer → StatusBar.
2. `OverlayManager.tsx` — overlays now render in body region only; chrome stays locked.
3. `WidthAwareLayout.tsx` — extend with the responsive ladder breakpoints (60 / 80 col, 12 / 24 row).
4. `CapabilityTierIndicator.tsx` — minor: surface tier badge in `GradientBanner` instead of as its own widget.

Phase 4 — tests:
1. `tests/ui/components/v3/v3-chrome-contract.test.tsx` — verify 4 chrome rows always present at full size.
2. `tests/ui/components/v3/v3-responsive.test.tsx` — verify each responsive breakpoint collapses correctly.
3. `tests/ui/components/v3/v3-mode-cycle.test.tsx` — verify dot position advances based on `agentMode` prop.
4. `tests/ui/components/v3/v3-status-bar-condensed.test.tsx` — verify claude-hud condensed segments drop right-to-left.
5. `tests/ui/components/v3/v3-color-fallback.test.tsx` — verify NO_COLOR / 16-color / no-truecolor paths render glyphs without crashing.
6. Existing snapshot tests for v3 components are updated to match the new layout.

## Non-goals

- No new slash commands, keybindings, or runtime hooks
- No changes to providers, memory, MCP, ACP, LSP
- No changes to iOS or macOS Desktop surfaces
- No new dependencies (re-uses Ink, React, the existing capability-tier module)
- No animation work below 2 Hz / no GPU-accelerated effects

## Testing

Verification gates before commit:
1. `npm run typecheck` — clean
2. `npm test tests/ui/components/v3/` — all green including new tests above
3. `npx vitest run tests/core/runtime-wire-invocation.test.ts tests/unit/runtime.test.ts` — regression guard on the orchestration plumbing
4. Manual smoke: `npx tsx src/index.ts --tui-v3` in a 120-col / 30-row terminal, confirm chrome contract renders.

## Open questions resolved during brainstorming

- 2-row top banner accepted (gradient + mode-cycle separately) over 1-row or 3-row variants.
- 1-row bottom statusline (claude-hud condensed) accepted over 2-row full claude-hud.
- Mode-cycle auto-advances based on agent state; Shift+Tab overrides.
- Inline diffs (dashed rule) accepted; no floating side panel.
- Provider chip strip shown only in ready state.
- Tagline morphs by state (`all-father agent harness` / `reconnecting…` / `approval requested`).
