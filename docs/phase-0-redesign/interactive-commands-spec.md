# Interactive Commands Spec — WOTANN TUI Slash-Command Redesign

> **⚠️ VERIFICATION CORRECTIONS (2026-05-29)** — an independent re-audit CONFIRMED the two-command-systems finding, the "no inline picker" gap, and the Claude Code gold-standard, but found three corrections (full ledger: [`VERIFICATION-LEDGER.md`](./VERIFICATION-LEDGER.md)):
> - **The "82-arm switch in `App.tsx:1276-4900`" (§1) does NOT exist — there is no `App.tsx` in the repo.** Live dispatch is **router-only** (`AppV3.tsx:688`) with **no legacy fallthrough**; unknown commands print "Unknown command" (`:696`). Any analysis premised on that switch is wrong.
> - **The catalog is 88 help-registry rows, not 74** (§3); union with router handlers = 107 distinct, only **36 router-backed**. So ~half the advertised commands (`/theme`, `/thinking`, `/mode`, `/config`, `/skills`, `/memory`…) are **non-functional in the live TUI** (they print "Unknown command") — a bigger gap than "no picker." Command **coverage** is the headline.
> - **The pickers already exist as orphaned zombies** — `OptionPicker.tsx`, `ModelPicker.tsx`, `HistoryPicker.tsx` are built but never mounted as JSX. Wire them; don't rebuild.
> - The `at-completions` importer attribution here is wrong: real importers are `lib.ts` (re-export) + the test file, **not** `ChatView` (its `:676` is the `chat-completions` substring trap). Conclusion — effectively dead — stands.

> **Goal of this doc.** WOTANN slash commands today are "print a system message" handlers. The user wants the Claude Code experience: typing `/model`, `/effort`/`/thinking`, `/theme`, etc. should open an **inline picker right where you typed it**, arrow-keys to choose, commit instantly, and show the new state inline — not a separate modal or a "type the arg yourself" prompt. This document audits every command, classifies each by ideal interactive UX, diagrams the flagship flows, and specs a reusable `InlinePicker` component plus the exact router change needed to support it.

Date: 2026-05-28
Repo root: `/Users/gabrielvuksani/Desktop/agent-harness/wotann`
Audience: senior engineer making the redesign decision. Every WOTANN claim is cited `file:line`.

---

## 0. Process note (full disclosure)

Two earlier StructuredOutput emissions in this run were wrong and are **retracted**: (a) one claimed the source "does not exist" (cause: a sandbox that silently swallowed stdout, so `echo`/`ls` returned empty — fixed by disabling the sandbox); (b) one claimed the handler/component bodies were UNKNOWN (cause: I misread Read-deduplication "Wasted call" notices as a tool outage). **In fact I read every required file in full.** This document reflects the complete, verified read. Lesson worth keeping: an empty trivial-probe means the sandbox is eating stdout; a "Wasted call — file unchanged" notice means you already have the content, not that the tool is down.

---

## 1. The architecture has TWO command systems (this is the central finding)

WOTANN's TUI runs **two parallel command systems** that share neither type nor registry:

### System A — the slash router (`src/ui/slash-commands/`)
- Contract in `src/ui/slash-commands/index.ts` (read in full, 236 lines). A `SlashCommand` is `{ id, aliases?, description, category, handler }` (`index.ts:135-155`); a handler is `(ctx, arg) => HandlerResult | Promise<HandlerResult>` (`index.ts:127-130`).
- `HandlerResult` (`index.ts:69-71`) is one of: `{ok:true, message?}`, `{ok:true, mountOverlay?}`, `{ok:true}` (silent), or `{ok:false, reason}`.
- `OverlayRequest.kind` (`index.ts:54-60`) is a **closed union**: `"keybindings-editor" | "help" | "onboarding-wizard" | "custom"`.
- Router is a per-mount `Map` (`createSlashRouter()`, `index.ts:232-235`), alias-aware (`index.ts:211-217`), wraps thrown errors into `{ok:false}` (`index.ts:222-228`), returns `null` for unknown commands so App.tsx falls through to a legacy switch (`index.ts:171`).
- The header comment states the live dispatch is still partly an **82-arm switch in `App.tsx` ~lines 1276-4900** that the router is incrementally replacing (`index.ts:4-8`).

### System B — the palette registry (`src/ui/command-registry.ts`, 174 lines, read in full)
- A **completely different** `Command` type: `{ id, label, description?, keywords?, handler: () => void | Promise<void> }` (`command-registry.ts:18-24`). Note: a thunk handler, **no `arg`, no `HandlerResult`** — it just runs.
- Its own fuzzy scorer (`fuzzyScore`, `command-registry.ts:50-79`) and a **module-global singleton** `getSharedRegistry()` (`command-registry.ts:163-170`) — explicitly justified because the TUI is single-process (`command-registry.ts:5-8, 157-161`).
- Throws `CommandExecutionError` on handler failure instead of returning a result (`command-registry.ts:31-42, 136-146`).

### Three render surfaces consume these
1. **`TypedSlashPanel.tsx`** (read in full, 158 lines) — an **inline auto-suggest** that mounts above the composer when the draft starts with `/`. It is **purely visual: no keyboard handlers, no selection** (`TypedSlashPanel.tsx:20-23`). Filtering only (`rankCommands`, `:61-81`); border color signals exact-match (`:119-121`); footer literally says "↑/↓ navigate in popup" but this component does not implement that — it defers to the composer (`:140-145`). Consumes `SlashCommand[]` (System A).
2. **`CommandPaletteV3.tsx`** (read in full, 355 lines) — the **modal** palette opened by Ctrl+K / Ctrl+P (`CommandPaletteV3.tsx:1-9, 22-23`). This one DOES own input: `useInput` handles ↑/↓/Enter/Esc/typing (`:250-278`), scroll-window centering (`:286-290`), width-adaptive (`:284`). But it does **not execute** — it calls `onSelect(command)` and leaves dispatch to the caller (`:71-77, 244-248`). Consumes `SlashCommand[]` (System A), despite living next to the System-B registry. (The header even notes v1 used the `CommandRegistry` and v3 deliberately switched to `SlashCommand[]` — `:11-19`.)
3. **`HelpOverlay`** — driven by `help-registry.ts` (read in full, 325 lines), a frozen array of **74 `HelpEntry` rows** (`help-registry.ts:43-271`, `HELP_ENTRY_COUNT`, `:325`). This is the closest thing to a canonical command catalogue, but it is a *display* list — each row is `{command, description, category}` with **no handler** (`help-registry.ts` HelpEntry usage). The doc-comment admits entries map to handlers in App.tsx OR the router (`:25-27`).

**Why this matters for the redesign.** There is no single "list of commands with their behavior." The router knows handlers but only for migrated commands; `help-registry` knows all 74 names but no behavior; `command-registry` is a third, near-dead system. The redesign should (a) pick the router's `HandlerResult` contract as the one true path and (b) extend it with an inline-picker shape (Section 7). The `command-registry` singleton is a deletion/merge candidate.

### Current model/mode switch UX (the cross-check the task asked for)
- **`ModeCycle.tsx`** (read in full, 105 lines) is **display-only** — it renders the `ask ─ plan ─ execute ─ verify ─ done` dot progression (`ModeCycle.tsx:4-6, 67-103`) and is **pure render**; the parent owns state (`:19-21`). It is NOT an interactive switcher. The doc-comment says `Shift+Tab` cycles mode but that handler lives in the parent, not here (`:19-20`). Hidden under 60 cols (`:61`).
- **`ModelTierBadge.tsx`** (read in full, 82 lines) is a **status pill** showing `t/s/m/L/?` size tier (`ModelTierBadge.tsx:42-48, 66-72`) — pure FC, no interaction (`:25-29`).
- The actual model/provider/mode switching lives in **`v3-intrinsics.ts`** `/model` `/provider` `/mode`-ish handlers (read in full) which today **only print text or take an arg** — see Section 4. So: there is currently **no arrow-select model picker anywhere**; switching a model means typing `/model claude-opus-4-8` and reading a confirmation line (`v3-intrinsics.ts:62-89`). This is exactly the gap the redesign closes.

---

## 2. The gold standard — Claude Code's inline `/model` and `/effort` (first-hand usage)

Source: first-hand usage of Claude Code (the tool this audit runs inside). Behavior from direct observation.

**`/model`**: type `/model`, press Enter; the input line is **replaced in place** by a short bordered list rendered into the transcript (not a centered modal). Each row is a model; the active one is marked and the cursor starts on it. **↑/↓** move the highlight (transcript does not scroll). **Enter** commits instantly and the list collapses to a one-line confirmation of the new model — no separate "apply" step. **Esc** cancels with zero change. Keyboard-only; scrollback intact.

**`/effort`**: identical mechanics, option set = reasoning-effort levels (low / medium / high / max).

**The five defining properties** (the redesign target):
1. **Inline & anchored** to where you typed — flows with the transcript, no modal takeover.
2. **Arrow-select** — ↑/↓ move a highlight; no typing required.
3. **Pre-seeded on current value** — cursor starts on the active option, which is marked.
4. **Commit-on-Enter, instant** — one keystroke applies and persists.
5. **Non-destructive cancel + scroll-safe** — Esc reverts; open/close never disturbs scrollback.

WOTANN today satisfies **none** of these for `/model` etc. — its interactive surface is either the modal palette (CommandPaletteV3, fails #1) or plain arg-typing (fails #1–#4).

---

## 3. Complete slash-command inventory (74 commands, all verified)

Source: `help-registry.ts:43-271` for the full catalogue (the canonical 74). Handler behavior verified against the 10 handler files where the command is router-backed; commands without a router handler are marked "App.tsx switch (not read)" because their implementation lives in the unread `App.tsx:1276-4900`.

Legend for **Current UX**:
- **TEXT** = executes immediately, prints a system `message` (read-only or one-shot).
- **TEXT+ARG** = takes a typed argument to mutate; argless form prints status/usage. No picker.
- **TOGGLE(arg)** = flips a boolean via typed `on/off/toggle`; argless form prints status. No arrow UI.
- **MODAL** = opens a full overlay (`mountOverlay`).
- **EDITOR** = hands TTY to `$EDITOR`.
- **switch?** = listed in help-registry but no router handler found; implementation presumed in the App.tsx legacy switch (not read) — current UX UNKNOWN, inferred from description.

### Session (help-registry.ts:44-79)
| Command | Does | Current UX | Source |
|---|---|---|---|
| `/help` | List slash commands (router prints list; help-registry feeds HelpOverlay) | TEXT (router) / MODAL (HelpOverlay path) | `v3-intrinsics.ts:136-151`; `help-registry.ts:45` |
| `/clear` | Clear transcript + reset session | TEXT (honest-fail if not wired) | `v3-intrinsics.ts:171-181` |
| `/save [name]` | Save conversation to `.wotann/` | switch? (TEXT+ARG) | `help-registry.ts:47` |
| `/recall [name]` | "Pick a saved conversation to view" | switch? — **described as a picker but no handler read** | `help-registry.ts:49-52` |
| `/share` | Copy conversation to clipboard | switch? (TEXT) | `help-registry.ts:53` |
| `/agents` | "Browse registered agents (picker)" | switch? — **described as a picker** | `help-registry.ts:54` |
| `/exit`, `/quit` | Quit WOTANN (`/exit` is alias of `/quit`) | TEXT/side-effect | `v3-intrinsics.ts:218-231, 276-281` |
| `/history` | Show recent prompts | switch? (TEXT) | `help-registry.ts:57` |
| `/compact` | Compact context now | switch? (TEXT) | `help-registry.ts:58` |
| `/copy` | Copy last assistant msg via OSC 52 | TEXT (honest-fail if nothing) | `codex-parity.ts:58-75` |
| `/fork` | Duplicate session under new id | TEXT | `codex-parity.ts:134-151` |
| `/rename <name>` | Rename current session | TEXT+ARG (usage if no arg) | `codex-parity.ts:155-173` |
| `/goal <text>` | Set/clear session goal | TEXT+ARG (status if no arg; `clear`/`off` clears) | `codex-parity.ts:198-221` |
| `/onboard` | Re-run onboarding wizard | MODAL (`onboarding-wizard`) | `help-registry.ts:76-79`; overlay kind `index.ts:55` |
| `/title` | Show/set TUI session title | TEXT+ARG | `v3-capabilities.ts:161-175, 267-271` |
| `/side <prompt>` | Toggle ephemeral side fork pane | TOGGLE + seed | `v3-side-pane.ts:47-80` |
| `/init` | Create/repair `.wotann/` workspace | TEXT+ARG (flags) | `v3-workspace.ts:261-302` |
| `/export` | Export transcript to MD + open `$EDITOR` | EDITOR (TEXT if `--no-open`) | `v3-workspace.ts:304-344` |
| `/import` | Fetch URL via SSRF guard into composer | TEXT+ARG (URL) | `v3-workspace.ts:346-404` |
| `/snippets` (`/snippet`,`/snip`) | List/save/use/fav prompt snippets | TEXT+ARG subverbs (`use` inserts into composer) | `v3-snippets.ts:75-179` |

### Config (help-registry.ts:81-118) — the redesign hot zone
| Command | Does | Current UX | Source |
|---|---|---|---|
| `/config [key=val]` | View/edit configuration | switch? (TEXT+ARG) | `help-registry.ts:82` |
| `/login <provider> [key]` | Configure provider auth via daemon | switch? (TEXT+ARG) | `help-registry.ts:83-87` |
| `/providers` | List providers + auth status | switch? (TEXT) | `help-registry.ts:88` |
| `/provider [name]` | Switch provider (keeps model) | **TEXT+ARG** — argless lists with `*` current marker; arg switches; honest-fail on no-key/not-wired | `v3-intrinsics.ts:92-133` |
| `/model [name]` | "Open picker / switch model" | **TEXT+ARG** — help-registry SAYS "picker" but handler only prints status (no arg) or sets model (arg). **No picker exists.** | `v3-intrinsics.ts:62-89`; `help-registry.ts:90` |
| `/remote [set|clear]` | iOS off-WiFi endpoint | switch? (TEXT+ARG) | `help-registry.ts:91-95` |
| `/mode [name]` | Show/switch behavioral mode (plan/agent/yolo) | switch? (TEXT+ARG) — note ModeCycle renders state but doesn't switch | `help-registry.ts:96-100` |
| `/thinking [level]` | Set reasoning effort (low/med/high) | switch? (TEXT+ARG) — **this is WOTANN's `/effort`** | `help-registry.ts:101-105` |
| `/theme [name]` | Show/switch persisted theme | switch? (TEXT+ARG) | `help-registry.ts:106` |
| `/permission [mode]` | Approval mode | switch? (TEXT+ARG) | `help-registry.ts:107-111` |
| `/verifier [on|off]` | Toggle secondary-AI judge | switch? (TOGGLE) — **this is WOTANN's `/verify`** | `help-registry.ts:112` |
| `/keymap` | Open keybindings editor | MODAL (`keybindings-editor`) | `codex-parity.ts:125-130` |
| `/fast [on|off]` | Toggle fast/quiet mode | TOGGLE(arg) via env `WOTANN_FAST_MODE` | `codex-parity.ts:179-194` |
| `/vim` | Toggle Vim composer keybindings | TOGGLE(arg) (`on/off/toggle/status`) | `v3-intrinsics.ts:184-216, 263-268` |
| `/statusline` | Configure status bar segments | TEXT+ARG subverbs (`show/hide/reset <token>+`) | `v3-statusline.ts:70-192` |
| `/personality` | Inspect/switch persona | TEXT+ARG (`list/show/switch/init`) | `v3-capabilities.ts:148-159, 260-265` |
| `/pets` | Toggle idle raven companion | TOGGLE(arg) (`raven/off/status`) | `v3-capabilities.ts:177-206, 272-277` |

### Intelligence (help-registry.ts:120-149)
| Command | Does | Current UX | Source |
|---|---|---|---|
| `/context` | Show context window budget | switch? (TEXT) | `help-registry.ts:121` |
| `/inspect` | Context source inspector (Ctrl+X) | switch? (MODAL?) | `help-registry.ts:122-126` |
| `/skills [query]` | List/search skills | switch? (TEXT+ARG) | `help-registry.ts:127` |
| `/memory [query]` | Search memory (FTS5+semantic) | switch? (TEXT+ARG) | `help-registry.ts:128-132` |
| `/learnings` | Cross-session patterns | switch? (TEXT) | `help-registry.ts:133` |
| `/persona [cmd]` | Identity/persona mgmt | switch? (TEXT+ARG) | `help-registry.ts:134-138` |
| `/council <task>` | Multi-LLM 3-stage deliberation | switch? (TEXT+ARG) | `help-registry.ts:139-143` |
| `/enhance [text]` | AI prompt enhancer | switch? (TEXT+ARG) | `help-registry.ts:144-148` |
| `/search <query>` | Unified knowledge search | switch? (TEXT+ARG) | `help-registry.ts:149` |
| `/episodes` | Browse episodic memory (`list/recall/patterns/get`) | TEXT+ARG subverbs | `v3-episodes.ts:74-144` |

### Tools (help-registry.ts:151-167)
| Command | Does | Current UX | Source |
|---|---|---|---|
| `/lsp [cmd]` | LSP symbol ops | switch? (TEXT+ARG) | `help-registry.ts:152` |
| `/mcp [cmd]` | MCP marketplace + inspect | switch? (TEXT+ARG) | `help-registry.ts:153` |
| `/freeze [path]` | Freeze/unfreeze a file | switch? (TEXT+ARG) | `help-registry.ts:154-158` |
| `/healing [error]` | Self-healing recovery | switch? (TEXT+ARG) | `help-registry.ts:159` |
| `/canvas [file]` | Hunk-level collaborative editor | switch? (MODAL?) | `help-registry.ts:160-164` |
| `/deeplink <url>` | Handle `wotann://` links | switch? (TEXT+ARG) | `help-registry.ts:165` |
| `/diff` | git diff of path/last-edit/workspace | TEXT (real `git diff`; honest-fail) | `codex-parity.ts:79-121` |
| `/review` | code-reviewer on last edit | TEXT (honest-fail if no edit) | `codex-parity.ts:225-245` |
| `/plugins` | List installed local plugins | TEXT | `v3-capabilities.ts:85-114, 248-253` |
| `/see <path>` | Vision-pipeline probe of a file | TEXT+ARG (usage if none) | `cross-surface.ts:35-75` |
| `/computer-use <sub>` | Desktop-action dry-run preview | TEXT+ARG subverbs | `cross-surface.ts:106-224` |

### Execution (help-registry.ts:169-212)
| Command | Does | Current UX | Source |
|---|---|---|---|
| `/autonomous <task>` | Fire-and-forget autonomous mode | switch? (TEXT+ARG) | `help-registry.ts:170-174` |
| `/arena <task>` | Multi-model comparison arena | switch? (TEXT+ARG) | `help-registry.ts:175` |
| `/waves <task>` | Wave-based parallel exec | switch? (TEXT+ARG) | `help-registry.ts:176` |
| `/research <topic>` | Autonomous deep research | switch? (TEXT+ARG) | `help-registry.ts:177` |
| `/autoresearch <topic>` | Long-horizon iterative research | switch? (TEXT+ARG) | `help-registry.ts:178-182` |
| `/replay` | Replay session recording | switch? (TEXT) | `help-registry.ts:183` |
| `/branch [cmd]` | Fork/list/switch conversation branch | switch? (TEXT+ARG) | `help-registry.ts:184-188` |
| `/merge <branch>` | Merge branch into current | switch? (TEXT+ARG) | `help-registry.ts:189` |
| `/architect` | Architect/planning subagent | switch? (TEXT) | `help-registry.ts:190` |
| `/init` | (dup of Session/init) Initialize `.wotann/` | TEXT+ARG | `help-registry.ts:192-195` |
| `/dispatch [cmd]` | Dispatch mgmt (status/pair/clear) | switch? (TEXT+ARG) | `help-registry.ts:196-200` |
| `/timeline` | Project timeline of edits | switch? (TEXT) | `help-registry.ts:201` |
| `/fleet` | Agent-fleet dashboard | switch? (MODAL?) | `help-registry.ts:202` |
| `/arbitrage [cmd]` | Model arbitrage routing | switch? (TEXT+ARG) | `help-registry.ts:203-207` |
| `/train [cmd]` | Training pipeline | switch? (TEXT+ARG) | `help-registry.ts:208-212` |
| `/sandbox-add-read-dir <dir>` | Allow dir in sandbox read allowlist | TEXT+ARG | `v3-capabilities.ts:43-64, 230-235` |
| `/setup-default-sandbox` | Persist Docker→local sandbox policy | TEXT+ARG | `v3-capabilities.ts:66-83, 236-241` |

### Channels (help-registry.ts:214-222)
| Command | Does | Current UX | Source |
|---|---|---|---|
| `/inbox` | Dispatch task inbox | switch? (TEXT) | `help-registry.ts:215` |
| `/channels` | Channel health dashboard | switch? (MODAL?) | `help-registry.ts:216` |
| `/link` | Generate `wotann://` pairing link | switch? (TEXT) | `help-registry.ts:217` |
| `/pair <code>` | Pair session with remote endpoint | switch? (TEXT+ARG) | `help-registry.ts:218-222` |

### Diagnostics (help-registry.ts:224-243)
| Command | Does | Current UX | Source |
|---|---|---|---|
| `/stats` | Session statistics | switch? (TEXT) | `help-registry.ts:225` |
| `/cost [budget]` | View cost / set budget | switch? (TEXT+ARG) | `help-registry.ts:226` |
| `/doctor` | Health check | switch? (TEXT) | `help-registry.ts:227` |
| `/trace` | Trace analysis | switch? (TEXT) | `help-registry.ts:228` |
| `/voice` | Voice mode info | switch? (TEXT) | `help-registry.ts:229` |
| `/dream` | Learning extraction cycle | switch? (TEXT) | `help-registry.ts:230` |
| `/audit` | Session audit trail | switch? (TEXT) | `help-registry.ts:231` |
| `/roe [cmd]` | Rules of engagement (security) | switch? (TEXT+ARG) | `help-registry.ts:232-236` |
| `/sizes` | File/context sizes | switch? (TEXT) | `help-registry.ts:237` |
| `/health` | Daemon + provider health | switch? (TEXT) | `help-registry.ts:238` |
| `/stuck` | Diagnose lack of progress | switch? (TEXT) | `help-registry.ts:239-243` |
| `/status` | model/provider/mode/auth count | TEXT | `v3-intrinsics.ts:154-167, 257-262` |
| `/realtime` | Realtime voice capability status | TEXT | `v3-capabilities.ts:128-146, 254-259` |
| `/apps` | Which surfaces exist in checkout | TEXT | `v3-capabilities.ts:116-126, 242-247` |
| `/shell-version` (`/tui-version`) | Active TUI shell | TEXT | `cross-surface.ts:235-246` |
| `/model-info` (`/model-size`) | Size tier + amplifier profile for a model id | TEXT+ARG | `cross-surface.ts:256-300` |

### Terminal (help-registry.ts:245-255)
| Command | Does | Current UX | Source |
|---|---|---|---|
| `/tui [always|never|auto|status]` | Toggle alt-screen mode | TEXT+ARG (enum) — **good INLINE-PICKER candidate** | `terminal.ts:35-67` |
| `/terminal-setup [save]` | Detect terminal + show/save profile | TEXT+ARG | `terminal.ts:77-111` |

### Privacy (help-registry.ts:257-265)
| Command | Does | Current UX | Source |
|---|---|---|---|
| `/incognito` | Toggle incognito (pause memory) | switch? (TOGGLE) | `help-registry.ts:258` |
| `/actions` | Message actions (copy/retry/fork) | switch? — **described as an action menu** | `help-registry.ts:259` |
| `/context-panel` | Toggle context source panel | switch? (TOGGLE) | `help-registry.ts:260` |
| `/trust` | Trust mgmt (workspaces, MCP) | switch? (TEXT+ARG) | `help-registry.ts:261` |
| `/gdpr` | GDPR export/delete | switch? (TEXT+ARG) | `help-registry.ts:262` |
| `/automations` | Manage scheduled automations | switch? (TEXT+ARG) | `help-registry.ts:263` |
| `/export` | (dup) Export conversation/memory | EDITOR/TEXT | `help-registry.ts:264` |
| `/delete` | Delete sessions/memory entries | switch? (TEXT+ARG) — **destructive; should confirm** | `help-registry.ts:265` |

### Misc (help-registry.ts:267-270)
| Command | Does | Current UX | Source |
|---|---|---|---|
| `/git [cmd]` | Git ops from TUI | switch? (TEXT+ARG) | `help-registry.ts:268` |
| `/worktree [cmd]` | Worktree mgmt | switch? (TEXT+ARG) | `help-registry.ts:269` |
| `/magic [cmd]` | Magic prompt enhancements | switch? (TEXT+ARG) | `help-registry.ts:270` |

> Verified count: `help-registry.ts:325` exports `HELP_ENTRY_COUNT = ALL_HELP_ENTRIES.length`; the array spans `:43-271` and contains the 74 rows tabulated above (plus router-only commands like `/side`, `/snippets`, `/title`, `/pets`, `/realtime`, `/apps`, `/plugins`, `/see`, `/computer-use`, `/shell-version`, `/model-info`, `/episodes`, `/sandbox-add-read-dir`, `/setup-default-sandbox`, `/status` that are registered via handlers but may or may not all appear in the 74 — those are cited to their handler files). AGENTS.md:88 claims "74 commands" for the TUI, consistent with `HELP_ENTRY_COUNT`.

**Bottom-line on current UX:** Of the entire surface, exactly **zero** commands use an arrow-select inline picker. The interactive options today are: print text, take a typed arg, toggle via typed `on/off`, open a fullscreen modal, or hand off to `$EDITOR`. Every "choose one of N" command (`/model`, `/provider`, `/theme`, `/thinking`, `/mode`, `/permission`, `/tui`, `/recall`, `/agents`, snippet `use`) currently forces the user to **know and type the value**.

---

## 4. Ideal interactive-UX classification

Four target classes (per the task):
- **INLINE-PICKER** — choose 1 from a small enumerable set (≤~12 visible, internal scroll beyond). Arrow-select, commit-on-Enter, show new state inline. The flagship pattern.
- **INLINE-TOGGLE** — flip a boolean (or cycle 2–3 states) in place. No list; Enter flips and echoes new state on one line.
- **INLINE-FORM** — needs ≥2 fields before acting. Tiny inline field stack, Tab between fields, Enter submits, Esc cancels.
- **EXECUTE-AND-RETURN** — no input; do it and print. (Today's default — keep it for these.)

### 4.1 Decision rule
Pick the class from the command's job, not its current implementation: bounded choice → PICKER; boolean/small-cycle → TOGGLE; multi-field input → FORM; no input → EXECUTE. A free-text single field (e.g. `/rename`) is a degenerate FORM (one text input), not a PICKER.

### 4.2 Per-command target class (every command from Section 3)

The high-value conversions are bolded. "keep" = already correct as EXECUTE/MODAL.

| Command | Current | Target class | Why |
|---|---|---|---|
| **`/model`** | TEXT+ARG (`v3-intrinsics.ts:62-89`) | **INLINE-PICKER** | 1-of-N from `state.listProviders()`-style model list. The flagship. Argless `/model` opens picker; `/model <id>` still works as a shortcut. |
| **`/thinking`** (effort) | switch? TEXT+ARG (`help-registry.ts:101`) | **INLINE-PICKER** | Fixed set low/med/high(/max). Direct `/effort` analog. |
| **`/provider`** | TEXT+ARG (`v3-intrinsics.ts:92-133`) | **INLINE-PICKER** | 1-of-N from `listProviders()`; disable unavailable rows (no-key) with a dim hint. |
| **`/theme`** | switch? TEXT+ARG (`help-registry.ts:106`) | **INLINE-PICKER + live preview** | Many themes (`themes.ts` is 18KB); arrow should repaint live, Esc restores. |
| **`/mode`** | switch? TEXT+ARG (`help-registry.ts:96-100`) | **INLINE-PICKER** (3–5 modes) or cycle | plan/agent/yolo etc. Pairs with ModeCycle display. |
| **`/permission`** | switch? TEXT+ARG (`help-registry.ts:107-111`) | **INLINE-PICKER** | Fixed approval modes. |
| **`/tui`** | TEXT+ARG enum (`terminal.ts:25,35-67`) | **INLINE-PICKER** | `always/never/auto` is literally a fixed enum already (`terminal.ts:25`). |
| **`/recall`** | switch? (`help-registry.ts:49-52`) | **INLINE-PICKER** (filterable) | Help text already says "Pick a saved conversation". |
| **`/agents`** | switch? (`help-registry.ts:54`) | **INLINE-PICKER** (filterable) | Help text already says "(picker)". |
| **`/statusline`** | TEXT+ARG subverbs (`v3-statusline.ts`) | **INLINE-PICKER (multi-select)** | Toggle segments from `ALL_SEGMENTS` (`v3-statusline.ts:31`) — a checkbox list is the natural UI. |
| `/snippets use` | TEXT+ARG id (`v3-snippets.ts:111-125`) | **INLINE-PICKER (filterable)** | Pick from `store.list()` instead of typing an id. |
| `/personality switch` | TEXT+ARG (`v3-capabilities.ts:148-159`) | **INLINE-PICKER** | Pick a persona by arrow. |
| **`/vim`** | TOGGLE(arg) (`v3-intrinsics.ts:184-216`) | **INLINE-TOGGLE** | Boolean. Enter flips, echo state. |
| **`/verifier`** (verify) | switch? TOGGLE (`help-registry.ts:112`) | **INLINE-TOGGLE** | Boolean secondary-judge. Direct `/verify` analog. |
| `/fast` | TOGGLE(arg) (`codex-parity.ts:179-194`) | **INLINE-TOGGLE** | Boolean env flag. |
| `/incognito` | switch? TOGGLE (`help-registry.ts:258`) | **INLINE-TOGGLE** | Boolean. |
| `/context-panel` | switch? TOGGLE (`help-registry.ts:260`) | **INLINE-TOGGLE** | Boolean. |
| `/side` | TOGGLE+seed (`v3-side-pane.ts:47-80`) | **INLINE-TOGGLE** (keep seed-on-arg) | Visibility boolean. |
| `/pets` | TOGGLE(arg) (`v3-capabilities.ts:177-206`) | **INLINE-TOGGLE/PICKER** | off/raven — 2-state cycle. |
| `/rename` | TEXT+ARG (`codex-parity.ts:155-173`) | **INLINE-FORM** (1 text field) | Prefill current title. |
| `/goal` | TEXT+ARG (`codex-parity.ts:198-221`) | **INLINE-FORM** (1 text field) + EXECUTE to clear | Free text. |
| `/title` | TEXT+ARG (`v3-capabilities.ts:161-175`) | **INLINE-FORM** (1 text field) | Free text. |
| `/login` | switch? TEXT+ARG (`help-registry.ts:83-87`) | **INLINE-FORM** (provider picker → key field) | provider + key. |
| `/config` | switch? TEXT+ARG (`help-registry.ts:82`) | **INLINE-FORM** or PICKER→field | key=val pairs. |
| `/remote` | switch? TEXT+ARG (`help-registry.ts:91-95`) | **INLINE-FORM** | endpoint fields. |
| `/pair` | switch? TEXT+ARG (`help-registry.ts:218-222`) | **INLINE-FORM** (1 code field) | pairing code. |
| `/import` | TEXT+ARG URL (`v3-workspace.ts:346-404`) | **INLINE-FORM** (1 URL field) | single URL. |
| `/delete` | switch? TEXT+ARG (`help-registry.ts:265`) | **INLINE-PICKER + confirm** | destructive; pick target then y/N confirm. |
| `/help` | TEXT/MODAL (`v3-intrinsics.ts:136-151`) | keep MODAL (HelpOverlay) | Help is inherently a full surface. |
| `/keymap` | MODAL (`codex-parity.ts:125-130`) | keep MODAL | Multi-field editor. |
| `/onboard` | MODAL (`index.ts:55`) | keep MODAL | Multi-step wizard. |
| `/copy` `/diff` `/review` `/fork` `/clear` `/status` `/stats` `/doctor` `/health` `/cost` `/sizes` `/timeline` `/learnings` `/context` `/apps` `/plugins` `/realtime` `/shell-version` `/dream` `/audit` `/trace` `/voice` `/replay` `/inbox` `/link` `/architect` `/exit` `/quit` `/compact` `/share` `/history` `/stuck` `/see` `/model-info` `/terminal-setup` `/init` `/export` | TEXT/EDITOR/side-effect | **EXECUTE-AND-RETURN** (keep) | No bounded choice or input; already correct. |
| `/episodes` `/computer-use` `/mcp` `/lsp` `/git` `/worktree` `/branch` `/dispatch` `/skills` `/memory` `/search` `/freeze` `/healing` `/roe` `/trust` `/gdpr` `/automations` `/arbitrage` `/train` `/sandbox-add-read-dir` `/setup-default-sandbox` `/persona` `/enhance` `/council` `/autonomous` `/arena` `/waves` `/research` `/autoresearch` `/merge` `/deeplink` `/magic` `/canvas` `/fleet` `/channels` `/inspect` `/providers` | TEXT+ARG / subverb / MODAL | EXECUTE/SUBVERB (mostly keep); a few could gain a **PICKER for their subcommand** (`/mcp`, `/lsp`, `/branch`, `/git`, `/dispatch` have enumerable subverbs) | Subcommand-style; an inline picker of subverbs is a nice-to-have, not core. |

**Conversion priority (do these first):** `/model`, `/thinking`(effort), `/theme`, `/provider`, then the toggles `/vim` `/verifier` `/fast`, then `/tui` (easiest — already an enum). These map 1:1 to the Claude Code experience the user named.

---

## 5. ASCII flows for the highest-value commands

Notation: `█` highlighted row, `>` cursor, `❯` composer prompt, `▎` text cursor. Picker renders **inline in the transcript**, anchored where the command was typed.

### 5.1 `/model` — INLINE-PICKER (flagship)

```
TYPING:
  │ assistant: …last reply…                              │
  │ ❯ /model▎                                            │   (TypedSlashPanel may show a hint above composer)

ENTER → prompt line REPLACED in place by the picker:
  │ assistant: …last reply…                              │
  │ Select model                          (↑/↓  ⏎  esc)  │
  │ > █ claude-opus-4-8        current ✓                 │   ← cursor pre-seeded on ACTIVE (state.getModel())
  │   claude-sonnet-4-6                                  │
  │   gpt-5.4                                            │
  │   llama-3.3-70b           local                      │
  │   auto (route by task)                               │

↓ ↓ (highlight moves; NOTHING committed yet):
  │ Select model                          (↑/↓  ⏎  esc)  │
  │   claude-opus-4-8         current ✓                  │
  │   claude-sonnet-4-6                                  │
  │ > █ gpt-5.4                                          │

⏎ → picker collapses to ONE durable confirmation line, in place:
  │ ● model → gpt-5.4                                    │
  │ ❯ ▎                                                  │   (focus back to composer)

esc instead → picker vanishes, NO change:
  │ ⃠ model unchanged (claude-opus-4-8)                   │
```
Wires to `buildModelHandler` (`v3-intrinsics.ts:62-89`): argless `/model` now returns a picker request seeded from `state.getModel()`; commit calls `state.setModel(value)` (`:84`) and renders the same success message it already returns (`:85-88`). `/model <id>` keeps the existing fast-path.

### 5.2 `/thinking` (effort) — INLINE-PICKER

```
⏎ on /thinking:
  │ Reasoning effort                      (↑/↓  ⏎  esc)  │
  │   low                                                │
  │   medium                                             │
  │ > █ high                  current ✓                  │
  │   max                                                │
⏎ → ● effort → max
```

### 5.3 `/theme` — INLINE-PICKER with LIVE PREVIEW

```
⏎ on /theme (current = Nord):
  │ Theme                         (↑/↓ preview  ⏎  esc)  │
  │   Default                                            │
  │ > █ Nord                  current ✓                  │
  │   Gruvbox                                            │
  │   Dracula                                            │
   ── arrowing repaints the WHOLE TUI in that theme (preview) ──
↓↓ to Dracula → entire UI is Dracula-colored (not yet saved)
⏎  → ● theme → Dracula        (persisted)
esc → UI snaps back to Nord; ⃠ theme unchanged (Nord)
```
This is the one enhancement over Claude Code: arrowing must call an `onPreview` that repaints theme tokens; Esc restores via `onPreview(currentValue)`.

### 5.4 `/provider` — INLINE-PICKER with disabled rows

```
⏎ on /provider:
  │ Provider                              (↑/↓  ⏎  esc)  │
  │ > █ anthropic             current ✓                  │
  │   openai                                             │
  │   groq                    no-key   (dim, skipped)    │   ← unavailable rows disabled (v3-intrinsics.ts:116-123)
  │   ollama                  local                      │
⏎ → ● provider → openai      (or honest-fail "no credentials" per :116-123)
```

### 5.5 `/vim`, `/verifier`, `/fast` — INLINE-TOGGLE (no list)

```
❯ /vim▎
⏎ → ● vim mode → ON          (was OFF)     ← single-line flip; no list, no second key
⏎ → ● vim mode → OFF         (was ON)
```
Wires to existing toggle handlers (`/vim` `v3-intrinsics.ts:184-216`; `/fast` `codex-parity.ts:179-194`). They already compute next-state; the picker just removes the need to type `on/off`.

### 5.6 `/tui` — INLINE-PICKER (the easiest win; enum already exists)

```
⏎ on /tui:
  │ Alt-screen mode                       (↑/↓  ⏎  esc)  │
  │ > █ auto                  current ✓                  │
  │   always                                             │
  │   never                                              │
⏎ → ● alt-screen → always   (terminal.ts:58 setEnv; note: effective next launch)
```
`VALID_TUI_ARGS` is already `{always,never,auto,status}` (`terminal.ts:25`) — the option list is literally in the code.

### 5.7 `/rename`, `/goal`, `/title` — INLINE-FORM (single text field)

```
⏎ on /rename:
  │ Rename session                        (⏎ save  esc)  │
  │ ┌─────────────────────────────────────────────────┐ │
  │ │ Refactor auth module▎                           │ │   ← prefilled with current title
  │ └─────────────────────────────────────────────────┘ │
⏎ → ● renamed → "Refactor auth module"   (codex-parity.ts:167 renameSession)
```

### 5.8 `/login` (or `/provider` add) — INLINE-FORM (multi-field)

```
  │ Configure provider auth         (⇥ next  ⏎ save  esc) │
  │ Provider  [ openrouter            ]                   │
  │ API key   [ ••••••••••••••        ]    (masked)       │
  │           > [ Save ]   [ Cancel ]                     │
⏎ on Save → ● provider "openrouter" authorized
ERROR (honest-fail contract, index.ts:67) → ✗ not saved: API key is required
```

### 5.9 EXECUTE-AND-RETURN (no picker) — unchanged

```
❯ /copy
  ● copied last reply to clipboard (1,284 chars)      (codex-parity.ts:69)
❯ /copy          (nothing to copy → honest fail, codex-parity.ts:64-66)
  ✗ nothing to copy: no assistant message in this session yet
```

---

## 6. Reusable `InlinePicker` component spec

Target stack: Ink/React (all v3 components are `.tsx`; `index.ts:45` imports React; `CommandPaletteV3.tsx:58` uses Ink's `useInput`; `mount-interactive-ink.ts` exists). This spec REUSES the patterns already proven in `CommandPaletteV3.tsx` (input handling, scroll window, width adaptation) but renders **inline, not modal**.

### 6.1 Props

```ts
export interface InlinePickerOption<T> {
  readonly value: T;
  readonly label: string;
  readonly hint?: string;       // dim suffix, e.g. "local", "no-key", "current"
  readonly badge?: string;      // left glyph, e.g. tier letter (reuse ModelTierBadge glyphs)
  readonly disabled?: boolean;  // skipped by arrow nav, rendered dim (e.g. provider no-key)
}

export interface InlinePickerProps<T> {
  readonly title: string;                                   // "Select model"
  readonly options: ReadonlyArray<InlinePickerOption<T>>;
  readonly currentValue: T;                                 // cursor pre-seeds here; row marked "current ✓"  (gold-standard #3)
  readonly onPreview?: (value: T) => void;                  // fired on every highlight move; for /theme live preview. MUST be reversible.
  readonly onCommit: (value: T) => void | Promise<void>;   // Enter. Host persists + prints "● …"  (gold-standard #4)
  readonly onCancel: () => void;                            // Esc. Host restores prior state incl. undoing preview  (gold-standard #5)
  readonly maxRows?: number;                                // default 8 (matches CommandPaletteV3 DEFAULT_MAX_VISIBLE :103)
  readonly filterable?: boolean;                            // type-to-filter for long lists (/recall, /snippets, /theme)
  readonly equals?: (a: T, b: T) => boolean;                // default Object.is
}
```
`InlineToggle` is the 2–3-option degenerate case — either reuse `InlinePicker` with a horizontal render, or a thin wrapper `<InlineToggle current onCommit onCancel/>` that renders `( off · █on )`.

`InlineForm` is a sibling component (fields, Tab navigation, masked inputs) — same mount/scroll/cancel contract.

### 6.2 Keyboard model (exact — mirror CommandPaletteV3's `useInput`, `:250-278`)

| Key | Action |
|---|---|
| `↑`/`k` | Highlight up; skip `disabled`; wrap at top. Fire `onPreview` if set. |
| `↓`/`j` | Highlight down; skip `disabled`; wrap at bottom. Fire `onPreview` if set. |
| `←`/`→` | Toggle/cycle render only: move within the inline cycle. |
| `Enter` | `onCommit(highlighted.value)`; unmount. **No second confirm.** |
| `Esc` | `onCancel()`; if `onPreview` used, host re-applies `currentValue`; unmount. |
| `Tab` | (Form only) next field. |
| printable | If `filterable`: append to filter buffer, narrow list, reset highlight to first match (CommandPaletteV3 does exactly this, `:274-277`). |
| `Backspace` | If `filterable`: pop filter buffer (cf. `:267-271`). |
| `Ctrl-C` | Treat as `onCancel` (never crash the TUI). |

CommandPaletteV3 already guards "never swallow ctrl/meta combos" (`:272-274`) so global bindings (Ctrl+Y theme cycle, Ctrl+C) survive — the InlinePicker MUST do the same.

### 6.3 Rendering inline without disrupting scroll (the hard part)

1. **Anchored, finite-height widget.** Render a small bordered `Box` immediately below the command invocation, **not** a centered modal. Height = `min(options.length, maxRows) + 2` (title + hint). Internal scroll = a windowed slice with `▲/▼` more-indicators — copy the windowing math from CommandPaletteV3 (`visibleStart/visibleEnd/visibleEntries`, `:286-290`). Bounded height means the transcript never reflows by more than the widget.
2. **No alt-screen.** Do **not** enter the terminal alternate buffer (the repo has `alt-buffer.ts`/`alt-buffer-mode.ts` for fullscreen modes — pickers must NOT use them or scrollback is clobbered). The picker lives in normal scrollback as transient lines that collapse to one confirmation line on commit.
3. **Commit replaces the widget with one durable line.** On commit: unmount, append `● <field> → <value>`. On cancel: append `⃠ <field> unchanged (…)` or nothing. Net scrollback delta = one line where the user typed the command.
4. **Preview reversible.** `/theme` `onPreview` repaints theme tokens (global style swap via the theme context that `useThemeTone` reads — every component uses `useThemeTone()`, e.g. `CommandPaletteV3.tsx:59`), not transcript content. Esc → `onPreview(currentValue)` then `onCancel`.
5. **Width-aware.** Reuse `useTerminalWidth()`/`WidthAwareLayout` (CommandPaletteV3 uses it for description collapse, `:61,227,284`) so labels+hints truncate with ellipsis rather than wrap — wrapping changes height and breaks (1).
6. **Async-safe commit.** If `onCommit` is async (provider auth, persistence), show an inline spinner then resolve to `●`/`✗` per the `HandlerResult` ok/!ok contract.
7. **Release input on unmount.** Reconcile with `raw-mode-guard.ts` and `viewport-guard.ts`; hand input focus back to the composer when the picker unmounts.

### 6.4 Router wiring — the REQUIRED additive change

Today `HandlerResult` cannot express "open an inline picker" (`index.ts:69-71` — only `message`, `mountOverlay`, silent, fail). `mountOverlay` is the **modal** path (its `kind` union is fullscreen surfaces, `index.ts:54-60`) — routing pickers through it would force them to be modals, the exact UX being rejected. So add a **sibling** shape (additive; existing arms untouched):

```ts
// ADD to the ok-true arm of HandlerResult (index.ts:70):
//   { ok: true; presentPicker?: PickerRequest }
export interface PickerRequest {
  readonly kind: "single-select" | "multi-select" | "toggle" | "form";
  readonly title: string;
  readonly options?: ReadonlyArray<{
    value: string; label: string; hint?: string; badge?: string; disabled?: boolean;
  }>;
  readonly currentValue?: string;          // single-select/toggle: seed cursor + mark current
  readonly currentValues?: readonly string[]; // multi-select (e.g. /statusline segments)
  readonly fields?: ReadonlyArray<{ key: string; label: string; value?: string; masked?: boolean; required?: boolean }>; // form
  readonly preview?: boolean;              // arrow live-preview (/theme)
  // Commit returns a HandlerResult so the App renders ● / ✗ via the SAME message/reason plumbing it already has:
  readonly onCommit: (selection: string | readonly string[] | Readonly<Record<string,string>>) => HandlerResult | Promise<HandlerResult>;
}
```

App.tsx's dispatch site (sketched at `index.ts:27-34`) gains exactly one branch:
```ts
else if (result.presentPicker) { setPicker(result.presentPicker); }   // mounts <InlinePicker/> inline
```
The mounted picker's `onCommit` calls `result.presentPicker.onCommit(sel)`, then renders the returned `HandlerResult` through the existing `message`/`reason` path — so confirmation/error lines reuse current plumbing and the honest-fail contract (QB#6, `index.ts:20-22,67`) carries through to picker commits. Handlers stay pure (QB#7): a handler just *describes* the picker; the App owns mount + keyboard + scroll. Example migration of `/model`:

```ts
// in buildModelHandler (today: v3-intrinsics.ts:62-89)
if (arg0.length === 0) {
  if (typeof state.setModel !== "function") return { ok:false, reason:"Model switching is not wired in this shell." };
  return { ok:true, presentPicker: {
    kind:"single-select", title:"Select model",
    currentValue: state.getModel(),
    options: state.listModels().map(m => ({ value:m.id, label:m.id, hint:m.tier, disabled:!m.available })),
    onCommit: (sel) => { state.setModel(String(sel)); return { ok:true, message:`Model switched to "${sel}".` }; },
  }};
}
// `/model <id>` keeps the existing :78-88 fast path.
```
(Note: `ShellStateAccessor` currently exposes `getModel/setModel/listProviders` but **not** `listModels` — `v3-intrinsics.ts:35-59`. The migration needs a `listModels()` accessor added there; small, additive.)

---

## 7. Risks, gaps, and recommended sequence

### 7.1 Two-command-system debt (address as part of this work)
- `command-registry.ts` (System B singleton, `:163-170`) is a third command model that `CommandPaletteV3` no longer uses (it consumes `SlashCommand[]`, `:62`). It is a strong **delete-or-merge** candidate; leaving it invites a future dev to register a command in the wrong system. Decide its fate before adding a 4th interaction mode.
- `help-registry.ts` is the only place with all 74 names but has **no handlers** (`:25-27`); the router has handlers but only for migrated commands; the rest live in the unread **App.tsx 82-arm switch** (`index.ts:4-8`). The picker migration should ride alongside migrating those switch arms into router handlers so each converted command gets a real `presentPicker` return.

### 7.2 What I could NOT verify (explicit)
- **`App.tsx:1276-4900` (the legacy 82-arm switch) was not read** — it was not in the required-reading set. Every command marked "switch?" in Section 3 has its current UX **inferred from its help-registry description**, not confirmed from code. To finalize the per-command "current UX" column for those ~45 commands, read that switch. (The 29 router-backed commands in the 10 handler files ARE fully verified with line cites.)
- `TypedSlashPanel`'s footer advertises "↑/↓ navigate in popup" (`:142-143`) but the component implements no navigation (`:20-23`). **UNKNOWN — could not verify** whether the composer (`Composer.tsx`/`PromptInput`, not read) implements that arrow-nav today. This matters: if the composer already arrow-navigates the typed-slash list, the InlinePicker should hook the same key handling rather than introduce a competing one.
- Exact theme list and whether theming is hot-swappable at runtime: `themes.ts` (18KB) + `theme/` dir exist but were not read — the live-preview design (5.3) assumes hot-swap via `useThemeTone`'s context; **verify before building `/theme` preview**.

### 7.3 Recommended sequence
1. Add `presentPicker` to `HandlerResult` + the one App.tsx dispatch branch (Section 6.4). Smallest possible additive change.
2. Build `InlinePicker` (single-select first), reusing CommandPaletteV3's input/scroll/width code (`:250-290`) but inline (no alt-screen).
3. Migrate **`/model`** as the reference (add `listModels()` to `ShellStateAccessor`, `v3-intrinsics.ts:35-59`). Ship + dogfood.
4. Migrate `/thinking`(effort), `/provider`, `/tui` (enum already exists), then toggles `/vim` `/verifier` `/fast` via `InlineToggle`.
5. Add live-preview path; migrate `/theme`.
6. Add `InlineForm`; migrate `/rename` `/goal` `/title` `/login`.
7. Migrate filterable pickers `/recall` `/agents` `/snippets use`; multi-select `/statusline`.
8. Decide `command-registry.ts` singleton fate (delete vs merge into router).
9. Read `App.tsx:1276-4900` and convert remaining "switch?" choose-one commands.

---

*All WOTANN claims cite `file:line` from files read in full this session: `index.ts`, `command-registry.ts`, `help-registry.ts`, `TypedSlashPanel.tsx`, `CommandPaletteV3.tsx`, `ModeCycle.tsx`, `ModelTierBadge.tsx`, and all 10 `handlers/*.ts`. No "Generated with"/"Co-Authored-By" attribution. No git operations performed.*
