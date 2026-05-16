/**
 * AppV3 — slim "capability-tier" TUI shell (v3 evolution of AppV2).
 *
 * See `docs/audit-2026-05-15/tui-revamp-design.md` for the full v3
 * rationale. The TL;DR:
 *
 *   - v1 (legacy `App.tsx`) — the 6 000-line orchestration shell that
 *     owns full runtime wiring, hooks, mode cycling, agent dispatch,
 *     computer-use bindings, etc. The production default.
 *   - v2 (`AppV2.tsx`) — visual redesign of the composer frame and the
 *     "one bordered surface per visible frame" rule. Opt-in.
 *   - v3 (this file) — same visual evolution PLUS terminal-capability
 *     tiering. A single `CapabilityProfile` flows down so every leaf
 *     component knows what glyphs / borders / colour fidelity the host
 *     terminal can reliably render. Opt-in.
 *
 * Scope discipline (mirrors the v2 comment): AppV3 is *slim*. It does
 * NOT re-implement the legacy orchestration surface — when v3 is
 * promoted to default, the legacy shell will be retired in a separate
 * change. This file ships the new layout proof so:
 *
 *   1. The opt-in shell renders end-to-end without touching App.tsx
 *      or AppV2.tsx.
 *   2. The component tree (Splash + Composer[StatusBar] + Transcript +
 *      CapabilityTierIndicator) is exercised by the bootstrap path.
 *   3. Snapshot + integration tests can mount `<AppV3 />` standalone.
 *
 * The prop shape mirrors AppV2 verbatim so the bootstrap step can swap
 * between v2 and v3 without touching anything except the import.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, Text, useInput } from "ink";
import type { AgentMessage, ProviderName, ProviderStatus } from "../../../core/types.js";
import type { WotannRuntime } from "../../../core/runtime.js";
import { ThemeProvider, useThemeTone } from "../../theme/context.js";
import { PALETTES, ThemeManager } from "../../themes.js";
import { detectCapabilityProfile, type CapabilityProfile } from "../../capability-tier.js";
import { PromptInput } from "../PromptInput.js";
import { Composer } from "./Composer.js";
import { StatusBar } from "./StatusBar.js";
import { Transcript, type TranscriptMessageV3, type TranscriptRole } from "./Transcript.js";
import { WidthAwareLayout } from "./WidthAwareLayout.js";
import { OverlayManager, useOverlayManager } from "./OverlayManager.js";
import { GradientBanner, type BannerState } from "./GradientBanner.js";
import { ModeCycle, type AgentMode } from "./ModeCycle.js";
import { ProviderStrip } from "./ProviderStrip.js";

export interface AppV3Props {
  readonly version: string;
  readonly providers: readonly ProviderStatus[];
  readonly initialModel?: string;
  readonly initialProvider?: ProviderName;
  readonly initialMessages?: readonly AgentMessage[];
  readonly runtime?: WotannRuntime;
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
}

/**
 * Map an AgentMessage onto a v3 TranscriptMessage. The role taxonomy
 * matches one-to-one across v1/v2/v3; we just wrap each message with
 * a stable id (using the index since AgentMessage doesn't carry one).
 *
 * Role coercion: AgentMessage's role is a wider union than v3's
 * TranscriptRole. The runtime mostly emits `user`/`assistant`; anything
 * else (e.g. `developer`) falls back to `system` so the row still
 * renders without a missing-style crash.
 */
function toTranscriptMessages(messages: readonly AgentMessage[]): readonly TranscriptMessageV3[] {
  return messages.map((msg, i) => ({
    id: `msg-${i}`,
    role: normaliseRole(msg.role),
    content: msg.content,
  }));
}

function normaliseRole(role: string): TranscriptRole {
  if (role === "user" || role === "assistant" || role === "system" || role === "tool") {
    return role;
  }
  return "system";
}

/**
 * Reuse the legacy ThemeManager so the same UI state file
 * (`~/.wotann/ui-state.json` per project) honours v1↔v2↔v3 transitions.
 * Hold the manager in a ref so re-renders don't clobber the persisted
 * theme choice mid-session.
 */
function useThemeManager(): ThemeManager {
  const ref = useRef<ThemeManager | null>(null);
  if (ref.current === null) {
    ref.current = new ThemeManager("dark");
  }
  return ref.current;
}

/**
 * Inner shell — composes Splash + Transcript + Composer + tier
 * indicator. Lives in its own component so the OverlayManager + Theme
 * + WidthAwareLayout providers wrap once at the AppV3 root and the
 * inner component is free to call `useOverlayManager` + `useThemeTone`.
 */
function AppV3Inner({
  providers,
  initialModel,
  initialProvider,
  messages,
  isStreaming,
  draftValue,
  setDraftValue,
  setMessages,
  profile,
  runtime,
  escPrimed,
  quitConfirm,
}: {
  readonly providers: readonly ProviderStatus[];
  readonly initialModel: string;
  readonly initialProvider: ProviderName;
  readonly messages: readonly AgentMessage[];
  readonly isStreaming: boolean;
  readonly draftValue: string;
  readonly setDraftValue: (value: string) => void;
  readonly setMessages: React.Dispatch<React.SetStateAction<readonly AgentMessage[]>>;
  readonly profile: CapabilityProfile;
  readonly runtime: WotannRuntime | undefined;
  readonly escPrimed: boolean;
  readonly quitConfirm: boolean;
}): React.ReactElement {
  const { tone } = useThemeTone();
  const overlay = useOverlayManager();

  const transcriptMessages = useMemo(() => toTranscriptMessages(messages), [messages]);

  // Ready state (no transcript yet) — shows GradientBanner + ModeCycle +
  // ProviderStrip. Once the user submits, the transcript replaces the
  // ProviderStrip + ready hint.
  const showSplash = transcriptMessages.length === 0;

  // Status data — runtime when present, honest zeros otherwise. The
  // promotion phase will lift the legacy runtime wiring here.
  const usedTokens = 0;
  const maxTokens = runtime?.getMaxContextTokens?.() ?? 200_000;

  // The PromptInput owns its submission flow; for the bones shell we
  // just echo into the transcript. The promotion step routes through
  // runtime.query() — the same pattern as AppV2.
  const handleSubmit = useCallback(
    (value: string): void => {
      const trimmed = value.trim();
      if (trimmed.length === 0) return;
      setMessages((prev) => [...prev, { role: "user", content: trimmed }]);
      setDraftValue("");
    },
    [setMessages, setDraftValue],
  );

  const handleChange = useCallback(
    (value: string): void => {
      setDraftValue(value);
    },
    [setDraftValue],
  );

  // Derive the banner state from runtime + streaming + provider availability.
  // Auto-advance contract per spec; explicit user override via Shift+Tab is
  // handled by a separate keybind (followup commit), defaulting to "ask" today.
  const bannerState: BannerState =
    providers.length === 0
      ? "onboarding"
      : runtime === undefined
        ? "offline"
        : isStreaming
          ? "streaming"
          : "ready";
  const currentMode: AgentMode = isStreaming ? "execute" : "ask";

  return (
    <Box flexDirection="column">
      {/* Chrome row 1 — Aurora gradient banner, always rendered. */}
      <GradientBanner profile={profile} state={bannerState} />

      {/* Chrome row 2 — Night-Drive mode-cycle (hides if width < 60). */}
      <ModeCycle profile={profile} currentMode={currentMode} />

      {/* Body region — transcript when active, ready-state body when idle. */}
      {showSplash ? (
        <Box flexDirection="column" marginTop={1} marginBottom={1} paddingLeft={2}>
          <Text color={tone.muted}>
            Ready. Type to begin, / for commands, @ to reference files.
          </Text>
          <Box marginTop={1}>
            <ProviderStrip providers={providers} profile={profile} />
          </Box>
        </Box>
      ) : (
        <Box flexDirection="column" marginTop={1} marginBottom={1}>
          <Transcript messages={transcriptMessages} profile={profile} />
        </Box>
      )}

      {/* Composer — borderless, just the input. The `> ` prefix is owned
          by PromptInput. */}
      <Composer profile={profile}>
        <PromptInput
          onSubmit={handleSubmit}
          onChange={handleChange}
          isStreaming={isStreaming}
          value={draftValue}
        />
      </Composer>

      {/* Footer hints — Esc-prime / Ctrl-C-quit / overlay state, all on one
          row above the bottom statusline. Empty when idle. */}
      {(escPrimed || quitConfirm || overlay.state.kind !== "none") && (
        <Box paddingX={2} marginTop={1}>
          {escPrimed && <Text color={tone.warning}>Press Esc again to cancel · </Text>}
          {quitConfirm && <Text color={tone.warning}>Press Ctrl+C again to quit · </Text>}
          {overlay.state.kind === "help" && <Text color={tone.muted}>help · Esc to close</Text>}
          {overlay.state.kind === "palette" && (
            <Text color={tone.muted}>palette · Esc to close</Text>
          )}
        </Box>
      )}

      {/* Chrome row last — claude-hud-condensed bottom statusline. */}
      <Box marginTop={1}>
        <StatusBar
          model={initialModel}
          provider={initialProvider}
          mode={currentMode}
          usedTokens={usedTokens}
          maxTokens={maxTokens}
          costUsd={0}
          reads={0}
          edits={0}
          bashCalls={0}
          isStreaming={isStreaming}
          profile={profile}
        />
      </Box>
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
  profileOverride,
  columnsOverride,
}: AppV3Props): React.ReactElement {
  const themeManager = useThemeManager();
  const [palette, setPalette] = useState(themeManager.getCurrent().colors);
  // Local message log — bones shell only. The promotion step wires it
  // through WotannRuntime.query() the same way the legacy App.tsx does.
  const [messages, setMessages] = useState<readonly AgentMessage[]>([...initialMessages]);
  const [isStreaming] = useState(false);
  const [draftValue, setDraftValue] = useState("");
  const [escPrimed, setEscPrimed] = useState(false);
  const [quitConfirm, setQuitConfirm] = useState(false);

  // Capability profile — detect ONCE at mount. The tier is a property
  // of the host terminal, not the running session, so re-detecting
  // mid-session would only mask bugs in the env detection layer.
  // Tests pass `profileOverride` to pin a deterministic tier.
  const profile = useMemo<CapabilityProfile>(
    () => profileOverride ?? detectCapabilityProfile(),
    [profileOverride],
  );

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
      <WidthAwareLayout overrideColumns={columnsOverride}>
        {/* closeOnEscape: false — the shell already owns Esc for the
            two-step prime/cancel semantic. The overlay manager would
            otherwise swallow the first Esc press and prevent the
            prime from latching. */}
        <OverlayManager closeOnEscape={false}>
          <AppV3Inner
            providers={providers}
            initialModel={initialModel}
            initialProvider={initialProvider}
            messages={messages}
            isStreaming={isStreaming}
            draftValue={draftValue}
            setDraftValue={setDraftValue}
            setMessages={setMessages}
            profile={profile}
            runtime={runtime}
            escPrimed={escPrimed}
            quitConfirm={quitConfirm}
          />
        </OverlayManager>
      </WidthAwareLayout>
    </ThemeProvider>
  );
}
