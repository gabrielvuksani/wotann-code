# Competitor Survey: OpenAI Codex (CLI + Desktop App) — WEB-CITED

**Date:** 2026-05-29 · **Status:** COMPLETED (web-cited) — **supersedes the prior BLOCKED stub.**
**Method:** live `WebFetch` of the official OpenAI Codex docs (`developers.openai.com/codex/*`) + the GitHub repo (`github.com/openai/codex`) from the main agent, where web egress works. (The prior attempt was run inside a workflow subagent whose WebFetch returned empty for every URL — see the engram case `WebSearch BROKEN harness-wide; WebFetch works`. This redo runs in the main-agent context.)

> **Why this matters:** the user named **"Codex app = BEST-MADE GUI"** as the north-star for WOTANN's desktop (Tauri) surface, and asked whether the Codex CLI is also a reference. This survey documents both and answers that question.

---

## 0. Surface map + the ambiguity, resolved

Codex ships **four** surfaces (repo README + docs hub):

| Surface | Docs root | What it is |
|---|---|---|
| **Codex App** (desktop) | `/codex/app` | Native desktop app — invoked `codex app`. **"a project sidebar, thread list, and review pane."** ← *this is the "best-made GUI" the user means.* |
| **Codex CLI** | `/codex/cli` | Terminal agent (`codex`); **96% Rust** TUI. |
| **Codex IDE extension** | `/codex/ide` | VS Code / Cursor / Windsurf side-panel. |
| **Codex Web / Cloud** | `/codex/cloud` | `chatgpt.com/codex` — cloud sandboxed runs. |

**Resolution:** "the Codex app" = the **desktop App** (`/codex/app`), a native multi-pane GUI — not the CLI, not the cloud. That is the reference for wotann's Tauri desktop. *(Open question #5 in the memo: confirm with the user, but the docs make "the app" unambiguous — it's a distinct product surface with its own sidebar/thread/review layout.)*

**Answer to "is the Codex CLI also a reference?": YES.** The CLI is a strong, independent TUI reference — it already does the two things wotann's TUI fails at (syntax-highlighted markdown + diffs in the terminal; an inline-picker command grammar). See §2.

Source: `https://github.com/openai/codex` · `https://developers.openai.com/codex`

---

## 1. Codex **Desktop App** — the GUI north-star (`/codex/app`)

Cited from `/codex/app`, `/codex/app/features`, `/codex/app/settings`.

### 1.1 Window layout & chrome
- **Project sidebar (left):** lists projects; thread management below; "switch between them as needed" across codebases.
- **Main area:** the active thread conversation (linear user-prompt / agent-response sequence).
- **Review pane:** shows "a Git diff of your changes in your local project or worktree checkout"; add **inline comments for Codex to address**; **stage or revert specific chunks or entire files**; a **commit panel** with a commit-message field — Git operations happen inside the app.
- **Integrated terminal drawer:** toggled **Cmd+J**, "scoped to the current project or worktree"; Codex can **read the current terminal output** (e.g. a failed build) to reference it.
- **Message composer (bottom):** new prompts; **voice dictation** by holding **Ctrl+M**.
- **Floating pop-out window:** detaches a thread into its own window for multi-monitor work.

### 1.2 Power features (the desktop's differentiators)
- **Worktrees** — isolate changes in dedicated Git branches.
- **Automations** — combine skills into scheduled "routine tasks" (schedule + prompt fields).
- **In-app browser** — previews local dev servers; **browser comments** mark elements for Codex.
- **Computer use** — GUI interaction for testing desktop apps.

### 1.3 Settings surface (the "coherent settings" pattern)
Opened via **Cmd+,**; ~13 categorized sections: **General · Keyboard shortcuts · Notifications · Agent configuration · Appearance · Git · Integrations & MCP · Browser use · Computer Use · Personalization · Context-aware suggestions · Memories · Archived threads.**
- **Appearance:** pick a **base theme**, adjust **accent / background / foreground colors**, change **UI and code fonts**, **side-by-side light/dark previews**, and **share custom themes**.
- **Cross-product config:** "Codex agents in the app inherit the same configuration as the IDE and CLI" — advanced settings live in `config.toml`; **MCP config lives in `config.toml`** and syncs across surfaces.

### 1.4 What makes it feel "best-made" (design coherence)
Consistent light/dark theming with paired previews; clear typographic hierarchy; smooth project switching; modal dialogs for approvals with explicit visual feedback for tool permissions and task status. The coherence comes from **one categorized settings model + cross-surface config inheritance + documentation linked inline**.

Sources: `https://developers.openai.com/codex/app` · `https://developers.openai.com/codex/app/features` · `https://developers.openai.com/codex/app/settings`

---

## 2. Codex **CLI** — the TUI reference (`/codex/cli`)

Cited from `/codex/cli`, `/codex/cli/features`, `/codex/cli/slash-commands`.

### 2.1 Invocation & stack
- `codex` launches "an interactive terminal UI (TUI) session." Repo is **96.0% Rust** (2.9% Python, 0.3% TS) — the TUI is a Rust app (almost certainly `ratatui`-class), so its zero-flicker smoothness comes from a buffer-diffing renderer, not React/Ink.

### 2.2 Approval modes (a 3-tier ladder) — switched via `/permissions`
| Mode | Behavior |
|---|---|
| **Read-only** | Browse files, no changes. |
| **Auto** *(default)* | Read / edit / run commands **within the working directory**. |
| **Full Access** | Network + machine-wide access **without confirmation**. |

> The mode is a first-class, always-visible piece of state (the user "chooses the approval mode that matches your comfort level before Codex edits or runs commands"). This is the Codex analogue of Claude Code's permission-prompt trust ratchet — but expressed as a *persistent mode* rather than a per-action prompt.

### 2.3 Rendering — Codex already does what wotann's TUI doesn't
- **"Syntax-highlighted markdown code blocks and file diffs"** rendered directly in the terminal. *(This is wotann TUI gap #2 — Codex is the proof-of-bar.)*
- **`/theme`** picks a syntax-highlighting theme with **live preview**.
- **"Watch Codex explain its plan before making a change, and approve or reject steps inline"** — inline plan + step approval, streamed.

### 2.4 Keyboard shortcuts (steal these)
**Ctrl+L** clear screen · **Ctrl+R** search history · **Tab** queue follow-ups · **Ctrl+O** copy latest output · **Ctrl+C** exit · **Esc Esc** edit previous message · **Up/Down** draft history.
*(Note: wotann's `PromptInput` already has Ctrl+R history search and Esc-Esc edit-prev — parity here. Tab-to-queue-follow-ups and Ctrl+O copy are net-new patterns worth borrowing.)*

### 2.5 The slash-command grammar — a ready-made taxonomy for wotann
Codex documents **~42 slash commands** in **three interaction types**. This is exactly the schema wotann's `interactive-commands-spec.md` should adopt:

- **Interactive picker** (opens an in-place, arrow-selectable menu that commits immediately): `/model` · `/theme` · `/personality` · `/permissions` · `/keymap` · `/statusline` · `/title` · `/agent` · `/apps` · `/plugins` · `/hooks` · `/skills` · `/memories` · `/mention` · `/resume` · `/experimental` · `/approve`
- **Inline toggle** (flips a boolean in place): `/vim` · `/raw`
- **Inline execution** (runs and returns; no picker): `/diff` · `/compact` · `/status` · `/review` · `/clear` · `/copy` · `/new` · `/fork` · `/side` · `/plan` · `/goal` · `/fast` · `/init` · `/mcp` · `/ide` · `/feedback` · `/logout` · `/exit` · `/quit` · `/ps` · `/stop` · `/debug-config` · `/sandbox-add-read-dir`

**Two sharp design signals for wotann:**
1. **No dedicated `/effort`.** Codex folds reasoning effort *into* `/model` ("Choose the active model… or adjust reasoning levels"). Claude Code *splits* them (`/model` + `/effort`). **wotann must pick a side** — this is a real fork in the interactive-commands design.
2. **`/statusline` and `/keymap` are themselves interactive pickers** — Codex lets you configure the *status-line fields* and *remap TUI keybindings* live. A strong "the chrome is user-configurable" pattern.

Sources: `https://developers.openai.com/codex/cli` · `https://developers.openai.com/codex/cli/features` · `https://developers.openai.com/codex/cli/slash-commands`

---

## 3. IDE extension + Web (brief)
- **IDE** (`/codex/ide`): side-panel agent in VS Code / Cursor / Windsurf; its own `/codex/ide/slash-commands` and `/codex/ide/commands`; context-aware of open files. Relevant if wotann ever ships an editor extension; secondary for this redesign.
- **Web/Cloud** (`/codex/cloud`): browser app at `chatgpt.com/codex`; cloud sandboxes, environments, internet access. Not a near-term wotann surface; ignore for Phase 0.

---

## 4. Most-borrowable patterns, mapped to wotann's three surfaces

### → wotann **Desktop (Tauri)** — the named weak spot is the conversation/review surface
1. **Project sidebar + thread list + review pane** three-column layout (Codex's core GUI shape).
2. **A dedicated review pane**: inline diff comments + stage/revert per chunk + a commit panel. wotann has `DiffViewer.tsx` but not a *review workflow* around it.
3. **Cmd+J integrated terminal drawer** scoped to the project — agent can read its output.
4. **A categorized settings model** (one nav, ~13 sections) with an **Appearance panel** (base theme + accent/bg/fg + UI/code fonts + side-by-side preview) — directly feeds wotann's token de-drift story.
5. **Cross-surface config inheritance** (`config.toml` shared by CLI/IDE/App) — wotann already has one token source; extend the same "one config, all surfaces" principle to settings.

### → wotann **TUI**
6. **Syntax-highlighted markdown + diffs in the terminal** (Codex CLI does it; wotann doesn't — gap #2).
7. **The 3-type slash-command grammar** (picker / toggle / execute) — adopt verbatim as the spec's taxonomy.
8. **Approval modes as persistent, visible state** (Read-only / Auto / Full Access) via a `/permissions`-style picker — cleaner than per-action prompts for a fixed-header chrome.
9. **`/theme` with live preview**; **`/statusline`** and **`/keymap`** as configurable chrome.
10. **Tab-to-queue-follow-ups** and **Ctrl+O copy-last-output** micro-interactions.

### → wotann **iOS**
11. **Personality / communication-style selection** as a first-class setting (Codex `/personality` + Personalization panel) — maps to an iOS Settings row.
12. **Memories as a settings section** (cross-thread context persistence) — wotann has a memory system; surface it as a managed setting like Codex does.

---

## 5. Honest provenance & residual [VERIFY]
- **Provenance:** every claim above is from a page actually fetched this session (URLs cited per section). Egress verified working in the main-agent context.
- **Not fetched (low marginal value):** `/codex/appshots` (screenshot gallery — images don't survive markdown conversion), `/codex/cli/reference` (exhaustive flag list), `/codex/config-reference` (exhaustive config keys). None change the patterns above; pull them only if implementing the desktop spec in detail.
- **Version currency:** models cited as **GPT-5.4 / GPT-5.3-Codex** (per `/codex/cli`, 2026). Codex iterates fast; re-fetch `/codex/changelog` before any desktop implementation to catch UI changes.
- **The one inference (flagged):** Codex's TUI being `ratatui`-class is inferred from "96% Rust" + a buffer-diffing renderer matching the smooth feel — the docs don't name the TUI library. Marked as inference, not fact.

---

### Bottom line
The Codex **desktop App** gives wotann's Tauri surface a concrete, proven shape (**sidebar · thread list · review pane · terminal drawer · categorized settings**), and the Codex **CLI** proves that **markdown+diff rendering and an inline-picker command grammar are table-stakes in a terminal agent** — both of which wotann's TUI currently lacks. The Codex CLI **is** a reference (answer: yes), and its picker/toggle/execute command taxonomy should be adopted directly in `interactive-commands-spec.md`. The single unresolved design fork Codex surfaces: **`/effort` standalone (Claude Code) vs effort-inside-`/model` (Codex)** — a decision for the user.
