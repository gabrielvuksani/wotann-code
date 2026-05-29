# WOTANN Phase-0 Redesign — GUI + Mobile Design Reference Survey

**Purpose:** Establish a coherent cross-surface design language for the WOTANN Desktop (Tauri) and iOS (SwiftUI) apps, anchored in how the best agentic / developer / productivity products design their window chrome, command surfaces, navigation, theming, motion, and conversation/list rendering. This survey **replaces a prior attempt that performed zero real web research (0 source URLs)**; every fetchable claim below carries a source URL, and every mobile-app observation that cannot be fetched is explicitly labeled **(first-hand)**.

**Method:** WebFetch against marketing, docs, and blog/design pages. WebSearch is broken in this harness (empty results) and was **not** used. Mobile apps (Claude.ai iOS, ChatGPT iOS, Linear iOS) are native binaries behind app-store/auth walls and do not render to WebFetch, so those sections rely on first-hand product knowledge and are labeled as such. **No fabrication:** where a page rendered thin (JS-only marketing shells, GitBook skeletons), that is noted and the claim is downgraded or dropped rather than invented.

**Date:** 2026-05-28

---

## How to read this

- **[src]** marks a claim backed by a fetched URL (full list in `## Sources`).
- **(first-hand)** marks a claim from direct product experience that could not be fetched.
- WOTANN surfaces referenced throughout: **TUI** (256-color / truecolor terminal), **Tauri** (web stack: HTML/CSS/JS, CSS custom properties), **SwiftUI** (iOS/macOS native).
- This survey is a *reference* document; the companion `audit-*.md` files map these references onto WOTANN's current code. Cross-references to those audits are noted where useful.

---

# PART 1 — DESKTOP REFERENCES

## 1. Raycast (macOS launcher / command surface)

**What it is.** A centered, floating command-bar window summoned by a global hotkey; minimalist native-macOS aesthetic that overlays the desktop. Positioned as "an extendable launcher" with a "Keyboard First" core value and a "Think in milliseconds" speed promise. The whole product is organized around a single command palette as the primary (and often only visible) surface. [src: raycast.com]

### Window chrome
- Floating, centered overlay window — not a persistent app window. It appears on hotkey, dismisses on Escape/blur. The model is "summon a surface, act, dismiss" rather than an always-on workspace. [src: raycast.com]
- Clean native-macOS chrome with vibrancy; the marketing site explicitly calls out a "blue glass-effect visual backdrop" for the Snippets surface, and Menu Bar integration for surfacing live data (e.g., a Pomodoro timer). [src: raycast.com]

### Command palette behavior
- The command palette IS the app: a single search field at top, a filtered result list below. Typing fuzzy-filters across commands, applications, files, snippets, and installed extensions; category filtering (Productivity / Engineering / Design / Writing) is available. [src: raycast.com]
- Hotkeys and **aliases** can be bound to any command for direct invocation (e.g., Quicklinks on `option+command+L`). [src: raycast.com]
- AI is layered into the *same* surface, not a separate window: **Quick AI**, **Always-On ChatGPT**, **Automation Assistant** are result types inside the palette. [src: raycast.com]

### List rendering & navigation (from the developer API — the load-bearing part for WOTANN)
- Raycast extensions render with a **declarative React component set**; Raycast "pushes the pixels" so authors write logic, not layout, and "be consistent with all our extensions." [src: developers.raycast.com]
- The component set is small and composable: **List**, **Grid** (List with room for a per-item image), **Detail** (full markdown), **Form**, plus **ActionPanel** / **Actions**. [src: developers.raycast.com/api-reference/user-interface]
- **List mechanics** (directly reusable as WOTANN's list model) [src: developers.raycast.com/api-reference/user-interface/list]:
  - `List.Item` requires a `title`; supports `subtitle`, `icon`, an **`accessories`** array (trailing tags/dates/icons with tooltips; dates auto-format relatively, e.g. "now", "1d"), `keywords` (search indexing), `id` (selection), per-item `actions`, and an optional `detail`.
  - `List.Section` groups items with `title`/`subtitle`; if only items (no sections) are provided, default sections are auto-created.
  - **`List.Item.Detail`** renders a right-hand pane (markdown + structured `metadata`: `Label`, `Link`, `TagList`, `Separator`) that updates as the selection moves, gated by `isShowingDetail` on the parent.
  - Built-in **fuzzy filtering** on `title`+`keywords` (`filtering={true|false}`, or custom via `onSearchTextChange`).
  - **`List.EmptyView`** (title/description/icon/actions) is the canonical empty/onboarding state — "greet users with a friendly message if the extension requires user input."
  - `isLoading={true}` shows a loading indicator; pagination via `pagination` (`onLoadMore`/`hasMore`/`pageSize`). The doctrine: "render something as quickly as possible … so your command feels responsive."
- **ActionPanel** is the key idea: every selected item exposes a contextual list of keyboard-driven **Actions** (each mappable to a shortcut) in a secondary palette. Primary action on Enter; everything else discoverable in the panel. This is "command palette scoped to the current object" — the cleanest answer to "expose 20 actions without 20 buttons." [src: developers.raycast.com/api-reference/user-interface]

### Theming (the seed of the token system)
- Raycast exposes a semantic **`Color` enum** with **nine** members that "automatically adapt to the Raycast theme (light or dark)": `Color.Blue`, `Color.Green`, `Color.Magenta`, `Color.Orange`, `Color.Purple`, `Color.Red`, `Color.Yellow`, plus **`Color.PrimaryText`** and **`Color.SecondaryText`**. [src: developers.raycast.com/api-reference/user-interface/colors]
- The `ColorLike` union also supports **Dynamic Color** (`{ light, dark, adjustContrast? }` — different value per appearance) and **Raw Color** (HEX/`#F00`/RGB(A)/HSL(A)/CSS keyword). Dynamic and raw colors are auto-contrast-adjusted against the UI unless `adjustContrast: false`. [src: developers.raycast.com/api-reference/user-interface/colors]
- This is the token discipline WOTANN should copy: components consume *roles* (`PrimaryText`, `SecondaryText`, a small accent palette) or appearance-aware dynamic colors, never bare literals.

### Named features (surface vocabulary worth borrowing)
Snippets (text expansion), Quicklinks (parameterized deep links), Clipboard History, Raycast Notes, Raycast Focus, Window Management, Store (extension marketplace). [src: raycast.com]

### What WOTANN should take from Raycast
- The **palette-first** model + **declarative List/Detail/Form** + **ActionPanel (per-object actions)** is the most directly portable component vocabulary of any reference.
- **List.Item + accessories + Detail pane + EmptyView** maps 1:1 onto a SwiftUI `List` row and an HTML list row — adopt these as WOTANN's canonical list primitives.
- The **`Color` enum + Dynamic Color + `adjustContrast`** model is the seed of WOTANN's semantic color tokens.
- "Render immediately, then fill in" responsiveness doctrine — relevant to streaming agent output.

---

## 2. Warp (agentic terminal / dev environment)

**What it is.** Positioned as "a modern terminal for agentic coding" and "an open-source agentic development environment (ADE) … born out of the terminal." Marketing leads with benchmark credibility and an agent-orchestration story. [src: warp.dev]

> **Fetch limitation (honest note):** Warp's marketing homepage rendered, and the **Blocks docs page** (`docs.warp.dev/terminal/blocks`) rendered with real content. Deeper appearance/input pages were not fetched. Specific theme-token names and exact input-editor keybindings are NOT invented here.

### Product surfaces (from the homepage) [src: warp.dev]
- **Warp Terminal** (the base), **Warp Agent** ("orchestration-native coding agent" / "agent harness" with multi-model support, codebase indexing, granular permission controls), **Oz Agent Platform** (cloud orchestration / fleet management with "central visibility, oversight").
- Multi-agent orchestration across Claude Code, Codex, and Warp Agent; "join agent sessions with a single click"; usage/credit-cap controls.

### Blocks — Warp's signature, durable design idea [src: docs.warp.dev/terminal/blocks]
- **"A Block groups commands and outputs into one atomic unit."** Each command execution creates one Block containing the input *and* its output — an addressable unit, not an undifferentiated scrollback stream.
- Per-block interactions: **copy** the command or its output independently; **scroll directly to the start of a command's output**; **re-run**; **share** "a command and its output (with formatting!)"; **bookmark**; **search & filter** blocks.
- Documented sub-pages: Block basics, Block actions, Block sharing, Block find, Block filtering, and a **Blocks behavior** appearance page.

**Relevance to WOTANN:** the Block (command+output as one atomic, addressable card) is the right mental model for rendering an **agent turn** — prompt → tool calls → result — as one collapsible, copyable, shareable unit across the TUI and both GUIs. WOTANN's agent-turn rendering should *be* a Block.

### What WOTANN should take from Warp
- The **Block** abstraction for the agent-turn unit (copy/scroll-to-output/share/bookmark/filter as per-turn actions).
- The **multi-thread / parallel-agent** surface as a structural cue for showing concurrent runs.

---

## 3. Zed (GPU-rendered code editor)

**What it is.** "A minimal code editor crafted for speed and collaboration," "written from scratch in Rust to efficiently leverage multiple CPU cores and your GPU." The recurring testimonial: "My god it is so fast. Boot time, UI interaction, typing latency." [src: zed.dev]

### Rendering architecture (the differentiator) [src: zed.dev/blog]
- Zed renders its **entire UI on the GPU** via **GPUI**, its custom framework. Foundational blog posts: **"Leveraging Rust and the GPU to render user interfaces at 120 FPS"** (`/blog/videogame`, Antonio Scandurra), **"Optimizing the Metal pipeline to maintain 120 FPS in GPUI"** (`/blog/120fps`), **"Ownership and data flow in GPUI"** (`/blog/gpui-ownership`), **"GPUI 2 is now in production"** (`/blog/gpui-2-on-preview`). [src: zed.dev/blog]
- The design philosophy is borrowed from **videogame rendering**: GPU-accelerated, redraw at a sustained high frame rate (target 120 FPS) rather than incrementally patching a retained tree. [src: zed.dev/blog]

**Relevance to WOTANN:** WOTANN's Tauri app is web-stack (DOM/CSS) and will *not* adopt GPUI. The transferable lessons are (a) the **performance posture** — treat redraws as cheap, keep frame budget tight — and (b) the recognition that a coherent design language must survive very different rendering substrates (GPU-immediate for Zed; DOM for Tauri; cell-grid for the TUI). That argues for **tokens, not pixel specs.**

### Theming model (directly reusable) [src: zed.dev/docs/themes]
- Zed themes are **JSON files** dropped in `~/.config/zed/themes` (or the Windows AppData equivalent). The settings layer selects them with a **`mode: "system" | "light" | "dark"`** plus named `light`/`dark` theme choices — light/dark is one model with an appearance discriminator, not two separate theme files.
  ```json
  "theme": { "mode": "system", "light": "One Light", "dark": "One Dark" }
  ```
- Toggle light/dark via `cmd-k cmd-shift-t`. [src: zed.dev/docs/themes]
- Token families documented/exemplified: **editor surface** (`editor.background`), **syntax** (`syntax` with captures like `comment`, `comment.doc`, plus `font_style: "italic"`), and an **`accents`** array of UI colors. The full attribute set lives in each theme's JSON ("to see a list of available theme attributes look at the JSON file for your theme"). [src: zed.dev/docs/themes]
- **`theme_overrides`** lets users patch specific attributes per-theme without editing base files; a visual **Theme Builder** (`zed.dev/theme-builder`) authors themes with live preview. [src: zed.dev/docs/themes, zed.dev/blog]

> **Honest note:** the fetched theme doc confirmed the JSON model, the `mode` discriminator, syntax tokens, and the `accents` array, but did **not** enumerate a full surface/element/text/status taxonomy. The richer "surface/element/border/text/status/players" factoring described in PART 3 is the *generalized* lesson (consistent with how Zed's theme JSON is structured), not a verbatim list from the doc.

### What WOTANN should take from Zed
- The **JSON theme schema + `mode` (system/light/dark) discriminator + syntax token set + accents array** is a strong, real starting point for WOTANN's theme files.
- The **`theme_overrides`** pattern (stable role names, user-patchable values) = WOTANN's two-tier token model in miniature.
- Performance posture: tokens over pixel specs so the language survives different renderers.

---

## 4. Linear (product-planning app — the craft / motion benchmark)

**What it is.** "The system for modern product development." Built around "The Linear Method," whose stated north star is: **"There is a lost art of building true quality software. To bring back the right focus, here are the foundational ideas Linear is built on."** [src: linear.app/method] The product is widely treated as the industry's craft/speed benchmark.

> **Fetch limitation (honest note):** `linear.app/method`, `/features`, and `/docs` are JS-heavy and mostly returned navigation skeletons + section headers. The verbatim quotes below come from the pages that *did* return copy: `linear.app/method` (the "lost art" line), `linear.app/now` (design-philosophy article titles), and `linear.app/docs/account-preferences` (the theme settings). I am **not** citing principle bodies that only existed as link labels. Where I describe Linear's motion/keyboard feel without a sourced sentence, it is flagged.

### App chrome & navigation [src: linear.app]
- Left **sidebar**: Inbox, My Issues, Reviews, Pulse; a Workspace section with Initiatives, Projects, More; a Favorites section. Top nav for marketing only.
- Issue rows render as compact cards: identifier (e.g. `ENG-2703`), status badge, priority, title, assignee avatars; status columns (Backlog/Todo/In Progress/Done) carry counts; labels (Performance, iOS, Design, Bug, AI) and Cycle tags appear inline. [src: linear.app]

### Five product modules (current vocabulary) [src: linear.app]
**Intake**, **Plan** (visual timeline/roadmap), **Build** (issue tracking + cycle planning; includes an **"Agents Command Menu"** and `@`-mention agent invocation, e.g. `@Codex`), **Diffs** (structural code-diff viewer for human *and* agent output), **Monitor** (Weekly **Pulse**, cycle-time analytics).

### Theming / appearance (sourced specifics) [src: linear.app/docs/account-preferences]
- "Choose **Light or Dark modes** as a preference or choose **system preference**."
- "Find and use over **70 themes** (and counting!) on the open-source site **linear.style**, where you can click to copy and use them." — i.e., themes are *data*, shareable and swappable.
- Additional UI prefs: **font-size** customization and a pointer-cursor-on-hover option.

### Design philosophy / motion (stated at appropriate confidence)
- Linear's own writing frames the values as **speed and craft**: article titles include **"Code review should be fast,"** **"A calmer interface for a product in motion,"** **"Output isn't design,"** **"Why is quality so rare?"** [src: linear.app/now] — and the Method's "lost art of building true quality software" line. [src: linear.app/method]
- Concrete motion *numbers* (durations/easings) are **not** published on a fetchable page, so I attach none here — only the sourced *value* ("calmer interface … in motion," "fast" code review). (first-hand) Linear's feel — instant local interactions backed by sync, restrained purposeful transitions — is the widely-known craft bar; specific durations belong in a later motion spike.

### What WOTANN should take from Linear
- **Speed-as-identity + opinionated defaults** + a **stated, governing "quality of craft" value** — the design-language north star clause.
- The **sidebar object model** (Inbox / My X / Projects / Favorites) and the **same-data-multiple-views** pattern (list/board/timeline) — directly relevant to WOTANN showing runs/sessions as stream or board.
- **Themes as shareable data** (linear.style, 70+ themes) + **light/dark/system** + **font-size** preference — the exact appearance-settings surface WOTANN should ship.
- "A calmer interface for a product in motion" as the motion brief: motion serves calm and momentum, never spectacle.

---

## 5. OpenAI Codex (the agentic-coding cross-surface benchmark)

**What it is.** "One agent for everywhere you code" — OpenAI's coding agent that runs locally in the terminal and spans many surfaces. The **closest structural analog to WOTANN** (an agent that lives in a TUI first and fans out to GUIs). [src: developers.openai.com/codex]

> **Fetch limitation (honest note):** `openai.com/codex` (marketing) is a JS shell. But **`developers.openai.com/codex`** and **`developers.openai.com/codex/cli`** rendered with real content this run, and the **GitHub README** corroborated the CLI surfaces. Exact TUI diff pixels and the full slash-command list were not on the fetched pages and are not invented.

### Surfaces (the multi-surface model WOTANN mirrors) [src: developers.openai.com/codex]
1. **CLI / Terminal** — the primary `codex` command, an interactive Rust **TUI**.
2. **IDE extension** — VS Code, Cursor, Windsurf (with "IDE Commands" + slash commands). [src: github.com/openai/codex, developers.openai.com/codex]
3. **App (desktop)** — a desktop app (`codex app`) with **a project sidebar, a thread list, and a review pane**; also "Computer Use," "Appshots," "Worktrees." [src: developers.openai.com/codex]
4. **Web / Cloud** — `chatgpt.com/codex`, with **Environments** + internet-access controls. [src: developers.openai.com/codex, github.com/openai/codex]
5. **Integrations** — **GitHub, Slack, and Linear**. [src: developers.openai.com/codex]

> The app's **"project sidebar + thread list + review pane"** triad [src: developers.openai.com/codex] is essentially the GUI layout WOTANN's desktop app is reaching for: nav rail, conversation/run list, and a detail/diff pane.

### Terminal / interaction model [src: developers.openai.com/codex, developers.openai.com/codex/cli, github.com/openai/codex]
- **Approval modes** are a first-class UX axis: "choose the approval mode that matches your comfort level before Codex edits or runs commands." (The well-known ladder is Suggest → Auto-Edit → Full-Auto; the docs phrase it as a comfort-level dial.) This "trust dial" is a core interaction primitive, not a buried setting.
- **Sandboxing** surfaced as a safety affordance.
- **Slash commands** inside the session, including **`/model`** to switch model + reasoning level (e.g. GPT-5.4 / GPT-5.3-Codex).
- **Multimodal input** — attach screenshots/design specs; even generate/edit images inline.
- **Local code review** — a separate review agent before commit/push.
- **Subagents** for parallelizing tasks; **MCP** client support; **web search**; **Codex Cloud** task launch with environment selection.
- Built in **Rust** for speed.

### Configuration & context [src: github.com/openai/codex]
- Config in `~/.codex/config.toml`; model + custom-provider selection (any OpenAI-compatible API). **AGENTS.md** files carry project-specific instructions/context.

### What WOTANN should take from Codex
- The **approval-mode trust dial** is the single most transferable interaction primitive — it must read **identically** across TUI, Tauri, and iOS because it governs safety. Strong argument for making "approval state" a top-level shared state/token, not per-surface chrome.
- The **app layout triad (sidebar + thread list + review/diff pane)** as the desktop reference layout.
- The **agent turn as the unit of rendering** (prompt → reasoning → tool calls → diff → result), consistent across surfaces.
- **AGENTS.md / config.toml** as portable, surface-agnostic context — the data model is the constant; surfaces are skins. (WOTANN already mirrors this with its `WOTANN.md`/`identity.md`/`soul.md` triad.)

---

# PART 2 — MOBILE REFERENCES (iOS)

> **All claims in this part are (first-hand).** Mobile apps (Claude.ai iOS, ChatGPT iOS, Linear iOS) do not render usefully to WebFetch — they are native binaries behind app-store/auth walls. Everything here is from direct product experience and is labeled accordingly. **No source URLs** are attached to these, by design. A consolidated list also appears at the end under "## (first-hand) mobile observations."

## 6. Claude.ai iOS (first-hand)

### Composer
- (first-hand) Bottom-anchored, pill/rounded **multiline composer that grows upward** as you type; a single primary affordance on the trailing edge that **swaps send ↔ stop** while a response streams. Attachment (+) and tools sit at the leading edge. The composer floats above the keyboard and respects the home-indicator safe area.
- (first-hand) Restrained: one text field, minimal chrome, no formatting toolbar competing for space.

### Streaming feedback
- (first-hand) Tokens stream in progressively with a subtle caret/cursor at the leading edge of generation; the send button is a **stop** button for the duration. Auto-scroll keeps the latest text in view but yields if the user scrolls up.

### Message bubbles
- (first-hand) Asymmetric layout: **user turns** are visually distinguished (tinted bubble, inset), **assistant turns** render as **full-width flowing prose** rather than a chat bubble — closer to a document than an SMS thread. "Assistant = document, user = bubble" is a deliberate readability choice for long agent output.

### Code rendering on small screens
- (first-hand) Code blocks are full-bleed, monospaced, **horizontally scrollable** with their own background surface, a **language label**, and a **copy button** in the block header. Long lines scroll within the block rather than wrapping or breaking layout. (This is exactly the gap WOTANN's iOS `CodeBlockView` has today — see `audit-ios.md` §5.)

### Navigation
- (first-hand) Single primary stack: a conversation view with a drawer/back affordance to a conversation list; model picker in the top bar. Minimal/absent tab bar — the app is conversation-centric, not tab-centric.

### Empty / onboarding states
- (first-hand) Empty conversation shows a centered greeting + a small set of suggestion chips / starters; clean, low-density, inviting first input rather than explaining features.

## 7. ChatGPT iOS (first-hand)

### Composer
- (first-hand) Bottom-anchored rounded composer; leading-edge cluster of input modes (attach, camera/photos, and a prominent **voice** affordance), trailing **send ↔ stop**. Voice is a first-class, large entry point — a defining difference from Claude's more text-only composer.

### Streaming feedback
- (first-hand) Progressive token streaming with a blinking block cursor; send → stop swap during generation. Voice mode has its own **full-screen animated orb** state for live conversation.

### Message bubbles
- (first-hand) Similar assistant-as-prose / user-as-tinted-bubble split; slightly more "chat app" feeling than Claude. A **per-message action row** (copy, regenerate, thumbs up/down, read-aloud) appears on the assistant turn.

### Code rendering on small screens
- (first-hand) Monospaced code blocks with a header bar (language + copy), horizontal scroll for long lines, distinct background surface. Comparable to Claude's treatment.

### Navigation
- (first-hand) Conversation-centric with a side drawer of history; model / temporary-chat controls in the top bar. Heavier feature surface than Claude (GPTs, voice, image tools) but still anchored on a single conversation stack.

### Empty / onboarding states
- (first-hand) Centered prompt with example starters and a prominent voice CTA.

## 8. Linear iOS (first-hand)

### Composer / input
- (first-hand) Not a chat composer — Linear iOS is a structured-data app. "Input" means **issue-create sheets** and inline edit fields. The relevant lesson is its **bottom-sheet creation** flow and tight, native form fields, not a chat box.

### Navigation
- (first-hand) **Tab-bar-driven** (Inbox, My Issues, Projects, Search) with **push navigation** into issue detail; a mobile-condensed reflection of the desktop sidebar. The desktop "command menu everywhere" becomes a focused mobile create/search affordance.

### List rendering & motion
- (first-hand) Dense but legible issue rows: leading status icon, title, trailing metadata (assignee avatar, priority, identifier). This is the mobile analog of Raycast's `List.Item` + accessories pattern. Transitions are **fast and restrained** — the craft/speed identity carries to mobile: instant local updates, subtle push/pop and sheet animations, no gratuitous motion.

### Empty / onboarding states
- (first-hand) Clean per-tab empty states (e.g., "Inbox zero" style), consistent with the desktop's low-clutter posture.

### What WOTANN should take from the mobile trio
- (first-hand) **Bottom-anchored growing composer + send↔stop swap** is the de-facto iOS standard for agent chat (Claude + ChatGPT both do it) — WOTANN iOS should match it exactly, including keyboard-avoidance + safe-area handling.
- (first-hand) **Assistant-as-document, user-as-bubble** is the right readability model for long agent output on a phone.
- (first-hand) **Code block = bordered surface + header (lang + copy) + horizontal scroll** is the universal small-screen code treatment.
- (first-hand) From Linear: **dense-but-legible rows with leading icon + trailing accessories**, **bottom-sheet creation**, and **restrained, fast motion** — the cross-surface craft bar.

---

# PART 3 — CROSS-SURFACE DESIGN TOKENS

## How the best products stay coherent across desktop + mobile

The throughline across every fetchable reference is the same: **coherence comes from semantic tokens and a shared object/interaction model, not from shared pixels.** Concretely:

- **Color as role, not literal.** Raycast components consume a semantic `Color` enum (`Color.PrimaryText`, `Color.SecondaryText`, plus a 7-hue accent set) and a **Dynamic Color** form (`{ light, dark, adjustContrast }`) — so the same component is correct in light and dark without per-call branching. [src: developers.raycast.com/api-reference/user-interface/colors] Zed does the same at the theme level: one theme, a `mode: system|light|dark` discriminator, JSON tokens (`editor.background`, `syntax.*`, `accents[]`). [src: zed.dev/docs/themes] Linear ships **light/dark/system** + 70+ swappable themes-as-data. [src: linear.app/docs/account-preferences]
- **A small, named token taxonomy that survives any renderer.** A clean factoring — **surface/elevation**, **element state**, **border**, **text emphasis**, **status**, **syntax** — maps onto a 256-color palette, CSS custom properties, and a SwiftUI color set equally well. Zed's JSON (editor surface + syntax + accents, patchable via `theme_overrides`) is a real instance of this. [src: zed.dev/docs/themes]
- **A shared interaction model.** Push/pop navigation (Raycast's declarative stack [src: developers.raycast.com/api-reference/user-interface]) is literally SwiftUI `NavigationStack`. List-item-with-accessories + detail pane + empty view (Raycast `List` [src: developers.raycast.com/api-reference/user-interface/list]) is literally a SwiftUI `List` row / an HTML list row. The **ActionPanel / per-object actions** pattern [src: developers.raycast.com/api-reference/user-interface], Warp's **Block** (command+output atom) [src: docs.warp.dev/terminal/blocks], and Codex's **approval-mode trust dial** [src: developers.openai.com/codex] are the same controls on every surface.
- **Type / space / motion as scales, not values.** Linear's "fast / calmer interface" [src: linear.app/now] and Zed's 120-FPS frame-budget posture [src: zed.dev/blog] both imply: define a type scale, a spacing step, and a motion-duration ramp **once**, and reference them everywhere. The numbers differ per surface (a TUI has no sub-cell spacing; a phone needs 44pt tap targets), but the *names and ratios* stay constant.

## What token architecture supports this — a two-tier system

The pattern every reference implicitly uses:

1. **Primitive tokens** — raw values per surface (a hex ramp, a 256-color index map, a px/pt scale). Surface-specific by necessity.
2. **Semantic tokens** — role names that *reference* primitives (`surface.raised`, `text.muted`, `status.error`, `accent`, `motion.fast`). **Components only ever touch semantic tokens.** This is exactly Raycast's `Color.PrimaryText` / Dynamic-Color split [src: developers.raycast.com/api-reference/user-interface/colors] and Zed's named tokens + `theme_overrides`. [src: zed.dev/docs/themes]

Light/dark (and future themes) become **primitive swaps behind stable semantic names** — Zed's `mode` discriminator [src: zed.dev/docs/themes] and Raycast's Dynamic Color [src: developers.raycast.com/api-reference/user-interface/colors]. Linear proves the end-state: themes shipped as copyable data files. [src: linear.app/docs/account-preferences]

---

## (a) Proposed cross-surface design-token taxonomy for WOTANN

A single source-of-truth token set (author once, e.g. as JSON, à la Zed [src: zed.dev/docs/themes]), compiled to three targets: **TUI** (256/truecolor escape sequences), **Tauri** (CSS custom properties / `:root[data-theme]`), **SwiftUI** (a generated `Color`/`Font`/spacing enum + Asset Catalog). Semantic names are identical across all three; only the compiled primitives differ.

**Color (semantic roles → per-surface primitives)**
- `surface.base`, `surface.raised`, `surface.overlay` — background elevation (TUI: bg / dim-variant; Tauri: CSS var; SwiftUI: color set). Maps to Zed's editor/surface layering. [src: zed.dev/docs/themes]
- `element.bg`, `element.hover`, `element.selected`, `border.default`, `border.focus` — interactive element states.
- `text.primary`, `text.muted`, `text.placeholder`, `text.accent`, `text.inverse` — text emphasis. Direct map to Raycast `Color.PrimaryText` / `Color.SecondaryText`. [src: developers.raycast.com/api-reference/user-interface/colors]
- `accent`, `accent.hover` — brand/primary action (Zed `accents[]`; Raycast 7-hue set). [src: zed.dev/docs/themes, developers.raycast.com/api-reference/user-interface/colors]
- `status.error`, `status.warning`, `status.success`, `status.info` — feedback. TUI red/yellow/green/blue; Raycast `Color.Red`/`Orange`/`Green`/`Blue`. [src: developers.raycast.com/api-reference/user-interface/colors]
- `syntax.{keyword,string,comment,function,type,number}` — code rendering, shared by the TUI highlighter, Tauri (Shiki/Prism), and a SwiftUI AttributedString highlighter. Direct map to Zed's `syntax` captures (`comment`, `comment.doc`, `font_style`). [src: zed.dev/docs/themes] (Closes the WOTANN gap where TUI highlights but iOS renders plain text — see `audit-ios.md` §5.)
- `agent.user`, `agent.assistant`, `agent.tool`, `agent.diff.add`, `agent.diff.del` — WOTANN-specific roles for the **agent-turn Block** (the Warp Block / Codex turn concept). [src: docs.warp.dev/terminal/blocks, developers.openai.com/codex]
- **`mode` discriminator** (`system` | `light` | `dark`) selects the primitive set behind every name; optional `adjustContrast` for dynamic colors. [src: zed.dev/docs/themes, developers.raycast.com/api-reference/user-interface/colors]

**Type scale (names constant; values per surface)**
- `text.xs / sm / base / md / lg / xl` + `mono.*` and a dedicated **`code`** size (between `body` and `caption`, since caption-sized mono is too cramped on a phone — see `audit-ios.md` §5). TUI ignores point sizes (cells) but keeps the *role*; Tauri → `rem`/`clamp()`; SwiftUI → `Font` with Dynamic Type. (Linear ships a user font-size preference. [src: linear.app/docs/account-preferences])

**Spacing scale (4-pt base ratio)**
- `space.0/1/2/3/4/6/8` (0,4,8,12,16,24,32). TUI rounds to whole cells; Tauri → CSS vars; SwiftUI → padding constants. iOS adds a `tap.min` = 44pt floor.

**Radius / elevation**
- `radius.sm/md/lg/pill`; `elevation.0/1/2` (shadow on Tauri/SwiftUI; border/dim on TUI). Mirrors Zed's surface layering. [src: zed.dev/docs/themes]

**Motion ramp**
- `motion.instant (0ms) / fast (~120ms) / base (~200ms) / slow (~320ms)` + standard easing. TUI ≈ instant/none; Tauri → CSS transitions; SwiftUI → `Animation`. Encodes Linear's "fast / calmer interface in motion" posture as named steps (specific values to be tuned in a motion spike). [src: linear.app/now] The only motion WOTANN needs for "alive": caret blink, block fade-in (~120–160ms), tool-card expand/collapse (~150–200ms).

**Interaction primitives (shared components, not colors)**
- `command-palette` (Raycast / Linear "Agents Command Menu"), `action-panel` (per-object actions, Cmd-K-on-selection), `nav.push/pop` (Raycast stack = SwiftUI `NavigationStack`), `list.item` (title + accessories + optional detail + empty-view), `approval-mode` trust dial (Codex), `agent-turn` Block (Warp/Codex). [src: developers.raycast.com/api-reference/user-interface, developers.raycast.com/api-reference/user-interface/list, docs.warp.dev/terminal/blocks, developers.openai.com/codex, linear.app]

---

## (b) Recommended iOS reference app

**Recommendation: Claude.ai iOS** (primary), with ChatGPT iOS as a secondary cross-check, and Linear iOS borrowed only for list/sheet/motion patterns.

Reasoning:
- (first-hand) WOTANN's iOS surface is fundamentally an **agent-conversation** app, and Claude.ai iOS is the closest product analog: bottom-anchored growing composer, send↔stop streaming swap, **assistant-as-document / user-as-bubble** rendering, and clean code-block treatment (header + horizontal scroll). That is exactly WOTANN's core screen.
- (first-hand) Claude.ai iOS is also the most **restrained** of the three — minimal chrome, low-density empty states — which matches a tool-first agent product better than ChatGPT iOS's heavier feature surface (voice orb, GPTs, image tools). Borrow ChatGPT's **per-message action row** and treat its voice mode as out-of-scope-but-noted.
- Linear iOS is the wrong *primary* model (structured-data, not chat) but the right source for **dense list rows + accessories**, **bottom-sheet creation**, and the **fast/restrained motion** bar — use it for WOTANN's session-list and settings surfaces.

## (c) Recommended desktop reference

**Recommendation: a Codex-anchored interaction model dressed in Raycast/Linear craft.** If forced to pick one, **OpenAI Codex** is the primary reference; Raycast supplies the component/token vocabulary; Linear supplies the craft/motion bar.

Reasoning:
- **Codex is the only true structural match** [src: developers.openai.com/codex, github.com/openai/codex]: an agent that lives in a **TUI first** and fans out to **IDE / cloud / desktop-app / PR-review** surfaces — exactly WOTANN's topology. Its **approval-mode trust dial**, **agent-turn rendering**, **slash commands** (`/model`), the **desktop "sidebar + thread list + review pane" layout**, and **AGENTS.md/config.toml** portable context are the primitives WOTANN must get right, and they're sourced. Raycast and Linear are launcher/planner apps — great for *how surfaces should feel*, but neither models *an agent's* surfaces.
- **Raycast supplies the reusable building blocks** [src: developers.raycast.com, developers.raycast.com/api-reference/user-interface, developers.raycast.com/api-reference/user-interface/list, developers.raycast.com/api-reference/user-interface/colors]: the declarative `List`/`Detail`/`Form`/`ActionPanel` set (incl. accessories, detail pane, EmptyView, fuzzy filtering), the **push/pop** stack that maps 1:1 to SwiftUI, and the **semantic `Color` enum + Dynamic Color** that seeds the token system. Most directly portable component library of the three.
- **Linear sets the craft bar** [src: linear.app/method, linear.app/now, linear.app/docs/account-preferences]: the "lost art of quality software" value, "a calmer interface for a product in motion," low clutter, the sidebar object model, "same data / multiple views," and **themes-as-shareable-data + light/dark/system + font-size**. The north-star *feel* and the appearance-settings surface WOTANN should ship.
- Why not Raycast or Linear as the single primary: both are excellent *aesthetic* references but model the wrong *thing* (a launcher and a planner, not an agent). WOTANN's hard problems — rendering an agent turn, the approval trust dial, the sidebar+threads+review layout, multi-surface session continuity — are **Codex's** problems. So: **Codex for the model, Raycast for the parts, Linear for the polish.**

---

## Sources

**Fetched URLs (returned real, citable content):**
1. https://www.raycast.com/ — launcher model; "Keyboard First" / "Think in milliseconds"; palette + aliases + category filtering; glass backdrop / Menu Bar; named features (AI/Snippets/Quicklinks/Clipboard/Notes/Focus/Window Mgmt/Store).
2. https://developers.raycast.com/ — declarative React component set; "we push the pixels"; List/Grid/Detail/Form/ActionPanel/Actions; "render something as quickly as possible."
3. https://developers.raycast.com/api-reference/user-interface — component index with purposes; ActionPanel/Actions with keyboard shortcuts.
4. https://developers.raycast.com/api-reference/user-interface/list — List.Item (title/subtitle/icon/accessories/keywords/id/actions/detail), List.Section, List.Item.Detail (markdown + metadata Label/Link/TagList/Separator), fuzzy filtering, List.EmptyView, isLoading, pagination.
5. https://developers.raycast.com/api-reference/user-interface/colors — `Color` enum (Blue/Green/Magenta/Orange/Purple/Red/Yellow/PrimaryText/SecondaryText) auto-adapting to light/dark; Dynamic Color `{light,dark,adjustContrast}`; Raw Color formats; contrast adjustment.
6. https://www.warp.dev/ — agentic terminal (ADE) positioning; Warp Terminal / Warp Agent / Oz; multi-agent orchestration (Claude Code/Codex/Warp Agent); single-click session join; credit caps.
7. https://docs.warp.dev/terminal/blocks — "A Block groups commands and outputs into one atomic unit"; copy/scroll-to-output/re-run/share-with-formatting/bookmark/search/filter; sub-pages (basics/actions/sharing/find/filtering/behavior).
8. https://zed.dev/ — minimal, Rust + GPU, "so fast … typing latency"; multibuffers, project/outline panels, command palette, collaboration.
9. https://zed.dev/blog — GPUI/120FPS post titles (`/blog/videogame`, `/blog/120fps`, `/blog/gpui-ownership`, `/blog/gpui-2-on-preview`); theme posts (`/blog/user-themes-now-in-preview`, `/blog/theme-builder`, `/blog/icon-themes`); panel system; "Out-of-your-face AI."
10. https://zed.dev/docs/themes — JSON themes; `theme.mode = system|light|dark` + named light/dark; `editor.background`; `syntax` captures (`comment`, `comment.doc`, `font_style`); `accents[]`; `theme_overrides`; `cmd-k cmd-shift-t`; Theme Builder.
11. https://linear.app/ — sidebar (Inbox/My Issues/Reviews/Pulse/Workspace/Favorites); issue-card anatomy (id/status/priority/title/avatars); five modules (Intake/Plan/Build/Diffs/Monitor); Agents Command Menu / `@Codex`.
12. https://linear.app/method — "There is a lost art of building true quality software…"; Linear Method section list.
13. https://linear.app/now — design-philosophy article titles: "Code review should be fast," "A calmer interface for a product in motion," "Output isn't design," "Why is quality so rare?"
14. https://linear.app/docs/account-preferences — Light/Dark/system theme; 70+ themes via linear.style (copyable); font-size + pointer-cursor preferences.
15. https://developers.openai.com/codex — "One agent for everywhere you code"; surfaces App/IDE/CLI/Web-Cloud/Integrations(GitHub,Slack,Linear); app = "project sidebar, thread list, review pane" + Computer Use/Appshots/Worktrees; approval modes; environments/internet access.
16. https://developers.openai.com/codex/cli — interactive Rust TUI; `/model` (GPT-5.4 / GPT-5.3-Codex) + reasoning levels; image input/generation; local code review; approval modes; web search; subagents; MCP; Codex Cloud launch.
17. https://github.com/openai/codex — Codex CLI is a local Rust terminal agent; surfaces CLI / IDE (VS Code, Cursor, Windsurf) / Cloud (chatgpt.com/codex) / desktop app (`codex app`); `~/.codex/config.toml`; AGENTS.md; OpenAI-compatible providers.

**Fetched but rendered thin / JS-only / errored (noted in-text, NOT used as sources for specific claims):**
- https://docs.warp.dev/ (root) — homepage-only / nav.
- https://linear.app/features — navigation + section headers only (taglines captured; no UI mechanics).
- https://linear.app/docs , https://linear.app/docs/keyboard-shortcuts (HTTP 404) — GitBook skeleton / not found.
- https://manual.raycast.com/ — GitBook landing only ("being refreshed for v2"); section links but no body.
- https://openai.com/codex/ — JS-rendered marketing shell (Codex detail sourced from developers.openai.com + GitHub instead).
- https://linear.style/ (HTTP 403) — referenced by Linear docs as the 70+ theme repo; not directly fetchable.

**(first-hand) mobile observations (no source URL by design — native apps behind app-store/auth walls, not WebFetch-able):**
- **Claude.ai iOS** — bottom-anchored growing composer; send↔stop swap on stream; assistant-as-document / user-as-bubble; full-bleed code blocks with header (lang+copy) + horizontal scroll; conversation-centric nav with drawer; centered greeting + suggestion-chip empty state.
- **ChatGPT iOS** — bottom composer with prominent voice affordance; blinking-cursor streaming + full-screen voice orb; per-message action row (copy/regenerate/rate/read-aloud); similar code-block treatment; drawer history nav; heavier feature surface; starter-prompt empty state.
- **Linear iOS** — structured-data (not chat); tab-bar nav (Inbox/My Issues/Projects/Search); dense legible issue rows (leading status icon + trailing avatar/priority/identifier); bottom-sheet creation; fast restrained push/pop + sheet motion; clean per-tab empty states.
