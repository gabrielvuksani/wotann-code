/**
 * AppV3 — slim "capability-tier" TUI shell (v3 evolution of AppV2).
 *
 * See `docs/audit-2026-05-15/tui-revamp-design.md` for the full v3
 * rationale. The TL;DR:
 *
 *   - v1 (retired `App.tsx`) — the 6 000-line orchestration shell that
 *     previously owned full runtime wiring, hooks, mode cycling, agent
 *     dispatch, computer-use bindings, etc.
 *   - v2 (`AppV2.tsx`) — visual redesign of the composer frame and the
 *     "one bordered surface per visible frame" rule. Opt-in.
 *   - v3 (this file) — same visual evolution PLUS terminal-capability
 *     tiering. A single `CapabilityProfile` flows down so every leaf
 *     component knows what glyphs / borders / colour fidelity the host
 *     terminal can reliably render. v3 is now the DEFAULT.
 *
 * 2026-05-16 revamp summary:
 *   - GradientBanner no longer double-renders at narrow widths
 *     (single-row spacer-based layout — see GradientBanner.tsx).
 *   - Slash commands typed in the composer are routed through the
 *     slash router instead of echoed as user messages. `/model`,
 *     `/provider`, `/help`, `/status`, `/clear`, `/quit` are wired.
 *   - Typed-slash auto-suggest panel mounts above the composer when
 *     the draft starts with `/` (TypedSlashPanel).
 *   - Slash results render as a SystemMessageCard with a distinct
 *     `⟫ system` gutter so they don't look like user prompts.
 *   - Splash variant cycle: `.` (when input is empty) rotates the
 *     gradient ramp through 3 deterministic variants.
 *
 * Scope discipline: AppV3 owns the production TUI shell but keeps shared
 * orchestration in `runAgent`, `agent-tools`, and the runtime instead of
 * re-growing the retired all-in-one shell. This file composes:
 *
 *   1. The component tree (GradientBanner + ModeCycle + Composer +
 *      StatusBar + TypedSlashPanel + Transcript + tier indicator) is
 *      exercised by the bootstrap path.
 *   2. Ordinary prompts are routed through the shared runtime-backed
 *      agent loop, matching daemon/companion behaviour.
 *   3. Snapshot + integration tests can mount `<AppV3 />` standalone.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, Text, useInput } from "ink";
import type { AgentMessage, ProviderName, ProviderStatus } from "../../../core/types.js";
import type { WotannRuntime } from "../../../core/runtime.js";
import { InMemoryRedirectChannel, runAgent } from "../../../core/runtime-agent-loop.js";
import { buildAgentToolContext } from "../../../core/agent-tool-context.js";
import { AGENT_TOOL_DEFINITIONS, executeAgentTool } from "../../../tools/agent-tools.js";
import { ThemeProvider, useThemeTone } from "../../theme/context.js";
import { PALETTES, ThemeManager } from "../../themes.js";
import { unhandledCommandReason } from "../../help-registry.js";
import { detectCapabilityProfile, type CapabilityProfile } from "../../capability-tier.js";
import { detectTerminalCapabilities } from "../../terminal-capabilities.js";
import {
  extractImageAttachmentsFromPaste,
  type TuiImageAttachment,
} from "../../image-attachments.js";
import { PromptInput } from "../PromptInput.js";
import { Composer } from "./Composer.js";
import { StatusBar } from "./StatusBar.js";
import { Statusline } from "./Statusline.js";
import { SidePane } from "./SidePane.js";
import { Transcript, type TranscriptMessageV3, type TranscriptRole } from "./Transcript.js";
import { WidthAwareLayout, useTerminalWidth } from "./WidthAwareLayout.js";
import { OverlayManager, OverlayPaletteMount, useOverlayManager } from "./OverlayManager.js";
import { OnboardingTour, type OnboardingResult } from "./OnboardingTour.js";
import { shouldShowOnboardingTour } from "./onboarding-gate.js";
import { buildOnboardingAuthChoices } from "../../../providers/onboarding-auth-choices.js";
import { trustWorkspace } from "../../../utils/trusted-workspaces.js";
import {
  createSlashRouter,
  type SlashCommand,
  type SlashContext,
  type SlashRouter,
} from "../../slash-commands/index.js";
import { TERMINAL_COMMANDS } from "../../slash-commands/handlers/terminal.js";
import { CODEX_PARITY_COMMANDS } from "../../slash-commands/handlers/codex-parity.js";
import { CROSS_SURFACE_COMMANDS } from "../../slash-commands/handlers/cross-surface.js";
import {
  buildV3IntrinsicCommands,
  type ShellStateAccessor,
} from "../../slash-commands/handlers/v3-intrinsics.js";
import { registerV3SidePaneCommands } from "../../slash-commands/handlers/v3-side-pane.js";
import { registerV3StatuslineCommands } from "../../slash-commands/handlers/v3-statusline.js";
import { registerV3SnippetCommands } from "../../slash-commands/handlers/v3-snippets.js";
import {
  registerV3CapabilityCommands,
  type PetMode,
} from "../../slash-commands/handlers/v3-capabilities.js";
import {
  openFileInEditor,
  registerV3WorkspaceCommands,
} from "../../slash-commands/handlers/v3-workspace.js";
import {
  DEFAULT_SEGMENTS,
  loadStatuslineConfig,
  saveStatuslineConfig,
  type StatuslineSegment,
} from "../../statusline-config.js";
import { readLayoutConfig, type StatusBarPosition } from "../../tui-layout.js";
import { GradientBanner, type BannerState } from "./GradientBanner.js";
import { ModeCycle, type AgentMode } from "./ModeCycle.js";
import { ProviderStrip } from "./ProviderStrip.js";
import { TypedSlashPanel, draftIsExactSlashMatch } from "./TypedSlashPanel.js";
import { formatSlashResultMessage } from "./SystemMessageCard.js";
import { resolveWotannHomeSubdir } from "../../../utils/wotann-home.js";
import { RavensFlight, SigilStamp } from "../../animations.js";

export interface AppV3Props {
  readonly version: string;
  readonly providers: readonly ProviderStatus[];
  readonly initialModel?: string;
  readonly initialProvider?: ProviderName;
  readonly initialMessages?: readonly AgentMessage[];
  readonly runtime?: WotannRuntime;
  /**
   * AppV4 inline render mode — committed history renders in Ink `<Static>`
   * (written once into the terminal's native scrollback) and only the
   * in-flight turn repaints, eliminating streaming flicker. The mount path
   * (src/index.ts) also skips the alt-screen buffer when this is set, since
   * `<Static>` needs main-buffer scrollback. Phased rollout behind
   * `WOTANN_TUI_INLINE=1`; defaults off.
   */
  readonly inline?: boolean;
  /**
   * Optional capability-profile override — primarily for tests so the
   * tier is deterministic without manipulating `process.env`. When
   * absent, the profile is detected from the live environment.
   */
  readonly profileOverride?: CapabilityProfile;
  /**
   * Optional width override forwarded to the inner `WidthAwareLayout`.
   * Lets tests pin a deterministic breakpoint without monkey-patching
   * `process.stdout.columns`.
   */
  readonly columnsOverride?: number;
  /**
   * Optional row override forwarded to the viewport provider. Tests use this
   * to verify bounded transcript scrolling without mutating stdout.
   */
  readonly rowsOverride?: number;
  /**
   * Optional UI-state path override. Production uses WOTANN_HOME/ui-state.json;
   * tests pass a temp file so first-run onboarding is deterministic.
   */
  readonly uiStatePathOverride?: string;
  /**
   * Optional statusline YAML path override. Production uses
   * WOTANN_HOME/statusline.yaml; tests pass a temp file.
   */
  readonly statuslineConfigPathOverride?: string;
  /**
   * Optional TUI layout path override. Production uses
   * WOTANN_HOME/tui-layout.json; tests pass a temp file.
   */
  readonly layoutConfigPathOverride?: string;
  /**
   * Optional snippets DB path override. Production uses
   * WOTANN_HOME/snippets.db; tests pass a temp file.
   */
  readonly snippetDbPathOverride?: string;
}

/**
 * Map an AgentMessage onto a v3 TranscriptMessage, PRESERVING each
 * message's stable id. AgentMessage.id is assigned at creation (see
 * makeMessageId / the assistant `assistantId`); we fall back to a
 * positional id only for legacy messages that predate id assignment.
 *
 * Why a stable, non-positional id matters: it is the prerequisite for
 * the Ink <Static> committed-history split (P1). <Static> keys items
 * by identity to decide which rows it has ALREADY emitted, so a
 * positional id would make it mis-detect new rows the moment a message
 * is inserted mid-array. Preserving the message's own id also lets the
 * assistant row keep one identity across its streamed deltas.
 *
 * Role coercion: AgentMessage's role is a wider union than v3's
 * TranscriptRole. The runtime mostly emits `user`/`assistant`; anything
 * else (e.g. `developer`) falls back to `system` so the row still
 * renders without a missing-style crash.
 */
export function toTranscriptMessages(
  messages: readonly AgentMessage[],
): readonly TranscriptMessageV3[] {
  return messages.map((msg, i) => ({
    id: msg.id ?? `msg-${i}`,
    role: normaliseRole(msg.role),
    content: msg.content,
    ...(msg.attachments !== undefined ? { attachments: msg.attachments } : {}),
  }));
}

/**
 * Stable unique id for a host-created message, matching the side-pane
 * id idiom (`${role}-${Date.now()}-${random}`). Assigned at creation so
 * the transcript and the <Static> committed-history split key rows by a
 * stable identity rather than array position.
 */
function makeMessageId(role: string): string {
  return `${role}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function normaliseRole(role: string): TranscriptRole {
  if (role === "user" || role === "assistant" || role === "system" || role === "tool") {
    return role;
  }
  return "system";
}

type AgentPermissionMode = "ask-always" | "smart" | "auto-approve" | "autonomous";

/** Selectable tool-approval modes (ascending autonomy), mirroring the
 *  runtime's RuntimePermissionMode — used by the /permission slash handler. */
const PERMISSION_MODES: readonly string[] = ["ask-always", "smart", "auto-approve", "autonomous"];

interface QueuedPrompt {
  readonly prompt: string;
  readonly images: readonly TuiImageAttachment[];
}

function toTranscriptAttachments(
  images: readonly TuiImageAttachment[],
): readonly { readonly kind: "image"; readonly path: string; readonly dataUri: string }[] {
  return Object.freeze(
    images.map((image) => ({
      kind: "image" as const,
      path: image.path,
      dataUri: image.dataUri,
    })),
  );
}

function previewToolResult(result: string): string {
  const collapsed = result.replace(/\s+/g, " ").trim();
  if (collapsed.length <= 180) return collapsed;
  return `${collapsed.slice(0, 177)}...`;
}

function appendAssistantDelta(
  messages: readonly AgentMessage[],
  assistantId: string,
  content: string,
  model: string | undefined,
  provider: ProviderName | undefined,
): readonly AgentMessage[] {
  let found = false;
  const next = messages.map((msg) => {
    if (msg.id !== assistantId) return msg;
    found = true;
    return {
      ...msg,
      content: `${msg.content}${content}`,
      model: model ?? msg.model,
      provider: provider ?? msg.provider,
    };
  });
  if (found) return next;
  return [
    ...messages,
    {
      id: assistantId,
      role: "assistant",
      content,
      model,
      provider,
    },
  ];
}

function appendTranscriptAssistantDelta(
  messages: readonly TranscriptMessageV3[],
  assistantId: string,
  content: string,
): readonly TranscriptMessageV3[] {
  let found = false;
  const next = messages.map((msg) => {
    if (msg.id !== assistantId) return msg;
    found = true;
    return { ...msg, content: `${msg.content}${content}` };
  });
  if (found) return next;
  return [
    ...messages,
    {
      id: assistantId,
      role: "assistant",
      content,
    },
  ];
}

function transcriptToAgentMessages(
  messages: readonly TranscriptMessageV3[],
): readonly AgentMessage[] {
  return messages.map((msg) => ({
    role: msg.role,
    content: msg.content,
    ...(msg.attachments !== undefined ? { attachments: msg.attachments } : {}),
    ...(msg.role === "tool" ? { toolName: "side-pane" } : {}),
  }));
}

/**
 * Reuse the legacy ThemeManager so the same UI state file
 * (`~/.wotann/ui-state.json` per project) honours v1↔v2↔v3 transitions.
 * Hold the manager in a ref so re-renders don't clobber the persisted
 * theme choice mid-session.
 */
function useThemeManager(storagePath?: string): ThemeManager {
  const ref = useRef<ThemeManager | null>(null);
  if (ref.current === null) {
    ref.current = new ThemeManager("dark", storagePath ?? resolveWotannHomeSubdir("ui-state.json"));
  }
  return ref.current;
}

/**
 * Inner shell — composes the chrome contract (GradientBanner + ModeCycle
 * + body + Composer + StatusBar) and wires slash-command dispatch.
 *
 * Lives in its own component so the OverlayManager + Theme + Width
 * providers wrap once at the AppV3 root and the inner component is free
 * to call `useOverlayManager` + `useThemeTone`.
 */
/**
 * Welcome-screen affordance when no provider is configured and the
 * tour was skipped / already completed. Replaces the old orphaned
 * empty `providers ` label with the competitor-standard auth handoff.
 * Choices are registry-derived (the subscription/auto-detect surface
 * is structurally excluded — user directive 2026-05-18).
 */
function NoProviderHint(): React.ReactElement {
  const { tone } = useThemeTone();
  const choices = useMemo(() => buildOnboardingAuthChoices().slice(0, 4), []);
  return (
    <Box flexDirection="column">
      <Text color={tone.muted}>No provider configured — authenticate the standard way:</Text>
      {choices.map((c) => (
        <Text key={c.id} color={tone.muted}>
          {"  • "}
          {c.label}: {c.hint}
        </Text>
      ))}
    </Box>
  );
}

function AppV3Inner({
  providers,
  initialModel,
  initialProvider,
  messages,
  isStreaming,
  setIsStreaming,
  draftValue,
  setDraftValue,
  setMessages,
  profile,
  terminalCapabilities,
  runtime,
  escPrimed,
  quitConfirm,
  bannerVariant,
  setBannerVariant,
  slashRouter,
  slashContext,
  themeManager,
  tourResolved,
  setTourResolved,
  persistedOnboarded,
  sidePaneVisible,
  sidePaneSnapshotMessages,
  sidePaneLocalMessages,
  sidePaneStreaming,
  setSidePaneLocalMessages,
  setSidePaneStreaming,
  closeSidePane,
  toggleSidePane,
  statuslineSegments,
  sessionStartedAt,
  activeGoal,
  vimMode,
  petMode,
  statusBarPosition,
  inline,
  staticEpoch,
}: {
  readonly providers: readonly ProviderStatus[];
  readonly initialModel: string;
  readonly initialProvider: ProviderName;
  readonly messages: readonly AgentMessage[];
  readonly isStreaming: boolean;
  readonly setIsStreaming: React.Dispatch<React.SetStateAction<boolean>>;
  readonly draftValue: string;
  readonly setDraftValue: (value: string) => void;
  readonly setMessages: React.Dispatch<React.SetStateAction<readonly AgentMessage[]>>;
  readonly profile: CapabilityProfile;
  readonly terminalCapabilities: ReturnType<typeof detectTerminalCapabilities>;
  readonly runtime: WotannRuntime | undefined;
  readonly escPrimed: boolean;
  readonly quitConfirm: boolean;
  readonly bannerVariant: number;
  readonly setBannerVariant: React.Dispatch<React.SetStateAction<number>>;
  readonly slashRouter: SlashRouter;
  readonly slashContext: SlashContext;
  readonly themeManager: ThemeManager;
  readonly tourResolved: boolean;
  readonly setTourResolved: React.Dispatch<React.SetStateAction<boolean>>;
  readonly persistedOnboarded: boolean;
  readonly sidePaneVisible: boolean;
  readonly sidePaneSnapshotMessages: readonly TranscriptMessageV3[];
  readonly sidePaneLocalMessages: readonly TranscriptMessageV3[];
  readonly sidePaneStreaming: boolean;
  readonly setSidePaneLocalMessages: React.Dispatch<
    React.SetStateAction<readonly TranscriptMessageV3[]>
  >;
  readonly setSidePaneStreaming: React.Dispatch<React.SetStateAction<boolean>>;
  readonly closeSidePane: () => void;
  readonly toggleSidePane: () => void;
  readonly statuslineSegments: readonly StatuslineSegment[];
  readonly sessionStartedAt: number;
  readonly activeGoal: string | undefined;
  readonly vimMode: boolean;
  readonly petMode: PetMode;
  readonly statusBarPosition: StatusBarPosition;
  readonly inline: boolean;
  readonly staticEpoch: number;
}): React.ReactElement {
  const { tone } = useThemeTone();
  const overlay = useOverlayManager();
  const { columns, rows } = useTerminalWidth();

  // Palette commands list — re-materialised whenever the router emits a
  // new registration. The router itself is stable per mount.
  const paletteCommands: readonly SlashCommand[] = useMemo(() => slashRouter.list(), [slashRouter]);

  const transcriptMessages = useMemo(() => toTranscriptMessages(messages), [messages]);
  const showSplash = transcriptMessages.length === 0;
  const transcriptVisibleCount = Math.max(3, Math.min(40, rows - 7));
  const maxTranscriptScrollOffset = Math.max(0, transcriptMessages.length - transcriptVisibleCount);
  const [transcriptScrollOffset, setTranscriptScrollOffset] = useState(0);
  const activeRunRef = useRef<AbortController | null>(null);
  // AppV4 inline render — the committed-prefix length captured at turn
  // start. While streaming, messages[0..streamBoundary) stay frozen in
  // <Static> and only the in-flight turn (the suffix) repaints. See the
  // `committedCount` derivation below.
  const streamBoundaryRef = useRef(0);
  const sideActiveRunRef = useRef<AbortController | null>(null);
  // Hermes Gap 2 — interrupt-and-redirect: persistent channel for the
  // host composer's mid-stream redirects. Ctrl+R captures the current
  // draft and pushes it here; runAgent's iteration loop drains pending
  // redirects at the next iteration boundary and appends them to
  // context as new user turns. One channel per AppV3Inner instance so
  // pending redirects survive within a session.
  const redirectChannelRef = useRef<InMemoryRedirectChannel>(new InMemoryRedirectChannel());
  const [sidePaneDraft, setSidePaneDraft] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());

  // AppV4 inline render boundary. Streaming → freeze the committed prefix
  // at the turn-start length (only the in-flight turn repaints). Idle →
  // everything is committed (→ <Static>). The min() guards against a stale
  // boundary briefly exceeding the live length (e.g. right after /clear).
  const committedCount = isStreaming
    ? Math.min(streamBoundaryRef.current, transcriptMessages.length)
    : transcriptMessages.length;

  useEffect(() => {
    setTranscriptScrollOffset(0);
  }, [messages.length]);

  useEffect(() => {
    setTranscriptScrollOffset((prev) => Math.min(prev, maxTranscriptScrollOffset));
  }, [maxTranscriptScrollOffset]);

  useEffect(
    () => () => {
      activeRunRef.current?.abort();
      activeRunRef.current = null;
      sideActiveRunRef.current?.abort();
      sideActiveRunRef.current = null;
    },
    [],
  );

  // P2 — coarse uptime clock. In the alt-screen buffer, Ink erase-rewrites
  // the WHOLE live frame on any state change, so a 1Hz tick forced a
  // full-frame repaint (visible idle flicker) every second. Session uptime
  // is ambient info that does not need second precision, so tick every 10s
  // (paired with minute-granularity formatUptime). The COMPLETE streaming
  // flicker fix is the inline + <Static> pivot (the AppV4 rebuild — see
  // docs/phase-0-redesign/renderer-decision.md).
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 10_000);
    return () => clearInterval(id);
  }, []);

  // ── Keyboard wiring ───────────────────────────────────────────────
  // Ctrl+K / Ctrl+P opens the modal palette (Codex / Crush / Cursor
  // muscle memory). `.` rotates the gradient variant ONLY when the
  // composer is empty so we don't intercept the dot from a typed
  // slash-command argument or filename.
  useInput((input, key) => {
    // Hermes Gap 2 — Ctrl+R: queue the composer draft as a mid-stream
    // redirect. ONLY fires when the agent is currently streaming AND
    // the draft has non-whitespace content. The channel's drain runs
    // at the next iteration boundary, so the user sees a system
    // "redirect queued" bubble within ~1 turn.
    if (key.ctrl && input === "r" && isStreaming && draftValue.trim().length > 0) {
      runtime?.registerUserTaintSource(draftValue);
      redirectChannelRef.current.push(draftValue);
      setDraftValue("");
      return;
    }
    if (key.ctrl && (input === "k" || input === "p")) {
      overlay.open("palette");
      return;
    }
    if ((key.meta && (input === "S" || input === "s")) || (key.ctrl && input === "s")) {
      toggleSidePane();
      return;
    }
    if (!showSplash && key.pageUp) {
      setTranscriptScrollOffset((prev) =>
        Math.min(maxTranscriptScrollOffset, prev + transcriptVisibleCount),
      );
      return;
    }
    if (!showSplash && key.pageDown) {
      setTranscriptScrollOffset((prev) => Math.max(0, prev - transcriptVisibleCount));
      return;
    }
    if (!showSplash && key.home) {
      setTranscriptScrollOffset(maxTranscriptScrollOffset);
      return;
    }
    if (!showSplash && key.end) {
      setTranscriptScrollOffset(0);
      return;
    }
    if (input === "." && draftValue.length === 0 && !key.ctrl && !key.meta) {
      setBannerVariant((v) => v + 1);
    }
  });

  // Context estimate is local and provider-neutral: until a provider
  // reports exact token usage for this TUI turn, use the transcript text
  // length approximation that every surface can compute consistently.
  const usedTokens = useMemo(
    () =>
      Math.ceil(
        messages.reduce((total, msg) => total + Math.max(1, Math.ceil(msg.content.length / 4)), 0),
      ),
    [messages],
  );
  const maxTokens = runtime?.getMaxContextTokens?.() ?? 200_000;
  // Real session cost from the runtime CostTracker (climbs as turns run);
  // falls back to 0 when no runtime/tracker is present. Replaces the prior
  // hardcoded costUsd={0}/cost={0} that made "$0.000" never move.
  const sessionCostUsd = runtime?.getCostTracker?.().getTotalCost?.() ?? 0;
  const [contextTrend, setContextTrend] = useState<readonly number[]>([usedTokens]);
  const [queuedPrompts, setQueuedPrompts] = useState<readonly QueuedPrompt[]>([]);
  const [pendingImages, setPendingImages] = useState<readonly TuiImageAttachment[]>([]);
  const pendingImagesRef = useRef(pendingImages);
  pendingImagesRef.current = pendingImages;
  const submitGateRef = useRef<{ readonly value: string; readonly at: number } | null>(null);
  // P4 — throttle context-trend sampling. `usedTokens` recomputes on every
  // streamed token, and the unthrottled effect fired a SECOND state update
  // (on top of setMessages) per token, doubling React reconciliation work
  // during a stream. Sample at most every 500ms so the sparkline still
  // trends without the per-token double-render.
  const lastTrendSampleRef = useRef(0);
  useEffect(() => {
    const now = Date.now();
    if (now - lastTrendSampleRef.current < 500) return;
    lastTrendSampleRef.current = now;
    setContextTrend((prev) => {
      const last = prev[prev.length - 1];
      if (last === usedTokens) return prev;
      return [...prev.slice(-23), usedTokens];
    });
  }, [usedTokens]);
  const [sigilKind, setSigilKind] = useState<"start" | "success" | "error">("start");
  const [sigilNonce, setSigilNonce] = useState(0);
  const stampSigil = useCallback((kind: "success" | "error"): void => {
    setSigilKind(kind);
    setSigilNonce((prev) => prev + 1);
  }, []);

  const startRuntimeTurn = useCallback(
    (trimmed: string, imagesForTurn: readonly TuiImageAttachment[]): void => {
      const attachments = toTranscriptAttachments(imagesForTurn);
      const userMessage: AgentMessage = {
        id: makeMessageId("user"),
        role: "user",
        content: trimmed,
        ...(attachments.length > 0 ? { attachments } : {}),
      };

      if (runtime === undefined) {
        setMessages((prev) => [
          ...prev,
          userMessage,
          {
            role: "system",
            content:
              "No WOTANN runtime is connected for this TUI session. Launch through the CLI with a configured provider, or run /help for setup commands.",
          },
        ]);
        return;
      }
      if (isStreaming) {
        setQueuedPrompts((prev) => [...prev, { prompt: trimmed, images: imagesForTurn }]);
        setMessages((prev) => [
          ...prev,
          {
            role: "system",
            content:
              imagesForTurn.length > 0
                ? `Queued next turn with ${imagesForTurn.length} image${imagesForTurn.length === 1 ? "" : "s"}: ${trimmed}`
                : `Queued next turn: ${trimmed}`,
          },
        ]);
        return;
      }

      const turnContext = messages;
      const abortController = new AbortController();
      activeRunRef.current = abortController;
      // Freeze the inline-render commit boundary at the pre-turn length so
      // the prior history stays in <Static> and only this turn (user msg +
      // streaming assistant + tool rows) repaints live. On finalize,
      // isStreaming flips false and committedCount jumps to the full
      // length, committing the whole turn to scrollback at once.
      streamBoundaryRef.current = messages.length;
      setIsStreaming(true);
      setMessages((prev) => [...prev, userMessage]);
      runtime.registerUserTaintSource(trimmed);

      void (async () => {
        const assistantId = `assistant-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        let turnFailed = false;
        try {
          for await (const ev of runAgent({
            prompt: trimmed,
            images: imagesForTurn.map((image) => image.dataUri),
            context: turnContext,
            model: initialModel || undefined,
            provider: initialProvider || undefined,
            tools: AGENT_TOOL_DEFINITIONS,
            signal: abortController.signal,
            redirectChannel: redirectChannelRef.current,
            query: (o) => runtime.query(o),
            executeTool: (name, input) =>
              executeAgentTool(
                name,
                input,
                buildAgentToolContext(runtime, {
                  workingDir: runtime.getWorkingDir(),
                  permissionMode: runtime.getPermissionMode() as AgentPermissionMode | undefined,
                }),
              ),
          })) {
            if (abortController.signal.aborted) break;
            if ("kind" in ev) {
              if (ev.kind === "tool_result") {
                setMessages((prev) => [
                  ...prev,
                  {
                    id: makeMessageId("tool"),
                    role: "tool",
                    toolName: ev.toolName,
                    toolCallId: ev.toolCallId,
                    content: `${ev.toolName}: ${previewToolResult(ev.result)}`,
                  },
                ]);
              } else if (ev.kind === "redirect_received") {
                // Hermes Gap 2 — UI breadcrumb so user sees the directive
                // landed. The loop already appended it to context; we
                // ONLY render here (do NOT push to context again).
                for (const message of ev.messages) {
                  setMessages((prev) => [
                    ...prev,
                    {
                      role: "system",
                      content: `↳ redirect queued: ${message}`,
                    },
                  ]);
                }
              }
              continue;
            }
            if (ev.type === "text" && ev.content.length > 0) {
              setMessages((prev) =>
                appendAssistantDelta(prev, assistantId, ev.content, ev.model, ev.provider),
              );
            } else if (ev.type === "error") {
              turnFailed = true;
              stampSigil("error");
              setMessages((prev) => [
                ...prev,
                {
                  role: "system",
                  content: `Runtime error: ${ev.content || "query failed"}`,
                },
              ]);
            }
          }
        } catch (err) {
          turnFailed = true;
          const reason = err instanceof Error ? err.message : String(err);
          setMessages((prev) => [...prev, { role: "system", content: `Runtime error: ${reason}` }]);
          stampSigil("error");
        } finally {
          if (activeRunRef.current === abortController) {
            activeRunRef.current = null;
          }
          setIsStreaming(false);
          if (!abortController.signal.aborted && !turnFailed) {
            stampSigil("success");
          }
        }
      })();
    },
    [
      initialModel,
      initialProvider,
      isStreaming,
      messages,
      runtime,
      setIsStreaming,
      setMessages,
      stampSigil,
    ],
  );

  // ── Submit handler ────────────────────────────────────────────────
  // Slash commands stay local to the shell. Ordinary prompts run through
  // the same shared agent loop used by the daemon and companion surfaces.
  const handleSubmit = useCallback(
    (value: string): void => {
      const trimmed = value.trim();
      if (trimmed.length === 0) return;
      const now = Date.now();
      const lastSubmit = submitGateRef.current;
      if (lastSubmit !== null && lastSubmit.value === trimmed && now - lastSubmit.at < 50) {
        return;
      }
      submitGateRef.current = { value: trimmed, at: now };
      if (trimmed.startsWith("/")) {
        // Parse `/cmd arg1 arg2 ...` — the dispatcher accepts the bare
        // command id as the routing key and the rest of the line as the
        // argument string.
        const firstSpace = trimmed.indexOf(" ");
        const cmd = firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace);
        const arg = firstSpace === -1 ? "" : trimmed.slice(firstSpace + 1);
        // Reset the composer immediately — the dispatch is async and we
        // don't want the draft to linger as if the command failed to
        // submit.
        setDraftValue("");
        // Echo the user's typed command into the transcript so the
        // turn boundary is visible — this is the same pattern claude-
        // code uses for "/" commands. We use the standard `user` role
        // so the message renders with the regular gutter.
        setMessages((prev) => [...prev, { role: "user", content: trimmed }]);
        // Fire the dispatch. The router is async-capable, so we wrap
        // in an IIFE to keep handleSubmit's signature synchronous.
        void (async () => {
          try {
            const result = await slashRouter.dispatch(cmd, arg, slashContext);
            if (result === null) {
              // No handler registered — surface an honest failure
              // rather than swallow the keypress. This is the QB#6
              // contract: never silent-success on a typed command.
              const formatted = formatSlashResultMessage({
                command: cmd,
                ok: false,
                reason: unhandledCommandReason(cmd),
              });
              setMessages((prev) => [...prev, { role: "system", content: formatted }]);
              stampSigil("error");
              return;
            }
            if (result.ok) {
              stampSigil("success");
              if (result.message !== undefined && result.message.length > 0) {
                const formatted = formatSlashResultMessage({
                  command: cmd,
                  ok: true,
                  body: result.message,
                });
                setMessages((prev) => [...prev, { role: "system", content: formatted }]);
              } else if (result.mountOverlay !== undefined) {
                // Overlay-mount results don't have a textual message;
                // surface a confirmation so the user knows the command
                // landed. The overlay itself is mounted by the App
                // (when the helper exists); the shell logs a breadcrumb
                // so the dispatch isn't silent.
                const formatted = formatSlashResultMessage({
                  command: cmd,
                  ok: true,
                  body: `Overlay requested: ${result.mountOverlay.kind}`,
                });
                setMessages((prev) => [...prev, { role: "system", content: formatted }]);
              }
              // If result.ok && no message && no overlay, dispatch was
              // intentionally silent (e.g. /quit). Don't add a system
              // message row.
            } else {
              stampSigil("error");
              const formatted = formatSlashResultMessage({
                command: cmd,
                ok: false,
                reason: result.reason,
              });
              setMessages((prev) => [...prev, { role: "system", content: formatted }]);
            }
          } catch (err) {
            // Dispatch never throws (router catches), but defence in depth.
            const reason = err instanceof Error ? err.message : String(err);
            const formatted = formatSlashResultMessage({
              command: cmd,
              ok: false,
              reason: `Dispatch threw: ${reason}`,
            });
            setMessages((prev) => [...prev, { role: "system", content: formatted }]);
            stampSigil("error");
          }
        })();
        return;
      }
      const imagesForTurn = pendingImagesRef.current;
      setDraftValue("");
      setPendingImages([]);
      startRuntimeTurn(trimmed, imagesForTurn);
    },
    [setMessages, setDraftValue, slashRouter, slashContext, stampSigil, startRuntimeTurn],
  );

  useInput(
    (_input, key) => {
      if (!isStreaming || sidePaneVisible) return;
      if (!key.return) return;
      const trimmed = draftValue.trim();
      if (trimmed.length === 0) return;
      handleSubmit(trimmed);
    },
    { isActive: isStreaming && !sidePaneVisible },
  );

  useEffect(() => {
    if (isStreaming) return;
    if (runtime === undefined) return;
    const next = queuedPrompts[0];
    if (next === undefined) return;
    setQueuedPrompts((prev) => prev.slice(1));
    startRuntimeTurn(next.prompt, next.images);
  }, [isStreaming, queuedPrompts, runtime, startRuntimeTurn]);

  const handleChange = useCallback(
    (value: string): void => {
      setDraftValue(value);
    },
    [setDraftValue],
  );
  const handlePasteImageText = useCallback(
    (value: string): { readonly handled: boolean; readonly insertText?: string } => {
      const extraction = extractImageAttachmentsFromPaste(
        value,
        runtime?.getWorkingDir?.() ?? process.cwd(),
      );
      if (extraction.attachments.length === 0 && extraction.rejected.length === 0) {
        return { handled: false };
      }
      if (extraction.attachments.length > 0) {
        setPendingImages((prev) => Object.freeze([...prev, ...extraction.attachments]));
      }
      if (extraction.rejected.length > 0) {
        setMessages((prev) => [
          ...prev,
          {
            role: "system",
            content: `Image attach rejected: ${extraction.rejected.join("; ")}`,
          },
        ]);
        stampSigil("error");
      }
      return {
        handled: true,
        ...(extraction.remainingText.length > 0 ? { insertText: extraction.remainingText } : {}),
      };
    },
    [runtime, setMessages, stampSigil],
  );
  const handleAbort = useCallback((): void => {
    activeRunRef.current?.abort();
    activeRunRef.current = null;
    setIsStreaming(false);
    setMessages((prev) => [...prev, { role: "system", content: "Response cancelled." }]);
  }, [setIsStreaming, setMessages]);

  const promoteSidePaneToHost = useCallback((): void => {
    if (sidePaneLocalMessages.length === 0) {
      setMessages((prev) => [
        ...prev,
        { role: "system", content: "Side fork has no local turns to pin." },
      ]);
      return;
    }
    setMessages((prev) => [...prev, ...transcriptToAgentMessages(sidePaneLocalMessages)]);
    closeSidePane();
  }, [closeSidePane, setMessages, sidePaneLocalMessages]);

  const handleSidePaneAbort = useCallback((): void => {
    sideActiveRunRef.current?.abort();
    sideActiveRunRef.current = null;
    setSidePaneStreaming(false);
    setSidePaneLocalMessages((prev) => [
      ...prev,
      {
        id: `side-system-${Date.now()}`,
        role: "system",
        content: "Side fork response cancelled.",
      },
    ]);
  }, [setSidePaneLocalMessages, setSidePaneStreaming]);

  const handleSidePaneSubmit = useCallback(
    (value: string): void => {
      const trimmed = value.trim();
      if (trimmed.length === 0) return;
      setSidePaneDraft("");
      if (trimmed === "/pin") {
        promoteSidePaneToHost();
        return;
      }
      if (trimmed === "/unfork" || trimmed === "/close") {
        closeSidePane();
        return;
      }
      if (trimmed === "/clear") {
        setSidePaneLocalMessages([]);
        return;
      }
      if (sidePaneStreaming) {
        setSidePaneLocalMessages((prev) => [
          ...prev,
          {
            id: `side-system-${Date.now()}`,
            role: "system",
            content: "Side fork is already streaming. Wait for it to finish or cancel first.",
          },
        ]);
        return;
      }

      const userTurn: TranscriptMessageV3 = {
        id: `side-user-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        role: "user",
        content: trimmed,
      };
      const turnContext = transcriptToAgentMessages([
        ...sidePaneSnapshotMessages,
        ...sidePaneLocalMessages,
      ]);
      setSidePaneLocalMessages((prev) => [...prev, userTurn]);

      if (runtime === undefined) {
        setSidePaneLocalMessages((prev) => [
          ...prev,
          {
            id: `side-system-${Date.now()}`,
            role: "system",
            content:
              "No WOTANN runtime is connected for this side fork. Launch through the CLI with a configured provider.",
          },
        ]);
        return;
      }

      const abortController = new AbortController();
      sideActiveRunRef.current = abortController;
      setSidePaneStreaming(true);
      runtime.registerUserTaintSource(trimmed);
      void (async () => {
        const assistantId = `side-assistant-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        try {
          for await (const ev of runAgent({
            prompt: trimmed,
            context: turnContext,
            model: initialModel || undefined,
            provider: initialProvider || undefined,
            tools: AGENT_TOOL_DEFINITIONS,
            signal: abortController.signal,
            query: (o) => runtime.query(o),
            executeTool: (name, input) =>
              executeAgentTool(
                name,
                input,
                buildAgentToolContext(runtime, {
                  workingDir: runtime.getWorkingDir(),
                  permissionMode: runtime.getPermissionMode() as AgentPermissionMode | undefined,
                }),
              ),
          })) {
            if (abortController.signal.aborted) break;
            if ("kind" in ev) {
              if (ev.kind === "tool_result") {
                setSidePaneLocalMessages((prev) => [
                  ...prev,
                  {
                    id: `side-tool-${Date.now()}-${Math.random().toString(36).slice(2)}`,
                    role: "tool",
                    content: `${ev.toolName}: ${previewToolResult(ev.result)}`,
                  },
                ]);
              }
              continue;
            }
            if (ev.type === "text" && ev.content.length > 0) {
              setSidePaneLocalMessages((prev) =>
                appendTranscriptAssistantDelta(prev, assistantId, ev.content),
              );
            } else if (ev.type === "error") {
              setSidePaneLocalMessages((prev) => [
                ...prev,
                {
                  id: `side-system-${Date.now()}`,
                  role: "system",
                  content: `Runtime error: ${ev.content || "query failed"}`,
                },
              ]);
            }
          }
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          setSidePaneLocalMessages((prev) => [
            ...prev,
            {
              id: `side-system-${Date.now()}`,
              role: "system",
              content: `Runtime error: ${reason}`,
            },
          ]);
        } finally {
          if (sideActiveRunRef.current === abortController) {
            sideActiveRunRef.current = null;
          }
          setSidePaneStreaming(false);
        }
      })();
    },
    [
      closeSidePane,
      initialModel,
      initialProvider,
      promoteSidePaneToHost,
      runtime,
      setSidePaneLocalMessages,
      setSidePaneStreaming,
      sidePaneLocalMessages,
      sidePaneSnapshotMessages,
      sidePaneStreaming,
    ],
  );

  // Banner state derives from runtime + streaming + provider availability.
  // Auto-advance contract per spec; explicit user override via Shift+Tab
  // is handled by a separate keybind (followup commit), defaulting to
  // "ask" today.
  const bannerState: BannerState =
    providers.length === 0
      ? "onboarding"
      : runtime === undefined
        ? "offline"
        : isStreaming
          ? "streaming"
          : "ready";
  const currentMode: AgentMode = isStreaming ? "execute" : "ask";

  // Show the typed-slash auto-suggest above the composer whenever the
  // draft starts with `/`. The panel is purely visual — it doesn't
  // take input. The composer (PromptInput) keeps owning every keystroke.
  const showTypedSlashPanel = draftValue.startsWith("/");
  // Exact-match flag — drives a small inline hint near the composer so
  // the user sees that Enter will dispatch the typed command.
  const draftMatchesCommand = useMemo(
    () => draftIsExactSlashMatch(paletteCommands, draftValue),
    [paletteCommands, draftValue],
  );
  // ── First-run OnboardingTour wiring ───────────────────────────────
  // The 551-LOC tour was a zombie; the banner promised "first time?
  // let's get you set up / ESC skip" but nothing mounted. This makes
  // the promise real. Auth choices are provider-agnostic (registry-
  // derived, subscription/auto-detect surface structurally excluded —
  // user directive 2026-05-18). Theme list comes from the same
  // ThemeManager that persists the choice.
  const tourAuthChoices = useMemo(() => buildOnboardingAuthChoices(), []);
  const tourThemeChoices = useMemo(
    () => themeManager.getThemeNames().map((name) => ({ id: name, label: name })),
    [themeManager],
  );
  const showTour = shouldShowOnboardingTour({
    providerCount: providers.length,
    hasTranscript: transcriptMessages.length > 0,
    sessionResolved: tourResolved,
    persistedOnboarded,
  });
  const finishTour = useCallback(
    (result: OnboardingResult): void => {
      if (result.themeId) themeManager.setTheme(result.themeId);
      if (result.trustedDir) trustWorkspace(process.cwd());
      // Durably persist EVERY captured value (QB#6 — no silent drop):
      // onboarded flag (never nag again), chosen provider (drives the
      // post-tour auth hint), vim keymap preference.
      themeManager.persist({
        onboarded: true,
        onboardedProvider: result.authProviderId ?? undefined,
        vimKeymap: result.vimKeymap,
      });
      setTourResolved(true);
    },
    [themeManager, setTourResolved],
  );
  const skipTour = useCallback((): void => {
    // ESC skip is still a resolution — competitor-standard: don't
    // re-prompt every launch. Persist `onboarded` so it stays skipped.
    themeManager.persist({ onboarded: true });
    setTourResolved(true);
  }, [themeManager, setTourResolved]);

  // Minimal welcome chrome (2026-05-22): the gradient banner + mode-cycle
  // stepper + persistent ProviderStrip are gated behind WOTANN_TUI_HEAVY=1.
  // Default is Claude-Code-/Codex-/OpenCode-style minimal: a single brand
  // line + one-line ready hint + the composer. Per feedback 2026-05-17:
  // "the UI isnt quite what I like… Minimal yet powerful. It's just a bit
  // too much." Provider status moved to the /providers slash command.
  const heavyChrome = process.env["WOTANN_TUI_HEAVY"] === "1";
  const mainSurface = showSplash ? (
    <Box flexDirection="column">
      {heavyChrome ? (
        <>
          <GradientBanner profile={profile} state={bannerState} variant={bannerVariant} />
          <ModeCycle profile={profile} currentMode={currentMode} />
        </>
      ) : null}
      {showTour ? (
        <Box marginTop={heavyChrome ? 1 : 0}>
          <OnboardingTour
            profile={profile}
            authChoices={tourAuthChoices}
            themeChoices={tourThemeChoices}
            onComplete={finishTour}
            onDismiss={skipTour}
          />
        </Box>
      ) : (
        <Box
          flexDirection="column"
          marginTop={heavyChrome ? 1 : 0}
          marginBottom={1}
          paddingLeft={2}
        >
          {!heavyChrome && (
            <Box marginBottom={1}>
              <Text color={tone.primary} bold>
                WOTANN
              </Text>
            </Box>
          )}
          <Text color={tone.muted}>
            Ready. Type to begin, / for commands, @ to reference files.
          </Text>
          {providers.length === 0 ? (
            <Box marginTop={1}>
              <NoProviderHint />
            </Box>
          ) : heavyChrome ? (
            <Box marginTop={1}>
              <ProviderStrip providers={providers} profile={profile} />
            </Box>
          ) : null}
        </Box>
      )}
    </Box>
  ) : (
    <Box flexDirection="column" marginTop={1} marginBottom={1}>
      <Transcript
        messages={transcriptMessages}
        profile={profile}
        terminalCapabilities={terminalCapabilities}
        visibleCount={transcriptVisibleCount}
        scrollOffset={transcriptScrollOffset}
        inline={inline}
        committedCount={committedCount}
        staticEpoch={staticEpoch}
      />
    </Box>
  );

  const statusBarRow = (
    <Box
      marginTop={statusBarPosition === "bottom" ? 1 : 0}
      marginBottom={statusBarPosition === "top" ? 1 : 0}
    >
      <StatusBar
        model={initialModel}
        provider={initialProvider}
        mode={currentMode}
        usedTokens={usedTokens}
        maxTokens={maxTokens}
        costUsd={sessionCostUsd}
        reads={0}
        edits={0}
        bashCalls={0}
        isStreaming={isStreaming}
        contextTrend={contextTrend}
        profile={profile}
      />
    </Box>
  );

  return (
    <Box flexDirection="column">
      {statusBarPosition === "top" && statusBarRow}
      {/* Sticky-layout deferred to follow-up PR: naive height={rows}+flexGrow
          conflicted with Codex's Transcript visibleCount/scrollOffset scroll
          model. Need proper height-measurement coordination between layout
          and Transcript before re-enabling. */}
      <Box flexDirection={sidePaneVisible && columns >= 80 ? "row" : "column"} gap={1}>
        <Box flexDirection="column" flexGrow={1} flexShrink={1}>
          {mainSurface}
        </Box>
        <SidePane
          visible={sidePaneVisible}
          snapshotMessages={sidePaneSnapshotMessages}
          localMessages={sidePaneLocalMessages}
          profile={profile}
          onDismiss={closeSidePane}
          onPinToHost={() => promoteSidePaneToHost()}
        >
          <PromptInput
            onSubmit={handleSidePaneSubmit}
            onChange={setSidePaneDraft}
            onAbort={handleSidePaneAbort}
            isStreaming={sidePaneStreaming}
            value={sidePaneDraft}
            vimMode={vimMode}
            placeholder="Ask in this fork (/pin, /unfork, /clear)"
            mode="side"
          />
        </SidePane>
      </Box>

      {/* Typed-slash auto-suggest panel — mounts above the composer
          whenever the draft starts with `/`. Visual-only; no keyboard
          ownership. */}
      {showTypedSlashPanel && (
        <Box marginBottom={0}>
          <TypedSlashPanel draft={draftValue} commands={paletteCommands} />
        </Box>
      )}

      {/* Composer — borderless, just the input. The `> ` prefix is owned
          by PromptInput. */}
      {isStreaming && (
        <Box paddingX={2} marginTop={1}>
          <RavensFlight active={isStreaming} tone={tone} label="thinking" width={16} />
        </Box>
      )}
      {!isStreaming && petMode === "raven" && (
        <Box paddingX={2} marginTop={1}>
          <RavensFlight active={true} tone={tone} label="companion" width={16} />
        </Box>
      )}
      <Box marginTop={1} paddingX={2}>
        <Box gap={1}>
          <SigilStamp kind={sigilKind} tone={tone} nonce={sigilNonce} />
          <Statusline
            profile={profile}
            segments={statuslineSegments}
            model={initialModel}
            effort={currentMode}
            sandbox={runtime?.getPermissionMode?.() ?? "—"}
            tokensUsed={usedTokens}
            tokensTotal={maxTokens}
            cost={sessionCostUsd}
            goal={activeGoal}
            uptimeMs={nowMs - sessionStartedAt}
          />
        </Box>
      </Box>
      <Composer profile={profile}>
        <PromptInput
          onSubmit={handleSubmit}
          onChange={handleChange}
          onAbort={handleAbort}
          onPasteImageText={handlePasteImageText}
          imageAttachmentCount={pendingImages.length}
          disabled={sidePaneVisible}
          isStreaming={isStreaming}
          value={draftValue}
          vimMode={vimMode}
          placeholder={
            sidePaneVisible ? "Side fork owns input (/unfork to return)" : "Ask anything"
          }
        />
      </Composer>

      {/* CommandPalette overlay — auto-renders ONLY when overlay state is
          "palette". The OverlayPaletteMount helper handles the conditional
          mount + Esc-to-dismiss wiring via the overlay handle. Commands
          come from the inner router; selection dispatches to that router
          and closes the overlay. */}
      <OverlayPaletteMount
        commands={paletteCommands}
        onSelect={(cmd) => {
          // Dispatch through the router with the empty arg + the real
          // slash context (so /clear actually clears, etc.). Close the
          // overlay after selection so muscle memory matches Codex/Crush.
          void (async () => {
            try {
              const result = await slashRouter.dispatch(cmd.id, "", slashContext);
              if (result === null) {
                const formatted = formatSlashResultMessage({
                  command: cmd.id,
                  ok: false,
                  reason: `Unknown command: ${cmd.id}.`,
                });
                setMessages((prev) => [...prev, { role: "system", content: formatted }]);
                return;
              }
              if (result.ok && result.message !== undefined) {
                const formatted = formatSlashResultMessage({
                  command: cmd.id,
                  ok: true,
                  body: result.message,
                });
                setMessages((prev) => [...prev, { role: "system", content: formatted }]);
              } else if (!result.ok) {
                const formatted = formatSlashResultMessage({
                  command: cmd.id,
                  ok: false,
                  reason: result.reason,
                });
                setMessages((prev) => [...prev, { role: "system", content: formatted }]);
              }
            } catch {
              // Router catches handler exceptions; this branch is defence
              // in depth.
            }
          })();
          overlay.close();
        }}
      />

      {/* Footer hints — Esc-prime / Ctrl-C-quit / overlay state, all on one
          row above the bottom statusline. Empty when idle. Also surfaces a
          subtle "Enter dispatches" hint when the user has typed an exact
          slash-command match — visual confirmation that submission will
          run the command rather than echo as a user message. */}
      {(escPrimed || quitConfirm || overlay.state.kind !== "none" || draftMatchesCommand) && (
        <Box paddingX={2} marginTop={1}>
          {escPrimed && <Text color={tone.warning}>Press Esc again to cancel · </Text>}
          {quitConfirm && <Text color={tone.warning}>Press Ctrl+C again to quit · </Text>}
          {overlay.state.kind === "help" && <Text color={tone.muted}>help · Esc to close</Text>}
          {overlay.state.kind === "palette" && (
            <Text color={tone.muted}>palette · Esc to close</Text>
          )}
          {draftMatchesCommand && overlay.state.kind === "none" && (
            <Text color={tone.success}>Enter dispatches {draftValue.split(/\s+/)[0]}</Text>
          )}
        </Box>
      )}

      {/* Chrome row — default bottom statusline, configurable via tui-layout.json. */}
      {statusBarPosition === "bottom" && statusBarRow}
    </Box>
  );
}

export function AppV3({
  // `version` is accepted in the public AppV3Props for back-compat with
  // existing call-sites but is no longer rendered by the chrome contract
  // (the gradient banner replaced the version-tagged splash). Prefixed
  // with `_` so the noUnusedParameters check is satisfied while the
  // prop stays in the public interface.
  version: _version,
  providers,
  initialModel = "",
  initialProvider = "" as ProviderName,
  initialMessages = [],
  runtime,
  inline = false,
  profileOverride,
  columnsOverride,
  rowsOverride,
  uiStatePathOverride,
  statuslineConfigPathOverride,
  layoutConfigPathOverride,
  snippetDbPathOverride,
}: AppV3Props): React.ReactElement {
  const themeManager = useThemeManager(uiStatePathOverride);
  const [palette, setPalette] = useState(themeManager.getCurrent().colors);
  const [messages, setMessages] = useState<readonly AgentMessage[]>([...initialMessages]);
  // AppV4 inline render: bumping this remounts the <Static> committed-
  // history region with a fresh append-index. Bumped by clearTranscript
  // (/clear) — Static only appends, so without a remount it would silently
  // drop every row added after a clear (its lastIndex stays stale).
  const [staticEpoch, setStaticEpoch] = useState(0);
  const [isStreaming, setIsStreaming] = useState(false);
  const [draftValue, setDraftValue] = useState("");
  const [activeModel, setActiveModel] = useState(initialModel);
  const [activeProvider, setActiveProvider] = useState(initialProvider);
  const [activeGoal, setActiveGoal] = useState<string | undefined>(undefined);
  const [vimMode, setVimMode] = useState(
    () => themeManager.readPersistedState().vimKeymap === true,
  );
  const [sidePaneVisible, setSidePaneVisible] = useState(false);
  const [sidePaneSnapshotMessages, setSidePaneSnapshotMessages] = useState<
    readonly TranscriptMessageV3[]
  >([]);
  const [sidePaneLocalMessages, setSidePaneLocalMessages] = useState<
    readonly TranscriptMessageV3[]
  >([]);
  const [sidePaneStreaming, setSidePaneStreaming] = useState(false);
  const [escPrimed, setEscPrimed] = useState(false);
  const [quitConfirm, setQuitConfirm] = useState(false);
  const sessionStartedAtRef = useRef(Date.now());
  const statuslineLoad = useMemo(
    () => loadStatuslineConfig({ pathOverride: statuslineConfigPathOverride }),
    [statuslineConfigPathOverride],
  );
  const statusBarPosition = useMemo(
    () => readLayoutConfig(layoutConfigPathOverride).statusBarPosition,
    [layoutConfigPathOverride],
  );
  const [statuslineSegments, setStatuslineSegments] = useState<readonly StatuslineSegment[]>(
    () => statuslineLoad.segments,
  );
  const [sessionTitle, setSessionTitle] = useState("WOTANN session");
  const [petMode, setPetMode] = useState<PetMode>("off");
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const draftValueRef = useRef(draftValue);
  draftValueRef.current = draftValue;
  const modelRef = useRef(activeModel);
  modelRef.current = activeModel;
  const providerRef = useRef(activeProvider);
  providerRef.current = activeProvider;
  const providersRef = useRef(providers);
  providersRef.current = providers;
  const isStreamingRef = useRef(isStreaming);
  isStreamingRef.current = isStreaming;
  const goalRef = useRef(activeGoal);
  goalRef.current = activeGoal;
  const vimModeRef = useRef(vimMode);
  vimModeRef.current = vimMode;
  const sessionTitleRef = useRef(sessionTitle);
  sessionTitleRef.current = sessionTitle;
  const petModeRef = useRef(petMode);
  petModeRef.current = petMode;
  const statuslineSegmentsRef = useRef(statuslineSegments);
  statuslineSegmentsRef.current = statuslineSegments;
  const sidePaneVisibleRef = useRef(sidePaneVisible);
  sidePaneVisibleRef.current = sidePaneVisible;
  // Banner variant counter — `.` rotates through the gradient ramps.
  // Lives at the AppV3 root so the variant survives any inner state
  // changes (transcript updates, draft typing).
  const [bannerVariant, setBannerVariant] = useState(0);
  // First-run OnboardingTour session gate. `persistedOnboarded` is read
  // once (a prior session completed/skipped it → never nag again);
  // `tourResolved` collapses it the moment the user finishes/skips THIS
  // session so it doesn't flash back on the next render.
  const [tourResolved, setTourResolved] = useState(false);
  const persistedOnboarded = useMemo(
    () => themeManager.readPersistedState().onboarded === true,
    [themeManager],
  );

  // Capability profile — detect ONCE at mount. The tier is a property
  // of the host terminal, not the running session, so re-detecting
  // mid-session would only mask bugs in the env detection layer.
  // Tests pass `profileOverride` to pin a deterministic tier.
  const profile = useMemo<CapabilityProfile>(
    () => profileOverride ?? detectCapabilityProfile(),
    [profileOverride],
  );
  const terminalCapabilities = useMemo(() => detectTerminalCapabilities(), []);

  const closeSidePane = useCallback((): void => {
    sidePaneVisibleRef.current = false;
    setSidePaneVisible(false);
  }, []);

  const toggleSidePane = useCallback((): void => {
    const next = !sidePaneVisibleRef.current;
    sidePaneVisibleRef.current = next;
    if (next) {
      setSidePaneSnapshotMessages(toTranscriptMessages(messagesRef.current));
      setSidePaneLocalMessages([]);
    }
    setSidePaneVisible(next);
  }, []);

  const seedSidePane = useCallback((prompt: string): boolean => {
    if (!sidePaneVisibleRef.current) return false;
    const trimmed = prompt.trim();
    if (trimmed.length === 0) return true;
    setSidePaneLocalMessages((prev) => [
      ...prev,
      {
        id: `side-seed-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        role: "user",
        content: trimmed,
      },
    ]);
    return true;
  }, []);

  // ── Slash router — built once per mount with the full command bundle
  //
  // The router and the SlashContext are stable per session (QB#7). The
  // router is given the intrinsic v3 commands (model/provider/help/...)
  // plus the existing terminal/codex-parity/cross-surface bundles so
  // every command the palette lists is also dispatchable from typing.
  //
  // The context's `sysMsg` writes into the transcript via setMessages so
  // handlers that emit informational text (e.g. /tui status) surface
  // their output instead of disappearing into stderr.
  const slashContextRef = useRef<SlashContext | null>(null);
  const slashRouter = useMemo<SlashRouter>(() => {
    const router = createSlashRouter();
    const shellState: ShellStateAccessor = {
      getModel: () => modelRef.current,
      getProvider: () => providerRef.current,
      getMode: () => (isStreamingRef.current ? "execute" : "ask"),
      listProviders: () =>
        providersRef.current.map((p) => ({ name: p.provider, available: p.available })),
      listCommands: () => router.list().map((c) => ({ id: c.id, description: c.description })),
      getVimMode: () => vimModeRef.current,
      setModel: (model) => {
        modelRef.current = model;
        setActiveModel(model);
      },
      setProvider: (provider) => {
        const next = provider as ProviderName;
        providerRef.current = next;
        setActiveProvider(next);
      },
      clearTranscript: () => {
        setMessages([]);
        // Remount <Static> so the inline-render append-index resets; the
        // already-emitted rows remain in native scrollback (Claude-Code
        // semantics: /clear starts a fresh surface below).
        setStaticEpoch((epoch) => epoch + 1);
      },
      setVimMode: (enabled) => {
        vimModeRef.current = enabled;
        setVimMode(enabled);
        themeManager.persist({ vimKeymap: enabled });
      },
      // /theme — mirror the Ctrl+Y cycle (themeManager.setTheme + setPalette)
      // so the slash command and the keybind switch themes identically.
      getTheme: () => themeManager.getCurrent().name,
      listThemes: () => themeManager.getThemeNames(),
      setTheme: (name) => {
        const ok = themeManager.setTheme(name);
        if (ok) setPalette(themeManager.getCurrent().colors);
        return ok;
      },
      // /permission — approval mode via the runtime's get/setPermissionMode
      // (the same modes startRuntimeTurn threads into the agent loop).
      getPermission: () => runtime?.getPermissionMode?.() ?? "smart",
      listPermissions: () => PERMISSION_MODES,
      setPermission: (mode) => {
        if (!PERMISSION_MODES.includes(mode)) return false;
        if (runtime?.setPermissionMode === undefined) return false;
        runtime.setPermissionMode(mode as AgentPermissionMode);
        return true;
      },
      // Quit is intentionally NOT wired here — the user
      // expects Ctrl+C to exit, and /quit prints an informational
      // message explaining that.
    };
    for (const cmd of buildV3IntrinsicCommands(shellState)) router.register(cmd);
    for (const cmd of TERMINAL_COMMANDS) router.register(cmd);
    for (const cmd of CODEX_PARITY_COMMANDS) router.register(cmd);
    for (const cmd of CROSS_SURFACE_COMMANDS) router.register(cmd);
    registerV3SidePaneCommands(router, {
      toggleSidePane,
      seedSidePane,
      isSidePaneVisible: () => sidePaneVisibleRef.current,
    });
    registerV3StatuslineCommands(router, {
      getSegments: () => statuslineSegmentsRef.current,
      setSegments: (next) => {
        const frozen = Object.freeze([...next]);
        statuslineSegmentsRef.current = frozen;
        setStatuslineSegments(frozen);
        return frozen;
      },
      persist: (segments) =>
        saveStatuslineConfig(segments, { pathOverride: statuslineConfigPathOverride }).path,
      resetToDefaults: () => {
        statuslineSegmentsRef.current = DEFAULT_SEGMENTS;
        setStatuslineSegments(DEFAULT_SEGMENTS);
        saveStatuslineConfig(DEFAULT_SEGMENTS, { pathOverride: statuslineConfigPathOverride });
      },
    });
    registerV3SnippetCommands(router, {
      ...(snippetDbPathOverride ? { getDbPath: () => snippetDbPathOverride } : {}),
      setDraft: setDraftValue,
    });
    registerV3WorkspaceCommands(router);
    registerV3CapabilityCommands(router, {
      getPetMode: () => petModeRef.current,
      setPetMode: (mode) => {
        petModeRef.current = mode;
        setPetMode(mode);
      },
    });
    return router;
    // Intentionally stable for the session lifetime — the live-state
    //     accessors (getMode, listCommands) are ref-backed and called on every dispatch so
    // current values flow without rebuilding the router. We do NOT
    // include `initialModel`/`initialProvider` in deps because they're
    // only the seed values; updates to the live model/provider will
    // route through the promoted shell's state, not the prop. The
    // `react-hooks/exhaustive-deps` rule is not in this repo's ESLint
    // config, so an inline disable is not needed and would itself
    // fail lint with "rule not found".
  }, []);

  if (slashContextRef.current === null) {
    slashContextRef.current = {
      sysMsg: (content: string) => {
        // Surface handler-emitted text as a non-card system message so
        // it doesn't compete with the formatted slash-result cards. This
        // path is rarely hit today — most v3 handlers return a
        // `message` instead.
        setMessages((prev) => [...prev, { role: "system", content }]);
      },
      getWorkingDirectory: () => runtime?.getWorkingDir?.() ?? process.cwd(),
      sessionId: undefined,
      getLastAssistantMessage: () => {
        const liveMessages = messagesRef.current;
        for (let i = liveMessages.length - 1; i >= 0; i--) {
          const msg = liveMessages[i];
          if (msg !== undefined && msg.role === "assistant") return msg.content;
        }
        return undefined;
      },
      getTranscriptMessages: () => messagesRef.current,
      getDraft: () => draftValueRef.current,
      setDraft: (draft: string) => setDraftValue(draft),
      getLastEditedFile: () => undefined,
      env: process.env,
      setEnv: (key: string, value: string | undefined) => {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      },
      setGoal: (goal: string | undefined) => {
        goalRef.current = goal;
        setActiveGoal(goal);
      },
      getGoal: () => goalRef.current,
      renameSession: () => false,
      forkSession: () => undefined,
      invokeReviewer: async () => {
        /* runtime-bound no-op */
      },
      openFileInEditor: (filePath: string) => {
        const stdin = process.stdin as NodeJS.ReadStream & {
          readonly isRaw?: boolean;
          setRawMode?: (mode: boolean) => NodeJS.ReadStream;
        };
        const wasRaw = Boolean(stdin.isRaw);
        try {
          if (wasRaw && typeof stdin.setRawMode === "function") {
            stdin.setRawMode(false);
          }
          return openFileInEditor(filePath, process.env);
        } finally {
          if (wasRaw && typeof stdin.setRawMode === "function") {
            stdin.setRawMode(true);
          }
        }
      },
      getSessionTitle: () => sessionTitleRef.current,
      setSessionTitle: (title: string) => {
        sessionTitleRef.current = title;
        setSessionTitle(title);
      },
    };
  }

  useEffect(() => {
    if (statuslineLoad.warning !== undefined && statuslineLoad.warning.length > 0) {
      setMessages((prev) => [
        ...prev,
        { role: "system", content: `Statusline config warning: ${statuslineLoad.warning}` },
      ]);
    }
  }, [statuslineLoad.warning]);

  // Theme cycle (Ctrl+Y), Esc-prime (two-step cancel), and Ctrl+C
  // (two-step quit) all mirror AppV2 so muscle memory carries over.
  useInput((input, key) => {
    if (key.ctrl && input === "y") {
      const names = themeManager.getThemeNames();
      const currentName = themeManager.getCurrent().name;
      const i = names.indexOf(currentName);
      const next = names[(i + 1) % names.length] ?? "dark";
      themeManager.setTheme(next);
      setPalette(themeManager.getCurrent().colors);
      return;
    }
    if (key.escape) {
      setEscPrimed((prev) => !prev);
      return;
    }
    if (key.ctrl && input === "c") {
      if (isStreaming) return;
      setQuitConfirm((prev) => !prev);
      return;
    }
  });

  // Auto-clear escPrimed / quitConfirm after 2s so a single press
  // doesn't latch the warning indefinitely.
  useEffect(() => {
    if (!escPrimed && !quitConfirm) return undefined;
    const id = setTimeout(() => {
      setEscPrimed(false);
      setQuitConfirm(false);
    }, 2000);
    return () => clearTimeout(id);
  }, [escPrimed, quitConfirm]);

  return (
    <ThemeProvider palette={palette ?? PALETTES.dark}>
      <WidthAwareLayout overrideColumns={columnsOverride} overrideRows={rowsOverride}>
        {/* closeOnEscape: false — the shell already owns Esc for the
            two-step prime/cancel semantic. The overlay manager would
            otherwise swallow the first Esc press and prevent the
            prime from latching. */}
        <OverlayManager closeOnEscape={false}>
          <AppV3Inner
            providers={providers}
            initialModel={activeModel}
            initialProvider={activeProvider}
            messages={messages}
            isStreaming={isStreaming}
            setIsStreaming={setIsStreaming}
            draftValue={draftValue}
            setDraftValue={setDraftValue}
            setMessages={setMessages}
            profile={profile}
            terminalCapabilities={terminalCapabilities}
            runtime={runtime}
            escPrimed={escPrimed}
            quitConfirm={quitConfirm}
            bannerVariant={bannerVariant}
            setBannerVariant={setBannerVariant}
            slashRouter={slashRouter}
            slashContext={slashContextRef.current}
            themeManager={themeManager}
            tourResolved={tourResolved}
            setTourResolved={setTourResolved}
            persistedOnboarded={persistedOnboarded}
            sidePaneVisible={sidePaneVisible}
            sidePaneSnapshotMessages={sidePaneSnapshotMessages}
            sidePaneLocalMessages={sidePaneLocalMessages}
            sidePaneStreaming={sidePaneStreaming}
            setSidePaneLocalMessages={setSidePaneLocalMessages}
            setSidePaneStreaming={setSidePaneStreaming}
            closeSidePane={closeSidePane}
            toggleSidePane={toggleSidePane}
            statuslineSegments={statuslineSegments}
            sessionStartedAt={sessionStartedAtRef.current}
            activeGoal={activeGoal}
            vimMode={vimMode}
            petMode={petMode}
            statusBarPosition={statusBarPosition}
            inline={inline}
            staticEpoch={staticEpoch}
          />
        </OverlayManager>
      </WidthAwareLayout>
    </ThemeProvider>
  );
}
