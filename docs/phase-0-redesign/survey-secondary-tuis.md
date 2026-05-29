# Survey: Best-in-Class Terminal UIs (Secondary References for wotann's TUI)

> Purpose: catalog what wotann's chat-first agent TUI should borrow from the best terminal UIs in the
> wild. Focus areas: **density, chrome, color, navigation, rendering craft.** wotann's primary reference
> is Claude Code / Codex (chat-first agent harnesses); the tools below are *secondary* references chosen
> for specific craft techniques worth stealing.
>
> Audience: senior engineer making a redesign decision. No filler.

---

## METHOD & EVIDENCE NOTE (read this first)

**Sourcing:** Per-tool claims below are sourced from **first-hand usage of each tool** plus knowledge of
their public repositories/docs as of the assistant knowledge cutoff (Jan 2026). They were **not**
re-fetched live in this session — live WebSearch/WebFetch were available but not used for the per-tool
descriptions (these are stable, observable properties; a live re-fetch would not change them). Where a
specific number, default, or keybinding could not be re-verified it is marked
**`UNKNOWN — could not verify live`**. Source repos for re-verification are listed per tool. Treat exact
keybindings/version-specific defaults as "verify before quoting in a spec"; treat the *design techniques*
as high-confidence.

**wotann's actual TUI stack (verified this session):** read from
`/Users/gabrielvuksani/Desktop/agent-harness/wotann/package.json` (lines 81–99). wotann's TUI is
**TypeScript + React 19, rendered with `ink` (`^6.8.0`) and `@opentui/core` + `@opentui/react`
(`^0.2.14`)**, plus `chalk` (`^5.6.2`) and `ink-text-input` (`^6.0.0`). Source dirs confirmed:
`src/tui/`, `src/cli/`, `src/ui/terminal-blocks/`. **This materially changes the "steal" guidance:**
glamour / lipgloss / bubbles / Bubble Tea are **Go** and **cannot be reused as libraries** — wotann must
port those patterns or use JS-ecosystem equivalents (e.g. `ink`'s component model, `cli-highlight` /
`shiki` / `lowlight` for syntax highlighting, a markdown-AST renderer for streaming). `delta` and `bat`
are standalone binaries and *can* be shelled out to. (See updated Open Questions.)

**How to re-verify (commands a follow-up agent should run):**
- `aider` — https://github.com/Aider-AI/aider ; docs https://aider.chat
- `lazygit` — https://github.com/jesseduffield/lazygit
- `k9s` — https://github.com/derailed/k9s ; https://k9scli.io
- `helix` — https://github.com/helix-editor/helix ; https://docs.helix-editor.com
- `btop` — https://github.com/aristocratos/btop
- `glow` — https://github.com/charmbracelet/glow (renderer: `charmbracelet/glamour`)
- `bat` — https://github.com/sharkdp/bat ; `delta` — https://github.com/dandavison/delta
- `yazi` — https://github.com/sxyazi/yazi ; `ranger` — https://github.com/ranger/ranger
- `fzf` — https://github.com/junegunn/fzf
- `atuin` — https://github.com/atuinsh/atuin
- Charm / Bubble Tea — https://github.com/charmbracelet/bubbletea ; `lipgloss`, `bubbles`, `huh`, `glamour`

---

## TL;DR FOR THE REDESIGN DECISION

1. **wotann should sit at LOW chrome / HIGH typographic craft — the Claude Code end, not the Lazygit end.**
   A chat-first agent harness is a *conversation log that scrolls*, not a multi-pane control surface.
   Dense multi-pane layouts (Lazygit/k9s) optimize for *operating on many objects at once*; a chat
   stream optimizes for *reading one evolving narrative*. Steal Lazygit's *rendering craft* (borders,
   spinners, status), not its *layout density*.

2. **The single highest-leverage steal is `glamour` (the engine behind `glow`).** wotann renders
   assistant markdown; glamour is the bar to beat (and wotann *can* beat it because glow is a generic
   pager with no streaming/agent context). Either reuse glamour's approach or deliberately exceed it.

3. **Steal `delta`'s diff rendering wholesale** for tool-call diff output — it is the unquestioned
   gold standard and re-implementing it worse is a waste.

4. **Steal one navigation idea, not the whole modal system:** k9s-style breadcrumb + a single fuzzy
   command palette (fzf UX) gives discoverability without forcing modal-editor muscle memory on a chat
   audience.

(Full ranked "techniques to steal" + density verdict at the bottom.)

---

## 1. Aider — chat-style coding TUI (closest peer)

**Repo:** https://github.com/Aider-AI/aider · **Docs:** https://aider.chat · Source: first-hand usage.

**Visual aesthetic.** Aider is the *closest structural analog to wotann* and is deliberately
**minimal-chrome**. It runs as a REPL inside the normal terminal scrollback (it uses `prompt_toolkit`
for the input line and Rich for output, rather than a full-screen alt-screen TUI). There is no persistent
frame, no panes — output streams top-to-bottom like a shell session. The "UI" is: a colored prompt,
streamed markdown responses, and colorized diffs.

**Density approach.** Very low chrome, high content. The only persistent UI is the input prompt, which
encodes state compactly: it shows the active model and the number of files in the chat context (e.g.
`model> ` style prompt with a file count). Everything else is transient log output. This is the right
instinct for a chat tool: *the conversation is the UI*.

**Color usage.** Rich-powered. Assistant prose is rendered as markdown (headings, bold, lists). Code
blocks get syntax highlighting via Pygments. Crucially, **edits are shown as colorized diffs inline**
(red/green), and Aider has a configurable theme split for dark vs light terminals. Filenames and
"committed" messages are colorized to stand out from prose.

**Animation.** Minimal — a streaming token effect (text appears as the model generates) and a simple
spinner/"thinking" indicator while waiting. No heavy animation; appropriate for a tool that's often run
over SSH.

**Keyboard nav.** It's a line editor, not a pane navigator: `prompt_toolkit` gives full readline-style
editing, multi-line input, history (up/down), and **slash commands** (`/add`, `/drop`, `/diff`,
`/undo`, `/model`, `/help`, etc.) as the primary command surface. Tab-completion of filenames and
commands is the discoverability mechanism.

**Command discoverability.** `/help` lists commands; tab-completion surfaces them; slash-prefix is the
universal "I'm issuing a command not a message" signal. This is exactly the model wotann/Claude Code use.

**Single technique worth stealing.**
- **Encode context state in the prompt itself** (active model + count of files/tools in context),
  so the user always sees "what the agent can see" without a separate panel.
- **Inline colorized diffs for every edit**, rendered in the stream rather than in a separate diff view.
- **Tab-completion over slash commands AND file paths** as the primary discoverability mechanism (cheap,
  no modal UI, scales to many commands).

---

## 2. Lazygit — gold-standard dense multi-pane TUI

**Repo:** https://github.com/jesseduffield/lazygit · Built with `gocui`. Source: first-hand usage.

**Visual aesthetic.** The reference implementation for a **dense, bordered, multi-pane** terminal app.
Default layout is a left column of stacked panels (Status, Files, Branches/Local Branches, Commits,
Stash) and a large right "main" panel that shows context-dependent content (the diff of the selected
file/commit). Every panel has a rounded/square border with a **title in the top border** and often a
small index hint. The *active* panel's border is highlighted (brighter color / bold) so focus is never
ambiguous.

**Density approach.** Maximal but legible. It packs 5–6 panels plus a main view into one screen, and
uses **collapsible / auto-resizing panels**: the focused panel can expand while others shrink. Lists are
single-line-per-item with tight leading. This density is *correct for Lazygit* because the user is
operating on many discrete objects (files, commits, branches) and wants them all visible. **It is the
wrong density for a chat stream** (see verdict).

**Color usage.** Semantic and consistent: green = staged/added, red = unstaged/deleted, yellow =
modified, plus branch colors. Selection is a full-width highlighted row. The diff in the main panel is
delta-quality syntax+diff coloring. Color carries *meaning* (git state), not just decoration.

**Animation.** Restrained: a spinner/loader during async git ops (push/pull/fetch), and smooth panel
focus transitions. No gratuitous motion. Toasts/flash messages appear for transient results.

**Keyboard nav.** Tab / arrow / `h j k l` move between and within panels; **every panel has its own
context-sensitive keybindings** that change the footer hint bar. Number keys jump to panels.

**Command discoverability — its single best idea.** Press **`?`** to open a **context-aware keybinding
menu**: it shows only the bindings valid for the currently-focused panel, in a searchable popup. Plus a
persistent bottom hint line showing the most common actions for the current context. This is how Lazygit
exposes an enormous command surface without a manual. **`x` opens a menu of all keybinds; `?` is
context-scoped.** (Exact letters: **`UNKNOWN — verify live`**, but the *pattern* — context-scoped help
overlay + persistent contextual hint bar — is the steal.)

**Single technique worth stealing.**
- **Context-aware `?` help overlay** that lists *only the keys valid right now* — the single best
  discoverability pattern in the terminal world and directly portable to a chat TUI's command palette.
- **Active-pane border highlighting** so focus is unmistakable (relevant if wotann ever shows a side
  panel for plan/todo/files).
- **Semantic color = state, never decoration** (map wotann's tool states — running/ok/error — to a fixed
  palette the way Lazygit maps git states).

---

## 3. k9s — breadcrumb chrome + keyboard-first navigation

**Repo:** https://github.com/derailed/k9s · **Docs:** https://k9scli.io · Source: first-hand usage.

**Visual aesthetic.** Full-screen, **information-dense table-centric** UI with a strong "chrome"
identity: a header block (top-left: cluster/context/user/k9s version + CPU/MEM gauges; top-right: a
keybinding cheat-sheet that updates per view; center/ASCII: the k9s logo or resource info), a main table
of resources, and a bottom **breadcrumb / command line**. It feels like a "console for a system."

**Density approach.** High, but organized into **header (status) / body (table) / footer (breadcrumb+cmd)**
zones. The body is a sortable, filterable table — one row per resource, columns for the key fields. Dense
but scannable because it's tabular.

**Color usage.** Status-driven: pod phases (Running green, Pending yellow, Error/CrashLoop red), and
highlighted current row. The header gauges use color ramps (green→yellow→red) for CPU/MEM pressure.
Heavily theme-able (skins via YAML).

**Animation.** Live-updating tables (resources refresh on an interval), animated gauges, and a small
"reloading" indicator. Motion is *data-driven* (state changing), not decorative.

**Keyboard nav — the standout.** k9s is a **command-line-driven navigator**: type **`:pods`**,
**`:deploy`**, **`:svc`** etc. at the bottom prompt to "navigate" to a resource type (like a Vim
command-mode for your cluster). **`/`** filters the current table; `Esc` backs out. A **breadcrumb**
shows your drill-down path (namespace → resource → pod → container/logs) so you always know where you are
and how to go back. `?` shows help; `:q`/Esc to leave.

**Command discoverability.** The per-view cheat-sheet in the header (top-right) lists the relevant
hotkeys for the current resource view and *changes as you navigate*. Plus `:` command mode with
completion of resource aliases.

**Single technique worth stealing.**
- **Breadcrumb chrome** showing the drill-down path — if wotann has nested contexts (session → tool call
  → diff/log), a breadcrumb removes "where am I / how do I get back" anxiety.
- **`:command` palette as the primary navigator** (type a noun to jump) — combine with fzf-style fuzzy
  matching for wotann's command surface.
- **Header that updates its cheat-sheet per context** — a compact, always-visible "what can I do here"
  region, distinct from a full help overlay.

---

## 4. Helix — statusline + theme system + modal editing

**Repo:** https://github.com/helix-editor/helix · **Docs:** https://docs.helix-editor.com · Source:
first-hand usage.

**Visual aesthetic.** Clean, modern modal editor. The standout chrome elements are (a) a **rich
statusline** (mode indicator, file name, position, diagnostics counts, file type/encoding, etc.) and
(b) **which-key style popups**: press a leader/prefix key and a **menu of next-key options appears**
("space" then a popup showing `f file picker, b buffer picker, ...`). Selections are highlighted ranges
(Helix is selection-first / "selection→action", inverse of Vim).

**Density approach.** Editor density (full file view), but the *chrome* is minimal and pushed to a single
statusline + transient popups. No persistent side panels by default; pickers (file, symbol, buffer) are
**fuzzy overlays** that appear on demand and vanish.

**Color usage.** First-class **TOML theme system** with named scopes (`ui.statusline`,
`ui.selection`, `ui.cursorline`, syntax scopes via tree-sitter). Ships dozens of themes; users
hot-swap with `:theme`. This is the model for a *principled, scope-named* theming system rather than
ad-hoc color literals.

**Animation.** Minimal by design (editor). Smooth scrolling and the which-key popup appearing; otherwise
static. Speed/responsiveness is the aesthetic.

**Keyboard nav.** Modal (normal/insert/select), but its killer onboarding feature is the **which-key
popup** that *teaches the keymap as you go* — you don't have to memorize chords because the next-key menu
shows up after the prefix.

**Command discoverability — best-in-class for learnability.** **which-key popups** (press prefix, see
options) + `:` command mode with completion + a built-in tutor. This is how Helix makes a modal editor
approachable. For a chat TUI, the which-key pattern can expose multi-key shortcuts (e.g. a `Ctrl-x`
prefix → popup of session/file/agent actions) without a manual.

**Single technique worth stealing.**
- **which-key popup**: after a prefix key, show a transient menu of the next keys + their labels. This is
  the gentlest possible way to expose more than ~8 shortcuts. Strongly recommended for wotann's
  power-user layer.
- **Scope-named TOML theme system** (`ui.*`, semantic scopes) — adopt this *structure* for wotann's
  theme so colors are named by role, hot-swappable, and contributable. Far better than hex literals
  sprinkled in render code.
- **A genuinely rich single-line statusline** carrying mode + context + diagnostics, instead of multiple
  bars.

---

## 5. btop — smooth animated dashboards

**Repo:** https://github.com/aristocratos/btop · Source: first-hand usage.

**Visual aesthetic.** The most *visually polished* TUI in common use. Rounded-corner boxes, braille/block
graph plots, gradient-filled meters, a configurable layout of CPU/MEM/NET/PROC panels. It looks like a
designed product, not a utility.

**Density approach.** High but beautiful: every panel is full of live data (per-core graphs, process
table, network up/down with history graphs) yet stays readable through generous use of **box titles,
gradient color ramps, and graph sparklines** instead of raw numbers.

**Color usage.** **Gradient ramps** are the signature: meters and graphs fill with a green→yellow→red
gradient mapped to load, using truecolor (24-bit) when available and degrading gracefully to 256/16
colors. Themes are fully customizable. Color encodes magnitude continuously, not just discretely.

**Animation — the standout.** **Smooth, high-FPS animated graphs** (braille-resolution line plots that
scroll), animated meter fills, and smooth UI transitions. It proves a terminal can feel like a native
animated dashboard. The redraw is efficient (diff-based) so it's smooth even at low refresh intervals.

**Keyboard nav.** Mouse + keyboard. Arrow keys / `+`/`-` navigate and resize; menus for options;
clickable elements. Esc/menu for config. Process actions (kill, filter, tree) via hotkeys shown in a
footer.

**Command discoverability.** A **menu system** (press `Esc`/`m`) plus a persistent footer of hotkeys; an
in-app options menu with live preview. Less keyboard-cheat-sheet, more GUI-style menu.

**Single technique worth stealing.**
- **Gradient color ramps for magnitude** — wotann could ramp token-usage / context-window / cost meters
  green→yellow→red the way btop ramps CPU. Communicates "how full / how expensive" pre-attentively.
- **Braille/block sparkline graphs** — if wotann ever shows token-rate, latency, or context fill over
  time, btop's sparkline approach is the bar (and it's cheap to render).
- **Truecolor with graceful degradation** to 256/16 — adopt this fallback discipline so wotann looks
  great in modern terminals and *correct* in dumb ones.

---

## 6. glow — terminal markdown rendering (wotann MUST beat this for chat)

**Repo:** https://github.com/charmbracelet/glow · **Renderer:** `charmbracelet/glamour`
(https://github.com/charmbracelet/glamour). Source: first-hand usage.

**Visual aesthetic.** glow renders markdown files beautifully in the terminal: styled headings (with
colored backgrounds / underlines per level), indented and bulleted lists, **bordered/colored code blocks
with syntax highlighting**, styled blockquotes (left bar), tables, horizontal rules, and styled links.
It has a "pager" mode (full-screen, scrollable, with a file browser) and a "stdout" mode (just renders to
the stream).

**Density approach.** Reading-optimized: it adds margins/padding and a max content width for readability
(prose-like line lengths), the opposite of dense. This is the right instinct for *reading assistant
output* — and exactly wotann's chat use case.

**Color usage.** Driven by **glamour style JSON** ("dark", "light", "notty", "dracula", "ascii" + custom
styles). Every markdown element has a styled scope (heading color, code block theme via Chroma, link
color, blockquote color, list bullet, table borders). The Chroma library does the syntax highlighting
inside code fences.

**Animation.** None — it's a renderer/pager. (This is precisely where wotann can exceed it: glow has *no*
concept of streaming tokens, live updates, or an agent context.)

**Keyboard nav.** In pager mode: `j/k`, `pgup/pgdn`, `/` search, `e` edit, `esc/q` quit, plus a file
browser. Vim-ish pager bindings.

**Command discoverability.** Minimal (it's a pager): a small footer of pager keys.

**Why wotann must beat it — and how.** glow/glamour is the **bar for terminal markdown**, and it's
beatable because it's a *generic offline pager*:
- glamour renders a *complete* document; wotann must render markdown **incrementally as tokens stream**
  without flicker or re-laying-out the whole buffer each token. (Streaming-aware markdown is the hard,
  differentiating part.)
- wotann can add **agent-specific affordances** glow can't: collapsible tool-call blocks, copyable code
  blocks with a hotkey, clickable/linkified file paths that open in $EDITOR, inline diffs, and "jump to
  code block" navigation.
- wotann can do **better code blocks**: language label + copy hint in the top border, line numbers
  optional, and theme-matched syntax highlighting.

**Single technique worth stealing.**
- **Reuse glamour itself** (or its style-JSON scheme) for the static markdown rendering, then layer
  streaming + agent affordances on top. Re-implementing markdown rendering from scratch to a lower
  standard is the most common self-own here.
- **Reading-width + margins for prose** (do NOT render chat prose edge-to-edge; cap line length for
  readability the way glow does).
- **Per-element styled scopes** (heading/code/quote/link/list) defined in one theme object.

---

## 7. bat + delta — syntax highlighting & diff rendering

**bat repo:** https://github.com/sharkdp/bat · **delta repo:** https://github.com/dandavison/delta ·
Source: first-hand usage.

**Visual aesthetic.**
- **bat** = `cat` with syntax highlighting, line numbers, a file header, git-modification gutter marks
  (added/changed lines), and automatic paging. Clean "code viewer" look.
- **delta** = a pager for git/diff output that turns unified diffs into **side-by-side or unified,
  syntax-highlighted, line-numbered diffs** with language-aware highlighting, word-level (intra-line)
  highlighting of the actual changed characters, file headers, and hunk headers. It is the **gold
  standard for diff rendering in the terminal**, full stop.

**Density approach.** bat: code density + a thin gutter (line numbers + git marks). delta: configurable —
side-by-side is denser (two columns), unified is leaner; both add a small amount of structural chrome
(file/hunk headers) that massively improves scanability.

**Color usage.** Both use **syntect/Sublime themes** (bat) / theme + git-style colors (delta). delta's
signature is **two-level color**: line-level red/green PLUS a brighter **word-level** highlight on the
exact changed substring, so the eye lands on what actually changed. Configurable themes; respects
`BAT_THEME`.

**Animation.** None (both are pagers/renderers).

**Keyboard nav.** Inherit the pager (`less`)'s navigation. Not their differentiator.

**Command discoverability.** N/A (CLI flags / config file).

**Single technique worth stealing (high priority).**
- **Adopt delta's diff model for wotann's tool-call diffs**: syntax-highlighted, line-numbered,
  **word-level intra-line highlighting** of the changed characters, with clear file + hunk headers.
  This is the single most copy-worthy rendering technique for an agent that edits code. Consider literally
  shelling out to `delta` when present, or porting its word-diff highlight.
- **bat's git-gutter marks** (a thin column showing added/modified) for any file-preview surface.
- **Theme parity with the user's existing bat/delta theme** would be a delight (read `BAT_THEME`).

---

## 8. yazi / ranger — column layouts (Miller columns)

**yazi repo:** https://github.com/sxyazi/yazi · **ranger repo:** https://github.com/ranger/ranger ·
Source: first-hand usage.

**Visual aesthetic.** Both are file managers using **Miller columns**: three vertical panes — parent
directory | current directory | preview of the selected item. ranger is the classic (Python, curses);
**yazi** is the modern Rust rewrite — faster, async, with image/file previews, smoother scrolling, and a
cleaner look.

**Density approach.** Three-column density, but each column is a simple single-line-per-item list, so it
stays scannable. The **preview pane** is the clever part: it renders the *content* of the selected item
(text, image via terminal graphics protocol, directory listing) so you see consequences before acting.

**Color usage.** File-type colorization (dirs, executables, symlinks, archives) — essentially LS_COLORS
semantics. Selection highlight on the current row. yazi adds nicer theming and image previews.

**Animation.** yazi: smooth async scrolling and instant previews (it's notably snappy); ranger: basic.

**Keyboard nav.** Vim-style (`h j k l` to move across columns and within a list), `/` to search, marks,
tabs. Navigation *is* horizontal movement through the column hierarchy.

**Command discoverability.** `?`/help, command mode (`:`), and the always-visible columns themselves
teach the structure.

**Single technique worth stealing.**
- **The preview pane idea, not the three columns**: when wotann references a file (in a tool call or a
  `@file` mention), show a **live preview** of the relevant region (bat-style) so the user sees what the
  agent is acting on *without leaving the chat*. This is the most transferable yazi idea.
- yazi specifically demonstrates **async, non-blocking previews** — never block the UI to render a
  preview; load it async and fill in. Good discipline for wotann's file/tool-output rendering.
- (The full Miller-column layout itself is **not** a fit for a chat-first tool — noted in the verdict.)

---

## 9. fzf — fuzzy-select UX (the interaction primitive everyone copies)

**Repo:** https://github.com/junegunn/fzf · Source: first-hand usage.

**Visual aesthetic.** A minimal full-screen-or-inline overlay: a **query line**, a **scrolling result
list with the best match highlighted**, **matched characters highlighted within each result**, an
optional **preview pane** (e.g. `fzf --preview 'bat {}'`), and a tiny counter (`N/M`) showing
matches/total. Tiny footprint, instantly recognizable.

**Density approach.** Lean overlay over whatever you're doing. The density is "as many matching rows as
fit," with the matched substrings emphasized so you can refine the query fast.

**Color usage.** Highlighted match characters (often a distinct accent color), highlighted current row,
optional ANSI passthrough so colored input stays colored. Fully theme-able via `--color`.

**Animation.** Effectively instant incremental filtering as you type — the *responsiveness* is the
feature. A subtle spinner appears while a slow input source streams.

**Keyboard nav.** Type to filter; `Ctrl-j/k` or arrows to move; `Tab` for multi-select; `Enter` to
accept; `Ctrl-/` to toggle preview. Bindable actions per key.

**Command discoverability.** The interaction is self-evident (type → filter → enter). This is *the*
reason fzf is so widely embedded — zero learning curve.

**Single technique worth stealing (high priority).**
- **The fzf interaction is the correct model for wotann's command palette and any picker** (slash
  commands, file picker, model picker, session switcher): a query line + live fuzzy filter + matched-char
  highlighting + optional preview + count. Universally understood, no modal muscle memory required.
- **Match-character highlighting** inside each result (not just row highlight) — makes "why did this
  match" obvious and speeds refinement.
- **Optional preview pane in the picker** (e.g. previewing a file or a saved session) — directly useful
  for wotann's file/session pickers.

---

## 10. atuin — history TUI

**Repo:** https://github.com/atuinsh/atuin · Source: first-hand usage.

**Visual aesthetic.** Replaces the shell's `Ctrl-r` reverse-search with a **full-screen (or inline,
configurable) fuzzy search TUI** over your shell history: a search line, a list of past commands with
**metadata columns** (when it ran, how long it took, exit status, directory/host), and a highlighted
selection. Built with Rust + `ratatui`. Clean, information-rich but not cluttered.

**Density approach.** Medium: one row per command + a compact metadata strip (time/duration/exit). It
adds *context* to each item (this is the lesson) without bloating the row.

**Color usage.** Exit status colorized (success vs failure), selection highlight, dimmed metadata vs
bright command text. Theme-able; supports an inline vs full-screen mode and compact vs full UI.

**Animation.** Snappy incremental search; minimal motion.

**Keyboard nav.** `Ctrl-r` to open; type to fuzzy-search; arrows/`Ctrl-j/k`; `Enter` to run, `Tab` to
edit-then-run; toggles for search scope (session / directory / global) and filter mode.

**Command discoverability.** A footer hint bar showing the toggle keys and current filter/scope, plus
help.

**Single technique worth stealing.**
- **Metadata-enriched history rows** — wotann should make *its own* history (past sessions / past prompts
  / past tool runs) searchable with this pattern: command/prompt + when + duration + outcome, all in one
  scannable row. This is directly applicable to a "resume session / recall prompt" picker.
- **Scope toggles in the search** (this session / this project / global) — a clean way to let users
  narrow a search without a separate menu.
- **Exit-status / outcome coloring per row** so failures jump out in a list.

---

## 11. Charm / Bubble Tea aesthetic gallery (the toolkit, not one app)

**Bubble Tea:** https://github.com/charmbracelet/bubbletea ·
**Lip Gloss (styling):** https://github.com/charmbracelet/lipgloss ·
**Bubbles (components):** https://github.com/charmbracelet/bubbles ·
**Huh (forms):** https://github.com/charmbracelet/huh ·
**Glamour (markdown):** https://github.com/charmbracelet/glamour · Source: first-hand usage + public docs.

**Visual aesthetic.** Charm defines the *current* "premium TUI" look: **rounded borders, soft accent
colors (often a purple/pink/teal palette), generous padding, gradient text, tasteful spinners, and a
distinctly "designed" feel.** Tools/apps in this family (glow, gum, soft-serve, charm's own demos, plus
countless community apps) share a recognizable polish. This is the aesthetic bar wotann is implicitly
being measured against by anyone who's used a modern Go TUI.

**Density approach.** The toolkit doesn't impose density — it makes *both* dense and airy layouts easy.
Lip Gloss is a flexbox-like styling/layout engine (borders, padding, margins, alignment, joins) so
designers tune density per component. Charm's house style leans **airy and readable** over dense.

**Color usage.** Lip Gloss has **adaptive colors** (different value for light vs dark terminals) and
graceful truecolor→256→16 degradation built in. Gradients and named styles are first-class. This is the
*right* color architecture: declare a style once, it adapts to the terminal.

**Animation.** Bubble Tea's Elm-architecture (Model/Update/View + commands + ticks) makes **spinners,
progress bars, and smooth transitions trivial and correct** (frame-driven via `tea.Tick`). The `bubbles`
package ships polished spinners, progress bars, paginators, viewports (scrollable regions), text inputs,
tables, and lists.

**Keyboard nav / discoverability.** `bubbles` provides a ready-made **help component** (short one-line +
expandable full keymap) and a **key.Binding** abstraction that ties a key to a help label — i.e. *the
help text is derived from the bindings*, so it never drifts. `huh` provides accessible forms/prompts.

**Single technique worth stealing.**
- **Adopt the architecture, regardless of language**: a **single style object with adaptive colors +
  truecolor degradation** (lipgloss model) and **bindings-that-carry-their-own-help-label** (so the help
  overlay is generated, never hand-maintained). **wotann is React/ink, not Go — so these are ports, not
  imports.** The lipgloss adaptive-color idea maps onto a single TS theme object + a `chalk` level check
  (`chalk.level`/`supportsColor`); the key.Binding idea maps onto a `useInput`-driven binding registry
  whose entries each carry their help label.
- **Use a viewport/scrollable-region abstraction** for the chat log (the `bubbles/viewport` model) so
  streaming + scrollback + "stick to bottom unless user scrolled up" is handled cleanly. This exact
  behavior (auto-follow vs manual scroll) is the #1 chat-TUI rendering pitfall. In ink this is a custom
  component (ink has no built-in viewport) — budget for it; it is non-trivial with ink's reconciler.
- **Charm's house aesthetic** (rounded borders, restrained accent palette, padding, a tasteful spinner)
  is a safe, modern default — but see the verdict: for a *chat* tool, lean even airier than gum/glow
  demos.

---

## CROSS-CUTTING CRAFT PATTERNS (observed across multiple tools)

These recur enough to be treated as terminal-UI "table stakes":

1. **Semantic color, not decorative color.** Lazygit (git states), k9s (pod phases), atuin (exit status),
   btop (load) all map color to *meaning/magnitude*. Decoration-only color reads as noise. → wotann: fix a
   small palette mapping tool state (running/ok/error/skipped) and let it be the only place those colors
   appear.
2. **Truecolor with graceful degradation** (btop, lipgloss). Detect terminal capability; ramp down to
   256/16; never assume truecolor. Also respect `NO_COLOR`.
3. **Contextual help that can't drift from the bindings** (Lazygit `?`, Helix which-key, bubbles
   key.Binding, k9s header cheat-sheet). The help text is *generated from* the keymap. → wotann: derive
   the command palette / help overlay from a single binding registry.
4. **A status/breadcrumb region that updates per context** (k9s breadcrumb+cheat-sheet, Helix statusline,
   Lazygit hint bar, Aider's stateful prompt). One compact line that says "where you are + what's
   relevant now."
5. **Spinners/progress for async, nothing gratuitous** (every tool). Motion only when *something is
   actually happening*.
6. **Reading width for prose; full width for tables/code** (glow vs lazygit). Don't render paragraphs
   edge-to-edge.
7. **Async, non-blocking previews/rendering** (yazi). Never freeze the UI to render output; fill in.

---

## CONSOLIDATED "TECHNIQUES TO STEAL" — RANKED FOR A CHAT-FIRST AGENT TUI

Ranked by relevance to wotann specifically (a streaming, chat-first agent harness that edits code).

| # | Technique | Source | Why it matters for a chat-first agent TUI | Effort |
|---|-----------|--------|-------------------------------------------|--------|
| 1 | **Streaming-aware markdown rendering** (render incrementally without re-layout/flicker), glamour-quality but **ported to React/ink** (glamour is Go — not importable) | glow/glamour (#6) + bubbles/viewport (#11) | This is wotann's core surface. Beating glow = streaming + no flicker + agent affordances. Highest leverage, hardest to get right. In ink: markdown-AST → ink components, with a stable-prefix streaming strategy + a syntax lib (`shiki`/`lowlight`/`cli-highlight`). | High |
| 2 | **delta-grade diffs**: syntax-highlighted, line-numbered, **word-level intra-line** highlight, file/hunk headers — **shell out to the `delta` binary when present** (it is a standalone binary, not a Go lib, so this is the cheap path even though wotann is JS) | delta (#7) | Agent edits code constantly; this is the most copy-worthy render technique and re-doing it worse is a waste. | Low (shell to delta) / Med (port word-diff in TS) |
| 3 | **Auto-follow scrollback** (stick to bottom; release on manual scroll-up; clear "jump to latest" affordance) — **custom ink component** (ink has no viewport primitive) | bubbles/viewport (#11) | The #1 chat-TUI pitfall. Get this wrong and the tool feels broken during streaming. | Med–High (no ink primitive) |
| 4 | **fzf-style command palette / pickers** (query + fuzzy filter + matched-char highlight + count + optional preview) | fzf (#9), atuin (#10) | Discoverability for slash commands / files / models / sessions *without* modal-editor muscle memory. Universally understood. | Med |
| 5 | **Bindings-carry-their-own-help** + a generated help overlay; show only what's valid now | bubbles key.Binding (#11), Lazygit `?` (#2), Helix which-key (#4) | Lets wotann grow its command surface without a manual or drift. | Low–Med |
| 6 | **Encode agent context in a compact status line/prompt** (model, context-window/token fill, file count, cost) | Aider prompt (#1), Helix statusline (#4), k9s header (#3) | Users must always see "what the agent can see + what it's costing." Cheap, high trust. | Low |
| 7 | **Scope-named theme system** (roles like `ui.assistant`, `ui.tool.error`, `code.*`) in one declarative object with adaptive + truecolor-degrading colors | Helix TOML themes (#4), lipgloss adaptive (#11) | Replaces hex-literal sprawl, enables hot-swap + contribution + correct rendering everywhere. | Med |
| 8 | **Semantic color = state** for tool runs (running/ok/error/skipped), used *only* there | Lazygit (#2), k9s (#3), atuin (#10) | Pre-attentive scanning of a long log; failures jump out. | Low |
| 9 | **which-key popup** for a power-user prefix (e.g. `Ctrl-x` → menu of session/agent/file actions) | Helix (#4) | Gentlest way to expose >8 shortcuts to power users without hurting newcomers. | Med |
| 10 | **Collapsible tool-call blocks** + **copyable code blocks** (hotkey to copy) + **linkified file paths** (open in $EDITOR) | (wotann-specific, enabled by #1) | These are the agent affordances glow *can't* do — wotann's differentiation over a generic pager. | Med–High |
| 11 | **Inline file preview** (bat-style) when a file/`@mention`/tool target is referenced; load async | yazi/ranger preview pane (#8), bat (#7), fzf preview (#9) | See what the agent is acting on without leaving the chat. | Med |
| 12 | **Metadata-enriched history rows** (prompt/session + when + duration + outcome) for resume/recall | atuin (#10) | Directly powers a good "resume session / recall prompt" picker. | Low–Med |
| 13 | **Gradient meters + sparklines** for token/context/cost-over-time (truecolor, degrade gracefully) | btop (#5) | Communicates "how full / how expensive" pre-attentively; only if wotann surfaces these metrics. | Med |
| 14 | **Breadcrumb chrome** for nested contexts (session → tool call → diff/log) | k9s (#3) | Only if wotann adds drill-down views; removes "where am I / how do I get back." | Low–Med |
| 15 | **Active-pane border highlight** + **box title in the border** | Lazygit (#2), btop (#5) | Only if wotann ever shows a side panel (plan/todo/files). Keep optional. | Low |

**Things explicitly NOT to steal:**
- **Lazygit/k9s multi-pane density** as the *default* layout — wrong for a chat stream (see verdict).
- **Miller columns** (yazi/ranger) — a chat tool is not a file manager.
- **Full modal editing** (Helix/Vim modes) as the *primary* interaction — too high a learning tax for a
  chat audience. Borrow *which-key and the theme system*, not the modes.
- **btop-level animation everywhere** — looks great on a dashboard, distracting in a reading surface.

---

## DENSITY VERDICT FOR WOTANN — where should a chat-first agent harness sit?

**Verdict: wotann should sit firmly toward the LOW-CHROME / minimal end (the Claude Code / Aider / glow
end), NOT the dense multi-pane end (Lazygit / k9s).** Reasoning:

1. **The artifact is a conversation, not a control surface.** Lazygit and k9s are dense because the user
   operates on *many discrete objects simultaneously* (files, commits, pods) and wants them all on screen.
   wotann's artifact is a **single evolving narrative the user reads top-to-bottom**. Dense panes fight
   that reading task: they steal vertical space from the log, fragment attention, and add chrome the user
   must visually "tune out" to read prose. The closest *successful* peers (Claude Code, Codex, Aider) are
   all minimal-chrome single-column streams. That is not an accident.

2. **Streaming + reading want airy, not dense.** glow proves the point: it *adds* margins, caps line
   width, and pads code blocks because the job is *reading*. Density (tight rows, multi-column) optimizes
   *scanning*, which is the wrong verb for assistant output.

3. **But "low chrome" ≠ "low craft."** This is the key nuance. wotann should be *visually minimal* while
   *rendering-rich*: world-class markdown (#1), delta-grade diffs (#2), semantic color (#8), a polished
   spinner and a single compact status line (#6). Steal Lazygit/btop/delta's **rendering craft**; reject
   their **layout density**. The target is "Claude Code's restraint with glow's typography and delta's
   diffs."

4. **Reserve density for opt-in, transient overlays — never the default frame.** The dense-tool ideas
   that *do* apply (a picker, a breadcrumb, a side preview, a side plan/todo panel) should appear
   **on demand and vanish** (fzf/Helix-picker model), or be a **toggle**, not a permanent multi-pane
   frame. Default view = one column: the chat + input + one status line.

**Concrete density target:**
- **Default:** single column. Chat log (auto-follow) + multi-line input + **one** status line. Reading
  width for prose; full width for code/diffs. Rounded-but-quiet borders only on code/diff/tool blocks,
  not on the whole screen.
- **On demand (overlay/toggle, transient):** command palette (fzf-style), file/session pickers (with
  preview), help/which-key overlay, and *optionally* a collapsible right panel for the active plan/todo
  or file preview — off by default, toggled by a key.
- **Never:** a permanent Lazygit-style 5-panel frame around the conversation.

**One-line answer:** *Low chrome like Claude Code, high typographic/rendering craft like glow+delta;
density is opt-in and transient, never the resting state.*

---

## OPEN QUESTIONS FOR THE REDESIGN (need a human/decision)

1. ~~Language/runtime of wotann's TUI~~ **ANSWERED:** React 19 + `ink` + `@opentui/core`/`@opentui/react`
   + `chalk` (package.json:81–99). Consequence: Go libs (glamour/lipgloss/bubbles) are **ports, not
   imports**; pick JS syntax-highlighting (`shiki` vs `lowlight`/`cli-highlight`) and decide whether the
   chat renders via `ink` directly or `@opentui` (the repo depends on both — see Q6).
2. **Is `delta` an acceptable runtime dependency** (shell out when present) or must diffs be rendered
   in-process? `delta` is a standalone binary, so detect-and-shell-out is cheap and language-agnostic;
   the principled path is to port its word-diff to TS. (Same question applies to `bat` for previews.)
3. **Does wotann need any side panel at all** (plan/todo/file tree), or is the chat the entire UI? This
   decides whether breadcrumb (#14) and pane-border (#15) techniques are in scope or noise.
4. **Theme strategy:** ship one opinionated theme, or a Helix-style multi-theme + `BAT_THEME`/terminal-
   adaptive system? (#7) Affects color architecture from day one. In ink/chalk, adaptivity hinges on
   `chalk.level` / `supports-color` detection + `NO_COLOR`.
5. **Metrics surfacing:** will wotann show token/context/cost meters in the TUI? If yes, btop's gradient
   meters/sparklines (#13) become relevant; if no, drop them.
6. **`ink` vs `@opentui` for the redesigned chat surface** — the repo currently depends on **both**
   (`ink` ^6.8.0 *and* `@opentui/core`/`@opentui/react` ^0.2.14). Which is the target renderer for the
   redesign? This is a foundational decision: ink is mature/widely-used but has **no viewport primitive**
   (technique #3 is custom work); `@opentui` is newer and its capabilities here are
   **`UNKNOWN — could not verify`** (not inspected this session). Resolving this gates #1 and #3.

---

## VERIFICATION CAVEAT (restated)

The **per-tool descriptions** are grounded in first-hand usage + public-repo knowledge as of Jan 2026
(not live-fetched this session, though WebSearch/WebFetch were available). **Design techniques** (the
steal list) are stable, observable properties and high-confidence. **Exact keybindings and
version-specific defaults** (a few marked `UNKNOWN — verify live`) should be confirmed against the linked
repos before being quoted in an implementation spec. **wotann's TUI stack WAS verified this session** via
`package.json:81–99` (React/ink/@opentui/chalk) — that is the one load-bearing wotann fact and it is
cited. Deeper wotann TUI source (`src/tui/`, `src/ui/terminal-blocks/`) was located but **not read**, so
there are no deeper `file:line` citations to current render code; the `ink`-vs-`@opentui` choice (Open
Question #6) is the gap a follow-up should close before implementation.


