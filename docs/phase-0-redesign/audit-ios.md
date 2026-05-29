# WOTANN iOS App — Current-State Audit (Phase 0 Redesign)

**Audit date:** 2026-05-28
**Scope:** Code audit only (no runtime, no web). Every code claim is cited as `file:line` relative to repo root `/Users/gabrielvuksani/Desktop/agent-harness/wotann/`.
**Method:** Full reads of the entry point, AppState, ChatViewModel, the entire DesignSystem dir, and the primary Chat + Home surfaces; representative sampling of 6+ other view dirs; grep-verified directory enumeration of all 47 view dirs + 5 sibling targets.
**Confidence:** Claims without a citation are inference (flagged as such). Items I could not verify are marked `UNKNOWN - could not verify`.

> NOTE TO READER: during this audit, one batch of tool results contained a prompt-injection attempt (a fabricated "system" block + a fake stale rendering of this file). It was ignored. All findings below are grounded in real file reads/greps and were re-verified after the injection was detected; several early-draft claims were corrected against authoritative greps (see "Corrections applied" note at end).

---

## 0. TL;DR

WOTANN iOS is a **broad, feature-rich companion app** ("The All-Father's Companion … connects to your desktop WOTANN instance via encrypted WebSocket," `ios/WOTANN/WOTANNApp.swift:6-7`) with a **genuinely strong, cross-platform-shared design-token foundation**, a **capable and fairly complete chat surface** (streaming, multimodal composer, markdown, code highlighting, tool-use/artifact rendering), but a **massively over-scoped information architecture**: 47 view directories, many single-file scaffolds with heavy conceptual overlap, surfaced through only 4 tabs. The token system is well-built but applied through a *legacy shim* whose brand accent (Apple-blue) has drifted off the canonical cross-platform accent (cyan). Polish trails Claude.ai/ChatGPT/Linear mostly on message-row craft, type rhythm, and surface cohesion — not on raw capability. **Recommendation: consolidate the IA hard, then unify the brand accent** (see §8/§9).

---

## 1. App Structure & Information Architecture

### 1.1 Entry point & root composition
- `@main struct WOTANNApp: App` at `WOTANNApp.swift:8-9`, with a `@UIApplicationDelegateAdaptor(WOTANNAppDelegate.self)` (`:15`) bridging APNs/PushKit callbacks SwiftUI doesn't surface (`WOTANNAppDelegate` `:1061-1110`).
- App-level state objects: `@StateObject AppState` (`:17`), `@StateObject ConnectionManager` (`:18`), `@State BiometricAuth` (`:30`), `@StateObject ContinuityCameraService` (`:50`), `@StateObject OnDeviceModelService` (`:55`). This is a **remote-control companion**, not a standalone chat client.
- Root gate (`WOTANNApp.swift:62-167`): `LockedView` (biometric) → `ContentView` (if onboarded) → `OnboardingView`. `ContentView` (`:519-605`) adds a second gate: `PairingView` (not paired) → `DaemonOfflineView` (paired but daemon unreachable) → `MainShell` (`:524-533`). So up to **5 gates** (lock → onboarding → pair → daemon-online → shell) precede content. **Strength:** robust connectivity/offline handling. **Weakness:** heavy launch funnel for a phone app.

### 1.2 Tab bar — live shell vs orphaned legacy
- The **live** root is `MainShell` (`Views/Shell/MainShell.swift:20-208`): a 4-tab `TabView` bound through `tabBinding` to `appState.activeTab` (`:43, :269-280`):
  - tag 0 **Home** → `HomeView` — SF Symbol `circle.grid.2x2.fill` (`:44-48`)
  - tag 1 **Chat** → `ConversationListView` — `bubble.left.fill` (`:50-54`)
  - tag 2 **Work** → `WorkView` — `hammer.fill`, badged with active-agent count (`:56-61`)
  - tag 3 **You** → `SettingsView` — `person.crop.circle.fill` (`:63-67`)
- A `FloatingAsk` button is pinned above the tab bar (`:94-101`); the shell also hosts cross-cutting overlays above the TabView: `HandoffView` banner (`:173`), `ApprovalSheetView` (`:181`), a `ConnectionHealthBanner` (`:185-193`), plus deep-link-driven sheets for Approvals/Login/SelfImprove/WritingTools (`:117-167`, `:288-343`). Tab-bar chrome uses `.ultraThinMaterial` + a forward-compatible `wLiquidGlass` iOS-26 path (`:81-92`).
- A **legacy** `MainTabView` (`WOTANNApp.swift:610-652`) still ships in the entry file: a **5-tab** layout (Home/Chat/Agents/Compare/More) with *different* destinations (DashboardView, AgentListView, ArenaView, SettingsView) and *different* SF Symbols. `ContentView` mounts `MainShell`, not `MainTabView`, so `MainTabView` is **orphaned dead code** (≈42 lines) — and `MainShell`'s own header comment (`:13-19`) still references the older five-tab map. **Weakness:** two divergent IA definitions in-tree; the live tab labels/symbols even disagree with `MainShell`'s own doc-comment ("Home · Chat · Work · You" but ships `circle.grid.2x2.fill`, etc.).

### 1.3 The 47 view directories
`ls Views/` returns **47 directories**: Agents, Approvals, Arena, Auth, Autopilot, Build, Channels, Chat, Components, Conversations, Cost, Council, Creations, CrossDevice, Dashboard, Diagnostics, Dispatch, DocReader, Editor, Episodes, Exploit, Files, Git, Handoff, Home, Input, Intelligence, Meet, Memory, MorningBriefing, Onboarding, OnDeviceAI, Operations, Pairing, Playground, PromptLibrary, Recipes, RemoteDesktop, Settings, Shell, Skills, TaskMonitor, Teams, Verifier, Voice, Work, Workflows. Total **137 Swift files under `Views/`** (210 across the whole iOS target).

**Coherence:** sprawling and over-scoped for a 4-tab companion. Conceptual overlap clusters:
- **"Run/monitor agents"** (≥10 dirs): Agents, Dispatch, Workflows, Autopilot, Operations, TaskMonitor, Teams, Council, Verifier, Arena — all variants of dispatch/observe, all behind one "Work" tab.
- **"Talk to the model"** (5 dirs): Chat, Conversations, Channels, Meet, Voice.
- **"Knowledge / IO"** (≥9 dirs): Memory, Episodes, DocReader, Files, PromptLibrary, Recipes, Skills, Intelligence, MorningBriefing, Creations.
- **"Connectivity"** (5 dirs): CrossDevice, Handoff, Pairing, RemoteDesktop, Channels.
- Many were created in one batch and not iterated since (Autopilot/Diagnostics/Dispatch/Files/Git/Playground/Workflows all dated `Apr 19 15:43-15:45` per `ls -la`); several dirs are a **single Swift file** (Dashboard, Voice, Exploit, Playground, OnDeviceAI, RemoteDesktop, MorningBriefing, DocReader, Build, Diagnostics).

**Strength:** the 4-tab top-level shape (Home/Chat/Work/You) is a sensible, conventional iOS IA. **Weakness:** the contents behind Work/You are dozens of co-equal surfaces with no obvious hierarchy.

---

## 2. Design System

### 2.1 There IS a real, cross-platform, generated token system (the app's biggest asset)
- `DesignSystem/WotannTokens.swift:1-6` header: *"AUTO-GENERATED by src/design/token-emitters/ios.ts. Source: src/design/tokens.ts. Regenerate: node scripts/generate-tokens.mjs."* The iOS tokens are **emitted from the same `src/design/tokens.ts` that feeds desktop/TUI** — a genuine shared pipeline, not iOS-only.
- The generated surface is comprehensive (`WotannTokens.swift:12-177`): **5 palettes** — Dark, Light, HighContrast, Sepia, Monochrome (`:16-124`), each with ~24 semantic slots incl. per-role message colors (`userMessage`/`assistantMessage`/`systemMessage`/`toolMessage`) and a HUD ramp; **spacing** on a 4px grid (`xs 4 … _3xl 64`, `:128-137`); **radius** (`none…round`, `:141-149`); a **type-size ladder** (`size_xs 12 … size_3xl 34` + numeric weights, `:153-166`); and **motion durations** in seconds (`instant 0.08 … deliberate 0.6`, `:170-176`).

### 2.2 The runtime API is a LEGACY SHIM with documented token drift
- `DesignSystem/Theme.swift` is explicitly a *"LEGACY SHIM (Tier A5)"* (`Theme.swift:5`) preserving the old `WTheme.*` API and delegating to `WotannTokens` where a step matches (`:5-18`).
- **Drift is pervasive and self-flagged** — ~20 `TODO(ios-tokens): …` markers where the iOS need has no canonical token, leaving hardcoded literals inside the design system:
  - `WTheme.Colors.background` dark = `Color.black` literal (`:32-36`); `surfaceAlt = Color.adaptive(light: 0xE4E4EA, dark: 0x2C2C2E)` raw hex (`:43-44`).
  - **The brand accent is off-token:** `primary = Color(hex: 0x0A84FF)` (Apple blue) with the TODO noting *"Not in current WotannTokens (cyan-led palette)"* (`:46-49`). The canonical cross-platform accent is **cyan `0x06B6D4`** (`WotannTokens.swift:22`, exposed as `Color.wotannCyan` at `Theme.swift:349`). The primary gradients also hardcode `0x0A84FF`/`0x5856D6`/`0x5AC8FA` (`:218-229`).
  - Type ladder mismatches: `titleDisplay` literal `22` ("tokens.ts lacks a size_xl == 22", `:147-148`); `footnoteStd` literal `13` (`:156-157`); `codeMono` literal `15` (`:161-162`). Spacing `xxs = 2` literal (`:173-174`); radius `xl = 20` literal (`:193-194`).
- **Net:** there are effectively two design languages — the generated cyan-led cross-platform palette vs. the iOS "Obsidian Precision: OLED-black, Apple blue primary" intent (`Theme.swift:19-21`) realized via off-token Apple-blue literals. A cross-surface redesign must pick one and push it upstream into `tokens.ts`.

### 2.3 Token application consistency (call sites are disciplined)
- `grep -rho 'WTheme\.' Views/` returns **~4080** token references; only **1** raw `Color(hex:` literal exists across all 137 view files, and raw system-color literals (`.foregroundColor(.white/.gray/...)`/`Color(red:`) number ~73 occurrences (much of that legitimate, e.g. provider-brand colors at `Theme.swift:358-377`, the gold logo at `WLogo.swift:46-58`). **Call-site discipline is strong**; the leakage is concentrated inside the token shim itself (§2.2).
- Reusable modifiers in `DesignSystem/ViewModifiers.swift` are well-formed and token-driven: `WCardModifier` (`:106-121`), `WGlassCardModifier` (`:125-138`), shimmer/pulse/slide/stagger animations all gate on `accessibilityReduceMotion` (`:186-289`), and a forward-compatible `wLiquidGlass` Liquid-Glass wrapper (`:19-81`, native `.glassEffect` on iOS 26 behind `WOTANN_HAS_LIQUID_GLASS`, `.ultraThinMaterial` fallback on iOS 18). I found no malformed modifiers in this file.

### 2.4 Motion, haptics, logo, accessibility
- Motion tokenized: `WTheme.Animation.{quick,smooth,gentle,bouncy}` → `WotannTokens.Duration.*` springs (`Theme.swift:204-209`), used at call sites (e.g. `ContentView` pairing transitions `WOTANNApp.swift:534-536`).
- Dedicated haptics (`DesignSystem/WHaptics.swift`, 5.6KB) via `HapticService.shared.trigger(...)` and `Haptics.shared.*` across chat (`ChatViewModel.swift:142,247,276,523`; `MessageRow.swift:184,190`; `CodeBlockView.swift:116-117`).
- Signature audio "sting" (`WotannStingService`, gated once-per-launch `WOTANNApp.swift:274-278`; turn-complete/error/rune cues `ChatViewModel.swift:248-254,277-279,325-327,488-490`).
- Brand mark + motif: `DesignSystem/WLogo.swift` draws the **canonical gold rune-W on navy** (`:34-109`) — a deliberate unification with the SVG/desktop/app-icon sources (`:5-32`); `DesignSystem/SignatureMotif.swift` defines a **Norse rune-flash overlay** (ᚠ Ask / ᚱ Relay / ᛉ Autopilot, `:21-115`) in cyan glass, paired with `WHaptics.rune()`.
- Accessibility scaffolding: `DesignSystem/A11y.swift` (3.3KB), `DynamicType.swift` (4KB), root Dynamic-Type clamp `.wotannDynamicType()` (`WOTANNApp.swift:79`), `font(.wotannScaled(size:))` fixed-but-scaled fonts used widely, and per-element `.accessibilityLabel/.accessibilityHint` throughout (e.g. `MessageRow.swift:79-81`, `ToolCallCapsule.swift:62-63`).

---

## 3. Chat Surface

Lives in `Views/Chat/` (15 files). It is the most-developed surface and is genuinely capable. `ChatView.swift` is 964 lines, `Composer.swift` 806 lines.

### 3.1 Message list & rendering
- `ChatView` (`Views/Chat/ChatView.swift:17-78`) wraps `ChatViewContent` (`:82-639`) and consumes cross-tab `appState.pendingDispatch` to auto-send routed prompts (`:56-77`).
- The list is `ScrollViewReader { ScrollView { LazyVStack(spacing: 14) { ForEach(conv.messages) { MessageRow(...) } } } }` (`:389-440`), with `.refreshable` pull-to-sync (`:428-430`), `.scrollContentBackground(.hidden)` over OLED black, auto-scroll-to-last on message-count change (`:432-438`), and an asymmetric insert/remove transition (`:415-418`). An empty state shows the `WLogo`, "What can I help with?", and a 2×2 quick-action grid (Build/Debug/Review/Explain) that one-taps a templated prompt (`:446-511`).
- **Message-row craft** (`MessageRow.swift:36-82`): role-asymmetric — **user** = right-aligned 20pt blue bubble, white text, capped at 320pt (`:115-127`); **assistant** = left-aligned, bubble-less `MarkdownView` (`:129-140`) with a small `sparkle` + "WOTANN" + model header (`:86-102`) and a timestamp/tokens/cost footer (`:144-172`). Long-press → `MessageContextMenu` (copy/share/rerun/rerun-compare/fork/5-emoji reactions, `:68-78`); swipe-right-to-reply with haptic + indicator (`:176-213`).
- **Strength:** ChatGPT-style asymmetric layout; copy with 2s confirmation; reply-quote gesture; full accessibility labels. **Weakness:** thin visual hierarchy — assistant identity is a 10pt `sparkle`+text (`:88-99`); footer metadata is 10pt monospaced in `textTertiary` (`:148-156`) — low contrast; no avatars, no message grouping/coalescing, no per-message timestamp grouping.

### 3.2 Streaming
- Wired via `StreamHandler` subscribed to `stream.text/done/error/tool_use/artifact`, filtered per-conversation (`ChatViewModel.swift:60-89,105-112`). Token deltas are **debounced at 300ms** (`ChatViewModel.swift:180-220` + `AppState.swift:171-220`) with an explicit flush-before-finalize so a late window can't clobber terminal content (`ChatViewModel.swift:205,258`). Thoughtful perf engineering.
- Presentation is a **single row**: while streaming with empty content, `MessageRow` shows a `StreamingView` indicator (`MessageRow.swift:131-135`). `StreamingView` (`Views/Chat/StreamingView.swift:14-40`) is a **2pt-tall "rune line"** progress bar (not three dots) — it fills horizontally with `WTheme.Colors.primary` when token-count progress is known, else auto-animates indeterminately, and ticks a soft haptic every 500ms; it is Reduce-Motion-aware. Once text arrives the row swaps to `MarkdownView` and the footer appears only when not streaming (`:54-56`). No separate floating preview row — clean.
- **Strength:** correct single-row streaming with a branded line indicator + debounce. **Weakness:** the indeterminate line is subtle; there's no token-by-token caret in the prose itself, and text lands in ~3 batched updates/sec (the 300ms debounce), which can read as "chunky" vs Claude/ChatGPT's smoother per-token stream.

### 3.3 Composer
- `Composer` (`Views/Chat/Composer.swift:21-71`) is rich: model chip + cost pill + Autopilot toggle status row (`:310-383`), optional quote card (`:387-416`), attachment thumbnail strip (`:533-616`), a growing pill text field (`TextField(axis:.vertical)`, `lineLimit(1...6)`, expands to 160pt, focus ring, `:420-461`), and an accessory row with `/` `@` `#` and "Enhance" chips + Stop (`:677-722`).
- Trailing control morphs **mic (56pt) → send arrow (32pt) → stop (red)** by state (`:618-673`). Attachments are multimodal & first-class: multi-image `PhotosPicker`, single-video picker that runs on-device `KeyframeExtractor` (`:471-516`, `:202-230`), camera sheet, per-image clear, cap of 4 with partial-success messaging (`:235-248`). Opts into Apple Intelligence Writing Tools (`:438`). Brand "Enhance" calls the daemon `enhance` RPC + shows an improvements sheet (`ChatViewModel.swift:479-518`).
- **Strength:** this is a strong, modern composer — arguably ahead of ChatGPT iOS on multimodal breadth (video keyframes). **Weakness:** the `/` `@` `#` chips are present but the model-picker/slash flows route to sheets rather than inline autocomplete; placeholder is generic ("Message WOTANN...").

### 3.4 Code-block rendering on mobile
- `CodeBlockView` (`Views/Chat/CodeBlockView.swift:9-187`): header with language pill + copy button (2s "Copied" + haptic, `:49-92`), **horizontally scrollable** monospaced body (`:96-107`) on `surface` with hairline border — correct mobile pattern (no wrapping).
- Syntax highlighting is **real regex-based** (`highlightedCode`, `:129-186`): comments (`//.*$`), strings (quote-aware), numbers (`\b\d+`), and a ~50-keyword set matched with `\b…\b` word boundaries (`:166-183`), each colored via `AttributedString`. Reasonable, though single-pass and language-agnostic (no per-language grammar, no line numbers, no wrap toggle).
- **Strength:** legible, copyable, boundary-aware highlighting. **Weakness:** below Tree-sitter/Highlightr-grade highlighting (one global keyword set; e.g. Python `def`+Swift `func` both always colored regardless of the fence's language hint).

### 3.5 Tool-use & artifact display — WIRED and rendered inline (strength)
- The transcript **does** render tool calls and artifacts. `MessageRow` renders `message.artifacts` (`MessageRow.swift:45-52`) via `ArtifactView` (`Views/Chat/ArtifactView.swift:12-96`), which renders tool-call artifacts as the expandable `ToolCallCapsule` (`ArtifactView.swift:30-31`) and code/file/text artifacts as a titled card opening `ArtifactEditorView` on tap (`:40-50`). `ToolCallCapsule` (`Views/Chat/ToolCallCapsule.swift:13-131`) shows status dot, name, duration, and expands to args/result/error monospaced blocks.
- The VM ingests `stream.tool_use`/`stream.artifact` and stores them on `message.artifacts` (`ChatViewModel.swift:78-89,213,268-288`); `MessageArtifact`/`ToolCallDisplay` are real model types (`Models/Message.swift:74`, `Models/ToolCallDisplay.swift:3`).
- **Strength:** inline tool-use + artifact rendering is present and tidy — a real differentiator for an agentic dev companion. **Weakness:** the capsule is collapsed-by-default and visually quiet; vs Claude's artifact panel it's a compact inline card, not a full side surface (acceptable on mobile).

---

## 4. Visual Language

### 4.1 Native iOS with a glass accent layer
- Dominant idiom is **native iOS**: SF Symbols everywhere (`MainShell.swift:46-65`, `MessageRow.swift:88`, `ToolCallCapsule.swift:42`), system `List`/`NavigationStack`/`TabView`, `.contextMenu`, `.refreshable`, `.swipeActions`, `PhotosPicker`, `UIActivityViewController` share sheets.
- "Glass" usage: **13 view files** call a raw system material (`ultraThinMaterial`/`regularMaterial`/`thin`/`thick`/`glassEffect`); counting the `wLiquidGlass`/`wGlassCard` token wrappers too brings it to roughly **2 dozen of 137 view files**: composer, tab bar, Home hero/StatusRibbon, FloatingAsk, Onboarding, Settings, Voice, Arena, Approvals, several Editor surfaces, etc. So glass is a *consistent accent treatment* on chrome/hero surfaces, layered over OLED-black canvases — not a full glass design language. Stated aesthetic: "Obsidian Precision: OLED-black, Apple blue primary, rounded SF Pro" (`Theme.swift:19-21`).

### 4.2 Norse motifs are scaffolded but thin in core surfaces
- The Norse signature exists (gold rune-W logo `WLogo.swift`, rune-flash overlay `SignatureMotif.swift`, audio sting `WotannStingService`) and the `WLogo` does appear on hero moments (e.g. chat empty state `ChatView.swift:449`, plus Onboarding/Pairing/About). But the *rune-flash motif overlay* and most Norse iconography are not pervasive — the everyday surfaces (message list, Work, Settings rows) read as a clean, generic dark-mode iOS app. **Implication:** the brand identity is real in DesignSystem + a few hero spots but underused across the product; a redesign should decide whether to commit Norse system-wide or lean fully native.

### 4.3 Consistency
- **Color/spacing/type are consistent** at call sites (≈4080 `WTheme.*` refs; ~1 raw hex in views). Sampled files are token-clean: `ConversationRow.swift` (token-driven, provider-accent bar `:16-26`), `MainShell`, `HomeView`, `CodeBlockView`, `ToolCallCapsule`, `MarkdownView`, `Composer` all use `WTheme.Spacing/Colors/Radius`.
- **Divergence risk is structural, not stylistic:** (a) the Apple-blue-vs-canonical-cyan brand split (§2.2); (b) breadth — 47 surfaces with shared *atoms* (`Components/`: EmptyState, ErrorBanner, ProviderBadge, CostLabel, Skeleton/Shimmer, QuickActionCard, LoadingIndicator) but no shared *page/screen* template, so headers, empty states, and spacing rhythm likely drift across the dozens of surfaces even while colors match.

---

## 5. Navigation & State Patterns; Polished vs Scaffold

### 5.1 Navigation
- **Top level:** one `TabView` (4 tabs) in `MainShell` (`:43-68`); `grep` shows **5** files use `TabView` (MainShell + orphaned MainTabView + 3 others, likely nested pickers).
- **Within tabs:** push-based — **64 files** declare a `NavigationStack` (modern iOS 16+ idiom, applied consistently). The Chat tab root `ConversationListView` is `NavigationStack { … List { ForEach … } }` (`Views/Conversations/ConversationListView.swift:45,124-154`) with `.navigationDestination(item:)` into `ChatView` (`:80-87`).
- **Conversation list is full-featured** (correcting an earlier draft error): it HAS `.searchable` (`:68`), a filter menu (All/Starred/Incognito via `ConversationListVM.FilterMode`, `:102-120`), leading swipe-to-star + trailing swipe-to-archive (`:134-150`), an empty state (`:52-59`), and a daily MorningBriefing banner (`:47-49`).
- **Deep linking** is mature & centralized: `wotann://` + Universal Links route through `handleDeepLink` (`WOTANNApp.swift:363-408`); Handoff/Spotlight via `onContinueUserActivity` (`:90-104`); Siri/Shortcuts via app-group UserDefaults drained on foreground (`:296-342`); cross-tab prompt hand-off via the `PendingDispatch` published slot (`AppState.swift:38-97,238-280`).

### 5.2 State pattern — mid-migration (Combine MVVM ↔ @Observable), no proxy smell
- The app is **mid-migration**: **30** files use Combine `ObservableObject`, **26** use the `@Observable` macro. Core state is still Combine: `AppState: ObservableObject` with ~12 `@Published` fields (`AppState.swift:52-97`), `ChatViewModel: ObservableObject` (`:7-32`), `ConnectionManager` (`@StateObject`). Newer leaf types are `@Observable` (e.g. `BiometricAuth`, `WOTANNApp.swift:28-30`).
- Pattern is classic MVVM: views own `@StateObject` view-models; `AppState`/`ConnectionManager` injected via `.environmentObject`. The chat path threads env objects **explicitly into** `ChatViewModel.init` (`ChatView.swift:23-36`) and `ConversationListView` passes them at the call site (`ConversationListView.swift:80-87`) — i.e. **no proxy-singleton workaround in the chat path** (an earlier draft claim of an `AppStateProxy.shared` smell in `ChatView` was wrong and is corrected — `grep` finds no `*Proxy.shared` state-singleton anywhere under `Views/`; the only `Proxy` matches are SwiftUI's own `GeometryProxy` in `RemoteDesktopView.swift`). The global-singleton anti-pattern is absent here.
- Mutations are immutability-styled (copy-transform-reassign, `AppState.swift:150-236`), satisfying the project's immutable-data preference.
- **Smells:** (1) two observability systems coexisting (Combine + `@Observable`) → migration debt + inconsistent re-render semantics; (2) the hand-rolled 300ms debounce on a published array (`AppState.swift:171-220`) is bespoke (a per-message `@Observable` model would obviate it).

### 5.3 Polished vs scaffold (evidence-based)
- **Polished / mature:** Chat (`Views/Chat/`, 15 files), Settings (`Views/Settings/`, 14 files — Appearance, Providers, ProviderSettings, ModelTierBadge, Notifications, Hooks, MCP, Schedule, PairedDevices, Privacy, WorkspaceTrust, HealthInsights, About, Licenses), Editor (`Views/Editor/`, 17 files — a real code editor: Runestone bridge, LSP bridge, find bar, minimap, diff gutter, completion list, hover cards, inline-AI menu), Home (sectioned dashboard), Conversations, the shared `Components/` library (12 files), and the DesignSystem.
- **Scaffold / thin (single-file dirs, batch-created):** Autopilot, Diagnostics, Dispatch, Files, Git, Playground, Workflows (all `Apr 19`), Exploit, Meet, Handoff, Creations, OnDeviceAI, RemoteDesktop, MorningBriefing, Build, DocReader, Intelligence, Dashboard, Voice — most are **1 file**.
- **Dead/orphaned:** legacy `MainTabView` (`WOTANNApp.swift:610-652`); `CrossDeviceService` was removed because "no descendant view ever read its @Published properties" (`WOTANNApp.swift:42-49`) — concrete evidence of a history of dead-instantiated surfaces. (Per project memory, "zombie-instance" checks are a recurring quality bar here.)

---

## 6. Platform Breadth (Sibling Targets)

Five sibling targets at `ios/` root (`ls -la ios/`), all with real integration on the main target (`find <target> -name '*.swift'` counts):
- **WOTANNWatch** — 3 Swift files; the iPhone↔Watch protocol is fully implemented in `PhoneWCSessionDelegate` (`WOTANNApp.swift:735-1045`): agents/cost/dispatch snapshots, subscribe/unsubscribe streaming via `updateApplicationContext`, and template dispatch over `WCSession`.
- **WOTANNWidgets** — 4 Swift files; backed by real data — `AppState` writes cost/agents/recent-conversations into the `group.com.wotann.shared` app group (`AppState.swift:560-603`).
- **WOTANNIntents** — 7 Swift files; App Intents + Siri donation (`IntentDonationService` `ChatViewModel.swift:297,592`); control-intent payloads drained on foreground (`WOTANNApp.swift:296-342`).
- **WOTANNShareExtension** — 2 Swift files; queues shares into the app group, drained at `WOTANNApp.swift:579-604` / `ContentView` `:579`.
- **WOTANNLiveActivity** — 1 Swift file; Live Activities wired to agent lifecycle via `LiveActivityManager` forwarded from `AppState.updateAgent/addAgent` (`AppState.swift:314-354`), with rehydration at launch (`WOTANNApp.swift:210-212`).
- **Maturity:** these are **genuinely integrated** (APNs `WOTANNApp.swift:1061-1110`, BGTaskScheduler `:218,265-266`, WCSession, app-group, ActivityKit), not empty stubs — a strong, broad platform footprint. Their *internal* polish is `UNKNOWN - could not verify` (not deep-read; characterized via integration points + file counts). Note the low file counts (1-7 each) suggest each is a focused, thin target rather than a deep app.

---

## 7. Polish Gap vs iOS Chat North-Stars (Claude.ai iOS / ChatGPT iOS / Linear)

| Element | Strength | Weakness | Gap |
|---|---|---|---|
| Message rows | Asymmetric layout; copy/reply/react; full a11y (`MessageRow.swift`) | No avatars/grouping; 10pt sparkle identity; low-contrast footer | **Moderate** |
| Streaming | Single-row, debounced, flush-safe (`ChatViewModel.swift:180-220`) | Batched ~3/sec reads chunky; plain dot indicator | **Moderate** |
| Composer | Multimodal (incl. video keyframes), morphing send/stop, enhance | Slash/@/# route to sheets not inline autocomplete | **Small** (ahead on multimodal) |
| Code blocks | Real regex highlight + boundaries, copy, h-scroll (`CodeBlockView.swift`) | One global keyword set; no per-language grammar/line-numbers | **Moderate** |
| Tool/artifacts | Rendered inline (`MessageRow`→`ArtifactView`→`ToolCallCapsule`) | Compact/quiet vs Claude's artifact panel (fine on mobile) | **Small** |
| List & nav | Search + filter + swipe + empty state (`ConversationListView`) | Default `List` chrome; no pinning | **Small** |
| Visual cohesion | Token-clean, OLED, native | Brand-accent split (§2.2); 47 surfaces, no page template; thin identity | **Large** |

**Linear comparison specifically:** Linear's edge is *restraint + relentless consistency* — few perfected surfaces, one accent, tight type rhythm. WOTANN is the inverse: many surfaces, an accent fork, diffuse identity. The single biggest gap to north-stars is **cohesion/restraint**, not capability.

---

## 8. Ranked Deficiency List

Ranked by impact on a cross-surface redesign (product impact × redesign leverage):

1. **CRITICAL — IA over-scope: 47 view dirs behind 4 tabs.** Dozens of single-file scaffolds with heavy overlap (≥10 "run agents", ≥9 "knowledge", 5 "chat", 5 "connectivity"). This is the dominant problem (§1.3, §5.3, §9) and the primary thing a redesign must fix.
2. **HIGH — brand/design-language split.** iOS primary is off-token Apple-blue `0x0A84FF`; canonical cross-platform accent is cyan `0x06B6D4`; `Theme.swift` is a legacy shim with ~20 `TODO(ios-tokens)` hardcoded literals (§2.2). Cross-surface visual unification is blocked until resolved upstream in `tokens.ts`.
3. **HIGH — message-row craft + visual cohesion below north-star bar.** Flat rows (no avatars/timestamps/grouping; low-contrast metadata, §3.1); no shared page template across 47 surfaces (§4.3). Most visible quality tell on the primary surface.
4. **MEDIUM — state-pattern split-brain.** 30 `ObservableObject` vs 26 `@Observable` mid-migration (§5.2) + a bespoke 300ms debounce on a published array. Adds friction and inconsistent re-render semantics to any redesign; pick one model.
5. **MEDIUM — dead/orphaned code + scaffold rot.** Orphaned legacy `MainTabView` (`WOTANNApp.swift:610-652`); ~18 single-file scaffold dirs batch-created `Apr 19` and never iterated; documented history of dead-instantiated services (`CrossDeviceService`). Cleanup precondition for a coherent redesign.

(Lower-severity polish: code highlighting is single-language/global-keyword §3.4; streaming reads chunky §3.2; no conversation pinning §5.1.)

---

## 9. Information Architecture Verdict

**Verdict: CONSOLIDATE — aggressively. Keep the 4 tabs; collapse the back rooms.**

The top-level shape (Home/Chat/Work/You, `MainShell.swift:43-68`) is correct and should stay. The problem is everything below it: 47 view directories, most single-file scaffolds with overlapping intent. Evidence it is over-scoped rather than richly-featured:
- ~18 single-file dirs; ≥7 batch-created `Apr 19 15:43-15:45` and untouched since.
- Conceptual overlap: ≥10 "run/monitor agents" surfaces and ≥9 "knowledge/IO" surfaces (§1.3).
- Documented dead-instantiated/orphaned surfaces (`CrossDeviceService` `WOTANNApp.swift:42-49`; legacy `MainTabView`).

**Recommended target shape:**
- **Home** — glanceable status + resume + live agents (keep `HomeView` sections).
- **Chat** — fold Channels/Meet/Voice in as *modes* of one surface (search/filter/tool-rendering already exist and are good).
- **Work** — ONE unified Tasks surface (list + detail) with filters (running / needs-approval / done), absorbing Agents+Dispatch+Workflows+Autopilot+Operations+TaskMonitor+Teams+Council+Verifier+Arena. Demote Exploit/Build/Git/RemoteDesktop/Playground to an "Advanced/Tools" drawer or cut.
- **You** — keep the strong Settings tree; fold Memory/Cost/CrossDevice/Handoff/Pairing in as sections (most already are).

Realistic target: **~6-10 real surfaces** (Home, Chat, Tasks list, Task detail, Settings tree, Onboarding/Pairing, Editor, + 1-2 power-user) vs today's 47 directories. The job is "monitor and steer my desktop WOTANN from my phone" (`WOTANNApp.swift:6-7`) — that does not need 47 surfaces. Consolidation also *unblocks* the cohesion/brand work (#2/#3): one page template + one accent is trivial to apply across ~8 surfaces and intractable across 47. Editor is the one heavyweight worth keeping standalone (17 files, real LSP/Runestone integration) — it is a genuine capability, not scaffold.

---

## Appendix: Coverage & corrections

**Read in full:** `WOTANNApp.swift`; `ViewModels/AppState.swift`; `ViewModels/ChatViewModel.swift`; `DesignSystem/Theme.swift`; `DesignSystem/WotannTokens.swift`; `DesignSystem/ViewModifiers.swift`; `DesignSystem/SignatureMotif.swift`; `DesignSystem/WLogo.swift`; `Views/Shell/MainShell.swift`; `Views/Home/HomeView.swift`; `Views/Chat/ChatView.swift`; `Views/Chat/MessageRow.swift`; `Views/Chat/MarkdownView.swift`; `Views/Chat/CodeBlockView.swift`; `Views/Chat/ToolCallCapsule.swift`; `Views/Chat/ArtifactView.swift`; `Views/Chat/Composer.swift`; `Views/Conversations/ConversationListView.swift`; `Views/Conversations/ConversationRow.swift`.

**Verified via grep (not full reads):** dir/file counts; `WTheme`/`Color(hex:)`/material/`NavigationStack`/`TabView`/`ObservableObject`/`@Observable`/`ToolCallCapsule`/`Proxy` usage; `ConversationListVM.FilterMode`; `Models/ToolCallDisplay.swift`, `Models/Message.swift`; sibling-target file counts. Sampled dir listings: Settings, Editor, Components, Dashboard, Voice, Agents, Work.

**`UNKNOWN - could not verify`:** internal bodies of `DesignSystem/WHaptics.swift`, `A11y.swift`, `DynamicType.swift`, `StatusShape.swift`; sibling-target source bodies (WOTANNWatch/Widgets/LiveActivity/Intents/ShareExtension) — characterized only via integration points + file counts; full bodies of the ~18 single-file scaffold dirs (Autopilot/Dispatch/Workflows/etc.) — characterized via file count + creation date, not read.

**Corrections applied during the audit** (early-draft claims falsified by authoritative greps and fixed above): (a) tool-use/artifacts ARE rendered inline — `MessageRow.swift:45-52`→`ArtifactView`→`ToolCallCapsule`, NOT unwired; (b) `ConversationListView` HAS search + filter + swipe (`:68,102-154`), NOT "no search"; (c) NO `AppStateProxy` singleton exists (env objects threaded into VM init) — the "proxy smell" claim was removed; (d) `CodeBlockView` highlighting is real regex with word boundaries (`:129-186`), NOT "fake/word-boundary bug"; (e) no malformed `View.if`/`pressEvents` modifiers in `ViewModifiers.swift` — claim removed; (f) MainShell tab labels/symbols/destinations corrected to Home/Chat/Work/You → HomeView/ConversationListView/WorkView/SettingsView; (g) glass material usage ≈24 files (not 8); NavigationStack 64 files; ObservableObject 30 / @Observable 26.
