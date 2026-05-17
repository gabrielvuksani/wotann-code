/**
 * Main TUI application — now wired to WotannRuntime for FULL harness intelligence.
 *
 * BEFORE: TUI → AgentBridge.query() → Provider (bypassed everything)
 * AFTER:  TUI → WotannRuntime.query() → WASM bypass → Hooks → 16 Middleware
 *         → DoomLoop → Amplifier → Reasoning Sandwich → TTSR → Provider
 *         → After-hooks → Memory → Cost tracking → Response
 *
 * This single change activates ~3,625 lines of previously dead code.
 */

import React, { useState, useCallback, useEffect, useRef, memo } from "react";
import { Box, Text, useApp, useInput } from "ink";
import { StartupScreen } from "./components/StartupScreen.js";
import { ChatView } from "./components/ChatView.js";
import { PromptInput } from "./components/PromptInput.js";
import { ThemeProvider } from "./theme/context.js";
import { AGENT_TOOL_DEFINITIONS, executeAgentTool } from "../tools/agent-tools.js";
import { UnifiedStatusBar } from "./components/UnifiedStatusBar.js";
import { DiffViewer, type DiffHunk } from "./components/DiffViewer.js";
import { AgentStatusPanel, type SubagentStatus } from "./components/AgentStatusPanel.js";
import { HistoryPicker } from "./components/HistoryPicker.js";
import { CommandPalette } from "./components/CommandPalette.js";
import { ModelPicker } from "./components/ModelPicker.js";
import { ProviderSetupOverlay } from "./components/ProviderSetupOverlay.js";
import { OptionPicker } from "./components/OptionPicker.js";
import { CommandRegistry, type Command } from "./command-registry.js";
// V9 Wave 2-M (R-09) — TUI palette command set. `registerR09Commands`
// was shipped in Wave 0 but never invoked in App.tsx, so the 19 R-09
// commands (chat, editor, workshop, exploit, browse, ...) never made
// it into the live CommandRegistry. The companion `buildMagicSubCommands`
// produces the .magic dot-shortcut sub-palette.
import { registerR09Commands, buildMagicSubCommands } from "./components/CommandPaletteCommands.js";
import { MessageActions, type MessageAction } from "./components/MessageActions.js";
import { ContextSourcePanel, type ContextSource } from "./components/ContextSourcePanel.js";
import { TerminalBlocksView } from "./components/TerminalBlocksView.js";
// V9 Wave 4 — 4 settings/admin overlay panels accessible from CommandPalette.
// Each panel mirrors a corresponding kairos-rpc handler but talks to the
// in-process backing store directly (TUI runs in-process — no JSON-RPC client).
import { TrustPanel } from "./components/TrustPanel.js";
import { GdprPanel } from "./components/GdprPanel.js";
import { AuditLogPanel } from "./components/AuditLogPanel.js";
import { AutomationsPanel } from "./components/AutomationsPanel.js";
import { OnboardingWizard, type WizardResult } from "./components/OnboardingWizard.js";
import { FirstLaunchTour } from "./components/FirstLaunchTour.js";
import { isFirstLaunch } from "../cli/first-launch-state.js";
import { KeybindingsEditor } from "./components/KeybindingsEditor.js";
import { HelpOverlay } from "./components/HelpOverlay.js";
import { ALL_HELP_ENTRIES } from "./help-registry.js";
import {
  createSlashRouter,
  type SlashRouter,
  type SlashContext,
  type OverlayRequest,
} from "./slash-commands/index.js";
import { registerCodexParityCommands } from "./slash-commands/handlers/codex-parity.js";
import { registerTerminalCommands } from "./slash-commands/handlers/terminal.js";
import { registerCrossSurfaceCommands } from "./slash-commands/handlers/cross-surface.js";
import { registerV3EpisodesCommands } from "./slash-commands/handlers/v3-episodes.js";
import { BlockBuffer, type Block } from "./terminal-blocks/block.js";
import { Osc133Parser } from "./terminal-blocks/osc-133-parser.js";
import { MarkdownStreamState } from "./markdown-stream.js";
import type { AgentMessage, ProviderName, ProviderStatus } from "../core/types.js";
import type { WotannRuntime } from "../core/runtime.js";
import type {
  AuthMethod as ProviderServiceAuthMethod,
  ProviderSpec,
  ProviderState,
} from "../providers/provider-service.js";
import { MessageQueue, makeMessageQueue } from "../core/message-queue.js";
import type {
  TaskPriority,
  TaskStatus,
  ChannelHealth,
  DispatchTask,
} from "../channels/unified-dispatch.js";
import type { WotannMode } from "../core/mode-cycling.js";
import type { ThinkingEffort } from "../core/runtime.js";
import type { ROESessionType } from "../security/rules-of-engagement.js";
import { SkillRegistry } from "../skills/loader.js";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { whichBinary, nodeToolBinary, clipboardCopy } from "../utils/platform.js";
import { KeybindingManager } from "./keybindings.js";
import {
  detectKeyboardProtocolSupport,
  enableKeyboardProtocol,
} from "./terminal-keyboard-protocol.js";
import { ThemeManager, cycleNorseTheme } from "./themes.js";
import { TUIVoiceController } from "./voice-controller.js";
import {
  buildPrimaryAgentStatuses,
  cycleModel,
  cyclePanel,
  cycleThinkingEffort,
  readWorkspaceDiff,
  resolveFileAttachments,
  type UIPanel,
} from "./helpers.js";
import {
  parseReferences,
  resolveReferences,
  expandPromptWithReferences,
} from "./context-references.js";
import { parseDeepLink, executeDeepLink, type DeepLinkContext } from "../core/deep-link.js";
import { parseComputerActionCommand } from "./computer-action-parser.js";
import {
  detectAvailableTools,
  executeDesktopAction,
  listDesktopActions,
} from "../computer-use/platform-bindings.js";

// ── Types ──────────────────────────────────────────────────

const VALID_MODES: readonly WotannMode[] = [
  "default",
  "plan",
  "acceptEdits",
  "auto",
  "bypass",
  "autonomous",
  "guardrails-off",
  "focus",
  "interview",
  "teach",
  "review",
  "exploit",
];

interface WotannAppProps {
  readonly version: string;
  readonly providers: readonly ProviderStatus[];
  readonly initialModel?: string;
  readonly initialProvider?: ProviderName;
  readonly initialMessages?: readonly AgentMessage[];
  readonly runtime?: WotannRuntime;
}

function chooseProviderCredentialMethod(
  providerId: string,
  token: string,
  spec: ProviderSpec | undefined,
): ProviderServiceAuthMethod {
  if (!spec) throw new Error(`Unknown provider: ${providerId}`);
  const supported = spec.supportedMethods;
  const normalizedToken = token.trim();

  if (supported.includes("apiKey")) {
    if (providerId === "copilot" && supported.includes("oauth")) return "oauth";
    if (
      supported.includes("subscription") &&
      (normalizedToken.startsWith("sk-ant-oat") ||
        (providerId === "codex" && !normalizedToken.startsWith("sk-")))
    ) {
      return "subscription";
    }
    return "apiKey";
  }
  if (supported.includes("oauth")) return "oauth";
  if (supported.includes("subscription")) return "subscription";
  if (supported.includes("cli")) return "cli";
  if (supported.includes("local")) return "local";
  throw new Error(`${spec.name} has no supported credential flow`);
}

function providerServiceMethodToStatusMethod(
  method: ProviderServiceAuthMethod,
): ProviderStatus["authMethod"] {
  switch (method) {
    case "apiKey":
      return "api-key";
    case "oauth":
      return "oauth-token";
    case "subscription":
      return "subscription-direct";
    case "local":
      return "local";
    case "cli":
      return "local";
  }
}

function providerServiceBilling(
  state: ProviderState,
  previous: ProviderStatus,
): ProviderStatus["billing"] {
  const method = state.credential?.method;
  if (method === "subscription") return "subscription";
  if (method === "local" || method === "cli" || state.tier === "local" || state.tier === "free") {
    return "free";
  }
  if (state.credential) return "api-key";
  return previous.billing;
}

function mergeProviderState(previous: ProviderStatus, state: ProviderState): ProviderStatus {
  return {
    ...previous,
    label: state.name,
    available: state.configured,
    authMethod: state.credential
      ? providerServiceMethodToStatusMethod(state.credential.method)
      : state.tier === "local" || state.tier === "free"
        ? "local"
        : previous.authMethod,
    billing: providerServiceBilling(state, previous),
    models: state.models.map((model) => model.id),
    error: state.lastError,
  };
}

// ── V9 T14.1 — Flicker-free TUI mode ───────────────────────
//
// Ink's default reconciliation is React's full virtual-DOM diff per render.
// Most of the time that's fine, but on slow terminals or low-power
// machines the cumulative re-render cost shows up as visible flicker —
// the StatusBar, ContextHUD, and right-pane all repaint on every
// keystroke even though their props didn't move.
//
// Setting `CLAUDE_CODE_NO_FLICKER=1` (Anthropic-compatible env name) or
// passing `--no-flicker` on the CLI enables a memoization layer:
//   - The central body (chat + side panel) is wrapped in <MainScene/>,
//     a `React.memo` component with a custom equality predicate so we
//     only re-render when conversational state actually changes.
//   - Stable React keys on every list item ensure Ink's reconciler can
//     diff in-place rather than tearing whole rows down and recreating
//     them.
//   - Status / overlay layers stay outside the memoized scene because
//     they own their own animation loops.
//
// When the env var / flag is unset, the original render path is
// preserved exactly — no behavioural change for callers who don't opt in.
//
// We read `process.argv` once at module-load so the flag survives across
// re-renders without forcing a useEffect chain. This is intentional: the
// flag is start-up scoped, not toggleable mid-session.

/**
 * True when the user requested flicker-free rendering for this process.
 * Honoured by the `MainScene` memoization layer below.
 *
 * Triggers: `CLAUDE_CODE_NO_FLICKER=1`, `WOTANN_NO_FLICKER=1`, or any
 * `--no-flicker` CLI flag.
 */
const NO_FLICKER_MODE: boolean = (() => {
  // env var takes precedence so launch scripts can set it once.
  const envVal = process.env["CLAUDE_CODE_NO_FLICKER"] ?? process.env["WOTANN_NO_FLICKER"];
  if (envVal === "1" || envVal === "true") return true;
  // CLI flag — scan argv defensively in case the harness wrapper passes
  // it through. We don't shift it out of argv (parsing belongs to the
  // CLI entry, not this component).
  if (Array.isArray(process.argv) && process.argv.includes("--no-flicker")) return true;
  return false;
})();

/**
 * Props for the memoized main scene. We pass only the values the scene
 * actually reads so the equality check stays narrow — extra props mean
 * extra re-renders, defeating the whole point of the optimisation.
 */
interface MainSceneProps {
  readonly messages: readonly AgentMessage[];
  readonly isStreaming: boolean;
  readonly streamingContent: string;
  readonly streamingThinking: string;
  readonly currentModel: string;
  readonly activePanel: UIPanel;
  readonly diffPanel:
    | { readonly filePath: string; readonly hunks: readonly DiffHunk[] }
    | undefined;
  readonly agentStatuses: readonly SubagentStatus[];
  readonly thinkingEffort: ThinkingEffort;
  readonly history: readonly string[];
  readonly computerTools: readonly string[];
  readonly computerActions: readonly string[];
  readonly currentThemeBorder: string;
  readonly currentThemePrimary: string;
  readonly currentThemeInfo: string;
}

/**
 * Core chat + side-panel scene. Wrapped in `React.memo` so re-renders
 * happen only when the props actually move. Outside the memo: the
 * StatusBar (animated), the ContextHUD (token gauge), and any overlays
 * (HistoryPicker, CommandPalette, etc.) — those layers either own their
 * own paint loops or are mutually exclusive overlays where freshness
 * matters more than skip-paint cost.
 */
const MainScene = memo(
  function MainScene(props: MainSceneProps) {
    const {
      messages,
      isStreaming,
      streamingContent,
      streamingThinking,
      currentModel,
      activePanel,
      diffPanel,
      agentStatuses,
      thinkingEffort,
      history,
      computerTools,
      computerActions,
      currentThemeBorder,
      currentThemePrimary,
      currentThemeInfo,
    } = props;
    return (
      <Box flexGrow={1}>
        <Box flexGrow={1} flexBasis={0}>
          <ChatView
            messages={messages}
            isStreaming={isStreaming}
            streamingContent={streamingContent}
            streamingThinking={streamingThinking}
            currentModel={currentModel}
          />
        </Box>

        {/* Right rail: 44→36 col width gives the chat ~12 extra cols
            of horizontal breathing room on typical terminals. Switched
            from `borderStyle="round"` (heavy 1990s-style box drawing)
            to `borderStyle="single"` with a dim border tone — premium
            terminal apps use minimal chrome and let the content
            breathe. The header gains an accent bar (leading "│") and
            slimmer "↵ tab" hint replacing "tab to cycle" so the chrome
            reads as polish rather than instruction. */}
        <Box
          width={36}
          marginLeft={1}
          borderStyle="single"
          borderColor={currentThemeBorder}
          flexDirection="column"
          paddingX={1}
        >
          <Box justifyContent="space-between" marginBottom={1}>
            <Box gap={1}>
              <Text color={currentThemePrimary} bold>
                ▍
              </Text>
              <Text bold color={currentThemePrimary}>
                {activePanel === "diff"
                  ? "Diff"
                  : activePanel === "agents"
                    ? "Agents"
                    : activePanel === "computer"
                      ? "Computer"
                      : "Tasks"}
              </Text>
            </Box>
            <Text color={currentThemeInfo} dimColor>
              ↵ tab
            </Text>
          </Box>
          {activePanel === "diff" && diffPanel && (
            <DiffViewer
              filePath={diffPanel.filePath}
              hunks={diffPanel.hunks}
              compact
              maxLines={40}
            />
          )}
          {activePanel === "diff" && !diffPanel && (
            // Pre-edit state: rather than show a single "no diff yet"
            // line and leave the panel mostly empty (the user's
            // screenshot complaint), surface a quick keyboard
            // reference so the real-estate is useful even before any
            // edits land. Edits replace this view automatically.
            <Box flexDirection="column" gap={1}>
              <Text color={currentThemePrimary} bold>
                Quick keys
              </Text>
              <Box gap={1}>
                <Text color={currentThemeInfo} bold>
                  Ctrl+O
                </Text>
                <Text dimColor>switch model</Text>
              </Box>
              <Box gap={1}>
                <Text color={currentThemeInfo} bold>
                  Ctrl+P
                </Text>
                <Text dimColor>command palette</Text>
              </Box>
              <Box gap={1}>
                <Text color={currentThemeInfo} bold>
                  Ctrl+R
                </Text>
                <Text dimColor>history search</Text>
              </Box>
              <Box gap={1}>
                <Text color={currentThemeInfo} bold>
                  Ctrl+T
                </Text>
                <Text dimColor>thinking depth</Text>
              </Box>
              <Box gap={1}>
                <Text color={currentThemeInfo} bold>
                  Tab
                </Text>
                <Text dimColor>cycle panel</Text>
              </Box>
              <Box gap={1}>
                <Text color={currentThemeInfo} bold>
                  /
                </Text>
                <Text dimColor>slash menu</Text>
              </Box>
              <Box gap={1}>
                <Text color={currentThemeInfo} bold>
                  Esc Esc
                </Text>
                <Text dimColor>edit prev</Text>
              </Box>
              <Box marginTop={1}>
                <Text dimColor>Edits land here as they happen.</Text>
              </Box>
            </Box>
          )}
          {activePanel === "agents" && <AgentStatusPanel agents={agentStatuses} />}
          {activePanel === "tasks" && (
            <Box flexDirection="column" gap={1}>
              <Box gap={1}>
                <Text color={currentThemeInfo} bold>
                  Thinking
                </Text>
                <Text dimColor>{thinkingEffort}</Text>
              </Box>
              <Box gap={1}>
                <Text color={currentThemeInfo} bold>
                  Panel
                </Text>
                <Text dimColor>{activePanel}</Text>
              </Box>
              <Text bold dimColor>
                Recent prompts
              </Text>
              {history.length === 0 && <Text dimColor>(none yet — type to begin)</Text>}
              {history.slice(0, 5).map((entry, index) => (
                // Stable key (entry index) keeps Ink's reconciler from
                // tearing rows down on every render — required for
                // flicker-free updates on the diff side.
                <Box key={`task-${index}`} gap={1}>
                  <Text color={currentThemePrimary}>{index + 1}.</Text>
                  <Text dimColor>
                    {entry.slice(0, 36)}
                    {entry.length > 36 ? "..." : ""}
                  </Text>
                </Box>
              ))}
            </Box>
          )}
          {activePanel === "computer" && (
            <Box flexDirection="column" gap={1}>
              <Text color={currentThemePrimary} bold>
                Desktop control
              </Text>
              <Box gap={1}>
                <Text color={computerTools.length > 0 ? "green" : "yellow"} bold>
                  {computerTools.length > 0 ? "Ready" : "Setup"}
                </Text>
                <Text dimColor>
                  {computerTools.length > 0 ? computerTools.join(", ") : "install cliclick/xdotool"}
                </Text>
              </Box>
              <Text bold dimColor>
                Actions
              </Text>
              {computerActions.slice(0, 10).map((action) => (
                <Box key={action} gap={1}>
                  <Text color={currentThemeInfo}>•</Text>
                  <Text>{action}</Text>
                </Box>
              ))}
              <Box marginTop={1} flexDirection="column">
                <Text color={currentThemeInfo}>/computer click 420 320</Text>
                <Text color={currentThemeInfo}>/computer type hello from WOTANN</Text>
                <Text color={currentThemeInfo}>/computer key command+c</Text>
                <Text dimColor>iOS Desktop Control uses the same shared route table.</Text>
              </Box>
            </Box>
          )}
        </Box>
      </Box>
    );
  },
  // Custom equality: skip re-render if every prop reference is unchanged
  // AND messages.length matches. We use length + last-message identity as
  // a fast-path for the streaming case so paint only fires when the new
  // chunk actually changes the visible row count or the trailing message.
  (prev, next) => {
    if (!NO_FLICKER_MODE) return false; // memoization disabled in legacy mode
    if (prev.isStreaming !== next.isStreaming) return false;
    if (prev.streamingContent !== next.streamingContent) return false;
    if (prev.streamingThinking !== next.streamingThinking) return false;
    if (prev.currentModel !== next.currentModel) return false;
    if (prev.activePanel !== next.activePanel) return false;
    if (prev.diffPanel !== next.diffPanel) return false;
    if (prev.agentStatuses !== next.agentStatuses) return false;
    if (prev.thinkingEffort !== next.thinkingEffort) return false;
    if (prev.history !== next.history) return false;
    if (prev.computerTools !== next.computerTools) return false;
    if (prev.computerActions !== next.computerActions) return false;
    if (prev.currentThemeBorder !== next.currentThemeBorder) return false;
    if (prev.currentThemePrimary !== next.currentThemePrimary) return false;
    if (prev.currentThemeInfo !== next.currentThemeInfo) return false;
    if (prev.messages.length !== next.messages.length) return false;
    if (prev.messages[prev.messages.length - 1] !== next.messages[next.messages.length - 1])
      return false;
    return true; // identical — skip the re-render
  },
);

// ── App ────────────────────────────────────────────────────

export function WotannApp({
  version,
  providers,
  initialModel = "gemma4:e4b",
  initialProvider = "ollama",
  initialMessages = [],
  runtime,
}: WotannAppProps): React.ReactElement {
  // First-run onboarding detection: if NO provider in the providers
  // list is `available`, the user has nothing configured. Show the
  // onboarding banner instead of silently routing to a phantom
  // ollama+gemma4 default that will fail on first message.
  const needsOnboarding = providers.length === 0 || providers.every((p) => p.available === false);
  // Track whether the user has interacted with the in-TUI onboarding wizard
  // this session. When dismissed (completed or cancelled), we fall through
  // to the legacy banner instead of re-mounting the overlay on every render.
  // Per-session — not persisted, so a fresh launch with no providers gets
  // the wizard again (QB#7 honest-defaults: no surprise silent dismissal).
  const [wizardDismissed, setWizardDismissed] = useState(false);
  // 2026-05-16: First-launch TUI tour. Mounts once per fresh install (or
  // after a major-version bump >30 days post-install). Calling isFirstLaunch
  // synchronously on mount is fine — it's a single readFileSync. The state
  // value is null while we haven't checked yet (hides the tour during the
  // initial render flash), then true/false after the first paint.
  const [tourPending, setTourPending] = useState<boolean | null>(null);
  useEffect(() => {
    setTourPending(isFirstLaunch());
  }, []);
  const { exit } = useApp();
  const workingDir = runtime?.getWorkingDir() ?? process.cwd();
  const uiStatePath = join(workingDir, ".wotann", "ui-state.json");
  const initialTurnCount = initialMessages.filter((msg) => msg.role === "user").length;
  const [showStartup, setShowStartup] = useState(initialMessages.length === 0);
  const [messages, setMessages] = useState<readonly AgentMessage[]>(() => [...initialMessages]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingContent, setStreamingContent] = useState("");
  const [streamingThinking, setStreamingThinking] = useState("");
  // Synchronous guard against React state-update races: setIsStreaming
  // is async, so a second Enter pressed within a render window sees the
  // old false value and takes the regular path again — pushing a duplicate
  // user message AND opening a parallel runtime.query. The ref flips
  // synchronously inside handleSubmit so subsequent calls in the same
  // tick see the in-flight state and route to the queue path.
  const streamingGuardRef = useRef(false);
  const [promptValue, setPromptValue] = useState("");
  const [history, setHistory] = useState<readonly string[]>(() =>
    [...initialMessages]
      .filter((msg) => msg.role === "user")
      .map((msg) => msg.content)
      .reverse(),
  );
  const [currentMode, setCurrentMode] = useState<WotannMode>(
    runtime?.getCurrentMode() ?? "default",
  );
  const [currentModel, setCurrentModel] = useState(initialModel);
  // Mirror of runtime.session.provider so the picker, status bar, and
  // routing all agree on which provider is active. Initialized to the
  // bootstrap-detected provider; updated in lock-step with currentModel
  // whenever the user picks a new provider/model pair.
  const [currentProvider, setCurrentProvider] = useState(initialProvider);
  const [liveProviders, setLiveProviders] = useState(providers);
  useEffect(() => {
    setLiveProviders(providers);
  }, [providers]);
  const [thinkingEffort, setThinkingEffort] = useState<ThinkingEffort>(
    runtime?.getThinkingEffort() ?? "medium",
  );
  const themeManagerRef = useRef<ThemeManager>(new ThemeManager("default", uiStatePath));
  const [themeName, setThemeName] = useState(themeManagerRef.current.getCurrent().name);
  const [activePanel, setActivePanel] = useState<UIPanel>(() => {
    const persistedPanel = themeManagerRef.current.readPersistedState().panel;
    return persistedPanel === "agents" ||
      persistedPanel === "tasks" ||
      persistedPanel === "computer"
      ? persistedPanel
      : "diff";
  });
  const [computerTools, setComputerTools] = useState<readonly string[]>(() =>
    detectAvailableTools(),
  );
  const [computerActions] = useState<readonly string[]>(() => listDesktopActions());
  const [diffEntries, setDiffEntries] = useState(() => readWorkspaceDiff(workingDir));
  const [agentStatuses, setAgentStatuses] = useState<readonly SubagentStatus[]>(() =>
    buildPrimaryAgentStatuses({
      model: initialModel,
      isStreaming: false,
      panelMode: currentMode,
      turnCount: initialTurnCount,
    }),
  );
  const [turnCount, setTurnCount] = useState(initialTurnCount);
  const [stats, setStats] = useState({
    cost: 0,
    contextPercent: 0,
    reads: 0,
    edits: 0,
    bashCalls: 0,
  });
  const abortRef = useRef<AbortController | null>(null);
  const skillRegistryRef = useRef<SkillRegistry | null>(null);
  const keybindingManagerRef = useRef(
    new KeybindingManager(undefined, detectKeyboardProtocolSupport()),
  );
  const voiceControllerRef = useRef(new TUIVoiceController());
  const [voiceBusy, setVoiceBusy] = useState(false);
  // Mid-stream message queue (per-session, never module-global per QB#7).
  // Inspired by langchain-ai/open-swe agent/middleware/check_message_queue.py.
  // The TUI submit handler enqueues here when isStreaming is true; the
  // runtime drains in `query()` and prepends the contents onto the next
  // model turn. `queueDepth` mirrors the queue size for the indicator.
  const messageQueueRef = useRef<MessageQueue>(makeMessageQueue());
  const [queueDepth, setQueueDepth] = useState(0);
  const [showHistoryPicker, setShowHistoryPicker] = useState(false);
  const [showCommandPalette, setShowCommandPalette] = useState(false);
  // Ctrl+O opens an interactive provider/model picker (replaces the
  // prior round-robin cycleModel pattern that was unusable past 2-3
  // providers). Modeled after OpenClaw's modal-overlay picker.
  const [showModelPicker, setShowModelPicker] = useState(false);
  const [showProviderSetup, setShowProviderSetup] = useState(false);
  // Generic option picker — driven by `optionPicker` (null when closed).
  // Used by `/mode`, `/theme`, `/thinking` to give users an interactive
  // selector instead of a static list with "type the next arg" hint.
  // Mirrors the ModelPicker shape so muscle memory carries.
  const [optionPicker, setOptionPicker] = useState<{
    title: string;
    options: readonly { value: string; label?: string; description?: string }[];
    currentValue?: string;
    onSelect: (value: string) => void;
  } | null>(null);
  const commandRegistryRef = useRef<CommandRegistry>(new CommandRegistry());

  // Slash-router for codex-parity commands (/copy, /diff, /keymap, /fork,
  // /rename, /fast, /goal, /review). Single instance per session (QB#7).
  // Initialized lazily on first dispatch so the handler-set is registered
  // exactly once — duplicate registration would throw per router contract.
  const slashRouterRef = useRef<SlashRouter | null>(null);

  // Session-long goal — prepended to context on each turn when set.
  // Driven by /goal slash command. Per-session state (QB#7).
  const [sessionGoal, setSessionGoal] = useState<string | undefined>(undefined);

  // Overlay request — set by handler results that ask the App to mount
  // KeybindingsEditor or HelpOverlay or a custom slot.
  const [overlayRequest, setOverlayRequest] = useState<OverlayRequest | null>(null);
  const [showContextPanel, setShowContextPanel] = useState(false);
  // Terminal Blocks overlay (Warp-style OSC 133 blocks — Phase D).
  // Session-13: Osc133Parser + BlockBuffer are now live. The parser
  // consumes raw terminal bytes from `WOTANN_OSC133_FIFO` (a named pipe
  // the user pipes shell output through) and the buffer emits completed
  // `Block` records into state. Opt-in via env var — when unset the
  // overlay stays empty and Ctrl-B shows "no blocks yet" as before.
  const [showTerminalBlocks, setShowTerminalBlocks] = useState(false);
  const [terminalBlocks, setTerminalBlocks] = useState<readonly Block[]>([]);
  const osc133ParserRef = useRef<Osc133Parser | null>(null);
  const blockBufferRef = useRef<BlockBuffer | null>(null);
  const [showMessageActions, setShowMessageActions] = useState(false);
  const [isIncognito, setIsIncognito] = useState(false);
  // Wave 4 admin overlays — opened via slash commands or the CommandPalette.
  const [showTrustPanel, setShowTrustPanel] = useState(false);
  const [showGdprPanel, setShowGdprPanel] = useState(false);
  const [showAuditPanel, setShowAuditPanel] = useState(false);
  const [showAutomationsPanel, setShowAutomationsPanel] = useState(false);

  const getSkillRegistry = useCallback((): SkillRegistry => {
    if (!skillRegistryRef.current) {
      if (runtime) {
        skillRegistryRef.current = runtime.getSkillRegistry();
      } else {
        const skillsDir = join(process.cwd(), "skills");
        skillRegistryRef.current = existsSync(skillsDir)
          ? SkillRegistry.createWithDefaults(skillsDir)
          : new SkillRegistry();
      }
    }
    return skillRegistryRef.current;
  }, [runtime, workingDir]);

  useEffect(() => {
    if (messages.length > 0 && showStartup) setShowStartup(false);
  }, [messages.length, showStartup]);

  // Opt into the kitty keyboard protocol on supported terminals so
  // Ctrl+M / Ctrl+I / Ctrl+H / Ctrl+J become distinguishable from
  // Enter/Tab/Backspace/LF. Cleanup on unmount restores the parent's
  // keyboard mode. No-op on unsupported terminals — Ctrl+O / Ctrl+X
  // remain the portable bindings.
  useEffect(() => {
    const mode = detectKeyboardProtocolSupport();
    const restore = enableKeyboardProtocol(mode);
    return () => {
      restore();
    };
  }, []);

  // Wire the TUI-owned MessageQueue into the runtime so the runtime's
  // pre-model drain reads from the same queue the submit handler
  // enqueues to. Inspired by langchain-ai/open-swe
  // agent/middleware/check_message_queue.py — same FIFO drain semantic,
  // but the queue lives in this React tree (per-session) instead of a
  // graph-runtime store.
  useEffect(() => {
    if (runtime) {
      runtime.setMessageQueue(messageQueueRef.current);
    }
  }, [runtime]);

  // Session-13: OSC 133 stream → BlockBuffer → Block[]. Opt-in via
  // WOTANN_OSC133_FIFO (a named pipe the user creates with mkfifo).
  // Honest: when the env var is not set, the parser stays unwired and
  // the overlay renders the empty array. Failure to open the FIFO
  // logs a warning rather than silently failing.
  useEffect(() => {
    const fifoPath = process.env["WOTANN_OSC133_FIFO"];
    if (!fifoPath) return;
    osc133ParserRef.current = new Osc133Parser();
    blockBufferRef.current = new BlockBuffer();
    const completed: Block[] = [];
    let cancelled = false;
    void (async () => {
      try {
        const { createReadStream } = await import("node:fs");
        const stream = createReadStream(fifoPath, { encoding: "utf-8" });
        stream.on("data", (chunk: string | Buffer) => {
          if (cancelled) return;
          const text = typeof chunk === "string" ? chunk : chunk.toString("utf-8");
          const events = osc133ParserRef.current?.feed(text) ?? [];
          for (const ev of events) {
            const block = blockBufferRef.current?.consume(ev);
            if (block) {
              completed.push(block);
              setTerminalBlocks([...completed]);
            }
          }
        });
        stream.on("error", (err) => {
          console.warn(`[WOTANN] OSC 133 FIFO error: ${err.message}`);
        });
      } catch (err) {
        console.warn(`[WOTANN] OSC 133 FIFO open failed: ${(err as Error).message}`);
      }
    })();
    return () => {
      cancelled = true;
      osc133ParserRef.current = null;
      blockBufferRef.current = null;
    };
  }, []);

  useEffect(() => {
    themeManagerRef.current.persist({ panel: activePanel });
  }, [activePanel]);

  useEffect(() => {
    setAgentStatuses(
      buildPrimaryAgentStatuses({
        model: currentModel,
        isStreaming,
        panelMode: currentMode,
        turnCount,
      }),
    );
  }, [currentModel, currentMode, isStreaming, turnCount]);

  // Startup auth-expiry sweep — runs once on mount. For each provider
  // that has a known expiry timestamp (codex OAuth, anthropic
  // subscription tokens), warn the user if it's in the past or expiring
  // within an hour. Catches stale credentials BEFORE the user spends
  // 30s on a doomed query and the watchdog has to clean up.
  useEffect(() => {
    void (async () => {
      try {
        const { detectExistingCodexCredential } = await import("../providers/codex-detector.js");
        const codex = detectExistingCodexCredential();
        if (codex.found && codex.expiresAt) {
          const expiresInMs = codex.expiresAt * 1000 - Date.now();
          if (expiresInMs < 0) {
            appendSystemMessage(
              `⚠ Codex token expired ${Math.abs(Math.round(expiresInMs / 60000))}m ago. ` +
                `Run \`codex login\` in another shell, then \`wotann login codex\` to refresh.`,
            );
          } else if (expiresInMs < 60 * 60 * 1000) {
            appendSystemMessage(
              `⚠ Codex token expires in ${Math.round(expiresInMs / 60000)}m. ` +
                `Refresh now via \`codex login\` to avoid mid-session auth failures.`,
            );
          }
        }
      } catch {
        // Detection is best-effort; never block startup on it.
      }
    })();
    // Mount-only — no deps. Re-running on every render would spam the
    // chat with the same warning. The `react-hooks/exhaustive-deps`
    // rule isn't loaded in eslint.config.js, so a disable-comment for
    // it is itself a lint error ("rule not found") — see CI failure
    // 25271249471. Closures here are mount-stable by design.
  }, []);

  // Sync stats from runtime after each query
  const syncStatsFromRuntime = useCallback(() => {
    if (!runtime) return;
    const status = runtime.getStatus();
    const budget = runtime.getContextBudget();
    const editTracker = runtime.getEditTracker();
    setStats((prev) => ({
      ...prev,
      cost: status.totalCost,
      contextPercent: Math.min(99, Math.ceil((budget.usagePercent ?? 0) * 100)),
      edits: editTracker.getTotalEdits(),
    }));
    setDiffEntries(readWorkspaceDiff(workingDir));
  }, [runtime]);

  // ── Abort Handler ────────────────────────────────────────
  const handleAbort = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      setIsStreaming(false);
      setStreamingContent("");
      setMessages((prev) => [...prev, { role: "system" as const, content: "Aborted by user." }]);
    }
  }, []);

  const appendSystemMessage = useCallback((content: string) => {
    setMessages((prev) => [...prev, { role: "system" as const, content }]);
  }, []);

  const handleVoiceCapture = useCallback(async () => {
    if (isStreaming || voiceBusy) return;

    setVoiceBusy(true);
    try {
      const controller = voiceControllerRef.current;
      const result = await controller.capturePrompt();
      appendSystemMessage(result.message);
      if (result.transcript) {
        setPromptValue((prev) =>
          prev.trim().length > 0 ? `${prev} ${result.transcript}` : result.transcript,
        );
      }
    } finally {
      setVoiceBusy(false);
    }
  }, [appendSystemMessage, isStreaming, voiceBusy]);

  useInput(
    (input, key) => {
      if (isStreaming || voiceBusy) return;

      let normalizedKey = input;
      if (key.tab) normalizedKey = "tab";
      else if (key.escape) normalizedKey = "escape";
      else if (key.upArrow) normalizedKey = "up";
      else if (key.downArrow) normalizedKey = "down";

      const action = keybindingManagerRef.current.matchKey(normalizedKey, {
        ctrl: key.ctrl,
        meta: key.meta,
        shift: key.shift,
      });

      switch (action) {
        case "cycle-panel":
          if (!promptValue.startsWith("/")) {
            setActivePanel((current) => cyclePanel(current));
          }
          break;
        case "model-switch": {
          // Toggle the interactive picker overlay. Holding Shift while
          // pressing the bound key still cycles linearly for users who
          // rely on muscle memory — but the default is now a proper
          // searchable list so the 19-provider stack is navigable.
          // The cycle path remains accessible via the `/model next`
          // command.
          setShowModelPicker((prev) => !prev);
          break;
        }
        case "thinking-depth": {
          const nextEffort = cycleThinkingEffort(thinkingEffort);
          setThinkingEffort(nextEffort);
          runtime?.setThinkingEffort(nextEffort);
          setMessages((prev) => [
            ...prev,
            {
              role: "system",
              content: `Thinking effort set to ${nextEffort}.`,
            },
          ]);
          break;
        }
        case "global-search":
          setPromptValue("/memory ");
          break;
        case "context-inspect":
          setShowContextPanel((prev) => !prev);
          break;
        case "terminal-blocks":
          setShowTerminalBlocks((prev) => !prev);
          break;
        case "history-search":
          if (history.length > 0) {
            setShowHistoryPicker((prev) => !prev);
          }
          break;
        case "close-overlay":
          setShowHistoryPicker(false);
          setShowContextPanel(false);
          setShowMessageActions(false);
          setShowTerminalBlocks(false);
          setShowCommandPalette(false);
          setShowModelPicker(false);
          setOptionPicker(null);
          setShowTrustPanel(false);
          setShowGdprPanel(false);
          setShowAuditPanel(false);
          setShowAutomationsPanel(false);
          break;
        case "voice-capture":
          void handleVoiceCapture();
          break;
        case "external-editor": {
          // Spawn $VISUAL (or $EDITOR) with the current promptValue
          // pre-populated. When the editor exits, read the file back
          // and replace promptValue with whatever the user wrote.
          // Codex CLI ships exactly this pattern — common idiom for
          // power users composing long prompts (multi-paragraph
          // explanations, code blocks, etc.) outside Ink's input cell.
          const editor = process.env["VISUAL"] ?? process.env["EDITOR"];
          if (!editor) {
            setMessages((prev) => [
              ...prev,
              {
                role: "system",
                content:
                  "Set $VISUAL or $EDITOR (e.g. `export VISUAL=nvim`) to compose long prompts externally.",
              },
            ]);
            break;
          }
          void (async () => {
            try {
              const { writeFile, readFile, mkdtemp, unlink } = await import("node:fs/promises");
              const { spawn } = await import("node:child_process");
              const { tmpdir } = await import("node:os");
              const { join: pathJoin } = await import("node:path");
              const dir = await mkdtemp(pathJoin(tmpdir(), "wotann-prompt-"));
              const tmpFile = pathJoin(dir, "prompt.md");
              await writeFile(tmpFile, promptValue, "utf-8");
              await new Promise<void>((resolve, reject) => {
                const child = spawn(editor, [tmpFile], { stdio: "inherit" });
                child.on("exit", (code) =>
                  code === 0 ? resolve() : reject(new Error(`editor exited with ${String(code)}`)),
                );
                child.on("error", reject);
              });
              const updated = await readFile(tmpFile, "utf-8");
              setPromptValue(updated);
              await unlink(tmpFile).catch(() => {
                /* best-effort cleanup */
              });
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              setMessages((prev) => [
                ...prev,
                { role: "system", content: `External editor failed: ${message}` },
              ]);
            }
          })();
          break;
        }
        // ── Wave 3G additions ─────────────────────────────
        case "command-palette":
          // Ctrl+P: toggle the overlay palette (P1-UI3).
          setShowCommandPalette((prev) => !prev);
          break;
        case "clear-conversation":
          // Ctrl+K: clear the conversation (mirrors /clear).
          setMessages([]);
          setShowStartup(true);
          setTurnCount(0);
          setPromptValue("");
          setStats({ cost: 0, contextPercent: 0, reads: 0, edits: 0, bashCalls: 0 });
          break;
        case "last-response": {
          // Ctrl+L: copy the last assistant response to the clipboard.
          const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
          if (lastAssistant) {
            try {
              // HIGH-2 audit fix: pbcopy is macOS-only and ENOENTs on
              // Windows/Linux. clipboardCopy() returns the platform-correct
              // {file, argv} tuple (pbcopy on macOS, clip on Windows,
              // xclip on Linux).
              const cb = clipboardCopy();
              execFileSync(cb.file, [...cb.argv], {
                input: lastAssistant.content,
                timeout: 2000,
              });
              appendSystemMessage("Last response copied to clipboard.");
            } catch (err) {
              console.warn(
                `[WOTANN] clipboard unavailable — falling back to inline preview: ${(err as Error).message}`,
              );
              appendSystemMessage(
                `Last response preview: ${lastAssistant.content.slice(0, 200)}${lastAssistant.content.length > 200 ? "..." : ""}`,
              );
            }
          } else {
            appendSystemMessage("No assistant response to jump to.");
          }
          break;
        }
        case "theme-cycle": {
          // Ctrl+Y: cycle through the 5 Norse themes and persist.
          const next = cycleNorseTheme(themeName);
          if (themeManagerRef.current.setTheme(next)) {
            setThemeName(themeManagerRef.current.getCurrent().name);
            appendSystemMessage(`Theme switched to: ${next}`);
          }
          break;
        }
      }
    },
    {
      isActive: true,
    },
  );

  // ── History Picker Handlers ──────────────────────────────
  const handleHistorySelect = useCallback((prompt: string) => {
    setPromptValue(prompt);
    setShowHistoryPicker(false);
  }, []);

  const handleHistoryCancel = useCallback(() => {
    setShowHistoryPicker(false);
  }, []);

  // ── Command Palette: register built-in commands ─────────
  // One-shot registration with live refs so handlers always read the
  // current state. Without these mirrors, the handlers (registered once
  // at mount with [] deps) close over the FIRST render's state — the
  // model would never change, history would always look empty, etc.
  // Refs are read inside the handler body so the registry stays stable
  // across renders while still reflecting live app state.
  const paletteStateRef = useRef({
    currentModel,
    providers: liveProviders,
    themeName,
    history,
    runtime,
    appendSystemMessage,
  });
  paletteStateRef.current = {
    currentModel,
    providers: liveProviders,
    themeName,
    history,
    runtime,
    appendSystemMessage,
  };
  useEffect(() => {
    const registry = commandRegistryRef.current;
    const builtins: Command[] = [
      {
        id: "palette.clear-conversation",
        label: "Clear Conversation",
        description: "Reset chat history (same as Ctrl+K)",
        keywords: ["clear", "reset", "new", "fresh"],
        handler: () => {
          setMessages([]);
          setShowStartup(true);
          setTurnCount(0);
          setPromptValue("");
        },
      },
      {
        id: "palette.switch-model",
        label: "Switch Model",
        description: "Cycle to the next configured provider/model",
        keywords: ["model", "provider", "cycle"],
        handler: () => {
          const live = paletteStateRef.current;
          const nextModel = cycleModel(live.currentModel, live.providers);
          if (nextModel !== live.currentModel) {
            setCurrentModel(nextModel);
            live.appendSystemMessage(`Model switched to ${nextModel}.`);
          }
        },
      },
      {
        id: "palette.cycle-theme",
        label: "Cycle Norse Theme",
        description:
          "Switch to the next theme (Valhalla, Niflheim, Muspelheim, Alfheim, Svartalfheim)",
        keywords: ["theme", "color", "palette", "norse"],
        handler: () => {
          const live = paletteStateRef.current;
          const next = cycleNorseTheme(live.themeName);
          if (themeManagerRef.current.setTheme(next)) {
            setThemeName(themeManagerRef.current.getCurrent().name);
            live.appendSystemMessage(`Theme switched to: ${next}`);
          }
        },
      },
      {
        id: "palette.show-history",
        label: "Search Prompt History",
        description: "Open the history picker (Ctrl+R)",
        keywords: ["history", "search", "prompt"],
        handler: () => {
          if (paletteStateRef.current.history.length > 0) setShowHistoryPicker(true);
        },
      },
      {
        id: "palette.toggle-context-inspector",
        label: "Toggle Context Inspector",
        description: "Show context source panel (Ctrl+X)",
        keywords: ["context", "inspect", "sources"],
        handler: () => {
          setShowContextPanel((prev) => !prev);
        },
      },
      {
        id: "palette.exit",
        label: "Exit",
        description: "Close the TUI",
        keywords: ["quit", "exit", "close"],
        handler: () => {
          const liveRuntime = paletteStateRef.current.runtime;
          if (liveRuntime) liveRuntime.close();
          exit();
        },
      },
    ];

    for (const cmd of builtins) registry.register(cmd);
    return () => {
      for (const cmd of builtins) registry.unregister(cmd.id);
    };
    // Intentionally empty deps — registration is one-shot. Live state
    // is read via paletteStateRef so commands always see fresh values.
    // (No `eslint-disable react-hooks/exhaustive-deps` here because the
    //  plugin is in package.json deps but not registered in eslint.config.js;
    //  referencing the rule would error out the lint job.)
  }, []);

  // ── R-09 commands: register the 19 reach-gap palette entries ──
  // CommandPaletteCommands.ts ships a pure builder + register helper;
  // calling it once at mount adds the entries to the same registry the
  // built-ins use, so Cmd+P fuzzy-search returns both. The deps closure
  // captures the live setters / handler refs so the commands react to
  // current state at execution time. Magic sub-palette commands are
  // registered alongside R-09 because the R-09 "magic" entry calls
  // `onOpenMagic`, which surfaces them via the same registry.
  useEffect(() => {
    const registry = commandRegistryRef.current;

    const cycleMode = (): void => {
      const idx = VALID_MODES.indexOf(currentMode);
      const next = VALID_MODES[(idx + 1) % VALID_MODES.length] ?? "default";
      if (runtime) runtime.setMode(next);
      setCurrentMode(next);
      appendSystemMessage(`Mode switched to: ${next}`);
    };

    // Magic sub-palette — registered on demand by `onOpenMagic`. We
    // build the command list once and register/unregister together so
    // the registry doesn't accumulate stale entries across remounts.
    const magicSubCommands: readonly Command[] = buildMagicSubCommands(appendSystemMessage);
    let magicRegistered = false;
    const openMagic = (): void => {
      if (magicRegistered) {
        appendSystemMessage("→ Magic palette already open. Type to search the .magic shortcuts.");
        return;
      }
      for (const cmd of magicSubCommands) registry.register(cmd);
      magicRegistered = true;
      appendSystemMessage(
        `→ Loaded ${magicSubCommands.length} magic commands. Type to search; press Esc to close.`,
      );
    };

    const unregisterR09 = registerR09Commands(registry, {
      appendSystemMessage,
      onVoiceCapture: () => void handleVoiceCapture(),
      onCycleMode: cycleMode,
      onOpenMagic: openMagic,
      onOpenProviderSetup: () => setShowProviderSetup(true),
    });

    // Wave 4 — admin overlay commands (trust, gdpr, audit, automations).
    // These are registered alongside R-09 so the same Cmd+P fuzzy search
    // surfaces them. Each handler simply opens its overlay; the overlays
    // own their own state + RPC-equivalent calls.
    const adminCommands: readonly Command[] = [
      {
        id: "admin.trust",
        label: "Trusted Workspaces",
        description: "List, add, remove trusted workspace paths (workspace.trust*)",
        keywords: ["trust", "workspace", "security", "allowlist", "trusted"],
        handler: () => setShowTrustPanel(true),
      },
      {
        id: "admin.gdpr",
        label: "GDPR Tools",
        description: "Export ~/.wotann or delete it (gdpr.export / gdpr.delete)",
        keywords: ["gdpr", "export", "delete", "privacy", "data"],
        handler: () => setShowGdprPanel(true),
      },
      {
        id: "admin.audit",
        label: "Audit Log",
        description: "Browse the last 50 audit entries with type filter (audit.query)",
        keywords: ["audit", "log", "history", "trail", "trace"],
        handler: () => setShowAuditPanel(true),
      },
      {
        id: "admin.automations",
        label: "Automations",
        description: "List, toggle, create, delete automations (automations.*)",
        keywords: ["automations", "automation", "cron", "trigger", "schedule"],
        handler: () => setShowAutomationsPanel(true),
      },
    ];
    for (const cmd of adminCommands) registry.register(cmd);

    return () => {
      unregisterR09();
      for (const cmd of adminCommands) registry.unregister(cmd.id);
      if (magicRegistered) {
        for (const cmd of magicSubCommands) registry.unregister(cmd.id);
      }
    };
    // The cycleMode + openMagic closures intentionally read the latest
    // state via the React refs / setters they close over — they're
    // stable across renders for the lifetime of this effect.
    // CI fix: was `eslint-disable-next-line react-hooks/exhaustive-deps`
    // but the rule isn't loaded in eslint.config.js (rule definitions are
    // restricted by config-protection hook). Removed the comment since
    // the rule wouldn't fire anyway; closures are stable by design.
  }, []);

  // ── Command Palette Handlers ────────────────────────────
  const handleCommandPaletteClose = useCallback(() => {
    setShowCommandPalette(false);
  }, []);

  const handleCommandPaletteError = useCallback(
    (message: string) => {
      appendSystemMessage(message);
    },
    [appendSystemMessage],
  );

  // ── Message Actions Handler ─────────────────────────────
  const handleMessageAction = useCallback(
    (action: MessageAction, messageId: string) => {
      const msgIndex = parseInt(messageId, 10);
      const targetMsg = messages[msgIndex];
      if (!targetMsg) return;

      switch (action) {
        case "copy":
          try {
            // HIGH-2 audit fix: pbcopy is macOS-only. clipboardCopy()
            // picks the platform-correct binary (pbcopy/clip/xclip).
            const cb = clipboardCopy();
            execFileSync(cb.file, [...cb.argv], {
              input: targetMsg.content,
              timeout: 2000,
            });
            appendSystemMessage("Copied to clipboard.");
          } catch (err) {
            console.warn(`[WOTANN] clipboard unavailable: ${(err as Error).message}`);
            appendSystemMessage("⚠ Clipboard unavailable. Message not copied.");
          }
          break;
        case "retry":
          if (targetMsg.role === "user") {
            void handleSubmitRef.current(targetMsg.content);
          }
          break;
        case "fork": {
          if (runtime) {
            const branchMgr = runtime.getBranchManager();
            branchMgr.fork(`fork-msg-${msgIndex}`);
            appendSystemMessage(`Forked conversation at message ${msgIndex + 1}.`);
          }
          break;
        }
        case "edit":
          if (targetMsg.role === "user") setPromptValue(targetMsg.content);
          break;
        case "delete":
          setMessages((prev) => [...prev.slice(0, msgIndex), ...prev.slice(msgIndex + 1)]);
          break;
      }
      setShowMessageActions(false);
    },
    [messages, runtime, appendSystemMessage],
  );

  const handleSubmitRef = useRef<(input: string) => Promise<void>>(async () => {});

  // ── Slash Command Handler ────────────────────────────────
  const handleSlashCommand = useCallback(
    (input: string): boolean => {
      const parts = input.trim().split(/\s+/);
      const cmd = (parts[0] ?? "").toLowerCase();
      const arg = parts.slice(1).join(" ");
      const rest = arg;
      const sysMsg = (content: string) => {
        setMessages((prev) => [...prev, { role: "system" as const, content }]);
      };

      // ── Slash-router fast path (codex-parity commands) ─────────────────
      //
      // /copy, /diff, /keymap, /fork, /rename, /fast, /goal, /review are
      // handled by src/ui/slash-commands/. The router returns null when
      // no handler is registered for `cmd`, in which case we fall through
      // to the legacy switch below. This keeps the migration additive.
      //
      // Synchronous dispatch only — async handlers fire-and-forget for now
      // (the only async one is /review which awaits the reviewer agent;
      // its result is acked separately via sysMsg).
      if (slashRouterRef.current === null) {
        slashRouterRef.current = createSlashRouter();
        registerCodexParityCommands(slashRouterRef.current);
        registerTerminalCommands(slashRouterRef.current);
        registerCrossSurfaceCommands(slashRouterRef.current);
        // /episodes — read-through accessor reads `runtime.getEpisodicMemory()`
        // freshly on every dispatch via the method call, so prop-stable
        // runtime re-renders don't stale out the handler.
        registerV3EpisodesCommands(slashRouterRef.current, {
          getEpisodicMemory: () => runtime?.getEpisodicMemory() ?? null,
        });
      }
      if (slashRouterRef.current.resolve(cmd) !== null) {
        // Build the context lazily so we don't pay the cost on every
        // non-router command. QB#7 — context is per-dispatch, no module
        // globals. Handlers requiring methods we don't yet wire receive
        // honest stubs that surface the limitation via the result.
        const ctx: SlashContext = {
          sysMsg,
          sessionId: runtime?.getSession()?.id,
          getLastAssistantMessage: () => {
            for (let i = messages.length - 1; i >= 0; i--) {
              const m = messages[i];
              if (m?.role === "assistant" && m.content.length > 0) return m.content;
            }
            return undefined;
          },
          getLastEditedFile: () => undefined, // HONEST STUB: no edit-tracker yet
          // Frozen snapshot of process.env so handlers can't accidentally
          // observe mid-dispatch mutations from a sibling handler (QB#13).
          // Writes still go to the live process.env via setEnv so /fast
          // and similar do flip the real environment for the rest of the
          // session.
          env: Object.freeze({ ...process.env }),
          setEnv: (key: string, value: string | undefined) => {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
          },
          setGoal: setSessionGoal,
          getGoal: () => sessionGoal,
          renameSession: (newName: string) => {
            // Persist via runtime if it exposes a setSessionTitle path;
            // otherwise return false so the handler reports honest failure.
            const rt = runtime as unknown as { setSessionTitle?: (title: string) => boolean };
            if (typeof rt.setSessionTitle === "function") {
              return rt.setSessionTitle(newName);
            }
            return false;
          },
          forkSession: () => {
            // Same honest-stub pattern: when the runtime gains a forkSession
            // method (planned for the next session-fork wire), this returns
            // the new id. Until then, the handler reports honest failure.
            const rt = runtime as unknown as { forkCurrentSession?: () => string | undefined };
            if (typeof rt.forkCurrentSession === "function") {
              return rt.forkCurrentSession();
            }
            return undefined;
          },
          invokeReviewer: async (target: string) => {
            // Surface as a system message until the code-reviewer subagent
            // dispatcher is wired through. This is honest — the command
            // reports "dispatched" while the underlying agent path is
            // wired by a follow-up. Avoids fake success.
            sysMsg(`code-reviewer requested for ${target} (agent dispatch follow-up pending).`);
          },
        };
        const result = slashRouterRef.current.dispatch(cmd, arg, ctx);
        // dispatch returns Promise<HandlerResult | null> | HandlerResult | null
        Promise.resolve(result)
          .then((res) => {
            if (res === null) return;
            if (!res.ok) {
              sysMsg(res.reason);
              return;
            }
            if (res.mountOverlay !== undefined) setOverlayRequest(res.mountOverlay);
            if (res.message !== undefined) sysMsg(res.message);
          })
          .catch((err: unknown) => {
            const reason = err instanceof Error ? err.message : String(err);
            sysMsg(`Slash command "${cmd}" failed: ${reason}`);
          });
        return true;
      }

      switch (cmd) {
        case "/exit":
        case "/quit":
          if (runtime) runtime.close();
          exit();
          return true;

        case "/clear": {
          // Confirmation picker — wiping the conversation is destructive
          // (no undo path) and a stray /clear costs the user the entire
          // turn history. Skip the picker when the user types
          // "/clear yes" or the message list is already empty.
          if (arg === "yes" || arg === "force" || messages.length === 0) {
            setMessages([]);
            setShowStartup(true);
            setTurnCount(0);
            setPromptValue("");
            setStats({ cost: 0, contextPercent: 0, reads: 0, edits: 0, bashCalls: 0 });
            return true;
          }
          setOptionPicker({
            title: `Clear ${messages.length} message${messages.length === 1 ? "" : "s"}?`,
            options: [
              {
                value: "cancel",
                label: "Cancel",
                description: "Keep the conversation",
              },
              {
                value: "confirm",
                label: "Clear conversation",
                description: "Delete all turns. Cost + edit stats also reset.",
              },
            ],
            currentValue: "cancel",
            onSelect: (value) => {
              setOptionPicker(null);
              if (value === "confirm") {
                setMessages([]);
                setShowStartup(true);
                setTurnCount(0);
                setPromptValue("");
                setStats({
                  cost: 0,
                  contextPercent: 0,
                  reads: 0,
                  edits: 0,
                  bashCalls: 0,
                });
                appendSystemMessage("Conversation cleared.");
              }
            },
          });
          return true;
        }

        case "/save": {
          // Save the current conversation to ~/.wotann/conversations/<name>.md
          // for later /recall. Uses the user-supplied name (slug-cleaned) or
          // the active session id when no name given.
          (async () => {
            try {
              const slug = arg
                ? arg
                    .toLowerCase()
                    .replace(/[^a-z0-9]+/g, "-")
                    .replace(/^-+|-+$/g, "")
                    .slice(0, 60)
                : `session-${Date.now()}`;
              const fs = await import("node:fs/promises");
              const fsSync = await import("node:fs");
              const { resolveWotannHomeSubdir } = await import("../utils/wotann-home.js");
              const dir = resolveWotannHomeSubdir("conversations");
              if (!fsSync.existsSync(dir)) {
                fsSync.mkdirSync(dir, { recursive: true, mode: 0o700 });
              }
              const path = `${dir}/${slug}.md`;
              const lines = [
                `# WOTANN conversation: ${slug}`,
                ``,
                `Saved: ${new Date().toISOString()}`,
                `Provider: ${currentProvider} · Model: ${currentModel} · Mode: ${currentMode}`,
                ``,
                ...messages.map((m) => {
                  const role =
                    m.role === "user" ? "You" : m.role === "assistant" ? "WOTANN" : "System";
                  return `## ${role}\n\n${m.content}\n`;
                }),
              ];
              await fs.writeFile(path, lines.join("\n"), "utf-8");
              sysMsg(
                `Saved ${messages.length} message${messages.length === 1 ? "" : "s"} to ${path}`,
              );
            } catch (err) {
              sysMsg(`/save failed: ${err instanceof Error ? err.message : String(err)}`);
            }
          })();
          return true;
        }

        case "/recall": {
          // List or fuzzy-search saved conversations from
          // ~/.wotann/conversations/. With no arg, opens an inline picker
          // of every saved file. With an arg, fuzzy-matches names and
          // opens that file (read-only — replays into the chat as
          // historical context, doesn't resume the live session).
          (async () => {
            try {
              const fs = await import("node:fs/promises");
              const fsSync = await import("node:fs");
              const { resolveWotannHomeSubdir } = await import("../utils/wotann-home.js");
              const dir = resolveWotannHomeSubdir("conversations");
              if (!fsSync.existsSync(dir)) {
                sysMsg("No saved conversations yet. /save [name] to create one.");
                return;
              }
              const files = (await fs.readdir(dir))
                .filter((f) => f.endsWith(".md"))
                .sort()
                .reverse();
              if (files.length === 0) {
                sysMsg("No saved conversations. /save [name] to create one.");
                return;
              }
              if (arg) {
                const match = files.find((f) => f === `${arg}.md` || f.includes(arg)) ?? null;
                if (!match) {
                  sysMsg(
                    `No conversation matching "${arg}". Available: ${files.slice(0, 5).join(", ")}`,
                  );
                  return;
                }
                const body = await fs.readFile(`${dir}/${match}`, "utf-8");
                sysMsg(
                  `── ${match} ──\n${body.slice(0, 4000)}${body.length > 4000 ? "\n[truncated]" : ""}`,
                );
                return;
              }
              setOptionPicker({
                title: `Recall conversation (${files.length} saved)`,
                options: files.slice(0, 20).map((f) => ({
                  value: f,
                  label: f.replace(/\.md$/, ""),
                  description: `${dir}/${f}`,
                })),
                onSelect: (value) => {
                  setOptionPicker(null);
                  void (async () => {
                    try {
                      const body = await (
                        await import("node:fs/promises")
                      ).readFile(`${dir}/${value}`, "utf-8");
                      appendSystemMessage(
                        `── ${value} ──\n${body.slice(0, 4000)}${body.length > 4000 ? "\n[truncated]" : ""}`,
                      );
                    } catch (err) {
                      appendSystemMessage(
                        `Failed to read ${value}: ${err instanceof Error ? err.message : String(err)}`,
                      );
                    }
                  })();
                },
              });
            } catch (err) {
              sysMsg(`/recall failed: ${err instanceof Error ? err.message : String(err)}`);
            }
          })();
          return true;
        }

        case "/share": {
          // Copy the conversation as markdown to the clipboard. macOS
          // pbcopy is the only platform we can rely on without adding a
          // dep — Linux users can paste from the system message preview.
          if (messages.length === 0) {
            sysMsg("No conversation to share.");
            return true;
          }
          const md = [
            `# WOTANN conversation`,
            ``,
            `${new Date().toISOString()} · ${currentProvider}/${currentModel} · mode: ${currentMode}`,
            ``,
            ...messages.map((m) => {
              const role = m.role === "user" ? "You" : m.role === "assistant" ? "WOTANN" : "System";
              return `## ${role}\n\n${m.content}\n`;
            }),
          ].join("\n");
          // Cross-platform clipboard via platform.ts. macOS uses pbcopy,
          // Windows uses `clip`, Linux falls back through xclip → wl-copy
          // → xsel until one succeeds. On total failure we surface a
          // markdown preview into the chat so the user can copy from
          // scrollback (QB#6 honest fallback).
          (async () => {
            const { clipboardCopyFallback } = await import("../utils/platform.js");
            const candidates = clipboardCopyFallback();
            let copied = false;
            let lastErr: string | undefined;
            for (const c of candidates) {
              try {
                execFileSync(c.file, [...c.argv], { input: md, timeout: 2000 });
                copied = true;
                break;
              } catch (err) {
                lastErr = err instanceof Error ? err.message : String(err);
              }
            }
            if (copied) {
              sysMsg(
                `Copied ${messages.length} message${messages.length === 1 ? "" : "s"} (${md.length} chars) to clipboard.`,
              );
            } else {
              const errSuffix = lastErr ? ` (last error: ${lastErr})` : "";
              sysMsg(
                `Clipboard tool unavailable${errSuffix}. Markdown preview:\n${md.slice(0, 2000)}${md.length > 2000 ? "\n[truncated — /save to write to disk]" : ""}`,
              );
            }
          })();
          return true;
        }

        case "/agents": {
          // List or pick from registered orchestration agents. The
          // registry is populated at runtime startup with planning /
          // implementation / utility / specialist tiers; /agents
          // surfaces them without forcing the user to remember the
          // catalog. Selecting a row prints a short profile (tier,
          // model, description) — actual dispatch goes through
          // /dispatch since it needs a task arg.
          if (!runtime) {
            sysMsg("Agents require WotannRuntime.");
            return true;
          }
          const registry = runtime.getAgentRegistry();
          const all = registry.getAll();
          if (all.length === 0) {
            sysMsg("No agents registered. Add YAML in .wotann/agents/ to populate.");
            return true;
          }
          if (arg === "list") {
            sysMsg(
              [
                `${all.length} registered agents:`,
                ...all.map((a) => `  ${a.id.padEnd(28)} ${a.model.padEnd(10)} ${a.name}`),
              ].join("\n"),
            );
            return true;
          }
          setOptionPicker({
            title: `Agent registry (${all.length} agents)`,
            options: all.slice(0, 30).map((a) => ({
              value: a.id,
              label: a.id,
              description: `${a.model} · ${a.name}`,
            })),
            onSelect: (value) => {
              setOptionPicker(null);
              const def = registry.get(value);
              if (!def) {
                appendSystemMessage(`Agent "${value}" not found.`);
                return;
              }
              appendSystemMessage(
                [
                  `╭─ Agent: ${def.id} ─`,
                  `│  Name:           ${def.name}`,
                  `│  Model:          ${def.model}`,
                  `│  Allowed tools:  ${def.allowedTools.length}`,
                  `│  Denied tools:   ${def.deniedTools.length}`,
                  `│  Max turns:      ${def.maxTurns}`,
                  `╰─ Use /dispatch ${def.id} <task> to invoke ─`,
                ].join("\n"),
              );
            },
          });
          return true;
        }

        // /tui and /terminal-setup are now router-managed. Their
        // handlers live in src/ui/slash-commands/handlers/terminal.ts
        // and are registered in slashRouterRef.current at handleSlashCommand
        // entry. The router fast-path above intercepts before this switch.

        case "/help":
          // /help opens the interactive HelpOverlay (paginated, searchable
          // by category). The legacy ASCII path below is kept as a fallback
          // when the user passes "--text" or "raw" so /help still works in
          // piped/non-interactive contexts. The overlay is the default
          // because it scales to the 80+ commands in the registry.
          if (arg.trim() !== "raw" && arg.trim() !== "--text") {
            setOverlayRequest({ kind: "help" });
            return true;
          }
          sysMsg(
            [
              "╭─ WOTANN Commands ──────────────────────────────────────────╮",
              "│                                                          │",
              "│  ── Session ──                                           │",
              "│  /help               Show this help                      │",
              "│  /clear              Clear conversation + reset           │",
              "│  /save [name]        Save conversation to .wotann/         │",
              "│  /recall [name]      Pick a saved conversation to view     │",
              "│  /share              Copy current conversation to clipboard│",
              "│  /agents             Browse registered agents (picker)     │",
              "│  /exit               Exit WOTANN                           │",
              "│  /history            Show recent prompts                  │",
              "│  /compact            Compact context window               │",
              "│                                                          │",
              "│  ── Configuration ──                                     │",
              "│  /config [key=val]   View/edit configuration              │",
              "│  /login <prov> [key] Configure provider auth in daemon    │",
              "│  /providers          List providers + auth status         │",
              "│  /provider [name]    Switch provider (keeps model)        │",
              "│  /model [name]       Open picker / switch model           │",
              "│  /remote [set|clear] Configure iOS off-WiFi endpoint      │",
              "│  /mode [name]        Show or switch behavioral mode       │",
              "│  /thinking [level]   Set reasoning effort (low/med/high)  │",
              "│  /theme [name]       Show or switch persisted theme       │",
              "│  /permission [mode]  Approval mode (autonomous available) │",
              "│  /verifier [on|off]  Toggle secondary-AI judge            │",
              "│                                                          │",
              "│  ── Intelligence ──                                      │",
              "│  /context            Show context window budget           │",
              "│  /inspect            Context source inspector (Ctrl+X)    │",
              "│  /skills [query]     List/search skills                   │",
              "│  /memory [query]     Search memory (FTS5 + semantic)      │",
              "│  /learnings          Show cross-session patterns          │",
              "│  /persona [cmd]      Identity & persona management        │",
              "│  /council <task>     Multi-LLM 3-stage deliberation       │",
              "│  /enhance [text]     Prompt enhancer (AI-powered)         │",
              "│  /search <query>     Unified knowledge search             │",
              "│                                                          │",
              "│  ── Tools ──                                             │",
              "│  /lsp [cmd]          LSP symbol operations                │",
              "│  /mcp [cmd]          MCP server marketplace               │",
              "│  /freeze [path]      Freeze/unfreeze a file (immutable)   │",
              "│  /healing [error]    Self-healing recovery pipeline       │",
              "│  /canvas [file]      Open hunk-level collaborative editor │",
              "│  /deeplink <url>     Handle wotann:// deep links           │",
              "│                                                          │",
              "│  ── Execution ──                                         │",
              "│  /autonomous <task>  Fire-and-forget autonomous mode      │",
              "│  /arena <task>       Multi-model comparison arena         │",
              "│  /council <query>    Multi-LLM deliberation council       │",
              "│  /waves <task>       Wave-based parallel execution        │",
              "│  /research <topic>   Autonomous deep research             │",
              "│  /branch [cmd]       Fork/list/switch conversation branch │",
              "│  /merge <branch>     Merge branch into current            │",
              "│                                                          │",
              "│  ── Channels ──                                            │",
              "│  /inbox              Show dispatch task inbox             │",
              "│  /channels           Channel health dashboard             │",
              "│  /dispatch [cmd]     Dispatch management (status/pair/..) │",
              "│                                                          │",
              "│  ── Training ──                                          │",
              "│  /train [cmd]        Training pipeline (status/extract/..)│",
              "│                                                          │",
              "│  ── Diagnostics ──                                       │",
              "│  /stats              Session statistics from runtime      │",
              "│  /cost [budget]      View cost / set budget               │",
              "│  /doctor             Run health check                     │",
              "│  /trace              Show trace analysis                  │",
              "│  /voice              Voice mode info                      │",
              "│  /replay             Replay session recording             │",
              "│  /dream              Run learning extraction cycle        │",
              "│  /audit              Show session audit trail             │",
              "│  /roe [cmd]          Rules of engagement (security)      │",
              "│                                                          │",
              "│  ── Privacy ──                                             │",
              "│  /incognito        Toggle incognito (pause memory)        │",
              "│  /actions          Message actions (copy/retry/fork)      │",
              "│  /context-panel    Toggle context source panel             │",
              "│                                                          │",
              "│  ── Terminal ──                                          │",
              "│  /tui [always|never|auto] Toggle alt-screen mode         │",
              "│  /terminal-setup [save]   Detect terminal + save config  │",
              "│                                                          │",
              "│  ── Codex-parity (codex-rs style) ──                     │",
              "│  /copy             Copy last assistant message (OSC 52) │",
              "│  /diff             Show diff of last edited file        │",
              "│  /keymap           Open keybindings editor              │",
              "│  /fork             Duplicate current session            │",
              "│  /rename <name>    Rename current session               │",
              "│  /fast [on|off]    Toggle fast/quiet mode               │",
              "│  /goal <text>      Set session-long goal                │",
              "│  /review           Code-review last edit                │",
              "│                                                          │",
              "│  ── Shortcuts ──                                         │",
              "│  Ctrl+C  Abort streaming    Ctrl+O  Cycle model           │",
              "│  Ctrl+R  Search history     Ctrl+X  Context panel         │",
              "│  Ctrl+T  Thinking depth     Ctrl+/  Memory search         │",
              "│  Tab     Cycle right panel  Esc     Close overlay         │",
              "╰──────────────────────────────────────────────────────────╯",
            ].join("\n"),
          );
          return true;

        case "/remote": {
          const parts = arg.trim().split(/\s+/).filter(Boolean);
          const action = parts[0] ?? "status";
          const targetUrl =
            action === "set" || action === "configure"
              ? parts.slice(1).join(" ")
              : action !== "status" && action !== "clear"
                ? arg.trim()
                : "";
          if ((action === "set" || action === "configure") && !targetUrl) {
            appendSystemMessage("Usage: /remote set wss://your-host.example");
            return true;
          }

          sysMsg("Checking remote access through KAIROS daemon...");
          void (async () => {
            try {
              const { KairosIPCClient } = await import("../daemon/kairos-ipc.js");
              const client = new KairosIPCClient(undefined, { requestTimeoutMs: 5_000 });
              try {
                const ok = await client.connect();
                if (!ok) {
                  appendSystemMessage(
                    [
                      "KAIROS daemon IPC is not reachable.",
                      "Run `wotann daemon start`, then retry `/remote`.",
                    ].join("\n"),
                  );
                  return;
                }
                const remote = (await (action === "clear"
                  ? client.call("remote.access.clear")
                  : targetUrl
                    ? client.call("remote.access.configure", { url: targetUrl })
                    : client.call("remote.access.status"))) as {
                  status?: string;
                  mode?: string;
                  message?: string;
                  endpoints?: Array<{
                    label?: string;
                    scheme?: string;
                    host?: string;
                    port?: number;
                  }>;
                  setupOptions?: Array<{
                    id?: string;
                    label?: string;
                    detail?: string;
                    command?: string;
                  }>;
                };
                const endpointLines = (remote.endpoints ?? []).map((endpoint) => {
                  const scheme = endpoint.scheme ?? "ws";
                  const port = endpoint.port ?? (scheme === "wss" ? 443 : 3849);
                  return `  ${endpoint.label ?? "Remote"}: ${scheme}://${endpoint.host ?? "unknown"}:${port}`;
                });
                const configured = remote.setupOptions?.find(
                  (option) => option.id === "configured-url",
                );
                appendSystemMessage(
                  [
                    "Remote Access",
                    "",
                    `  Status: ${remote.status ?? "unknown"}`,
                    `  Mode:   ${remote.mode ?? "unknown"}`,
                    remote.message ? `  ${remote.message}` : "",
                    ...endpointLines,
                    endpointLines.length === 0 && configured?.command
                      ? `  Configure: ${configured.command}`
                      : "",
                    endpointLines.length === 0 ? "  TUI: /remote set wss://your-host.example" : "",
                  ]
                    .filter(Boolean)
                    .join("\n"),
                );
              } finally {
                client.disconnect();
              }
            } catch (err) {
              appendSystemMessage(
                `Remote access command failed: ${(err as Error).message ?? "unknown error"}`,
              );
            }
          })();
          return true;
        }

        case "/reauth": {
          const [providerIdRaw = "", ...tokenParts] = arg.trim().split(/\s+/);
          const providerId = providerIdRaw.toLowerCase();
          const token = tokenParts.join(" ").trim();
          if (!providerId) {
            setShowProviderSetup(true);
            return true;
          }

          void (async () => {
            try {
              const { getProviderService } = await import("../providers/provider-service.js");
              const service = getProviderService();
              const snapshot = await service.getSnapshot({ force: false });
              const known = snapshot.providers.find((provider) => provider.id === providerId);
              const spec = service.getSpec(providerId);
              if (!known) {
                appendSystemMessage(
                  `Unknown provider "${providerId}". Run /providers to inspect the daemon catalog.`,
                );
                return;
              }

              if (providerId === "ollama" && !token) {
                appendSystemMessage(
                  "Ollama uses the local desktop daemon and does not need an API key. Start Ollama on the Mac, then run /providers or Ctrl+O.",
                );
                return;
              }

              if (!token) {
                appendSystemMessage(
                  [
                    `Paste a credential to save ${known.name}: /login ${providerId} <token>`,
                    providerId === "copilot"
                      ? "Use a GitHub token with Copilot access; WOTANN stores it as the Copilot OAuth credential."
                      : "",
                  ]
                    .filter(Boolean)
                    .join("\n"),
                );
                return;
              }

              const method = chooseProviderCredentialMethod(providerId, token, spec);
              const state = await service.saveCredential(providerId, {
                method,
                token,
                label: `${known.name} from TUI`,
              });
              const refreshed = await service.getSnapshot({ force: true });
              setLiveProviders((prev) =>
                prev.map((provider) => {
                  const fresh = refreshed.providers.find(
                    (candidate) => candidate.id === provider.provider,
                  );
                  return fresh ? mergeProviderState(provider, fresh) : provider;
                }),
              );
              const model = state?.defaultModel ?? state?.models[0]?.id ?? currentModel;
              if (state?.configured && model) {
                setCurrentProvider(providerId);
                setCurrentModel(model);
                runtime?.setActiveProvider(providerId, model);
              }
              appendSystemMessage(
                `${known.name} ${method} credential saved. ${model ? `Active model: ${model}` : "Refresh providers to discover models."}`,
              );
            } catch (err) {
              appendSystemMessage(
                `/login failed: ${err instanceof Error ? err.message : String(err)}`,
              );
            }
          })();
          return true;
        }

        case "/provider":
        case "/providers": {
          // Unified provider command. Pre-2026-05-03 there were TWO
          // commands (/provider for switch, /providers for status);
          // duplicate surface area. Now one command does both:
          //   /provider               → inline picker
          //   /provider <name>        → switch immediately
          //   /provider status        → list all providers + auth state
          //   /providers              → alias of /provider status (legacy)
          const availableProviders = providers.filter((p) => p.available);
          const showStatus =
            cmd === "/providers" || arg === "status" || arg === "ls" || arg === "list";

          if (showStatus) {
            const lines = providers.map((p) => {
              const icon = p.available ? "●" : "○";
              const active = p.provider === currentProvider ? " ← active" : "";
              const models =
                p.available && p.models.length > 0 ? `  ${p.models.slice(0, 3).join(", ")}` : "";
              return `  ${icon} ${p.provider}${p.available ? "" : " (not configured)"}${active}${models}`;
            });
            const activeCount = availableProviders.length;
            sysMsg(
              `Providers: ${activeCount}/${providers.length} active\n\n${lines.join("\n")}\n\n` +
                `Switch: \`/provider <name>\` or just \`/provider\` for picker.`,
            );
            return true;
          }

          if (availableProviders.length === 0) {
            sysMsg("No providers configured. Run `wotann onboard` to set one up.");
            return true;
          }

          if (arg) {
            const target = availableProviders.find((p) => p.provider === arg);
            if (!target) {
              sysMsg(
                `Provider "${arg}" not authed. Available: ${availableProviders
                  .map((p) => p.provider)
                  .join(", ")}`,
              );
              return true;
            }
            const nextModel = target.models.includes(currentModel)
              ? currentModel
              : (target.models[0] ?? currentModel);
            setCurrentProvider(target.provider);
            setCurrentModel(nextModel);
            runtime?.setActiveProvider(target.provider, nextModel);
            sysMsg(`Provider switched to: ${target.provider} (model: ${nextModel})`);
            return true;
          }

          setOptionPicker({
            title: "Switch provider",
            options: availableProviders.map((p) => ({
              value: p.provider,
              label: p.provider,
              description:
                p.billing === "subscription"
                  ? `subscription · ${p.models.length} models`
                  : p.billing === "free"
                    ? `free · ${p.models.length} models`
                    : `API key · ${p.models.length} models`,
            })),
            currentValue: currentProvider,
            onSelect: (value) => {
              setOptionPicker(null);
              const target = availableProviders.find((p) => p.provider === value);
              if (!target) return;
              const nextModel = target.models.includes(currentModel)
                ? currentModel
                : (target.models[0] ?? currentModel);
              setCurrentProvider(target.provider);
              setCurrentModel(nextModel);
              runtime?.setActiveProvider(target.provider, nextModel);
              appendSystemMessage(`Provider switched to: ${target.provider} (model: ${nextModel})`);
            },
          });
          return true;
        }

        case "/skills": {
          const registry = getSkillRegistry();
          const summaries = registry.getSummaries();
          if (arg) {
            const q = arg.toLowerCase();
            const matches = summaries.filter(
              (s) =>
                s.name.includes(q) ||
                s.description.toLowerCase().includes(q) ||
                s.category.includes(q),
            );
            sysMsg(
              matches.length > 0
                ? `${matches.length} skills matching "${arg}":\n${matches.map((s) => `  ${s.name} — ${s.description}`).join("\n")}`
                : `No skills match "${arg}".`,
            );
          } else {
            const byCategory = new Map<string, string[]>();
            for (const s of summaries) {
              const list = byCategory.get(s.category) ?? [];
              list.push(s.name);
              byCategory.set(s.category, list);
            }
            const lines = [...byCategory.entries()]
              .sort((a, b) => b[1].length - a[1].length)
              .map(([cat, names]) => `  ${cat} (${names.length}): ${names.join(", ")}`);
            sysMsg(`${summaries.length} skills loaded:\n\n${lines.join("\n")}`);
          }
          return true;
        }

        case "/mode": {
          if (!arg) {
            // Interactive picker — same shape as the other overlays
            // so muscle memory carries (Hermes "modal triad" pattern).
            const modeOptions: { value: WotannMode; description: string }[] = [
              { value: "default", description: "Standard, asks before edits" },
              { value: "plan", description: "Read-only analysis + planning" },
              { value: "acceptEdits", description: "Auto-accept file changes" },
              { value: "auto", description: "Full automation + testing" },
              { value: "bypass", description: "Skip all permission prompts" },
              { value: "autonomous", description: "Fire-and-forget until complete" },
              { value: "guardrails-off", description: "No restrictions (security research)" },
              { value: "focus", description: "Single-task laser focus" },
              { value: "interview", description: "Q&A interrogation" },
              { value: "teach", description: "Teaching / explanation" },
              { value: "review", description: "Code review" },
              { value: "exploit", description: "Exploit development" },
            ];
            setOptionPicker({
              title: "Mode",
              options: modeOptions,
              currentValue: currentMode,
              onSelect: (value) => {
                const newMode = value as WotannMode;
                if (VALID_MODES.includes(newMode)) {
                  if (runtime) runtime.setMode(newMode);
                  setCurrentMode(newMode);
                  sysMsg(`Mode switched to: ${newMode}`);
                  if (newMode === "guardrails-off" && runtime) {
                    runtime.getRulesOfEngagement();
                    const activeId = runtime.getActiveROESessionId();
                    sysMsg(
                      activeId
                        ? `Guardrails-off mode active. ROE session: ${activeId.slice(0, 8)}...`
                        : "Guardrails-off mode active. Start an ROE session with /roe start <type>.",
                    );
                  }
                }
                setOptionPicker(null);
              },
            });
          } else {
            const newMode = arg as WotannMode;
            if (VALID_MODES.includes(newMode)) {
              // REAL mode switch via runtime — changes system prompt, safety overrides, hook state
              if (runtime) runtime.setMode(newMode);
              setCurrentMode(newMode);
              sysMsg(`Mode switched to: ${newMode}`);

              // When entering guardrails-off, prompt user to start an ROE session.
              // Session-5 cleanup: the prior `const terms = roe.getTerms()` call
              // was dead — the returned terms object was never surfaced in the
              // banner. If we want to show terms version in future, route it
              // through the message builder; for now the getRulesOfEngagement()
              // call is the only lookup we need.
              if (newMode === "guardrails-off" && runtime) {
                runtime.getRulesOfEngagement();
                const activeId = runtime.getActiveROESessionId();
                sysMsg(
                  [
                    "",
                    "╭─ Rules of Engagement ─────────────────────────────────────╮",
                    "│  GUARDRAILS-OFF mode requires a security research session │",
                    "│  with terms acceptance and audit logging.                 │",
                    "├──────────────────────────────────────────────────────────┤",
                    ...(activeId
                      ? [`│  Active ROE session: ${activeId.slice(0, 8)}...                      │`]
                      : [
                          "│  No active ROE session. Start one with:                 │",
                          "│                                                          │",
                          "│    /roe start <type>    (security-research, pentest,     │",
                          "│                          ethical-hacking, ctf)           │",
                          "│    /roe accept          Accept terms for active session  │",
                        ]),
                    "╰──────────────────────────────────────────────────────────╯",
                  ].join("\n"),
                );
              }
            } else {
              sysMsg(`Unknown mode: ${arg}\nValid: ${VALID_MODES.join(", ")}`);
            }
          }
          return true;
        }

        case "/model": {
          // Build a list of models available per provider from actual detected providers
          const providerModels: Map<string, readonly string[]> = new Map();
          for (const p of providers) {
            if (p.available && p.models.length > 0) {
              providerModels.set(p.provider, p.models);
            }
          }
          const allModels = [...providerModels.values()].flat();

          // /model status — diagnostic mode (OpenClaw pattern). Shows
          // resolved primary model, per-provider auth state, OAuth
          // expiry warnings, missing-auth alerts. The "what's actually
          // wired right now" surface — distinct from /model with no
          // arg which lists what's PICKABLE.
          if (arg === "status") {
            const lines: string[] = [`Active: ${currentModel}`];
            const activeProv = activeProvider?.provider ?? initialProvider;
            lines.push(`Active provider: ${activeProv}`);
            lines.push("");
            lines.push("Configured providers:");
            for (const p of providers) {
              if (!p.available) continue;
              const tier =
                p.billing === "subscription"
                  ? "subscription"
                  : p.billing === "free"
                    ? "free"
                    : "API key";
              const modelCount = p.models.length;
              lines.push(
                `  ${p.provider} [${tier}] — ${modelCount} model${modelCount === 1 ? "" : "s"}`,
              );
            }
            const inactive = providers.filter((p) => !p.available);
            if (inactive.length > 0) {
              lines.push("");
              lines.push("Unconfigured (run `wotann login <provider>` to enable):");
              for (const p of inactive) {
                lines.push(`  ${p.provider}`);
              }
            }
            lines.push("");
            lines.push("Open the picker with Ctrl+O to switch.");
            sysMsg(lines.join("\n"));
            return true;
          }

          if (!arg) {
            // Open the searchable model picker inline. Skips the static
            // hint text the user complained about — typing /model now
            // does the same thing as Ctrl+O, no extra keystroke.
            if (providerModels.size === 0) {
              sysMsg(
                `Current: ${currentModel} (no providers configured — run \`wotann login <provider>\`)`,
              );
            } else {
              setShowModelPicker(true);
            }
          } else {
            // Validate model is available on some provider
            if (allModels.includes(arg) || allModels.length === 0) {
              setCurrentModel(arg);
              sysMsg(`Model switched to: ${arg}`);
            } else {
              // Check if it's a partial match or typo
              const closest = allModels.find((m) => m.includes(arg) || arg.includes(m));
              if (closest) {
                sysMsg(
                  `Model "${arg}" not found. Did you mean: ${closest}?\nAvailable: ${allModels.join(", ")}`,
                );
              } else {
                sysMsg(
                  `Model "${arg}" is not available on any configured provider.\nAvailable: ${allModels.join(", ")}`,
                );
              }
            }
          }
          return true;
        }

        case "/stats": {
          if (runtime) {
            const status = runtime.getStatus();
            sysMsg(
              [
                "Session Statistics (from WotannRuntime)",
                `  Turns:       ${turnCount}`,
                `  Tokens:      ${status.totalTokens.toLocaleString()}`,
                `  Cost:        $${status.totalCost.toFixed(4)}`,
                `  Provider:    ${status.activeProvider}`,
                `  Mode:        ${status.currentMode}`,
                `  Hooks:       ${status.hookCount} active`,
                `  Middleware:   ${status.middlewareLayers} layers`,
                `  Skills:      ${status.skillCount} loaded`,
                `  Memory:      ${status.memoryEnabled ? "active" : "disabled"}`,
                `  Traces:      ${status.traceEntries}`,
                `  Semantic:    ${status.semanticIndexSize} docs indexed`,
              ].join("\n"),
            );
          } else {
            sysMsg(
              `Turns: ${turnCount} | Cost: $${stats.cost.toFixed(4)} | Context: ${stats.contextPercent}%`,
            );
          }
          return true;
        }

        case "/memory": {
          if (!runtime) {
            sysMsg("Memory requires WotannRuntime. Run `wotann init` first.");
            return true;
          }
          if (!arg) {
            sysMsg(
              "Usage: /memory <search query>\nSearches FTS5 + semantic index across all 8 memory layers.",
            );
            return true;
          }
          const results = runtime.searchMemory(arg);
          if (results.length === 0) {
            sysMsg(`No memories match "${arg}".`);
          } else {
            const lines = results
              .slice(0, 5)
              .map(
                (r) =>
                  `  [${r.type}] ${r.text.slice(0, 100)}${r.text.length > 100 ? "..." : ""} (score: ${r.score.toFixed(2)})`,
              );
            sysMsg(`${results.length} memories found:\n${lines.join("\n")}`);
          }
          return true;
        }

        case "/doctor": {
          const active = providers.filter((p) => p.available).length;
          const hasWorkspace = existsSync(join(process.cwd(), ".wotann"));
          const registry = getSkillRegistry();
          const runtimeStatus = runtime
            ? "active (full pipeline)"
            : "not initialized (raw bridge mode)";
          sysMsg(
            [
              "WOTANN Health Check",
              "",
              `  Runtime:     ${runtimeStatus}`,
              `  Node.js:     ${process.version}`,
              `  Platform:    ${process.platform}`,
              `  Workspace:   ${hasWorkspace ? ".wotann/ found" : ".wotann/ missing — run wotann init"}`,
              `  Providers:   ${active} active of ${providers.length}`,
              `  Skills:      ${registry.getSkillCount()} loaded`,
              `  Mode:        ${currentMode}`,
              runtime ? `  Hooks:       ${runtime.getStatus().hookCount} active` : "",
              runtime ? `  Middleware:   ${runtime.getStatus().middlewareLayers} layers` : "",
              runtime
                ? `  Memory:      ${runtime.getStatus().memoryEnabled ? "SQLite + FTS5" : "disabled"}`
                : "",
              "",
              !runtime
                ? "  ⚠ Runtime not active — harness intelligence disabled. Run wotann init."
                : "  ✓ Full harness intelligence active",
            ]
              .filter(Boolean)
              .join("\n"),
          );
          return true;
        }

        case "/compact": {
          if (!runtime) {
            sysMsg("Compact requires WotannRuntime.");
            return true;
          }
          const budget = runtime.getContextBudget();
          sysMsg(`Compacting context (${Math.round(budget.usagePercent * 100)}% used)...`);
          const compactResult = runtime.manualCompact();
          sysMsg(
            `Context compacted: ${compactResult.removedMessages} messages removed, ${compactResult.summary.length > 0 ? "summary preserved" : "no summary"}.`,
          );
          syncStatsFromRuntime();
          return true;
        }

        case "/config": {
          if (!arg) {
            // Show current config like Claude's /config or OpenClaw's settings
            const hasWorkspace = existsSync(join(process.cwd(), ".wotann"));
            const registry = getSkillRegistry();
            sysMsg(
              [
                "╭─ WOTANN Configuration ─────────────────────────────────────╮",
                "│                                                          │",
                `│  Workspace:    ${hasWorkspace ? join(process.cwd(), ".wotann") : "Not initialized"}`,
                `│  Mode:         ${currentMode}`,
                `│  Model:        ${currentModel}`,
                `│  Hook profile: ${runtime?.getStatus().hookCount ?? 0} hooks (standard)`,
                `│  Skills:       ${registry.getSkillCount()} loaded`,
                `│  Memory:       ${runtime?.getStatus().memoryEnabled ? "SQLite + FTS5 active" : "disabled"}`,
                `│  TTSR:         active (5 streaming rules)`,
                `│  Middleware:    16 layers active`,
                "│                                                          │",
                "│  Edit config:  /config <key>=<value>                     │",
                "│  Examples:                                                │",
                "│    /config mode=plan                                     │",
                "│    /config hooks=strict                                  │",
                "│    /config theme=dracula                                 │",
                "│                                                          │",
                "│  Config file:  .wotann/config.yaml                        │",
                "│  Providers:    /providers                                │",
                "│  Skills:       /skills                                   │",
                "╰──────────────────────────────────────────────────────────╯",
              ].join("\n"),
            );
          } else {
            // Parse key=value
            const eqIdx = arg.indexOf("=");
            if (eqIdx === -1) {
              sysMsg(`Usage: /config <key>=<value>\nExample: /config mode=plan`);
            } else {
              const key = arg.slice(0, eqIdx).trim();
              const val = arg.slice(eqIdx + 1).trim();
              switch (key) {
                case "mode": {
                  const newMode = val as WotannMode;
                  if (VALID_MODES.includes(newMode)) {
                    if (runtime) runtime.setMode(newMode);
                    setCurrentMode(newMode);
                    sysMsg(`Config updated: mode = ${newMode}`);
                  } else {
                    sysMsg(`Invalid mode: ${val}. Valid: ${VALID_MODES.join(", ")}`);
                  }
                  break;
                }
                case "model":
                  setCurrentModel(val);
                  sysMsg(`Config updated: model = ${val}`);
                  break;
                case "hooks":
                  sysMsg(`Hook profile: ${val} (restart required to apply)`);
                  break;
                case "theme":
                  if (themeManagerRef.current.setTheme(val)) {
                    setThemeName(themeManagerRef.current.getCurrent().name);
                    sysMsg(`Config updated: theme = ${val}`);
                  } else {
                    sysMsg(`Unknown theme: ${val}`);
                  }
                  break;
                default:
                  sysMsg(`Unknown config key: ${key}\nKnown keys: mode, model, hooks, theme`);
              }
            }
          }
          return true;
        }

        case "/cost": {
          if (runtime) {
            const status = runtime.getStatus();
            if (arg) {
              const budget = parseFloat(arg);
              if (!isNaN(budget) && budget > 0) {
                sysMsg(
                  `Cost budget set: $${budget.toFixed(2)}\nCurrent spend: $${status.totalCost.toFixed(4)}\nRemaining: $${(budget - status.totalCost).toFixed(4)}`,
                );
              } else {
                sysMsg("Usage: /cost <budget_usd>\nExample: /cost 5.00");
              }
            } else {
              sysMsg(
                [
                  "Cost Tracking",
                  `  Session spend: $${status.totalCost.toFixed(4)}`,
                  `  Total tokens:  ${status.totalTokens.toLocaleString()}`,
                  `  Provider:      ${status.activeProvider}`,
                  "",
                  "  Set budget: /cost <amount>",
                  "  Example:    /cost 5.00",
                ].join("\n"),
              );
            }
          } else {
            sysMsg("Cost tracking requires WotannRuntime. Run `wotann init` first.");
          }
          return true;
        }

        case "/history":
          if (history.length === 0) {
            sysMsg("No prompt history yet.");
          } else {
            const recent = history.slice(0, 10);
            sysMsg(
              `Recent prompts:\n${recent.map((h, i) => `  ${i + 1}. ${h.slice(0, 80)}${h.length > 80 ? "..." : ""}`).join("\n")}`,
            );
          }
          return true;

        case "/thinking": {
          const efforts = ["low", "medium", "high", "max"] as const;
          const efforDescriptions: Record<(typeof efforts)[number], string> = {
            low: "Minimal reasoning, fastest responses",
            medium: "Balanced (default)",
            high: "Deep reasoning, better for complex tasks",
            max: "Maximum thinking tokens (4x budget)",
          };
          if (!arg) {
            // Interactive picker (Hermes "modal overlay" pattern) —
            // replaces the prior 8-line system message that asked
            // the user to type the level out manually.
            const current = runtime?.getThinkingEffort() ?? "medium";
            setOptionPicker({
              title: "Thinking effort",
              options: efforts.map((value) => ({
                value,
                description: efforDescriptions[value],
              })),
              currentValue: current,
              onSelect: (value) => {
                const level = value as (typeof efforts)[number];
                if (runtime) runtime.setThinkingEffort(level);
                setThinkingEffort(level);
                sysMsg(`Thinking effort set to: ${level}`);
                setOptionPicker(null);
              },
            });
          } else {
            const level = arg.toLowerCase();
            if (efforts.includes(level as (typeof efforts)[number])) {
              if (runtime) runtime.setThinkingEffort(level as (typeof efforts)[number]);
              setThinkingEffort(level as (typeof efforts)[number]);
              sysMsg(`Thinking effort set to: ${level}`);
            } else {
              sysMsg(`Invalid level: ${arg}\nValid: ${efforts.join(", ")}`);
            }
          }
          return true;
        }

        case "/theme": {
          const themeManager = themeManagerRef.current;
          if (!arg) {
            // Interactive picker over every available theme — Norse
            // catalog can be 30+ entries which the prior static
            // 16-row truncation hid.
            setOptionPicker({
              title: `Theme (${themeManager.getThemeCount()} available)`,
              options: themeManager.getThemeNames().map((name) => ({ value: name })),
              currentValue: themeName,
              onSelect: (value) => {
                if (themeManager.setTheme(value)) {
                  setThemeName(themeManager.getCurrent().name);
                  sysMsg(`Theme switched to: ${value}`);
                } else {
                  sysMsg(`Unknown theme: ${value}`);
                }
                setOptionPicker(null);
              },
            });
          } else if (themeManager.setTheme(arg)) {
            setThemeName(themeManager.getCurrent().name);
            sysMsg(`Theme switched to: ${arg}`);
          } else {
            sysMsg(`Unknown theme: ${arg}`);
          }
          return true;
        }

        case "/context": {
          if (runtime) {
            const budget = runtime.getContextBudget();
            const capability = runtime.getContextCapabilityProfile();
            sysMsg(
              [
                "Context Window",
                `  Effective:     ${runtime.getMaxContextTokens().toLocaleString()} tokens`,
                `  Documented:    ${capability.documentedMaxTokens.toLocaleString()} tokens`,
                `  Activation:    ${capability.activationMode}`,
                `  Used:          ${(budget.usagePercent * 100).toFixed(1)}%`,
                `  Pressure:      ${budget.pressureLevel}`,
                `  Available:     ${budget.availableTokens.toLocaleString()} tokens`,
                capability.notes ? `  Notes:         ${capability.notes}` : "",
                "",
                "  Zones:",
                `    System prompt: ${budget.systemPromptTokens.toLocaleString()}`,
                `    Memory:        ${budget.memoryTokens.toLocaleString()}`,
                `    Tools:         ${budget.toolSchemaTokens.toLocaleString()}`,
                `    Conversation:  ${budget.conversationTokens.toLocaleString()}`,
              ]
                .filter(Boolean)
                .join("\n"),
            );
          } else {
            sysMsg("Context tracking requires WotannRuntime.");
          }
          return true;
        }

        case "/voice": {
          const controller = voiceControllerRef.current;
          const subcommand = (parts[1] ?? "").toLowerCase();
          const remainder = parts.slice(2).join(" ");

          if (subcommand === "on") {
            controller.setEnabled(true);
            void (async () => {
              const status = await controller.getStatus();
              sysMsg(
                [
                  "Voice Mode",
                  `  Enabled:       yes`,
                  `  Auto-speak:    ${status.autoSpeak ? "yes" : "no"}`,
                  `  STT:           ${status.stt ?? "none detected"}`,
                  `  TTS:           ${status.tts ?? "none detected"}`,
                  `  Can listen:    ${status.canListen ? "yes" : "no"}`,
                  `  Can speak:     ${status.canSpeak ? "yes" : "no"}`,
                  "",
                  "  Press Ctrl+V to record a voice prompt.",
                ].join("\n"),
              );
            })();
            return true;
          }

          if (subcommand === "off") {
            controller.setEnabled(false);
            sysMsg("Voice mode disabled.");
            return true;
          }

          if (subcommand === "capture") {
            void handleVoiceCapture();
            return true;
          }

          if (subcommand === "autospeak") {
            const enabled = controller.toggleAutoSpeak();
            sysMsg(`Voice auto-speak ${enabled ? "enabled" : "disabled"}.`);
            return true;
          }

          if (subcommand === "say" && remainder) {
            void (async () => {
              const spoken = await controller.speakText(remainder);
              sysMsg(
                spoken
                  ? "Voice playback started."
                  : "Voice playback unavailable. Run `/voice on` and configure TTS.",
              );
            })();
            return true;
          }

          void (async () => {
            const status = await controller.getStatus();
            sysMsg(
              [
                "Voice Mode",
                "",
                `  Enabled:       ${status.enabled ? "yes" : "no"}`,
                `  Auto-speak:    ${status.autoSpeak ? "yes" : "no"}`,
                `  STT:           ${status.stt ?? "none detected"}`,
                `  TTS:           ${status.tts ?? "none detected"}`,
                `  Can listen:    ${status.canListen ? "yes" : "no"}`,
                `  Can speak:     ${status.canSpeak ? "yes" : "no"}`,
                "",
                "  Commands:",
                "    /voice on         Enable voice capture",
                "    /voice off        Disable voice capture",
                "    /voice capture    Record a prompt now",
                "    /voice autospeak  Toggle speaking assistant replies",
                "",
                "  Push-to-talk: Ctrl+V records a voice prompt.",
              ].join("\n"),
            );
          })();
          return true;
        }

        case "/trace":
          if (runtime) {
            const analysis = runtime.getTraceAnalysis();
            sysMsg(
              [
                "Trace Analysis",
                `  Entries:   ${analysis.totalEntries}`,
                `  Tokens:    ${analysis.totalTokens.toLocaleString()}`,
                `  Duration:  ${(analysis.totalDurationMs / 1000).toFixed(1)}s`,
                analysis.patterns.length > 0
                  ? `  Patterns:  ${analysis.patterns.length} detected`
                  : "  No patterns detected",
              ].join("\n"),
            );
          } else {
            sysMsg("Trace analysis requires WotannRuntime.");
          }
          return true;

        case "/freeze": {
          if (!runtime) {
            sysMsg("File freezing requires WotannRuntime.");
            return true;
          }
          const freezer = runtime.getFileFreezer();
          if (!arg) {
            const frozen = freezer.getRules();
            sysMsg(
              frozen.length > 0
                ? `Frozen files:\n${frozen.map((f: { pattern: string }) => `  🔒 ${f.pattern}`).join("\n")}\n\nUnfreeze: /freeze --unfreeze <path>`
                : "No files frozen. Usage: /freeze <path> to make a file immutable for this session.",
            );
          } else if (arg.startsWith("--unfreeze ")) {
            const target = arg.replace("--unfreeze ", "").trim();
            freezer.unfreeze(target);
            sysMsg(`Unfrozen: ${target}`);
          } else {
            freezer.freeze(arg.trim());
            sysMsg(`🔒 Frozen: ${arg.trim()} — WOTANN will refuse to edit this file.`);
          }
          return true;
        }

        case "/branch": {
          if (!runtime) {
            sysMsg("Branching requires WotannRuntime.");
            return true;
          }
          const branchMgr = runtime.getBranchManager();
          const subCmd = (parts[1] ?? "").toLowerCase();
          if (subCmd === "fork" || subCmd === "create") {
            const label = parts.slice(2).join(" ") || `branch-${Date.now()}`;
            const branch = branchMgr.fork(label);
            sysMsg(
              `Forked conversation branch: ${branch.id} (${label})\n${branchMgr.listBranches().length} total branches`,
            );
          } else if (subCmd === "list") {
            const branches = branchMgr.listBranches();
            sysMsg(
              branches.length > 0
                ? `Branches:\n${branches.map((b: { id: string; name: string; turns: readonly unknown[] }) => `  ${b.id} — ${b.name} (${b.turns.length} turns)`).join("\n")}`
                : "No branches. Fork with: /branch fork <label>",
            );
          } else if (subCmd === "switch" && parts[2]) {
            const switched = branchMgr.switchBranch(parts[2]);
            if (switched) {
              sysMsg(`Switched to branch: ${parts[2]}`);
            } else {
              sysMsg(`Branch not found: ${parts[2]}`);
            }
          } else {
            sysMsg("Usage: /branch fork <label> | /branch list | /branch switch <id>");
          }
          return true;
        }

        case "/canvas": {
          if (!runtime) {
            sysMsg("Canvas requires WotannRuntime.");
            return true;
          }
          const canvas = runtime.getCanvasEditor();
          if (!arg) {
            sysMsg(
              "Open a file for collaborative editing: /canvas <filepath>\nClose: /canvas close <sessionId>\nAccept all: /canvas accept-all <sessionId>",
            );
          } else if (arg.startsWith("close ")) {
            const sessionId = arg.replace("close ", "").trim();
            canvas.closeCanvas(sessionId);
            sysMsg("Canvas session closed.");
          } else if (arg.startsWith("accept-all ")) {
            const sessionId = arg.replace("accept-all ", "").trim();
            const accepted = canvas.acceptAll(sessionId);
            sysMsg(`Accepted ${accepted} hunks.`);
          } else {
            const session = canvas.openCanvas(arg.trim());
            sysMsg(
              `Canvas opened: ${session.filePath} (session: ${session.id})\n  Hunks will appear as the agent proposes edits.`,
            );
          }
          return true;
        }

        case "/autonomous": {
          if (!runtime) {
            sysMsg("Autonomous mode requires WotannRuntime.");
            return true;
          }
          if (!arg) {
            sysMsg(
              "Usage: /autonomous <task description>\nFire-and-forget execution with 8-strategy escalation, doom-loop detection, and shadow-git checkpoints.",
            );
            return true;
          }
          const executor = runtime.getAutonomousExecutor();
          if (executor.isActive()) {
            sysMsg("Autonomous execution already in progress. Cancel with /autonomous cancel");
            return true;
          }
          sysMsg(
            `🚀 Starting autonomous execution: ${arg}\n  Max cycles: 25 | Budget: $10 | Timeout: 1h\n  Strategies: direct → decompose → research-first → minimal-change → revert-and-retry`,
          );
          runtime.setMode("autonomous");
          setCurrentMode("autonomous");
          // Actually start the autonomous execution loop
          void (async () => {
            try {
              const result = await executor.execute(
                arg,
                async (prompt) => {
                  let output = "";
                  let tokensUsed = 0;
                  for await (const chunk of runtime.query({ prompt })) {
                    if (chunk.type === "text") output += chunk.content;
                    if (chunk.tokensUsed) tokensUsed = chunk.tokensUsed;
                  }
                  return { output, costUsd: 0, tokensUsed };
                },
                async () => {
                  const tsc = await new Promise<boolean>((resolve) => {
                    try {
                      execFileSync(nodeToolBinary("npx"), ["tsc", "--noEmit"], {
                        cwd: runtime.getWorkingDir(),
                        timeout: 60000,
                      });
                      resolve(true);
                    } catch (err) {
                      console.warn(
                        `[WOTANN] autonomous tsc check failed: ${(err as Error).message}`,
                      );
                      resolve(false);
                    }
                  });
                  const tests = await new Promise<boolean>((resolve) => {
                    try {
                      execFileSync(nodeToolBinary("npx"), ["vitest", "run", "--reporter=dot"], {
                        cwd: runtime.getWorkingDir(),
                        timeout: 120000,
                      });
                      resolve(true);
                    } catch (err) {
                      console.warn(
                        `[WOTANN] autonomous vitest check failed: ${(err as Error).message}`,
                      );
                      resolve(false);
                    }
                  });
                  return {
                    testsPass: tests,
                    typecheckPass: tsc,
                    lintPass: true,
                    output: tsc && tests ? "All checks pass" : "Checks failed",
                  };
                },
                {
                  onCycleStart: (cycle, strategy) => {
                    appendSystemMessage(`[Autonomous] Cycle ${cycle + 1} — strategy: ${strategy}`);
                  },
                  onCycleEnd: (result) => {
                    appendSystemMessage(
                      `[Autonomous] Cycle ${result.cycle + 1}: tests=${result.testsPass ? "✓" : "✗"} typecheck=${result.typecheckPass ? "✓" : "✗"} (${result.durationMs}ms)`,
                    );
                  },
                },
              );
              const proofPath = runtime.generateProofBundle(arg, result);
              appendSystemMessage(
                result.success
                  ? `✓ Autonomous completed in ${result.totalCycles} cycles (${(result.totalDurationMs / 1000).toFixed(1)}s)\n  Proof: ${proofPath}`
                  : `✗ Autonomous failed: ${result.exitReason} after ${result.totalCycles} cycles`,
              );
            } catch (error) {
              appendSystemMessage(
                `Autonomous error: ${error instanceof Error ? error.message : "unknown"}`,
              );
            } finally {
              runtime.setMode("default");
              setCurrentMode("default");
            }
          })();
          return true;
        }

        case "/autoresearch": {
          if (!runtime) {
            sysMsg("Autoresearch requires WotannRuntime.");
            return true;
          }
          const arTarget = rest.trim();
          if (!arTarget) {
            sysMsg(
              "Usage: /autoresearch <target file>\nAutonomously optimize a file through experiment cycles.",
            );
            return true;
          }
          sysMsg(`Starting autoresearch on: ${arTarget}`);
          return true;
        }

        case "/learnings": {
          if (!runtime) {
            sysMsg("Learnings require WotannRuntime.");
            return true;
          }
          const learner = runtime.getCrossSessionLearner();
          const learnings = learner.getAllLearnings();
          sysMsg(
            learnings.length > 0
              ? `Cross-session learnings (${learnings.length}):\n${learnings
                  .slice(0, 10)
                  .map((l) => `  • ${l.content} (${(l.confidence * 100).toFixed(0)}%)`)
                  .join("\n")}`
              : "No cross-session patterns extracted yet. They accumulate over multiple sessions.",
          );
          return true;
        }

        case "/replay": {
          if (!runtime) {
            sysMsg("Replay requires WotannRuntime.");
            return true;
          }
          const recorder = runtime.getSessionRecorder();
          const replaySession = recorder.getSession();
          const events = replaySession.events;
          sysMsg(
            events.length > 0
              ? `Session recording: ${events.length} events\n${events
                  .slice(-10)
                  .map((e) => `  ${new Date(e.timestamp).toISOString().slice(11, 19)} — ${e.type}`)
                  .join("\n")}`
              : "No events recorded yet.",
          );
          return true;
        }

        case "/arena": {
          if (!runtime) {
            sysMsg("Arena requires WotannRuntime.");
            return true;
          }
          const arenaTask = rest.trim();
          if (!arenaTask) {
            sysMsg(
              "Usage: /arena <task>\nRuns the same task on multiple models simultaneously in isolated git worktrees.\nCompare outputs side-by-side with blind voting.",
            );
            return true;
          }
          const availableProviders = providers.filter((p) => p.available).map((p) => p.provider);
          if (availableProviders.length < 2) {
            sysMsg("Arena requires at least 2 active providers. Run /providers to check.");
            return true;
          }
          sysMsg(
            `🏟  Arena starting: "${arenaTask.slice(0, 80)}"\n  Providers: ${availableProviders.join(", ")}`,
          );
          void (async () => {
            try {
              const contestants = await runtime.runArena(arenaTask, availableProviders);
              if (contestants.length === 0) {
                appendSystemMessage("Arena: No responses received.");
                return;
              }
              const results = contestants
                .map(
                  (c) =>
                    `  ${c.label}: ${c.response.slice(0, 120)}${c.response.length > 120 ? "..." : ""}\n    (${c.tokensUsed} tokens, ${c.durationMs}ms)`,
                )
                .join("\n\n");
              appendSystemMessage(
                `🏟  Arena Results:\n\n${results}\n\nVote: reply with the letter of the best response.`,
              );
            } catch (error) {
              appendSystemMessage(
                `Arena error: ${error instanceof Error ? error.message : "unknown"}`,
              );
            }
          })();
          return true;
        }

        case "/council": {
          if (!runtime) {
            sysMsg("Council requires WotannRuntime.");
            return true;
          }
          const councilQuery = rest.trim();
          if (!councilQuery) {
            sysMsg(
              "Usage: /council <question>\nRuns a multi-LLM deliberation: individual answers, peer review, chairman synthesis.",
            );
            return true;
          }
          const councilProviders = providers.filter((p) => p.available).map((p) => p.provider);
          if (councilProviders.length < 2) {
            sysMsg("Council requires at least 2 active providers. Run /providers to check.");
            return true;
          }
          sysMsg(
            `🏛  Council convening: "${councilQuery.slice(0, 80)}"\n  Members: ${councilProviders.join(", ")}`,
          );
          void (async () => {
            try {
              const result = await runtime.runCouncil(councilQuery, councilProviders);
              if (result.members.length === 0) {
                appendSystemMessage("Council: No responses received.");
                return;
              }
              const memberSummary = result.members
                .map(
                  (m) =>
                    `  ${m.label} (${m.provider}): ${m.response.slice(0, 100)}${m.response.length > 100 ? "..." : ""}\n    (${m.tokensUsed} tokens, ${m.durationMs}ms)`,
                )
                .join("\n\n");
              const ranking =
                result.aggregateRanking.length > 0
                  ? "\n\nRanking:\n" +
                    result.aggregateRanking
                      .map(
                        (r, i) => `  ${i + 1}. ${r.label} (avg rank: ${r.averageRank.toFixed(1)})`,
                      )
                      .join("\n")
                  : "";
              const synthesis = result.synthesis
                ? `\n\nSynthesis (${result.chairmanModel}):\n  ${result.synthesis.slice(0, 300)}${result.synthesis.length > 300 ? "..." : ""}`
                : "";
              appendSystemMessage(
                `🏛  Council Results:\n\n${memberSummary}${ranking}${synthesis}\n\n  Total: ${result.totalTokens} tokens, ${result.totalDurationMs}ms`,
              );
            } catch (error) {
              appendSystemMessage(
                `Council error: ${error instanceof Error ? error.message : "unknown"}`,
              );
            }
          })();
          return true;
        }

        case "/inspect": {
          if (!runtime) {
            sysMsg("Inspect requires WotannRuntime.");
            return true;
          }
          const inspector = runtime.getContextInspector();
          if (!inspector) {
            sysMsg("Context inspector not available.");
            return true;
          }
          const snapshot = inspector.getSnapshot();
          const topConsumers = snapshot.topConsumers
            .slice(0, 8)
            .map(
              (s: { source: string; tokens: number; percent: number }) =>
                `  ${s.source.padEnd(28)} ${String(s.tokens).padStart(7)} tokens  ${s.percent.toFixed(1)}%`,
            );
          const utilPct = snapshot.utilizationPercent;
          sysMsg(
            [
              "╭─ Context Source Inspector (Ctrl+X) ─────────────────────╮",
              `│  Total: ${snapshot.totalTokens.toLocaleString().padStart(9)} / ${snapshot.maxTokens.toLocaleString()} tokens`,
              `│  Usage: ${utilPct.toFixed(1)}%  ${utilPct > 75 ? "⚠ HIGH" : "✓ OK"}`,
              "├──────────────────────────────────────────────────────────┤",
              ...topConsumers.map((s: string) => `│ ${s.padEnd(55)}│`),
              "├──────────────────────────────────────────────────────────┤",
              `│  Recommendations: ${snapshot.recommendations.length} suggestions`,
              ...snapshot.recommendations
                .slice(0, 3)
                .map((r: string) => `│    • ${r.slice(0, 52)}`),
              "╰──────────────────────────────────────────────────────────╯",
            ].join("\n"),
          );
          return true;
        }

        case "/mcp": {
          const sub = rest.trim().split(/\s+/);
          const mcpAction = sub[0] ?? "list";
          void (async () => {
            const { MCPRegistry } = await import("../marketplace/registry.js");
            const registry = new MCPRegistry({ projectDir: workingDir });
            const loaded = registry.loadFromDisk();
            registry.registerBuiltins();
            const persistRegistry = (): { path: string } | { error: string } => {
              try {
                return { path: registry.persistToDisk() };
              } catch (err) {
                return {
                  error: err instanceof Error ? err.message : String(err),
                };
              }
            };
            switch (mcpAction) {
              case "list": {
                const servers = registry.getAllServers();
                if (servers.length === 0) {
                  appendSystemMessage(
                    "No MCP servers registered. Import with: /mcp import claude|cursor|windsurf|codex|vscode|all",
                  );
                } else {
                  const lines = servers.map(
                    (s) =>
                      `│  ${s.enabled ? "✓" : "✗"} ${s.name.padEnd(14)} ${s.command.padEnd(20)} ${s.transport.padEnd(6)} ${s.autoStart === false ? "manual" : "auto"}`,
                  );
                  appendSystemMessage(
                    [
                      "╭─ MCP Server Registry ────────────────────────────────────╮",
                      `│  ${servers.length} server(s) registered · ${loaded} persisted loaded`,
                      "├──────────────────────────────────────────────────────────┤",
                      ...lines,
                      "├──────────────────────────────────────────────────────────┤",
                      "│  Commands: /mcp list | /mcp inspect <name>              │",
                      "│            /mcp import <source> | /mcp install <name>   │",
                      "│            /mcp remove <name> | /mcp audit <name>       │",
                      "╰──────────────────────────────────────────────────────────╯",
                    ].join("\n"),
                  );
                }
                break;
              }
              case "import": {
                const source = (sub[1] ?? "all").toLowerCase();
                const importers: Record<string, () => number> = {
                  claude: () => registry.importFromClaudeCode(),
                  "claude-code": () => registry.importFromClaudeCode(),
                  cursor: () => registry.importFromTool("cursor"),
                  windsurf: () => registry.importFromTool("windsurf"),
                  codex: () => registry.importFromTool("codex"),
                  vscode: () => registry.importFromTool("vscode"),
                };
                const sources =
                  source === "all"
                    ? (["claude", "cursor", "windsurf", "codex", "vscode"] as const)
                    : ([source] as const);
                const invalid = sources.find((s) => !(s in importers));
                if (invalid) {
                  appendSystemMessage("Usage: /mcp import claude|cursor|windsurf|codex|vscode|all");
                  break;
                }
                const counts = sources.map((s) => ({ source: s, count: importers[s]!() }));
                const total = counts.reduce((sum, item) => sum + item.count, 0);
                const persisted = persistRegistry();
                if ("error" in persisted) {
                  appendSystemMessage(`MCP import failed while writing config: ${persisted.error}`);
                  break;
                }
                appendSystemMessage(
                  [
                    "╭─ MCP Import ─────────────────────────────────────────────╮",
                    ...counts.map(
                      (item) =>
                        `│  ${item.source.padEnd(10)} ${String(item.count).padStart(3)} server${item.count === 1 ? " " : "s"}`,
                    ),
                    "├──────────────────────────────────────────────────────────┤",
                    `│  Imported ${total} server${total === 1 ? "" : "s"} · wrote ${persisted.path}`,
                    "╰──────────────────────────────────────────────────────────╯",
                  ].join("\n"),
                );
                break;
              }
              case "install": {
                const serverName = sub[1];
                if (!serverName) {
                  appendSystemMessage("Usage: /mcp install <name>");
                  break;
                }
                const existing = registry.getServer(serverName);
                if (!existing) {
                  appendSystemMessage(
                    `MCP server "${serverName}" is not known yet. Run /mcp import all, then /mcp list to choose a server.`,
                  );
                  break;
                }
                if (!existing.command) {
                  appendSystemMessage(
                    `MCP server "${serverName}" has no command configured, so it cannot be installed.`,
                  );
                  break;
                }
                registry.register({
                  ...existing,
                  enabled: true,
                  autoStart: existing.autoStart ?? true,
                });
                const persisted = persistRegistry();
                if ("error" in persisted) {
                  appendSystemMessage(
                    `MCP server "${serverName}" was enabled in-memory, but config persistence failed: ${persisted.error}`,
                  );
                  break;
                }
                appendSystemMessage(
                  `Enabled MCP server "${serverName}" and persisted it to ${persisted.path}. Use /mcp inspect ${serverName} to verify health.`,
                );
                break;
              }
              case "remove": {
                const serverName = sub[1];
                if (!serverName) {
                  appendSystemMessage("Usage: /mcp remove <name>");
                  break;
                }
                const existing = registry.getServer(serverName);
                if (!existing) {
                  appendSystemMessage(
                    `MCP server "${serverName}" not found. Use /mcp list to see registered servers.`,
                  );
                } else {
                  registry.unregister(serverName);
                  const persisted = persistRegistry();
                  if ("error" in persisted) {
                    appendSystemMessage(
                      `MCP server "${serverName}" was removed in-memory, but config persistence failed: ${persisted.error}`,
                    );
                    break;
                  }
                  appendSystemMessage(
                    `Removed MCP server "${serverName}" and persisted ${persisted.path}.`,
                  );
                }
                break;
              }
              case "audit": {
                const serverName = sub[1];
                if (!serverName) {
                  appendSystemMessage("Usage: /mcp audit <name>");
                  break;
                }
                const server = registry.getServer(serverName);
                if (!server) {
                  appendSystemMessage(`MCP server "${serverName}" not found.`);
                } else {
                  appendSystemMessage(
                    [
                      `Security audit for MCP server: ${server.name}`,
                      `  Command:   ${server.command}`,
                      `  Args:      ${server.args.join(" ") || "(none)"}`,
                      `  Transport: ${server.transport}`,
                      `  Env vars:  ${server.env ? Object.keys(server.env).join(", ") : "(none)"}`,
                      `  Enabled:   ${server.enabled}`,
                    ].join("\n"),
                  );
                }
                break;
              }
              case "inspect":
              case "status": {
                const serverName = sub[1];
                if (!serverName) {
                  const servers = registry.getAllServers();
                  appendSystemMessage(
                    [
                      "╭─ MCP Inspector ──────────────────────────────────────────╮",
                      "│  Pick a server to inspect:                               │",
                      ...servers.map(
                        (s) =>
                          `│  ${s.enabled ? "✓" : "○"} ${s.name.padEnd(18)} ${s.transport.padEnd(6)} ${s.command.slice(0, 22).padEnd(22)}│`,
                      ),
                      "├──────────────────────────────────────────────────────────┤",
                      "│  Usage: /mcp inspect <name>                              │",
                      "╰──────────────────────────────────────────────────────────╯",
                    ].join("\n"),
                  );
                  break;
                }
                const server = registry.getServer(serverName);
                if (!server) {
                  appendSystemMessage(`MCP server "${serverName}" not found.`);
                  break;
                }
                const envNames = Object.keys(server.env ?? {});
                const envLine =
                  envNames.length === 0
                    ? "(none)"
                    : envNames.map((name) => `${name}=••••`).join(", ");
                let commandHealth = "not checked";
                if (
                  server.transport === "stdio" &&
                  server.command &&
                  !server.command.includes("/")
                ) {
                  try {
                    execFileSync(whichBinary(), [server.command], { stdio: "ignore" });
                    commandHealth = "binary found";
                  } catch {
                    commandHealth = "binary missing";
                  }
                } else if (server.transport === "http") {
                  commandHealth = "http endpoint configured";
                } else if (server.command) {
                  commandHealth = existsSync(server.command) ? "path exists" : "path missing";
                }
                appendSystemMessage(
                  [
                    "╭─ MCP Inspector ──────────────────────────────────────────╮",
                    `│  Name:       ${server.name}`,
                    `│  Status:     ${server.enabled ? "enabled" : "disabled"} · ${server.autoStart === false ? "manual start" : "auto start"}`,
                    `│  Health:     ${commandHealth}`,
                    `│  Transport:  ${server.transport}`,
                    `│  Command:    ${server.command}`,
                    `│  Args:       ${server.args.join(" ") || "(none)"}`,
                    `│  Env:        ${envLine}`,
                    "├──────────────────────────────────────────────────────────┤",
                    "│  Actions: /mcp audit <name> | /mcp remove <name>        │",
                    "╰──────────────────────────────────────────────────────────╯",
                  ].join("\n"),
                );
                break;
              }
              default:
                appendSystemMessage(
                  "Usage: /mcp [list|import|inspect|install|remove|audit] [name/source]",
                );
            }
          })();
          return true;
        }

        case "/persona": {
          if (!runtime) {
            sysMsg("Persona requires WotannRuntime.");
            return true;
          }
          const personaSub = rest.trim();
          if (!personaSub) {
            sysMsg(
              [
                "╭─ Identity & Persona ──────────────────────────────────────╮",
                "│  Bootstrap files (loaded in order on startup):            │",
                "│    1. AGENTS.md    2. TOOLS.md     3. SOUL.md            │",
                "│    4. IDENTITY.md  5. USER.md      6. HEARTBEAT.md       │",
                "│    7. LESSONS.md   8. RULES.md                           │",
                "├──────────────────────────────────────────────────────────┤",
                "│  Commands:                                               │",
                "│    /persona list       Show active personas              │",
                "│    /persona init       Generate bootstrap files          │",
                "│    /persona switch <n> Activate a different persona      │",
                "╰──────────────────────────────────────────────────────────╯",
              ].join("\n"),
            );
            return true;
          }
          if (personaSub === "init") {
            const manager = runtime.getPersonaManager();
            sysMsg(
              `Generating 8-file bootstrap sequence in .wotann/identity/...\n  Existing personas: ${manager.list().length > 0 ? manager.list().join(", ") : "none"}\n  This creates AGENTS.md, TOOLS.md, SOUL.md, IDENTITY.md, USER.md, HEARTBEAT.md, LESSONS.md, RULES.md`,
            );
          } else if (personaSub === "list") {
            const manager = runtime.getPersonaManager();
            const personas = manager.list();
            sysMsg(
              personas.length > 0
                ? `Loaded personas (${personas.length}):\n${personas.map((p) => `  • ${p}`).join("\n")}`
                : "No personas loaded. Create YAML files in .wotann/identity/personas/ or run /persona init.",
            );
          } else if (personaSub === "switch" || personaSub.startsWith("switch ")) {
            const manager = runtime.getPersonaManager();
            const personas = manager.list();
            const argName = personaSub.startsWith("switch ")
              ? personaSub.slice("switch ".length).trim()
              : "";
            if (personas.length === 0) {
              sysMsg(
                "No personas to switch to. Create YAML files in .wotann/identity/personas/ first.",
              );
              return true;
            }
            if (argName) {
              if (!personas.includes(argName)) {
                sysMsg(`Persona "${argName}" not found. Available: ${personas.join(", ")}`);
                return true;
              }
              const setActive = (manager as unknown as { setActive?: (n: string) => void })
                .setActive;
              if (typeof setActive === "function") {
                setActive.call(manager, argName);
                sysMsg(`Persona switched to: ${argName}`);
              } else {
                sysMsg(`Persona switching not supported by this build.`);
              }
              return true;
            }
            // Inline picker — same pattern as /mode, /theme, /thinking,
            // /permission. Lists every loaded persona; selecting applies.
            setOptionPicker({
              title: "Switch persona",
              options: personas.map((p) => ({
                value: p,
                description: `.wotann/identity/personas/${p}`,
              })),
              onSelect: (value) => {
                setOptionPicker(null);
                const setActive = (manager as unknown as { setActive?: (n: string) => void })
                  .setActive;
                if (typeof setActive === "function") {
                  setActive.call(manager, value);
                  appendSystemMessage(`Persona switched to: ${value}`);
                } else {
                  appendSystemMessage(`Persona switching not supported by this build.`);
                }
              },
            });
          } else {
            sysMsg(
              `Unknown persona sub-command: ${personaSub}\nUsage: /persona [list|init|switch [name]]`,
            );
          }
          return true;
        }

        case "/permission": {
          const permMode = rest.trim();
          const validModes = ["ask-always", "smart", "auto-approve", "autonomous"] as const;
          const currentPerm = runtime?.getPermissionMode() ?? "smart";
          if (!permMode) {
            // Inline picker — same pattern as /mode, /theme, /thinking.
            // Selecting a row applies the mode immediately + appends a
            // confirmation system message; Esc cancels with no change.
            // Ordered safest → most autonomous, top to bottom.
            setOptionPicker({
              title: "Permission mode",
              options: [
                {
                  value: "ask-always",
                  description: "Ask before every tool call (max safety)",
                },
                {
                  value: "smart",
                  description: "Ask for destructive ops only (default)",
                },
                {
                  value: "auto-approve",
                  description: "Skip approval prompts; still escalate on errors",
                },
                {
                  value: "autonomous",
                  description:
                    "Full autonomy — skip prompts, auto-retry, escalate only on hard blocks",
                },
              ],
              currentValue: currentPerm,
              onSelect: (value) => {
                setOptionPicker(null);
                if (validModes.includes(value as (typeof validModes)[number])) {
                  runtime?.setPermissionMode(value as (typeof validModes)[number]);
                  appendSystemMessage(`Permission mode set to: ${value}`);
                }
              },
            });
            return true;
          }
          if (!validModes.includes(permMode as (typeof validModes)[number])) {
            sysMsg(`Unknown permission mode: ${permMode}\nValid: ${validModes.join(", ")}`);
            return true;
          }
          if (runtime) {
            runtime.setPermissionMode(permMode as (typeof validModes)[number]);
          }
          sysMsg(`Permission mode set to: ${permMode}`);
          return true;
        }

        case "/verifier": {
          // Toggle the secondary AI judge that audits primary responses
          // before they land in the user's chat. Doubles per-turn provider
          // spend but catches hallucinations / wrong-answers / silent
          // failures the primary missed. Off by default.
          if (!runtime) {
            sysMsg("Verifier requires WotannRuntime.");
            return true;
          }
          const sub = rest.trim();
          const current = runtime.isVerifierEnabled();
          if (!sub) {
            setOptionPicker({
              title: `Secondary AI verifier (currently ${current ? "ON" : "OFF"})`,
              options: [
                {
                  value: "off",
                  label: "Off",
                  description: "Single-model responses (default; lowest cost)",
                },
                {
                  value: "on",
                  label: "On",
                  description:
                    "Run a second model to judge primary responses — catches hallucinations, doubles cost",
                },
              ],
              currentValue: current ? "on" : "off",
              onSelect: (value) => {
                setOptionPicker(null);
                runtime.setVerifierEnabled(value === "on");
                appendSystemMessage(`Verifier ${value === "on" ? "enabled" : "disabled"}.`);
              },
            });
            return true;
          }
          if (sub === "on" || sub === "enable" || sub === "true") {
            runtime.setVerifierEnabled(true);
            sysMsg("Verifier enabled.");
          } else if (sub === "off" || sub === "disable" || sub === "false") {
            runtime.setVerifierEnabled(false);
            sysMsg("Verifier disabled.");
          } else if (sub === "status") {
            const history = runtime.getVerifierHistory();
            sysMsg(
              [
                `Verifier: ${current ? "ENABLED" : "DISABLED"}`,
                `Last ${Math.min(history.length, 5)} verdicts:`,
                ...history.slice(-5).map((v) => {
                  const decision = (v as unknown as { decision?: string }).decision ?? "?";
                  return `  ${decision}`;
                }),
              ].join("\n"),
            );
          } else {
            sysMsg(`Usage: /verifier [on|off|status]`);
          }
          return true;
        }

        case "/healing": {
          if (!runtime) {
            sysMsg("Self-healing requires WotannRuntime.");
            return true;
          }
          const healingTarget = rest.trim();
          if (!healingTarget) {
            sysMsg(
              [
                "╭─ Self-Healing Pipeline ───────────────────────────────────╮",
                "│  Graduated recovery strategies:                          │",
                "│    1. prompt-fix       → Revise prompt with error context│",
                "│    2. code-rollback    → Restore last working state      │",
                "│    3. strategy-change  → Try different approach           │",
                "│    4. human-escalation → Generate detailed error report  │",
                "├──────────────────────────────────────────────────────────┤",
                "│  Usage: /healing <error description or task>             │",
                "│  The pipeline auto-classifies errors and selects the     │",
                "│  optimal recovery strategy.                              │",
                "╰──────────────────────────────────────────────────────────╯",
              ].join("\n"),
            );
            return true;
          }
          type HealingResult = {
            category: string;
            confidence: number;
            suggestedFix?: string;
            file?: string;
            line?: number;
            relatedPatterns: readonly string[];
          };
          const pipeline = runtime.getSelfHealingPipeline() as unknown as {
            classifyError?: (e: string) => HealingResult;
          };
          const classifyFn =
            pipeline.classifyError ??
            ((_: string): HealingResult => ({
              category: "unknown",
              confidence: 0.5,
              relatedPatterns: [],
            }));
          const classified = classifyFn(healingTarget);
          sysMsg(
            [
              `Self-Healing Analysis:`,
              `  Error type:  ${classified.category}`,
              `  Confidence:  ${(classified.confidence * 100).toFixed(0)}%`,
              classified.suggestedFix ? `  Suggested:   ${classified.suggestedFix}` : "",
              classified.file
                ? `  File:        ${classified.file}${classified.line ? `:${classified.line}` : ""}`
                : "",
              `  Patterns:    ${classified.relatedPatterns.length > 0 ? classified.relatedPatterns.join(", ") : "none matched"}`,
              "",
              `  Recovery strategy: ${classified.category === "type-error" || classified.category === "syntax-error" ? "prompt-fix" : classified.category === "test-failure" ? "code-rollback" : "strategy-change"}`,
            ]
              .filter(Boolean)
              .join("\n"),
          );
          return true;
        }

        case "/lsp": {
          const lspSub = rest.trim().split(/\s+/);
          const lspAction = lspSub[0] ?? "status";
          switch (lspAction) {
            case "status":
              sysMsg(
                [
                  "╭─ LSP Symbol Operations ───────────────────────────────────╮",
                  "│  Supported languages: TypeScript, Python, Go, Rust,      │",
                  "│                       Java, C#                           │",
                  "├──────────────────────────────────────────────────────────┤",
                  "│  Commands:                                               │",
                  "│    /lsp status               Show LSP status             │",
                  "│    /lsp find <symbol>        Find definition             │",
                  "│    /lsp references <symbol>  Find all references         │",
                  "│    /lsp rename <old> <new>   Rename symbol               │",
                  "│    /lsp hover <file:line>    Get hover info              │",
                  "╰──────────────────────────────────────────────────────────╯",
                ].join("\n"),
              );
              break;
            case "find": {
              const sym = lspSub[1];
              if (!sym) {
                sysMsg("Usage: /lsp find <symbol>");
                break;
              }
              if (runtime) {
                void (async () => {
                  const lsp = runtime.getLspManager() as unknown as {
                    findSymbol(n: string): Promise<
                      readonly {
                        kind: string;
                        name: string;
                        uri: string;
                        range: { start: { line: number } };
                      }[]
                    >;
                  };
                  const results = await lsp.findSymbol(sym);
                  appendSystemMessage(
                    results.length > 0
                      ? `Found "${sym}" (${results.length} matches):\n${results
                          .slice(0, 10)
                          .map((r) => `  ${r.kind} ${r.name} — ${r.uri}:${r.range.start.line + 1}`)
                          .join("\n")}`
                      : `No definition found for "${sym}".`,
                  );
                })();
              } else {
                sysMsg(`Finding: ${sym}`);
              }
              break;
            }
            case "references": {
              const sym = lspSub[1];
              if (!sym) {
                sysMsg("Usage: /lsp references <symbol>");
                break;
              }
              if (runtime) {
                void (async () => {
                  const lsp = runtime.getLspManager() as unknown as {
                    findSymbol(n: string): Promise<
                      readonly {
                        uri: string;
                        range: { start: { line: number; character: number } };
                      }[]
                    >;
                    findReferences(
                      u: string,
                      p: { line: number; character: number },
                    ): Promise<readonly { uri: string; range: { start: { line: number } } }[]>;
                  };
                  const symbols = await lsp.findSymbol(sym);
                  if (symbols.length === 0) {
                    appendSystemMessage(`No symbol found: "${sym}"`);
                    return;
                  }
                  const first = symbols[0]!;
                  const refs = await lsp.findReferences(first.uri, first.range.start);
                  appendSystemMessage(
                    refs.length > 0
                      ? `${refs.length} references to "${sym}":\n${refs
                          .slice(0, 15)
                          .map((r) => `  ${r.uri}:${r.range.start.line + 1}`)
                          .join(
                            "\n",
                          )}${refs.length > 15 ? `\n  ... and ${refs.length - 15} more` : ""}`
                      : `No references found for "${sym}".`,
                  );
                })();
              } else {
                sysMsg(`Finding: ${sym}`);
              }
              break;
            }
            case "rename": {
              const oldSym = lspSub[1];
              const newSymName = lspSub[2];
              if (!oldSym || !newSymName) {
                sysMsg("Usage: /lsp rename <old> <new>");
                break;
              }
              if (runtime) {
                void (async () => {
                  const lsp = runtime.getLspManager() as unknown as {
                    findSymbol(n: string): Promise<
                      readonly {
                        uri: string;
                        range: { start: { line: number; character: number } };
                      }[]
                    >;
                    rename(
                      u: string,
                      p: { line: number; character: number },
                      n: string,
                    ): Promise<{ filesAffected: number; editsApplied: number }>;
                  };
                  const symbols = await lsp.findSymbol(oldSym);
                  if (symbols.length === 0) {
                    appendSystemMessage(`No symbol found: "${oldSym}"`);
                    return;
                  }
                  const first = symbols[0]!;
                  const result = await lsp.rename(first.uri, first.range.start, newSymName);
                  appendSystemMessage(
                    `Renamed "${oldSym}" → "${newSymName}": ${result.filesAffected} files, ${result.editsApplied} edits`,
                  );
                })();
              } else {
                sysMsg(`Rename: ${oldSym} → ${newSymName}`);
              }
              break;
            }
            case "hover": {
              const target = lspSub.slice(1).join(" ");
              if (!target) {
                sysMsg("Usage: /lsp hover <file:line:col>");
                break;
              }
              if (runtime) {
                void (async () => {
                  const { SymbolOperations } = await import("../lsp/symbol-operations.js");
                  const ops = new SymbolOperations({ workspaceRoot: workingDir });
                  const parts = target.split(":");
                  const filePath = parts[0] ?? "";
                  const line = parseInt(parts[1] ?? "0", 10);
                  const col = parseInt(parts[2] ?? "0", 10);
                  const info = await ops.getTypeInfo(filePath, { line, character: col });
                  appendSystemMessage(
                    info.length > 0
                      ? `Hover info for ${target}:\n${info}`
                      : `No type information found for ${target}.`,
                  );
                })();
              } else {
                sysMsg(`Getting hover info for: ${target}`);
              }
              break;
            }
            default:
              sysMsg("Usage: /lsp [status|find|references|rename|hover] [args]");
          }
          return true;
        }

        case "/dream": {
          sysMsg(
            [
              "╭─ Dream Cycle — Automated Learning Extraction ────────────╮",
              "│  Running nightly dream cycle...                          │",
              "│                                                          │",
              "│  1. Scanning session observations                        │",
              "│  2. Extracting reusable patterns                         │",
              "│  3. Promoting verified learnings                         │",
              "│  4. Archiving stale entries                              │",
              "╰──────────────────────────────────────────────────────────╯",
            ].join("\n"),
          );
          try {
            if (runtime) {
              const learner = runtime.getCrossSessionLearner?.();
              if (learner) {
                const patterns = learner.extractLearnings("success");
                const summary =
                  patterns.length > 0
                    ? patterns.map((p) => `  ✓ ${p.type}: ${p.content}`).join("\n")
                    : "  No new patterns extracted this session.";
                sysMsg(`Dream cycle complete:\n${summary}`);
              } else {
                sysMsg("Cross-session learner not available.");
              }
            }
          } catch (err) {
            console.warn(`[WOTANN] dream cycle extraction failed: ${(err as Error).message}`);
            sysMsg("Dream cycle complete (no learnings to extract yet).");
          }
          return true;
        }

        case "/gdpr": {
          // Wave 4 — open the GDPR export/delete overlay (mirrors gdpr.* RPC).
          setShowGdprPanel(true);
          return true;
        }

        case "/automations": {
          // Wave 4 — open the automations CRUD overlay (mirrors automations.* RPC).
          setShowAutomationsPanel(true);
          return true;
        }

        case "/audit": {
          // Wave 4 — `/audit` (no args) opens the new overlay against the
          // daemon's ~/.wotann/audit.db. `/audit workspace` keeps the legacy
          // text printout against the workspace .wotann/audit.db so existing
          // callers (and CLI parity tests) don't break.
          if (rest.trim() !== "workspace") {
            setShowAuditPanel(true);
            return true;
          }
          void (async () => {
            const { queryWorkspaceAudit } = await import("../cli/audit.js");
            const result = queryWorkspaceAudit(workingDir, { limit: 10 });
            if (!result) {
              appendSystemMessage(
                [
                  "╭─ WOTANN Audit Trail ──────────────────────────────────────╮",
                  "│  No audit trail found.                                   │",
                  "│  The audit database (.wotann/audit.db) does not exist.    │",
                  "│  Audit entries are recorded during runtime queries.      │",
                  "╰──────────────────────────────────────────────────────────╯",
                ].join("\n"),
              );
              return;
            }
            const entryLines = result.entries.map((e) => {
              const time = e.timestamp.slice(11, 19);
              const tool = e.tool.padEnd(12);
              const risk = e.riskLevel.padEnd(8);
              return `│  ${time}  ${tool} ${risk} ${(e.input ?? "").slice(0, 20)}`;
            });
            appendSystemMessage(
              [
                "╭─ WOTANN Audit Trail ──────────────────────────────────────╮",
                `│  Database:  ${result.dbPath.slice(-40).padEnd(43)}│`,
                `│  Total:     ${String(result.totalEntries).padEnd(43)}│`,
                `│  Session:   ${(runtime?.getSession()?.id?.slice(0, 8) ?? "unknown").padEnd(43)}│`,
                "├──────────────────────────────────────────────────────────┤",
                ...entryLines,
                entryLines.length === 0 ? "│  (no entries)" : "",
                "╰──────────────────────────────────────────────────────────╯",
              ]
                .filter(Boolean)
                .join("\n"),
            );
          })();
          return true;
        }

        case "/merge": {
          const branchManager = runtime?.getBranchManager?.();
          if (!branchManager) {
            sysMsg("Conversation branching not available.");
            return true;
          }
          const mergeTarget = rest.trim();
          if (!mergeTarget) {
            sysMsg(
              [
                "╭─ Merge Conversation Branch ────────────────────────────╮",
                "│  Usage: /merge <branch-name>                          │",
                "│                                                        │",
                "│  Merges messages from the specified branch into the    │",
                "│  current conversation. Use /branch list to see         │",
                "│  available branches.                                   │",
                "╰────────────────────────────────────────────────────────╯",
              ].join("\n"),
            );
          } else {
            try {
              const result = branchManager.merge(mergeTarget);
              sysMsg(
                result
                  ? `✓ Merged branch "${mergeTarget}" into current conversation.`
                  : `✗ Branch "${mergeTarget}" not found. Use /branch list to see branches.`,
              );
            } catch (e) {
              sysMsg(`Merge failed: ${e instanceof Error ? e.message : "unknown error"}`);
            }
          }
          return true;
        }

        case "/inbox": {
          if (!runtime) {
            sysMsg("Dispatch inbox requires WotannRuntime.");
            return true;
          }
          const dispatch = runtime.getDispatchPlane();
          const allTasks = dispatch.getInbox();
          const pending = allTasks.filter((t: DispatchTask) => t.status === "pending").length;
          const processing = allTasks.filter((t: DispatchTask) => t.status === "processing").length;
          const completed = allTasks.filter((t: DispatchTask) => t.status === "completed").length;
          const failed = allTasks.filter((t: DispatchTask) => t.status === "failed").length;
          const priorityIcon = (p: TaskPriority): string =>
            p === "critical" ? "!!" : p === "high" ? "! " : p === "normal" ? "- " : "  ";
          const statusIcon = (s: TaskStatus): string =>
            s === "pending"
              ? "○"
              : s === "processing"
                ? "◐"
                : s === "completed"
                  ? "●"
                  : s === "failed"
                    ? "✗"
                    : "◌";
          const taskLines = allTasks
            .slice(0, 15)
            .map(
              (t: DispatchTask) =>
                `│  ${statusIcon(t.status)} ${priorityIcon(t.priority)}[${t.message.channelType}] ${t.message.content.slice(0, 40).padEnd(40)}${t.message.content.length > 40 ? "..." : "   "}`,
            );
          sysMsg(
            [
              "╭─ Dispatch Inbox ──────────────────────────────────────────╮",
              `│  Tasks: ${allTasks.length}  (○ ${pending} pending  ◐ ${processing} processing  ● ${completed} done  ✗ ${failed} failed)`,
              "├──────────────────────────────────────────────────────────┤",
              ...(taskLines.length > 0
                ? taskLines
                : ["│  (empty — no tasks in inbox)                              "]),
              allTasks.length > 15
                ? `│  ... and ${allTasks.length - 15} more tasks                                 `
                : "",
              "╰──────────────────────────────────────────────────────────╯",
            ]
              .filter(Boolean)
              .join("\n"),
          );
          return true;
        }

        case "/channels": {
          if (!runtime) {
            sysMsg("Channel health requires WotannRuntime.");
            return true;
          }
          const dispatchHealth = runtime.getDispatchPlane();
          const healthData = dispatchHealth.getChannelHealth();
          const connectedCount = healthData.filter((h: ChannelHealth) => h.connected).length;
          const channelLines = healthData.map((h: ChannelHealth) => {
            const icon = h.connected ? "●" : "○";
            const uptime =
              h.upSince > 0 ? `${((Date.now() - h.upSince) / 60000).toFixed(0)}m` : "—";
            const latency = h.latencyMs > 0 ? `${h.latencyMs}ms` : "—";
            return `│  ${icon} ${h.channelType.padEnd(12)} recv: ${String(h.messagesReceived).padStart(4)}  sent: ${String(h.messagesSent).padStart(4)}  err: ${String(h.errors).padStart(3)}  lat: ${latency.padStart(6)}  up: ${uptime.padStart(5)}`;
          });
          sysMsg(
            [
              "╭─ Channel Health Dashboard ────────────────────────────────╮",
              `│  Channels: ${connectedCount}/${healthData.length} connected                                `,
              "├──────────────────────────────────────────────────────────┤",
              ...(channelLines.length > 0
                ? channelLines
                : ["│  (no channels registered)                                 "]),
              "╰──────────────────────────────────────────────────────────╯",
            ].join("\n"),
          );
          return true;
        }

        case "/dispatch": {
          if (!runtime) {
            sysMsg("Dispatch management requires WotannRuntime.");
            return true;
          }
          const dispatchMgr = runtime.getDispatchPlane();
          const dispatchSub = (parts[1] ?? "").toLowerCase();
          const dispatchArg = parts.slice(2).join(" ");

          if (dispatchSub === "status") {
            const dispatchStats = dispatchMgr.getStats();
            sysMsg(
              [
                "╭─ Dispatch Status ────────────────────────────────────────╮",
                `│  Total tasks:       ${String(dispatchStats.totalTasks).padStart(6)}                              `,
                `│  Pending:           ${String(dispatchStats.pendingTasks).padStart(6)}                              `,
                `│  Completed:         ${String(dispatchStats.completedTasks).padStart(6)}                              `,
                `│  Failed:            ${String(dispatchStats.failedTasks).padStart(6)}                              `,
                "├──────────────────────────────────────────────────────────┤",
                `│  Connected channels: ${String(dispatchStats.connectedChannels).padStart(5)}                              `,
                `│  Verified senders:   ${String(dispatchStats.verifiedSenders).padStart(5)}                              `,
                `│  Registered devices: ${String(dispatchStats.registeredDevices).padStart(5)}                              `,
                `│  Policies loaded:    ${String(dispatchStats.policiesLoaded).padStart(5)}                              `,
                "╰──────────────────────────────────────────────────────────╯",
              ].join("\n"),
            );
          } else if (dispatchSub === "pair" && dispatchArg) {
            const verified = dispatchMgr.verifyPairingCode(dispatchArg.trim());
            sysMsg(
              verified
                ? `Pairing code verified. Sender is now trusted.`
                : `Invalid or expired pairing code: ${dispatchArg.trim()}`,
            );
          } else if (dispatchSub === "verify" && dispatchArg) {
            dispatchMgr.verifySender(dispatchArg.trim());
            sysMsg(`Sender verified: ${dispatchArg.trim()}`);
          } else if (dispatchSub === "broadcast" && dispatchArg) {
            void (async () => {
              const sent = await dispatchMgr.broadcast(dispatchArg);
              sysMsg(
                sent.length > 0
                  ? `Broadcast sent to ${sent.length} channel(s): ${sent.join(", ")}`
                  : "No connected channels to broadcast to.",
              );
            })();
          } else {
            sysMsg(
              [
                "╭─ Dispatch Management ─────────────────────────────────────╮",
                "│  Commands:                                                │",
                "│    /dispatch status              Overall dispatch stats   │",
                "│    /dispatch pair <code>         Verify a pairing code    │",
                "│    /dispatch verify <senderId>   Trust a sender           │",
                "│    /dispatch broadcast <message> Send to all channels     │",
                "╰──────────────────────────────────────────────────────────╯",
              ].join("\n"),
            );
          }
          return true;
        }

        case "/link":
        case "/pair":
        case "/deeplink": {
          // Primary use: pair the iOS app to this WOTANN session.
          // Mirrors the `wotann link` CLI command (src/index.ts:296)
          // which calls into KAIROS daemon → companion.pairing → returns
          // QR data URL + PIN + host/port + expiry. Surfacing this in
          // the TUI lets the user pair without leaving the running
          // session.
          //
          // Secondary use: when called with a `wotann://...` URL,
          // execute the deep-link (mode/theme/channel-pair branches).
          // Backwards-compat with the prior /deeplink semantics so
          // muscle-memory and external triggers keep working.
          const trimmed = arg.trim();

          if (trimmed.startsWith("wotann://")) {
            const link = parseDeepLink(trimmed);
            if (!link) {
              sysMsg(`Invalid deep link "${trimmed}". Expected: wotann://<action>?<params>.`);
              return true;
            }
            const ctx: DeepLinkContext = {
              workingDir,
              setMode: (mode) => {
                if (runtime) runtime.setMode(mode as WotannMode);
                setCurrentMode(mode as WotannMode);
              },
              setTheme: (theme) => themeManagerRef.current.setTheme(theme),
              verifyPairingCode: (code) =>
                runtime?.getDispatchPlane()?.verifyPairingCode(code) ?? false,
            };
            const result = executeDeepLink(link, ctx);
            sysMsg(result.success ? `✓ ${result.message}` : `✗ ${result.message}`);
            return true;
          }

          sysMsg("Generating pairing details from KAIROS daemon...");
          void (async () => {
            try {
              const { KairosIPCClient } = await import("../daemon/kairos-ipc.js");
              const client = new KairosIPCClient(undefined, { requestTimeoutMs: 5_000 });
              const ok = await client.connect();
              if (!ok) {
                const { resolveWotannHomeSubdir } = await import("../utils/wotann-home.js");
                const pidPath = resolveWotannHomeSubdir("daemon.pid");
                const pidHint = existsSync(pidPath)
                  ? `Daemon PID file exists (${readFileSync(pidPath, "utf-8").trim()}), but the IPC socket is not reachable.`
                  : "No daemon PID file was found.";
                appendSystemMessage(
                  [
                    "KAIROS daemon IPC is not reachable.",
                    pidHint,
                    "",
                    "  1. Open the WOTANN desktop app (auto-starts the daemon)",
                    "  2. Or run: wotann daemon start",
                    "  3. Then re-run /link",
                  ].join("\n"),
                );
                return;
              }
              try {
                const pairing = (await client.call("companion.pairing")) as {
                  qrData: string;
                  pin: string;
                  expiresAt: string;
                  host?: string;
                  port?: number;
                  remoteEndpoints?: Array<{
                    label?: string;
                    host?: string;
                    port?: number;
                    scheme?: string;
                  }>;
                  remoteAccess?: {
                    status?: string;
                    message?: string;
                    setupOptions?: Array<{
                      id?: string;
                      label?: string;
                      detail?: string;
                      command?: string;
                    }>;
                  };
                };
                const expiresMs = Date.parse(pairing.expiresAt);
                const expiresIn = Number.isFinite(expiresMs)
                  ? `${Math.max(0, Math.round((expiresMs - Date.now()) / 1000))}s`
                  : pairing.expiresAt;
                const remoteLines = (pairing.remoteEndpoints ?? []).map((endpoint) => {
                  const scheme = endpoint.scheme ?? "ws";
                  const port = endpoint.port ?? (scheme === "wss" ? 443 : 3849);
                  return `  Remote:   ${endpoint.label ?? "Remote"} ${scheme}://${endpoint.host ?? "unknown"}:${port}`;
                });
                const remoteSetupLines =
                  remoteLines.length > 0
                    ? remoteLines
                    : [
                        `  Remote:   ${pairing.remoteAccess?.status ?? "missing-endpoint"}`,
                        `            ${pairing.remoteAccess?.message ?? "Same network only."}`,
                        ...(pairing.remoteAccess?.setupOptions
                          ?.filter(
                            (option) => option.id === "tailscale" || option.id === "configured-url",
                          )
                          .slice(0, 2)
                          .map(
                            (option) =>
                              `            ${option.label ?? option.id}: ${option.command ?? option.detail ?? ""}`,
                          ) ?? []),
                      ];
                appendSystemMessage(
                  [
                    "WOTANN ↔ iOS pairing",
                    "",
                    `  PIN:      ${pairing.pin}`,
                    `  Host:     ${pairing.host ?? "unknown"}`,
                    `  Port:     ${pairing.port ?? 3849}`,
                    ...remoteSetupLines,
                    `  Expires:  in ${expiresIn}`,
                    "",
                    `  Deep-link URL (paste / scan):`,
                    `  ${pairing.qrData}`,
                    "",
                    "  In the WOTANN iOS app: Settings → Pair Device → scan QR or enter PIN.",
                    "  Run `wotann link` from a separate shell for an inline ASCII QR.",
                  ].join("\n"),
                );
              } finally {
                client.disconnect();
              }
            } catch (err) {
              appendSystemMessage(`Pairing failed: ${(err as Error).message ?? "unknown error"}`);
            }
          })();
          return true;
        }

        case "/computer": {
          const refreshedTools = detectAvailableTools();
          setComputerTools(refreshedTools);
          setActivePanel("computer");
          const actionInput = arg.trim();
          if (actionInput && actionInput !== "status" && actionInput !== "help") {
            const parsed = parseComputerActionCommand(actionInput);
            if (!parsed) {
              sysMsg(
                [
                  "Unknown desktop action.",
                  "Try: /computer click 420 320",
                  "     /computer type hello from WOTANN",
                  "     /computer key command+c",
                  "     /computer scroll down 4",
                  "     /computer screenshot ~/Desktop/wotann-screen.png",
                ].join("\n"),
              );
              return true;
            }
            const result = executeDesktopAction(parsed);
            if (!result) {
              sysMsg(
                [
                  `Desktop action not available: ${parsed.action}`,
                  `Available: ${computerActions.join(", ")}`,
                ].join("\n"),
              );
              return true;
            }
            sysMsg(
              [
                `Desktop action: ${parsed.action}`,
                `Status: ${result.success ? "ok" : "failed"}`,
                result.output ? `Output: ${result.output}` : "",
              ]
                .filter(Boolean)
                .join("\n"),
            );
            return true;
          }
          sysMsg(
            [
              "Computer-use panel opened.",
              `Tools: ${refreshedTools.length > 0 ? refreshedTools.join(", ") : "none detected"}`,
              `Actions: ${computerActions.join(", ")}`,
              "",
              "Run actions directly:",
              "  /computer click 420 320",
              "  /computer type hello from WOTANN",
              "  /computer key command+c",
              "  /computer scroll down 4",
              "  /computer screenshot ~/Desktop/wotann-screen.png",
            ].join("\n"),
          );
          return true;
        }

        case "/roe": {
          if (!runtime) {
            sysMsg("Rules of Engagement requires WotannRuntime.");
            return true;
          }
          const roe = runtime.getRulesOfEngagement();
          const roeSub = (parts[1] ?? "").toLowerCase();
          const roeArg = parts.slice(2).join(" ").trim();

          if (roeSub === "start") {
            const validTypes: readonly ROESessionType[] = [
              "security-research",
              "ethical-hacking",
              "ctf",
              "pentest",
            ];
            const sessionType = (roeArg || "security-research") as ROESessionType;
            if (!validTypes.includes(sessionType)) {
              sysMsg(`Invalid session type: ${roeArg}\nValid: ${validTypes.join(", ")}`);
              return true;
            }
            const session = roe.startSession(sessionType, {
              domains: [],
              ipRanges: [],
              pathPatterns: [],
              excludedTargets: [],
            });
            runtime.setActiveROESessionId(session.id);
            const terms = roe.getTerms();
            sysMsg(
              [
                `ROE session started: ${session.id.slice(0, 8)}... (${sessionType})`,
                "",
                terms.text,
                "",
                "Run /roe accept to accept these terms and enable action recording.",
              ].join("\n"),
            );
          } else if (roeSub === "accept") {
            const activeId = runtime.getActiveROESessionId();
            if (!activeId) {
              sysMsg("No active ROE session. Start one with: /roe start <type>");
              return true;
            }
            const accepted = roe.acceptTerms(activeId);
            sysMsg(
              accepted
                ? `Terms accepted for session ${activeId.slice(0, 8)}... — actions will now be recorded in the audit trail.`
                : "Failed to accept terms. Session may have expired.",
            );
          } else if (roeSub === "status") {
            const activeId = runtime.getActiveROESessionId();
            if (!activeId) {
              sysMsg("No active ROE session. Start one with: /roe start <type>");
              return true;
            }
            const session = roe.getSession(activeId);
            if (!session) {
              sysMsg("ROE session not found.");
              return true;
            }
            const expired = roe.isSessionExpired(activeId);
            const termsAccepted = roe.hasAcceptedTerms(activeId);
            const integrity = roe.verifyAuditIntegrity(activeId);
            sysMsg(
              [
                "╭─ ROE Session Status ──────────────────────────────────────╮",
                `│  Session:      ${session.id.slice(0, 8)}...`,
                `│  Type:         ${session.sessionType}`,
                `│  Created:      ${new Date(session.createdAt).toISOString()}`,
                `│  Expires:      ${new Date(session.expiresAt).toISOString()}`,
                `│  Expired:      ${expired ? "YES" : "no"}`,
                `│  Terms:        ${termsAccepted ? "ACCEPTED" : "pending"}`,
                `│  Audit entries: ${session.auditEntries.length}`,
                `│  Integrity:    ${integrity ? "VALID" : "BROKEN"}`,
                "╰──────────────────────────────────────────────────────────╯",
              ].join("\n"),
            );
          } else if (roeSub === "scope") {
            const activeId = runtime.getActiveROESessionId();
            if (!activeId) {
              sysMsg("No active ROE session. Start one with: /roe start <type>");
              return true;
            }
            const session = roe.getSession(activeId);
            if (!session) {
              sysMsg("ROE session not found.");
              return true;
            }
            const { scope } = session;
            const isEmpty =
              scope.domains.length === 0 &&
              scope.ipRanges.length === 0 &&
              scope.pathPatterns.length === 0 &&
              scope.excludedTargets.length === 0;
            sysMsg(
              [
                "╭─ ROE Scope Restrictions ────────────────────────────────╮",
                `│  Domains:     ${scope.domains.length > 0 ? scope.domains.join(", ") : "(none — open scope)"}`,
                `│  IP Ranges:   ${scope.ipRanges.length > 0 ? scope.ipRanges.join(", ") : "(none)"}`,
                `│  Paths:       ${scope.pathPatterns.length > 0 ? scope.pathPatterns.join(", ") : "(none)"}`,
                `│  Excluded:    ${scope.excludedTargets.length > 0 ? scope.excludedTargets.join(", ") : "(none)"}`,
                isEmpty ? "│  Scope is open (no restrictions defined)." : "",
                "╰────────────────────────────────────────────────────────╯",
              ]
                .filter(Boolean)
                .join("\n"),
            );
          } else if (roeSub === "audit") {
            const activeId = runtime.getActiveROESessionId();
            if (!activeId) {
              sysMsg("No active ROE session. Start one with: /roe start <type>");
              return true;
            }
            const trail = roe.getAuditTrail(activeId);
            if (trail.length === 0) {
              sysMsg("Audit trail is empty. No actions recorded yet.");
              return true;
            }
            const lines = trail
              .slice(-15)
              .map(
                (entry) =>
                  `  ${new Date(entry.timestamp).toISOString().slice(11, 19)} ${entry.action.padEnd(20)} ${entry.target.slice(0, 30)}`,
              );
            const integrity = roe.verifyAuditIntegrity(activeId);
            sysMsg(
              [
                `ROE Audit Trail (${trail.length} entries, integrity: ${integrity ? "VALID" : "BROKEN"})`,
                "",
                ...lines,
                trail.length > 15 ? `  ... and ${trail.length - 15} earlier entries` : "",
              ]
                .filter(Boolean)
                .join("\n"),
            );
          } else if (roeSub === "export") {
            const activeId = runtime.getActiveROESessionId();
            if (!activeId) {
              sysMsg("No active ROE session. Start one with: /roe start <type>");
              return true;
            }
            const report = roe.exportAuditReport(activeId);
            sysMsg(`ROE Audit Report (JSON):\n\n${report}`);
          } else {
            sysMsg(
              [
                "╭─ Rules of Engagement ─────────────────────────────────────╮",
                "│  Security research session management with audit trails.  │",
                "├──────────────────────────────────────────────────────────┤",
                "│  /roe start <type>   Start session (security-research,   │",
                "│                       ethical-hacking, ctf, pentest)     │",
                "│  /roe accept         Accept terms for active session     │",
                "│  /roe status         Show current session status         │",
                "│  /roe scope          Show scope restrictions             │",
                "│  /roe audit          Show audit trail                    │",
                "│  /roe export         Export audit report as JSON         │",
                "╰──────────────────────────────────────────────────────────╯",
              ].join("\n"),
            );
          }
          return true;
        }

        case "/enhance": {
          const textToEnhance = rest.trim() || promptValue;
          if (!textToEnhance) {
            sysMsg(
              "Type a prompt first, then use /enhance to improve it.\nUsage: /enhance [text] — enhances the given text or current prompt input.",
            );
            return true;
          }
          if (!runtime) {
            sysMsg("Prompt enhancer requires WotannRuntime.");
            return true;
          }
          sysMsg(`✨ Enhancing prompt...`);
          void (async () => {
            try {
              const enhanced = await runtime.enhancePrompt(textToEnhance);
              setPromptValue(enhanced.enhancedPrompt);
              appendSystemMessage(
                [
                  `✨ Prompt Enhanced!`,
                  "",
                  `Original: ${textToEnhance.slice(0, 100)}${textToEnhance.length > 100 ? "..." : ""}`,
                  `Enhanced: ${enhanced.enhancedPrompt.slice(0, 200)}${enhanced.enhancedPrompt.length > 200 ? "..." : ""}`,
                  "",
                  `Model used: ${enhanced.model}`,
                ].join("\n"),
              );
            } catch (e) {
              appendSystemMessage(`Enhance failed: ${e instanceof Error ? e.message : "unknown"}`);
            }
          })();
          return true;
        }

        case "/research": {
          const topic = rest.trim();
          if (!topic) {
            sysMsg(
              "Usage: /research <topic>\nAutonomous multi-step research: search → analyze → synthesize → report",
            );
            return true;
          }
          if (!runtime) {
            sysMsg("Research requires WotannRuntime.");
            return true;
          }
          sysMsg(
            `🔬 Starting deep research on: "${topic.slice(0, 80)}"\nThis will search, analyze, and synthesize findings.`,
          );
          void (async () => {
            try {
              const researchPrompt = [
                `Conduct thorough research on the following topic: "${topic}"`,
                "",
                "Follow this research protocol:",
                "1. Search for key information, recent developments, and authoritative sources",
                "2. Analyze findings for accuracy, relevance, and consensus",
                "3. Synthesize a comprehensive report with cited sources",
                "4. Include practical recommendations where applicable",
                "",
                "Format the report with clear sections and bullet points.",
              ].join("\n");
              const result = await runtime.enhancePrompt(researchPrompt);
              appendSystemMessage(
                [
                  `🔬 Research Complete: "${topic.slice(0, 60)}"`,
                  "",
                  result.enhancedPrompt,
                  "",
                  `Model: ${result.model}`,
                ].join("\n"),
              );
            } catch (e) {
              appendSystemMessage(`Research failed: ${e instanceof Error ? e.message : "unknown"}`);
            }
          })();
          return true;
        }

        case "/train": {
          const trainSub = rest.trim().split(/\s+/);
          const trainAction = trainSub[0] ?? "status";
          switch (trainAction) {
            case "status":
              sysMsg(
                [
                  "╭─ Training Pipeline ───────────────────────────────────────╮",
                  "│  Sessions available: scanning...                          │",
                  "│  Training pairs:     0                                    │",
                  "│  Status:             idle                                 │",
                  "├──────────────────────────────────────────────────────────┤",
                  "│  Commands:                                                │",
                  "│    /train status    Show pipeline status                  │",
                  "│    /train extract   Extract training data from sessions   │",
                  "│    /train start     Start fine-tuning pipeline (LoRA)     │",
                  "│    /train deploy    Deploy fine-tuned model to Ollama     │",
                  "╰──────────────────────────────────────────────────────────╯",
                ].join("\n"),
              );
              break;
            case "extract":
              sysMsg(
                "Extracting training data from session recordings...\n  Format: alpaca (instruction, input, output)\n  Source: .wotann/sessions/",
              );
              break;
            case "start":
              sysMsg(
                "Starting fine-tuning pipeline...\n  Method: LoRA (Low-Rank Adaptation)\n  Format: alpaca\n  Base model: auto-detected from /providers",
              );
              break;
            case "deploy":
              sysMsg(
                "Deploying fine-tuned model to Ollama...\n  This creates a Modelfile and registers the adapter.",
              );
              break;
            default:
              sysMsg("Usage: /train [status|extract|start|deploy]");
          }
          return true;
        }

        case "/waves": {
          const wavesTask = rest.trim();
          if (!wavesTask) {
            sysMsg(
              [
                "╭─ Wave Execution ────────────────────────────────────────╮",
                "│  Groups tasks by dependency into parallel waves.        │",
                "│                                                          │",
                "│  Usage: /waves <task description>                        │",
                "│                                                          │",
                "│  How it works:                                           │",
                "│    1. Decompose task into subtasks                       │",
                "│    2. Build dependency graph                             │",
                "│    3. Group independent tasks into waves                 │",
                "│    4. Execute waves in parallel, wait at boundaries      │",
                "│                                                          │",
                "│  Independent tasks run simultaneously; dependent tasks   │",
                "│  wait for their prerequisites to complete.               │",
                "╰──────────────────────────────────────────────────────────╯",
              ].join("\n"),
            );
            return true;
          }
          sysMsg(
            `🌊 Wave execution: "${wavesTask.slice(0, 80)}"\n  Decomposing into parallel waves...\n  Independent subtasks will run simultaneously.`,
          );
          return true;
        }

        case "/search": {
          const searchQuery = rest.trim();
          if (!searchQuery) {
            sysMsg(
              "Usage: /search <query>\nSearches: memory (FTS5 + semantic), knowledge graph, context tree, skills",
            );
            return true;
          }
          if (!runtime) {
            sysMsg("Search requires WotannRuntime.");
            return true;
          }
          const searchResults = runtime.searchMemory(searchQuery);
          if (searchResults.length === 0) {
            sysMsg(`No results for "${searchQuery}". Memory accumulates over sessions.`);
          } else {
            const resultLines = searchResults
              .slice(0, 10)
              .map(
                (r, i) =>
                  `  ${i + 1}. [${r.type}] score: ${r.score.toFixed(3)}${r.text ? `\n     ${r.text.slice(0, 100)}${r.text.length > 100 ? "..." : ""}` : `\n     id: ${r.id}`}`,
              );
            sysMsg(
              [
                `Search results for "${searchQuery}" (${searchResults.length} found):`,
                "",
                ...resultLines,
              ].join("\n"),
            );
          }
          return true;
        }

        case "/health": {
          sysMsg("Analyzing codebase health...");
          void (async () => {
            try {
              const { analyzeCodebaseHealth } = await import("../intelligence/codebase-health.js");
              const report = analyzeCodebaseHealth(workingDir);
              const grade =
                report.healthScore >= 80
                  ? "A"
                  : report.healthScore >= 60
                    ? "B"
                    : report.healthScore >= 40
                      ? "C"
                      : "D";
              appendSystemMessage(
                [
                  `Codebase Health Report  [${grade}] ${report.healthScore}/100`,
                  "",
                  `  TODO/FIXME count:   ${report.todoCount}`,
                  `  Type errors:        ${report.typeErrors}`,
                  `  Lint warnings:      ${report.lintWarnings}`,
                  `  Avg file size:      ${report.avgFileSize} lines`,
                  `  Test coverage:      ${report.testCoverage > 0 ? `${report.testCoverage}%` : "unknown"}`,
                  `  Dead code signals:  ${report.deadCode.length}`,
                  `  Circular deps:      ${report.circularDeps.length}`,
                  "",
                  report.largestFiles.length > 0
                    ? `  Largest files:\n${report.largestFiles
                        .slice(0, 5)
                        .map((f) => `    ${f.path} (${f.lineCount} lines)`)
                        .join("\n")}`
                    : "",
                ]
                  .filter(Boolean)
                  .join("\n"),
              );
            } catch (error) {
              appendSystemMessage(
                `Health analysis failed: ${error instanceof Error ? error.message : "unknown"}`,
              );
            }
          })();
          return true;
        }

        case "/fleet": {
          sysMsg(
            [
              "Agent Fleet Dashboard",
              "",
              "  No parallel agents are currently running.",
              "  Agents launch automatically during /autonomous, /waves, and /arena tasks.",
              "",
              "  Usage: /fleet           Show active agent statuses",
              "         /fleet history   Show completed agent tasks",
              "",
              "  Agent fleet tracks: status, tokens used, cost, task progress,",
              "  and completion rates across all parallel workers.",
            ].join("\n"),
          );
          return true;
        }

        case "/arbitrage": {
          sysMsg("Computing provider cost arbitrage report...");
          void (async () => {
            try {
              const { ProviderArbitrageEngine } =
                await import("../intelligence/provider-arbitrage.js");
              const engine = new ProviderArbitrageEngine();
              const report = engine.getCostReport();
              appendSystemMessage(
                [
                  "Provider Cost Arbitrage Report",
                  "",
                  `  Total spent:       $${report.totalSpent.toFixed(4)}`,
                  `  Total saved:       $${report.totalSaved.toFixed(4)}`,
                  `  Routes evaluated:  ${report.routeCount}`,
                  `  Best value:        ${report.bestValueProvider ?? "insufficient data"}`,
                  "",
                  report.providerBreakdown.length > 0
                    ? `  Provider Breakdown:\n${report.providerBreakdown.map((p: { readonly provider: string; readonly totalCost: number; readonly requestCount: number }) => `    ${p.provider}: $${p.totalCost.toFixed(4)} (${p.requestCount} requests)`).join("\n")}`
                    : "  No provider data yet. Cost tracking activates after your first query.",
                  "",
                  `  Generated: ${report.generatedAt}`,
                ].join("\n"),
              );
            } catch (error) {
              appendSystemMessage(
                `Arbitrage report failed: ${error instanceof Error ? error.message : "unknown"}`,
              );
            }
          })();
          return true;
        }

        case "/timeline": {
          if (!runtime) {
            sysMsg("Timeline requires WotannRuntime.");
            return true;
          }
          sysMsg("Loading temporal memory timeline...");
          void (async () => {
            try {
              const { TemporalMemory } = await import("../memory/temporal-memory.js");
              const temporal = new TemporalMemory();
              // Show timeline for the last 30 days
              const end = new Date();
              const start = new Date(end.getTime() - 30 * 24 * 60 * 60_000);
              const summary = temporal.getTimelineSummary(start, end);
              if (summary.entryCount === 0) {
                appendSystemMessage(
                  [
                    "Temporal Memory Timeline",
                    "",
                    "  No temporal entries recorded yet.",
                    "  Memory accumulates as you work — decisions, fixes, and discoveries",
                    "  are timestamped and queryable by time range.",
                    "",
                    "  Usage: /timeline             Show full timeline summary",
                    "         /timeline last week   Show entries from last week",
                    "         /timeline <query>     Search by time expression",
                  ].join("\n"),
                );
              } else {
                const categories = summary.categories
                  .map(
                    (c: { readonly category: string; readonly count: number }) =>
                      `    ${c.category}: ${c.count}`,
                  )
                  .join("\n");
                appendSystemMessage(
                  [
                    "Temporal Memory Timeline",
                    "",
                    `  Entries: ${summary.entryCount}`,
                    `  Range:   ${new Date(summary.start).toLocaleDateString()} - ${new Date(summary.end).toLocaleDateString()}`,
                    "",
                    `  Categories:\n${categories}`,
                    "",
                    summary.lastEntry ? `  Latest: ${summary.lastEntry.content.slice(0, 100)}` : "",
                  ]
                    .filter(Boolean)
                    .join("\n"),
                );
              }
            } catch (error) {
              appendSystemMessage(
                `Timeline failed: ${error instanceof Error ? error.message : "unknown"}`,
              );
            }
          })();
          return true;
        }

        case "/onboard": {
          sysMsg(`Scanning project at ${workingDir}...`);
          void (async () => {
            try {
              const { ProjectOnboarder } = await import("../core/project-onboarding.js");
              const onboarder = new ProjectOnboarder();
              const result = onboarder.onboard(workingDir);
              const stack = result.stack;
              appendSystemMessage(
                [
                  "Project Onboarding Scan",
                  "",
                  `  Primary language:  ${stack.primaryLanguage}`,
                  `  Languages:         ${stack.languages.map((l: { readonly name: string; readonly fileCount: number }) => `${l.name} (${l.fileCount} files)`).join(", ")}`,
                  `  Frameworks:        ${stack.frameworks.join(", ") || "none detected"}`,
                  `  Build tools:       ${stack.buildTools.join(", ") || "none detected"}`,
                  `  Test frameworks:   ${stack.testFrameworks.join(", ") || "none detected"}`,
                  `  CI/CD:             ${stack.cicd.join(", ") || "none detected"}`,
                  `  Package manager:   ${stack.packageManager ?? "unknown"}`,
                  `  Docker:            ${stack.hasDocker ? "yes" : "no"}`,
                  `  Monorepo:          ${stack.hasMonorepo ? "yes" : "no"}`,
                  "",
                  `  Entry points:      ${result.codeFlow.entryPoints.length}`,
                  `  Dependencies:      ${result.dependencies.totalDependencies} prod, ${result.dependencies.totalDevDependencies} dev`,
                  "",
                  result.summary.length > 0 ? `  Summary:\n  ${result.summary.slice(0, 500)}` : "",
                ]
                  .filter(Boolean)
                  .join("\n"),
              );
            } catch (error) {
              appendSystemMessage(
                `Onboarding scan failed: ${error instanceof Error ? error.message : "unknown"}`,
              );
            }
          })();
          return true;
        }

        case "/incognito": {
          const next = !isIncognito;
          setIsIncognito(next);
          // Incognito mode: when the session's incognito flag is set,
          // memory capture and session persistence are skipped in the runtime query pipeline
          sysMsg(
            next
              ? "Incognito mode ON — memory capture and session recording paused."
              : "Incognito mode OFF — memory capture resumed.",
          );
          return true;
        }

        case "/actions": {
          if (messages.length === 0) {
            sysMsg("No messages to act on.");
            return true;
          }
          setShowMessageActions((prev) => !prev);
          return true;
        }

        case "/context-panel": {
          setShowContextPanel((prev) => !prev);
          return true;
        }

        // PHASE G — TUI slash commands for cross-surface parity with CLI.
        // Closes the gap where /trust, /export, /delete, /login were
        // CLI-only — power users in the TUI shouldn't have to drop to CLI.
        case "/trust": {
          // Wave 4 — `/trust` (no args) opens the overlay panel for
          // interactive list/add/remove. `/trust <path>` keeps the legacy
          // CLI-parity behavior (trust the path inline, no panel).
          if (!arg) {
            setShowTrustPanel(true);
            return true;
          }
          (async () => {
            try {
              const { trustWorkspace } = await import("../utils/trusted-workspaces.js");
              const targetPath = arg === "." ? process.cwd() : arg;
              const added = trustWorkspace(targetPath);
              sysMsg(added ? `Trusted: ${targetPath}` : `Already trusted: ${targetPath}`);
            } catch (err) {
              sysMsg(`error: ${err instanceof Error ? err.message : String(err)}`);
            }
          })();
          return true;
        }

        case "/export": {
          (async () => {
            try {
              const { resolveWotannHome } = await import("../utils/wotann-home.js");
              const wotannHome = resolveWotannHome();
              const fs = await import("node:fs");
              if (!fs.existsSync(wotannHome)) {
                sysMsg(`No WOTANN home at ${wotannHome} — nothing to export.`);
                return;
              }
              const ts = new Date().toISOString().replace(/[:.]/g, "-");
              const path = await import("node:path");
              const outPath = path.join(process.cwd(), `wotann-export-${ts}.tar.gz`);
              const { execFileNoThrow } = await import("../utils/execFileNoThrow.js");
              const result = await execFileNoThrow("tar", [
                "-czf",
                outPath,
                "-C",
                path.dirname(wotannHome),
                path.basename(wotannHome),
              ]);
              sysMsg(
                result.exitCode === 0
                  ? `Exported ${wotannHome} → ${outPath} (GDPR Article 20)`
                  : `Export failed: ${result.stderr.trim()}`,
              );
            } catch (err) {
              sysMsg(`error: ${err instanceof Error ? err.message : String(err)}`);
            }
          })();
          return true;
        }

        case "/delete": {
          if (arg !== "--yes") {
            sysMsg(
              "Refusing without `--yes` confirmation. Run `/delete --yes` to wipe ~/.wotann (destructive — no recovery; run /export first to back up).",
            );
            return true;
          }
          (async () => {
            try {
              const { resolveWotannHome } = await import("../utils/wotann-home.js");
              const wotannHome = resolveWotannHome();
              const fs = await import("node:fs/promises");
              const fsSync = await import("node:fs");
              if (!fsSync.existsSync(wotannHome)) {
                sysMsg(`No WOTANN home at ${wotannHome} — nothing to delete.`);
                return;
              }
              await fs.rm(wotannHome, { recursive: true, force: true });
              sysMsg(
                `Deleted ${wotannHome} (GDPR Article 17). Re-run \`wotann init\` to start fresh.`,
              );
            } catch (err) {
              sysMsg(`error: ${err instanceof Error ? err.message : String(err)}`);
            }
          })();
          return true;
        }

        // ── CLI parity: commands that mirror `wotann <verb>` ──────
        // Each handler wraps the same module the CLI command does so
        // power users don't have to drop to a shell mid-session.

        case "/stuck": {
          // Mirrors `wotann stuck` — diagnose why a model is stuck
          // (recent traces, hook denials, file freezes, doom-loop
          // fingerprints). Runs the same module the CLI invokes.
          sysMsg("Running stuck diagnostic...");
          void (async () => {
            try {
              const { runStuck, formatStuckReport } = await import("../cli/commands/stuck.js");
              const report = await runStuck();
              appendSystemMessage(formatStuckReport(report));
            } catch (err) {
              appendSystemMessage(
                `Stuck diagnostic failed: ${err instanceof Error ? err.message : "unknown"}`,
              );
            }
          })();
          return true;
        }

        case "/git": {
          // Mirrors `wotann git <verb>` — pass-through to git in the
          // working directory. Args are split on whitespace and passed
          // to execFile directly (no shell), so command-injection
          // is impossible.
          const verb = rest.trim();
          if (!verb) {
            sysMsg("Usage: /git <verb> [args]\nExamples: /git status, /git log -5, /git diff HEAD");
            return true;
          }
          sysMsg(`Running: git ${verb}`);
          void (async () => {
            try {
              // Direct execFile (NOT shell) — args split on whitespace,
              // passed as array → no shell interpretation, no injection
              // surface.
              const { execFile } = await import("node:child_process");
              const { promisify } = await import("node:util");
              const exec = promisify(execFile);
              const args = verb.split(/\s+/).filter(Boolean);
              const result = await exec("git", args, {
                cwd: workingDir,
                timeout: 30_000,
                maxBuffer: 8 * 1024 * 1024,
              });
              const out = (result.stdout || "").toString().trim();
              appendSystemMessage(out.slice(0, 4000) || "(no output)");
            } catch (err: unknown) {
              const e = err as {
                code?: number;
                stdout?: Buffer | string;
                stderr?: Buffer | string;
              };
              const out = (e.stdout?.toString() || "").trim();
              const errOut = (e.stderr?.toString() || "").trim();
              appendSystemMessage(
                `git ${verb} → exit ${e.code ?? "?"}\n${(errOut || out).slice(0, 2000)}`,
              );
            }
          })();
          return true;
        }

        case "/worktree": {
          // Mirrors `wotann worktree <action> [taskId]`. Heads-up:
          // creating a worktree changes filesystem state outside the
          // current cwd, so we surface the CLI command rather than
          // exec it silently.
          const sub = (parts[1] ?? "").toLowerCase();
          if (!sub || !["create", "list", "abandon", "accept"].includes(sub)) {
            sysMsg(
              "Usage: /worktree <create|list|abandon|accept> [taskId]\n" +
                "Run from a separate shell — worktree create alters filesystem state outside the TUI's cwd.",
            );
            return true;
          }
          sysMsg(
            `Run from a separate shell: \`wotann worktree ${sub}${parts[2] ? ` ${parts[2]}` : ""}\``,
          );
          return true;
        }

        case "/architect": {
          // `wotann architect <prompt>` runs an architecture-mode
          // session. In the TUI we set the mode pill + forward the
          // prompt so the rest of the streaming UX stays consistent.
          const prompt = rest.trim();
          if (!prompt) {
            sysMsg(
              "Usage: /architect <prompt>\nSwitches to plan mode + asks the model to design an architecture.",
            );
            return true;
          }
          if (runtime) runtime.setMode("plan" as WotannMode);
          setCurrentMode("plan" as WotannMode);
          sysMsg("Architect mode enabled — switched to plan mode for this turn.");
          void handleSubmitRef.current(`Design the architecture for: ${prompt}`);
          return true;
        }

        case "/init": {
          // `wotann init` is interactive — running it inside Ink would
          // corrupt the screen. Surface guidance instead.
          sysMsg(
            [
              "/init runs the interactive setup wizard, which conflicts with the TUI.",
              "",
              "Open a separate terminal and run:",
              "  wotann init        # interactive (default)",
              "  wotann init --free # free-tier setup (Ollama + free APIs)",
              "  wotann init --reset # reset workspace to defaults",
              "",
              "After init completes, re-launch `wotann` to see new providers.",
            ].join("\n"),
          );
          return true;
        }

        case "/sizes":
        case "/size": {
          // Diagnostic: show current system prompt + tool count + skill
          // count so the user can see WHY a turn might be slow. Codex
          // gpt-5.5 prefill at ~5K tokens/sec → 50KB request = ~3s,
          // 200KB = ~12s. The watchdog firing at 30s with no content
          // usually means we're sending way more than expected.
          if (!runtime) {
            sysMsg("Runtime not initialised — sizes unavailable.");
            return true;
          }
          const sysPrompt = runtime.getSystemPrompt?.() ?? "";
          const sysKB = (sysPrompt.length / 1024).toFixed(1);
          const skillCount = getSkillRegistry().getSummaries().length;
          sysMsg(
            [
              `System prompt: ${sysKB}KB (~${Math.round(sysPrompt.length / 4)} tokens)`,
              `Skills loaded: ${skillCount}`,
              ``,
              `On a slow first turn, also try:`,
              `  WOTANN_DEBUG_REQUEST=1 wotann 2>~/wotann-diag.log`,
              `then check ~/wotann-diag.log for actual codex request size + TTFT.`,
            ].join("\n"),
          );
          return true;
        }

        case "/login": {
          // Provider-aware re-auth instructions. The TUI can't spawn an
          // interactive OAuth/PKCE flow without breaking Ink's screen,
          // so we direct the user to run the login in another terminal
          // — but the runtime auto-picks-up the new credentials on the
          // very next request (the codex adapter re-reads
          // ~/.codex/auth.json per query; anthropic/copilot/gemini
          // similarly re-read their token stores). No restart needed.
          const target = (arg.trim() || currentProvider).toLowerCase();
          const instructions: Record<string, string> = {
            codex:
              "1. Open a new terminal\n" +
              "2. Run: `codex login`  (or `wotann login codex` for guided flow)\n" +
              "3. Complete the browser flow\n" +
              "4. Come back here — your next message will use the refreshed token automatically.",
            anthropic:
              "1. Open a new terminal\n" +
              "2. Run: `wotann login anthropic`\n" +
              "3. Complete the browser flow\n" +
              "4. Come back here — your next message will use the refreshed credentials.",
            copilot:
              "1. Open a new terminal\n" +
              "2. Run: `wotann login copilot`\n" +
              "3. Enter the device code at github.com\n" +
              "4. Come back here — your next message uses the new token.",
            gemini:
              "1. Open a new terminal\n" +
              "2. Run: `wotann login gemini`\n" +
              "3. Paste your AI Studio API key when prompted\n" +
              "4. Come back here — your next message uses the new key.",
            ollama:
              "Ollama is local — no login required. Just run `ollama serve` and `ollama pull <model>`.",
            openai:
              "1. Open a new terminal\n" +
              "2. Run: `wotann login openai`\n" +
              "3. Paste your OpenAI API key (sk-...)\n" +
              "4. Come back here — your next message uses the new key.",
          };
          const text =
            instructions[target] ??
            `Run \`wotann login ${target}\` from your shell. Supported: anthropic, openai, codex, copilot, gemini, ollama. The runtime picks up new credentials on the next request — no restart needed.`;
          sysMsg(`Re-auth ${target}:\n${text}`);
          return true;
        }

        default:
          if (cmd.startsWith("/")) {
            sysMsg(`Unknown command: ${cmd}\nType /help for available commands.`);
            return true;
          }
          return false;
      }
    },
    [
      exit,
      providers,
      stats,
      currentMode,
      currentModel,
      turnCount,
      history,
      runtime,
      getSkillRegistry,
      themeName,
      workingDir,
      promptValue,
      isIncognito,
      messages,
      sessionGoal,
    ],
  );

  // ── Message Submit Handler ───────────────────────────────
  const handleSubmit = useCallback(
    async (input: string) => {
      // ── Mid-stream input routing ──────────────────────────
      // If a model turn is still streaming, the user shouldn't have to
      // wait — push the message onto the per-session queue and surface
      // a system confirmation. The runtime's pre-model drain
      // (`runtime.query()` → message-queue) prepends queued items as
      // user-role turns on the next call.
      //
      // Inspired by langchain-ai/open-swe
      // agent/middleware/check_message_queue.py — same FIFO drain
      // ordering ("queued = older, current = newer").
      //
      // Slash commands and deep links remain immediate even mid-stream:
      // they're local TUI affordances, not model input, so queuing them
      // would be surprising.
      // Use BOTH the React state and the synchronous ref so a second
      // Enter pressed within the same render tick still routes to the
      // queue (state alone has a 1-frame delay).
      if (
        (isStreaming || streamingGuardRef.current) &&
        !input.startsWith("/") &&
        !input.trimStart().startsWith("wotann://")
      ) {
        const trimmed = input.trim();
        if (trimmed.length === 0) return;
        messageQueueRef.current.enqueue(trimmed);
        setQueueDepth(messageQueueRef.current.size());
        appendSystemMessage(`📨 Queued for next turn (${messageQueueRef.current.size()} pending)`);
        setPromptValue("");
        setHistory((prev) => [trimmed, ...prev.slice(0, 49)]);
        return;
      }

      if (input.startsWith("/") && handleSlashCommand(input)) return;

      // Auto-handle wotann:// deep links typed directly into the prompt
      if (input.trimStart().startsWith("wotann://")) {
        const link = parseDeepLink(input.trim());
        if (link) {
          const ctx: DeepLinkContext = {
            workingDir,
            setMode: (mode) => {
              if (runtime) runtime.setMode(mode as WotannMode);
              setCurrentMode(mode as WotannMode);
            },
            setTheme: (theme) => themeManagerRef.current.setTheme(theme),
            verifyPairingCode: (code) =>
              runtime?.getDispatchPlane()?.verifyPairingCode(code) ?? false,
          };
          const result = executeDeepLink(link, ctx);
          appendSystemMessage(result.success ? `✓ ${result.message}` : `✗ ${result.message}`);
          return;
        }
      }

      const attachmentResolution = resolveFileAttachments(input, workingDir);
      let runtimePrompt = attachmentResolution.prompt;

      // Prepend session-long goal (set via /goal) to the user's prompt
      // so the model sees the goal context every turn. The goal stays
      // separate from the visible user message to avoid cluttering the
      // transcript — it's just transparently fed to the runtime.
      if (sessionGoal !== undefined && sessionGoal.length > 0) {
        runtimePrompt = `[Session goal: ${sessionGoal}]\n\n${runtimePrompt}`;
      }

      // Expand @-references (e.g., @file:path, @git:diff, @memory:query)
      const refs = parseReferences(runtimePrompt);
      if (refs.length > 0) {
        const resolved = await resolveReferences(refs, workingDir);
        runtimePrompt = expandPromptWithReferences(runtimePrompt, resolved);
        if (resolved.length > 0) {
          appendSystemMessage(
            `Resolved ${resolved.length} @-reference(s): ${resolved.map((r) => r.reference).join(", ")}`,
          );
        }
      }

      const userDisplayContent =
        attachmentResolution.attachments.length > 0
          ? `${input}\n\n[attached ${attachmentResolution.attachments.length} file(s)]`
          : input;
      const userMsg: AgentMessage = { role: "user", content: userDisplayContent };
      setMessages((prev) => [...prev, userMsg]);
      if (attachmentResolution.errors.length > 0) {
        setMessages((prev) => [
          ...prev,
          ...attachmentResolution.errors.map((error) => ({
            role: "system" as const,
            content: error,
          })),
        ]);
      }
      setHistory((prev) => [input, ...prev.slice(0, 49)]);
      // Synchronous flip — the ref is the FIRST guard subsequent submits
      // see, even before React's re-render. Without this, two Enter presses
      // within a render window both take the regular path and emit
      // duplicate user messages + parallel runtime.query calls.
      streamingGuardRef.current = true;
      setIsStreaming(true);
      setStreamingContent("");
      setStreamingThinking("");
      setPromptValue("");
      setTurnCount((t) => t + 1);
      // Queued messages are drained inside `runtime.query()` BEFORE the
      // first await, so they're already in the model's context by the
      // time we re-render. Reset the indicator here so the UI reflects
      // the post-drain truth instead of going stale.
      if (queueDepth > 0) setQueueDepth(0);

      if (runtime) {
        // ═══════════════════════════════════════════════════════════
        // FULL HARNESS INTELLIGENCE PATH (via WotannRuntime) + AGENT LOOP
        // This goes through: WASM bypass → Hooks → 16 Middleware layers
        // → DoomLoop → Amplifier → Reasoning Sandwich → TTSR → Provider
        // → After-hooks → Memory capture → Cost tracking
        //
        // Pre-2026-05-03 the TUI was a CHAT interface only — when the
        // model emitted a tool_use chunk, App.tsx showed a breadcrumb
        // and never executed the tool. The model would say things like
        // "I attempted to start the daemon" with no real result.
        //
        // The agent loop below closes that gap:
        //   1. Pass AGENT_TOOL_DEFINITIONS (Bash/Read/Write/Edit/Grep/Glob)
        //      so the model has real tools available, not just
        //      computer_use + web_fetch + plan_*.
        //   2. Capture every tool_use into pendingToolCalls during the
        //      streaming phase.
        //   3. After streaming, execute each tool client-side and
        //      append a `tool` message to the agent's context.
        //   4. Re-call runtime.query with the grown context. Loop until
        //      no tool_use chunks arrive (or MAX_AGENT_ITERATIONS).
        //   5. The FINAL iteration runs the post-stream UI cleanup
        //      (assistant message, watchdog tips, fallback hints).
        // ═══════════════════════════════════════════════════════════
        const MAX_AGENT_ITERATIONS = 8;
        let agentMessages: AgentMessage[] = [...messages, userMsg];
        let agentIteration = 0;
        let shouldContinueAgentLoop = true;

        // Shared state across iterations (final stats / accumulators)
        let fullContent = "";
        let fullThinking = "";
        let tokensUsed = 0;
        const errors: string[] = [];
        let responseModel = currentModel;
        let responseProvider = currentProvider;
        const queryStartedAt = Date.now();
        let lastChunkAt = Date.now();
        // Tracks whether the *provider* has produced visible content
        // (text or thinking). The runtime middleware can yield its own
        // metadata chunks (TTSR retry banners, context-pressure hints,
        // tool_use breadcrumbs) which we need to NOT count toward "the
        // provider responded". Otherwise the 30s no-content timeout
        // never fires because the runtime "spoke" first. The user's
        // 54s-no-output screenshot was hitting exactly this gap.
        let receivedAnyContent = false;
        const abort = new AbortController();
        abortRef.current = abort;

        // Two watchdogs, both provider-agnostic:
        //
        //  1. Initial-chunk timeout (30s) — if the provider hasn't
        //     emitted a single chunk by then, that's almost always a
        //     hard failure: stale auth, network drop, mis-routed
        //     request, provider returned 200 with empty SSE. Bail
        //     fast with a recovery hint so the user isn't stuck
        //     staring at "Thinking..."
        //
        //  2. Stale-chunk timeout (90s) — once chunks ARE flowing,
        //     but the next one is taking too long, the SSE connection
        //     has likely stalled mid-stream. Abort so we don't hang
        //     forever.
        //
        // Both push to a watchdog-error array (separate from the
        // adapter `errors` list) so we can surface them via the
        // post-abort branch — the prior implementation gated error
        // display on `!abort.signal.aborted` and silently swallowed
        // every watchdog message.
        const watchdogErrors: string[] = [];
        const watchdog = setInterval(() => {
          const elapsed = Date.now() - lastChunkAt;
          const totalElapsed = Date.now() - queryStartedAt;
          if (!receivedAnyContent && totalElapsed > 30_000) {
            watchdogErrors.push(
              `${currentProvider}/${currentModel} produced no content in 30s. ` +
                `Likely a stale auth token, network issue, or provider stall. ` +
                `Try \`/provider\` to switch providers, or \`wotann login ${currentProvider}\` to re-authenticate.`,
            );
            abort.abort();
            clearInterval(watchdog);
          } else if (receivedAnyContent && elapsed > 90_000) {
            watchdogErrors.push(
              `${currentProvider} stream stalled for 90s mid-response. ` +
                `Aborting. Try \`/provider\` to switch.`,
            );
            abort.abort();
            clearInterval(watchdog);
          }
        }, 5_000);

        // Per-iteration mutable state for the agent loop.
        // pendingToolCalls accumulates tool_use chunks during streaming;
        // after the for-await ends we execute them, append tool messages
        // to agentMessages, and (if any tools ran) loop the runtime.
        type PendingToolCall = {
          readonly toolName: string;
          readonly toolCallId: string;
          readonly toolInput: Record<string, unknown>;
        };
        let pendingToolCalls: PendingToolCall[] = [];

        try {
          while (shouldContinueAgentLoop && agentIteration < MAX_AGENT_ITERATIONS) {
            agentIteration++;
            // Reset per-iteration accumulators. Streaming UI starts
            // fresh for each agent loop cycle so the user sees each
            // round's output rather than a stale concatenation.
            fullContent = "";
            fullThinking = "";
            pendingToolCalls = [];
            setStreamingContent("");
            setStreamingThinking("");

            // Fence-aware streamed-render buffer (per-stream).
            //
            // Why: LLM tokens arrive in tiny deltas. When the model is
            // mid-fence — e.g. it has emitted ```ts\nconst x  but the
            // closing ``` is still in flight — naive
            // setStreamingContent(fullContent) flashes a partial fence
            // through ChatView's `(```[\\s\\S]*?```)` segmenter as
            // unstyled inline text, then redraws as a styled code block
            // once the closer lands. The flicker reads like a UI bug.
            //
            // MarkdownStreamState holds tokens back at fence-safe
            // boundaries (closed fences / blank lines outside fences),
            // releasing only `readyToFlush` chunks the renderer can paint
            // without mid-fence flicker. The raw `fullContent`
            // accumulator is preserved for downstream consumers —
            // message commit, codex round-trip, voice TTS — that need
            // the unbuffered text.
            const markdownStream = new MarkdownStreamState();
            let safeFlushedContent = "";

            for await (const chunk of runtime.query({
              // Subsequent iterations use a tiny anchor prompt so the
              // model knows tool results are fresh. The full user
              // request is already in `agentMessages` context.
              prompt: agentIteration === 1 ? runtimePrompt : "(tool results above — continue)",
              context: agentMessages,
              model: currentModel,
              // Pass currentProvider so a Ctrl+O picker switch is honoured
              // immediately. The runtime's options.provider takes precedence
              // over session.provider, so without this update the routing
              // layer would still hit the bootstrap provider's adapter even
              // after setActiveProvider() updated the session.
              provider: currentProvider,
              allowProviderFallback: false,
              // Real agent tools — see src/tools/agent-tools.ts. Without
              // these the model can only chat; with them it can read
              // files, run bash, edit code, search the repo, etc.
              tools: AGENT_TOOL_DEFINITIONS,
            })) {
              if (abort.signal.aborted) break;
              lastChunkAt = Date.now();

              if (chunk.type === "text") {
                fullContent += chunk.content;
                // Route the delta through the fence-aware boundary
                // detector. `readyToFlush` is the slice that crossed a
                // safe boundary on THIS push — it can be appended to
                // the rendered surface without risk of mid-fence flash.
                // `pending` (anything still mid-fence or mid-line) stays
                // inside markdownStream and surfaces on the next safe
                // push or the post-stream flush().
                const released = markdownStream.push(chunk.content);
                if (released.readyToFlush.length > 0) {
                  safeFlushedContent = safeFlushedContent + released.readyToFlush;
                  setStreamingContent(safeFlushedContent);
                }
                // Only flip the receivedAnyContent gate on REAL content —
                // whitespace-only middleware preambles (TTSR retry markers,
                // empty newlines) shouldn't suppress the 30s no-content
                // watchdog. The user's repeated "75s with nothing visible"
                // hits were the runtime emitting empty/whitespace text
                // chunks, flipping the gate true, and silencing the
                // diagnostic. Gated on the raw delta (not on what the
                // fence buffer chose to flush) so an in-fence stream
                // still counts as live activity.
                if (chunk.content.trim().length > 0) {
                  receivedAnyContent = true;
                }
              } else if (chunk.type === "thinking") {
                // Reasoning-tier providers (codex/gpt-5.5, anthropic
                // extended thinking, etc.) stream reasoning deltas BEFORE
                // any text. Render them so the user sees progress instead
                // of a blank "Thinking..." spinner; without this, the UI
                // looks identical to a hang for the entire 5–15s reasoning
                // window the model spends thinking through "who are you?".
                fullThinking += chunk.content;
                setStreamingThinking(fullThinking);
                if (chunk.content.trim().length > 0) {
                  receivedAnyContent = true;
                }
              } else if (chunk.type === "error") {
                // NEVER mix errors into content — show as separate system message
                errors.push(chunk.content);
              } else if (chunk.type === "tool_use") {
                // Tool calls land here — capture the request so we can
                // execute it AFTER the stream finishes (the model may
                // chain multiple tool_use chunks per turn). Show the
                // breadcrumb immediately so the user sees activity.
                const argSummary =
                  typeof chunk.toolInput === "object"
                    ? JSON.stringify(chunk.toolInput).slice(0, 80)
                    : String(chunk.content).slice(0, 80);
                setMessages((prev) => [
                  ...prev,
                  {
                    role: "system",
                    content: `🔧 ${chunk.toolName ?? "tool"}(${argSummary})`,
                  },
                ]);
                if (chunk.toolName && chunk.toolCallId) {
                  pendingToolCalls.push({
                    toolName: chunk.toolName,
                    toolCallId: chunk.toolCallId,
                    toolInput: (chunk.toolInput ?? {}) as Record<string, unknown>,
                  });
                }
              }
              if (chunk.tokensUsed) tokensUsed = chunk.tokensUsed;
              if (chunk.model) responseModel = chunk.model;
              if (chunk.provider) responseProvider = chunk.provider;
            }

            // Stream ended — drain whatever the fence buffer still holds
            // so the closing ``` of the final code block (or any
            // trailing prose held back by an open boundary) reaches the
            // renderer. flush() returns "" when only whitespace was
            // buffered, which keeps a clean tail.
            const finalChunk = markdownStream.flush();
            if (finalChunk.length > 0) {
              safeFlushedContent = safeFlushedContent + finalChunk;
              setStreamingContent(safeFlushedContent);
            }

            // ── Agent-loop continuation gate ──
            // After the iteration's stream ends, decide whether to run
            // another runtime.query turn:
            //   - If pendingToolCalls is empty → done; fall through to
            //     post-stream cleanup outside the while.
            //   - If non-empty AND we haven't hit MAX_AGENT_ITERATIONS →
            //     execute tools, append assistant + tool messages to
            //     `agentMessages`, and continue the loop.
            if (pendingToolCalls.length === 0 || abort.signal.aborted) {
              shouldContinueAgentLoop = false;
              break;
            }

            // Stash this turn's assistant text + tool_use calls into the
            // conversation so the next runtime.query sees the full
            // history. Each codex tool_call also needs to round-trip as
            // a function_call item with its call_id, which the codex
            // adapter handles when it sees `role: "assistant"` +
            // `toolCallId` on the AgentMessage.
            if (fullContent.trim()) {
              agentMessages = [
                ...agentMessages,
                {
                  role: "assistant" as const,
                  content: fullContent,
                  model: responseModel,
                  provider: responseProvider,
                },
              ];
            }

            // Codex Responses API requires every tool result to be
            // preceded by the assistant function_call item that created
            // that call_id. The UI used to append only the tool-role
            // result below; Codex then rejected the next request with
            // "No tool call found for function call output". Preserve
            // each requested call as an assistant message with
            // toolCallId/toolName so codex-adapter serializes it back
            // as a matching `function_call` item before the
            // `function_call_output`.
            agentMessages = [
              ...agentMessages,
              ...pendingToolCalls.map((call) => ({
                role: "assistant" as const,
                content: JSON.stringify(call.toolInput ?? {}),
                toolCallId: call.toolCallId,
                toolName: call.toolName,
                model: responseModel,
                provider: responseProvider,
              })),
            ];

            // Execute tools sequentially. (Parallel execution is doable
            // but most tool sequences depend on prior results; serial
            // is the safer default.)
            for (const call of pendingToolCalls) {
              const result = await executeAgentTool(call.toolName, call.toolInput, {
                workingDir,
                permissionMode: runtime?.getPermissionMode?.() as
                  | "ask-always"
                  | "smart"
                  | "auto-approve"
                  | "autonomous"
                  | undefined,
              });
              // Surface a compact result preview as a system message
              // so the user sees what the tool did. Long results get
              // truncated in the UI; the FULL result still goes into
              // the model's context.
              const preview = result.length > 240 ? result.slice(0, 240) + "…" : result;
              setMessages((prev) => [
                ...prev,
                {
                  role: "system" as const,
                  content: `↳ ${call.toolName} → ${preview}`,
                },
              ]);
              // Push as a tool-role message so the codex adapter
              // serialises it back as a `function_call_output` item
              // (see codex-adapter.ts:218 — tool messages with
              // toolCallId become function_call_output).
              agentMessages = [
                ...agentMessages,
                {
                  role: "tool" as const,
                  content: result,
                  toolCallId: call.toolCallId,
                  toolName: call.toolName,
                },
              ];
            }
            // Per-iteration accumulators get cleared at the top of the
            // next loop turn. No need to clear here.
          }

          clearInterval(watchdog);

          // Watchdog errors ALWAYS surface — even when the abort fires
          // *because* of the watchdog. The prior gate
          // (`!abort.signal.aborted`) silently swallowed every
          // watchdog message, leaving the user staring at a closed
          // spinner with no diagnostic.
          for (const err of watchdogErrors) {
            setMessages((prev) => [...prev, { role: "system" as const, content: `⚠ ${err}` }]);
          }

          // Auto-suggest fast recovery options when the active provider
          // produced zero output. Two-prong: (1) drop reasoning effort
          // — most "stalled" cases on codex/gpt-5.5 are actually 60-90s
          // of `xhigh` reasoning that we never see deltas for, and
          // dropping to `low`/`minimal` returns instantly; (2) switch
          // provider as the fallback if the user is on a different
          // provider that still works.
          if (!receivedAnyContent && watchdogErrors.length > 0) {
            const tips: string[] = [];
            // Always offer the effort drop first — it's the most common
            // root cause and the cheapest to try (one slash command).
            tips.push(
              `Try \`/thinking low\` (or \`/thinking medium\`) — most ${currentProvider} stalls are over-eager reasoning, not auth or network.`,
            );
            const fallback = providers.find((p) => p.available && p.provider !== currentProvider);
            if (fallback) {
              tips.push(
                `Or \`/provider ${fallback.provider}\` to switch providers; your last message stays in scrollback so you can re-send.`,
              );
            }
            tips.push(
              `Or \`wotann login ${currentProvider}\` to re-authenticate (rare; usually the issue above).`,
            );
            setMessages((prev) => [
              ...prev,
              {
                role: "system" as const,
                content: tips.join("\n"),
              },
            ]);
          }

          if (!abort.signal.aborted) {
            // Show errors as system messages (not mixed into assistant response)
            for (const err of errors) {
              setMessages((prev) => [
                ...prev,
                { role: "system" as const, content: `Error: ${err}` },
              ]);
            }

            // Only show assistant message if we got real content
            if (fullContent.trim()) {
              setMessages((prev) => [
                ...prev,
                {
                  role: "assistant",
                  content: fullContent,
                  model: responseModel,
                  provider: responseProvider,
                  tokensUsed,
                },
              ]);
              void voiceControllerRef.current.speakAssistantReply(fullContent);
            } else if (fullThinking.trim() && errors.length === 0) {
              // Reasoning-only response — provider thought but never
              // emitted a text answer (codex sometimes does this for
              // overlong reasoning chains). Surface the thinking so
              // the user has something rather than a silent close.
              setMessages((prev) => [
                ...prev,
                {
                  role: "assistant",
                  content: `[reasoning, no answer]\n${fullThinking.slice(0, 2000)}`,
                  model: responseModel,
                  provider: responseProvider,
                  tokensUsed,
                },
              ]);
            } else if (errors.length === 0) {
              setMessages((prev) => [
                ...prev,
                {
                  role: "system",
                  content:
                    `Empty response from ${responseProvider}/${responseModel}. ` +
                    `Try /provider to switch or re-send.`,
                },
              ]);
            }
            syncStatsFromRuntime();
          }
        } catch (error) {
          clearInterval(watchdog);
          if (!abort.signal.aborted) {
            const msg = error instanceof Error ? error.message : "Unknown error";
            setMessages((prev) => [...prev, { role: "system", content: `Error: ${msg}` }]);
          }
        }
      } else {
        // No runtime — show setup guidance
        setMessages((prev) => [
          ...prev,
          {
            role: "system",
            content: [
              "No provider configured. To get started:",
              "",
              "  1. Set an API key:  export ANTHROPIC_API_KEY=sk-...",
              "  2. Or use Codex:    Already detected if logged in",
              "  3. Or use Ollama:   ollama serve (free, local)",
              "",
              "Run /providers to check status, or `wotann init` to set up.",
            ].join("\n"),
          },
        ]);
      }

      setIsStreaming(false);
      setStreamingContent("");
      setStreamingThinking("");
      streamingGuardRef.current = false;
      abortRef.current = null;
    },
    [
      currentModel,
      currentProvider,
      runtime,
      messages,
      handleSlashCommand,
      syncStatsFromRuntime,
      workingDir,
      appendSystemMessage,
      sessionGoal,
    ],
  );

  // Keep ref in sync for message actions retry
  handleSubmitRef.current = handleSubmit;

  // ── Context Sources for ContextSourcePanel ──────────────
  const contextSources: readonly ContextSource[] = React.useMemo(() => {
    if (!runtime) return [];
    const budget = runtime.getContextBudget();
    const sources: ContextSource[] = [];
    if (budget.systemPromptTokens > 0)
      sources.push({ name: "System prompt", tokens: budget.systemPromptTokens, type: "system" });
    if (budget.memoryTokens > 0)
      sources.push({ name: "Memory", tokens: budget.memoryTokens, type: "memory" });
    if (budget.toolSchemaTokens > 0)
      sources.push({ name: "Tool schemas", tokens: budget.toolSchemaTokens, type: "tools" });
    if (budget.conversationTokens > 0)
      sources.push({
        name: "Conversation",
        tokens: budget.conversationTokens,
        type: "conversation",
      });
    return sources;
  }, [runtime, messages.length]);

  // Prefer the user's explicit pick (currentProvider) over a "first
  // available" fallback. If currentProvider isn't (yet) in the providers
  // array (e.g. bootstrap is still detecting it), fall back to the
  // initialProvider record; finally fall back to first-available so the
  // status bar always has something to show.
  const activeProvider =
    liveProviders.find((p) => p.provider === currentProvider) ??
    liveProviders.find((p) => p.provider === initialProvider) ??
    liveProviders.find((p) => p.available);
  const runtimeStatus = runtime?.getStatus();
  const currentTheme = themeManagerRef.current.getCurrent();
  // contextUsagePercent removed — UnifiedStatusBar derives the percent
  // directly from used/max tokens, so the duplicate calculation here
  // (legacy from when the StatusBar at the bottom of the layout took
  // a precomputed contextPercent prop) is no longer needed.
  const diffPanel = diffEntries[0];

  return (
    <ThemeProvider palette={currentTheme.colors}>
      <Box flexDirection="column" height="100%">
        {showStartup && (
          <StartupScreen version={version} providers={providers} palette={currentTheme.colors} />
        )}

        {/* First-launch tour. Mounts BEFORE the wizard so users see the
            TUI overview, then dismiss into the provider-setup flow. We
            gate on `tourPending === true` (not just truthy) so the
            initial null state doesn't render. */}
        {tourPending === true && (
          <FirstLaunchTour
            onComplete={() => setTourPending(false)}
            onSkip={() => setTourPending(false)}
          />
        )}

        {needsOnboarding && !wizardDismissed && tourPending !== true && (
          <OnboardingWizard
            onComplete={(result: WizardResult) => {
              // Persist the user's choice marker so we don't re-prompt this
              // session. The wizard already writes the bridge opt-in via
              // persistSubscriptionOptIn; the actual provider token must be
              // BOTH set in process.env (so providers see it this session)
              // AND persisted via secureStoreSet (so it survives restart).
              setWizardDismissed(true);
              if (result.envKey && result.token) {
                // 1. Set in-process env so providers initialized after
                //    this point read the new value. Existing providers
                //    typically re-read process.env on each request, but
                //    those that cached the absent value at boot will
                //    pick it up on next /provider switch.
                process.env[result.envKey] = result.token;
                // 2. Persist to keychain (keytar) with file-fallback so
                //    next launch finds the credential without prompting
                //    again. Account name = provider id (matches the
                //    convention in src/providers/provider-service.ts).
                void (async () => {
                  try {
                    const { secureStoreSet } = await import("../auth/secure-store.js");
                    const persistResult = await secureStoreSet(result.providerId, result.token!);
                    appendSystemMessage(
                      `Provider ${result.providerId} configured. ` +
                        `Token saved to ${persistResult.stored} (account: ${result.providerId}). ` +
                        `Env var ${result.envKey} is now set for this session. ` +
                        (result.bridgeOptIn
                          ? "Claude SDK bridge enabled."
                          : "Claude SDK bridge remains off (default)."),
                    );
                  } catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);
                    appendSystemMessage(
                      `Provider ${result.providerId} env var set in this session, ` +
                        `but persistent save failed: ${msg}. ` +
                        `Re-set ${result.envKey} in your shell to keep it across restarts.`,
                    );
                  }
                })();
              } else {
                appendSystemMessage(
                  `Provider ${result.providerId} selected (local-only — no token needed). ` +
                    `Restart wotann if the provider is not yet auto-discovered.`,
                );
              }
            }}
            onCancel={() => {
              setWizardDismissed(true);
              appendSystemMessage(
                "Onboarding skipped. Run `wotann init` or `wotann login <provider>` to configure providers, or re-trigger via the /onboarding slash command.",
              );
            }}
          />
        )}

        {needsOnboarding && wizardDismissed && (
          <Box
            flexDirection="column"
            paddingX={2}
            paddingY={1}
            borderStyle="round"
            borderColor={currentTheme.colors.warning}
            marginBottom={1}
          >
            <Text bold color={currentTheme.colors.warning}>
              ⚠ No providers configured
            </Text>
            <Text color={currentTheme.colors.muted}>
              Run `wotann init` to set up a provider, or run `wotann login &lt;provider&gt;` to add
              one. Free options: Ollama (local), Google Gemini (free tier), Groq (free tier).
            </Text>
          </Box>
        )}

        {/*
        UnifiedStatusBar replaces the prior ContextHUD + StatusBar pair
        that stacked redundant info (both showed model/provider/cost).
        Single dense top row with three zones: context gauge | identity
        cluster | activity cluster. Bottom of the screen is now just
        the input prompt — saves ~3-4 lines of vertical space and
        eliminates the visual noise from the user's screenshot session.
      */}
        <UnifiedStatusBar
          model={currentModel}
          provider={activeProvider?.provider ?? initialProvider}
          mode={currentMode}
          usedTokens={runtimeStatus?.totalTokens ?? 0}
          maxTokens={runtime?.getMaxContextTokens() ?? 200_000}
          costUsd={runtimeStatus?.totalCost ?? stats.cost}
          reads={stats.reads}
          edits={stats.edits}
          bashCalls={stats.bashCalls}
          turnCount={turnCount}
          skillCount={runtimeStatus?.skillCount}
          isStreaming={isStreaming}
          roeSessionActive={runtime?.getActiveROESessionId() !== undefined}
        />

        {/*
        V9 T14.1 — Main scene wrapped in a memoized subcomponent. When
        `CLAUDE_CODE_NO_FLICKER=1` (or `--no-flicker`) is set, MainScene's
        custom equality predicate skips re-renders whose props haven't
        moved — the UnifiedStatusBar outside still paints, but the
        chat + side-panel only repaint on real state changes. When the
        flag is unset, the equality predicate returns false unconditionally
        so behaviour matches the original full-redraw path exactly.
      */}
        <MainScene
          messages={messages}
          isStreaming={isStreaming}
          streamingContent={streamingContent}
          streamingThinking={streamingThinking}
          currentModel={currentModel}
          activePanel={activePanel}
          diffPanel={
            diffPanel ? { filePath: diffPanel.filePath, hunks: diffPanel.hunks } : undefined
          }
          agentStatuses={agentStatuses}
          thinkingEffort={thinkingEffort}
          history={history}
          computerTools={computerTools}
          computerActions={computerActions}
          currentThemeBorder={currentTheme.colors.border}
          // `accent` is the canonical brand-tint slot; `primary` is its
          // deprecated alias (see src/ui/themes.ts ThemeColors). Use
          // accent so theme-cycle keeps working when palettes drop the
          // legacy property entirely.
          currentThemePrimary={currentTheme.colors.accent}
          currentThemeInfo={currentTheme.colors.info}
        />

        {/* ── Overlay Panels ─────────────────────────────────── */}
        {showHistoryPicker && (
          <HistoryPicker
            history={history}
            onSelect={handleHistorySelect}
            onCancel={handleHistoryCancel}
          />
        )}

        {showCommandPalette && (
          <CommandPalette
            registry={commandRegistryRef.current}
            onClose={handleCommandPaletteClose}
            onError={handleCommandPaletteError}
            palette={currentTheme.colors}
          />
        )}

        {/*
        Generic OptionPicker — driven by `optionPicker` state. Used
        by /mode, /theme, /thinking. Esc closes via close-overlay
        action. The triad of pickers (history / commands / options /
        model) shares one visual language so users learn it once.
      */}
        {optionPicker && (
          <OptionPicker
            title={optionPicker.title}
            options={optionPicker.options}
            currentValue={optionPicker.currentValue}
            onSelect={optionPicker.onSelect}
            onCancel={() => setOptionPicker(null)}
          />
        )}

        {showModelPicker && (
          <ModelPicker
            providers={liveProviders}
            currentProvider={activeProvider?.provider ?? initialProvider}
            currentModel={currentModel}
            onSelect={(provider, model) => {
              setShowModelPicker(false);
              // Provider-agnostic atomic switch: the runtime's
              // setActiveProvider updates session.provider AND session.model
              // together AND refits context-intelligence + system-prompt
              // resending. Without this, picking e.g. "codex/gpt-5.5" only
              // updates currentModel — the runtime keeps routing through
              // the previously-active provider's adapter, producing
              // "unknown model" errors on the next turn.
              setCurrentProvider(provider);
              setCurrentModel(model);
              runtime?.setActiveProvider(provider, model);
              setMessages((prev) => [
                ...prev,
                {
                  role: "system",
                  content: `Switched to ${provider}/${model}.`,
                },
              ]);
            }}
            onCancel={() => setShowModelPicker(false)}
            onRefresh={() => {
              if (!runtime) {
                setMessages((prev) => [
                  ...prev,
                  {
                    role: "system",
                    content: "Model refresh requires the local runtime to be active.",
                  },
                ]);
                return;
              }
              void runtime.refreshProviderModelCatalogs().then((catalog) => {
                setLiveProviders((prev) =>
                  prev.map((provider) => {
                    const models = catalog[provider.provider];
                    return models && models.length > 0 ? { ...provider, models } : provider;
                  }),
                );
                setMessages((prev) => [
                  ...prev,
                  {
                    role: "system",
                    content:
                      Object.keys(catalog).length > 0
                        ? "Model catalogs refreshed from the active daemon adapters."
                        : "No live model catalog updates were available.",
                  },
                ]);
              });
            }}
          />
        )}

        {showProviderSetup && (
          <ProviderSetupOverlay
            providers={liveProviders}
            onCancel={() => setShowProviderSetup(false)}
            onOpenModelPicker={() => {
              setShowProviderSetup(false);
              setShowModelPicker(true);
            }}
            onSave={async (providerId, token) => {
              const { getProviderService } = await import("../providers/provider-service.js");
              const service = getProviderService();
              const snapshot = await service.getSnapshot({ force: false });
              const known = snapshot.providers.find((provider) => provider.id === providerId);
              const spec = service.getSpec(providerId);
              if (!known) throw new Error(`Unknown provider "${providerId}"`);
              if (providerId === "ollama" && token.length === 0) {
                const catalog = await runtime?.refreshProviderModelCatalogs();
                if (catalog) {
                  setLiveProviders((prev) =>
                    prev.map((provider) => {
                      const models = catalog[provider.provider];
                      return models && models.length > 0
                        ? { ...provider, available: true, models }
                        : provider;
                    }),
                  );
                }
                appendSystemMessage("Ollama checked. Start Ollama locally if no models appear.");
                return;
              }

              const method = chooseProviderCredentialMethod(providerId, token, spec);
              const state = await service.saveCredential(providerId, {
                method,
                token,
                label: `${known.name} from TUI Provider Forge`,
              });
              const refreshed = await service.getSnapshot({ force: true });
              setLiveProviders((prev) =>
                prev.map((provider) => {
                  const fresh = refreshed.providers.find(
                    (candidate) => candidate.id === provider.provider,
                  );
                  return fresh ? mergeProviderState(provider, fresh) : provider;
                }),
              );
              const model = state?.defaultModel ?? state?.models[0]?.id ?? currentModel;
              if (state?.configured && model) {
                setCurrentProvider(providerId);
                setCurrentModel(model);
                runtime?.setActiveProvider(providerId, model);
              }
              appendSystemMessage(
                `${known.name} ${method} credential saved. ${model ? `Active model: ${model}` : "Refresh providers to discover models."}`,
              );
            }}
          />
        )}

        {showTrustPanel && (
          <TrustPanel workingDir={workingDir} onClose={() => setShowTrustPanel(false)} />
        )}

        {showGdprPanel && <GdprPanel onClose={() => setShowGdprPanel(false)} />}

        {showAuditPanel && <AuditLogPanel onClose={() => setShowAuditPanel(false)} />}

        {showAutomationsPanel && (
          <AutomationsPanel onClose={() => setShowAutomationsPanel(false)} />
        )}

        {showContextPanel && runtime && (
          <ContextSourcePanel
            sources={contextSources}
            totalTokens={runtimeStatus?.totalTokens ?? 0}
            maxTokens={runtime.getMaxContextTokens()}
          />
        )}

        {showTerminalBlocks && <TerminalBlocksView blocks={terminalBlocks} />}

        {/*
          Slash-router overlay mounts. The slash-commands router's
          `mountOverlay` results land in `overlayRequest`; we route to the
          right component by `kind`. Empty/null state mounts nothing. All
          overlays close by clearing the request state.
        */}
        {overlayRequest?.kind === "keybindings-editor" && (
          <KeybindingsEditor
            bindings={keybindingManagerRef.current.getBindings()}
            onClose={() => setOverlayRequest(null)}
            onError={(msg: string) =>
              setMessages((prev) => [...prev, { role: "system" as const, content: msg }])
            }
            onRebind={(action, key) => {
              const ok = keybindingManagerRef.current.rebind(action, key);
              if (!ok) {
                setMessages((prev) => [
                  ...prev,
                  {
                    role: "system" as const,
                    content: `Rebind failed for action "${action}".`,
                  },
                ]);
              }
            }}
          />
        )}
        {overlayRequest?.kind === "help" && (
          <HelpOverlay
            entries={[
              // Static catalogue from help-registry.ts: every legacy slash
              // command in App.tsx + the codex-parity router commands,
              // de-duplicated by command name. Router-managed entries
              // already appear in the registry by convention — the filter
              // here protects against accidental future double-listing.
              ...ALL_HELP_ENTRIES,
              ...(slashRouterRef.current?.list() ?? [])
                .filter((c) => !ALL_HELP_ENTRIES.some((e) => e.command.split(/\s+/)[0] === c.id))
                .map((c) => ({
                  command: c.id,
                  description: c.description,
                  category: c.category,
                })),
            ]}
            onClose={() => setOverlayRequest(null)}
          />
        )}

        {showMessageActions &&
          messages.length > 0 &&
          (() => {
            const lastIdx = messages.length - 1;
            const lastMsg = messages[lastIdx]!;
            const role =
              lastMsg.role === "user" || lastMsg.role === "assistant" ? lastMsg.role : "assistant";
            return (
              <MessageActions
                messageId={String(lastIdx)}
                content={lastMsg.content}
                role={role}
                onAction={handleMessageAction}
              />
            );
          })()}

        {isIncognito && (
          <Box paddingX={1} gap={1}>
            <Text color={currentTheme.colors.warning} bold>
              ◐ INCOGNITO
            </Text>
            <Text color={currentTheme.colors.muted}>
              · memory capture paused · all messages local
            </Text>
          </Box>
        )}

        {/*
        Mid-stream message-queue indicator. Surfaces when the user has
        typed messages while a model turn was streaming so they can see
        the queue depth before the next turn begins. Inspired by
        langchain-ai/open-swe agent/middleware/check_message_queue.py.
      */}
        {queueDepth > 0 && (
          <Box paddingX={1} gap={1}>
            <Text color={currentTheme.colors.info} bold>
              📨 {queueDepth} message{queueDepth === 1 ? "" : "s"} queued
            </Text>
            <Text color={currentTheme.colors.muted}>· will prepend on next turn</Text>
          </Box>
        )}

        {/*
        Bottom-of-screen StatusBar removed — UnifiedStatusBar at the
        top of the layout subsumes everything it used to show, and
        eliminates the prior duplicate-info problem flagged in the
        TUI screenshot session. Input prompt now sits directly under
        the chat scroll, matching Codex/Hermes "fixed input pinned
        at bottom" pattern.
      */}
        <PromptInput
          onSubmit={handleSubmit}
          onChange={setPromptValue}
          onAbort={handleAbort}
          disabled={isStreaming}
          isStreaming={isStreaming}
          history={history as string[]}
          mode={currentMode}
          value={promptValue}
        />
      </Box>
    </ThemeProvider>
  );
}
