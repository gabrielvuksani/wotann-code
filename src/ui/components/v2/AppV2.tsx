/**
 * AppV2 — slim "composer-frame" TUI shell (Proposal C).
 *
 * See `docs/audit-2026-05-15/tui-revamp-design.md` §3 + §4.5.
 *
 * Scope discipline: AppV2 is intentionally *slim*. The legacy
 * `src/ui/App.tsx` is the 6 087-line orchestration shell that owns the
 * full runtime wiring, hooks, mode cycling, agent dispatch, computer-
 * use bindings, etc. We deliberately do NOT re-implement that surface
 * here — v2 is the *visual* redesign. When v2 is promoted to default,
 * the legacy shell will be retired in a separate change.
 *
 * This file ships the new layout proof so:
 *   1. The opt-in shell renders end-to-end without touching App.tsx.
 *   2. The component tree (HeroSplash + ComposerFrame[StatusRow] +
 *      Transcript + FooterHintLine) is exercised by the bootstrap path.
 *   3. Snapshot + integration tests can mount `<AppV2 />` standalone.
 *
 * For full v2 production parity (every overlay, every key, every
 * slash command) the team's Phase-5 promotion step will lift the
 * legacy wiring into this shell. This commit lands the bones.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, Text, useInput } from "ink";
import type { AgentMessage, ProviderName, ProviderStatus } from "../../../core/types.js";
import type { WotannRuntime } from "../../../core/runtime.js";
import { ThemeProvider } from "../../theme/context.js";
import { PALETTES, ThemeManager } from "../../themes.js";
import { PromptInput } from "../PromptInput.js";
import { HeroSplash } from "./HeroSplash.js";
import { ComposerFrame } from "./ComposerFrame.js";
import { StatusRow } from "./StatusRow.js";
import { FooterHintLine, type FooterHintState } from "./FooterHintLine.js";
import { Transcript, type TranscriptMessage } from "./Transcript.js";

export interface AppV2Props {
  readonly version: string;
  readonly providers: readonly ProviderStatus[];
  readonly initialModel?: string;
  readonly initialProvider?: ProviderName;
  readonly initialMessages?: readonly AgentMessage[];
  readonly runtime?: WotannRuntime;
}

/**
 * Map an AgentMessage onto a TranscriptMessage. The role taxonomy
 * matches one-to-one; we just need to wrap each message with a stable
 * id (using its index since AgentMessage doesn't ship its own id).
 */
function toTranscriptMessages(messages: readonly AgentMessage[]): readonly TranscriptMessage[] {
  return messages.map((msg, i) => ({
    id: `msg-${i}`,
    role: msg.role,
    content: msg.content,
  }));
}

/**
 * Reuse the legacy ThemeManager so the same UI state file
 * (`~/.wotann/ui-state.json` per project) honours v1↔v2 transitions.
 * We hold the manager in a ref so re-renders don't clobber the persisted
 * theme choice mid-session.
 */
function useThemeManager(): ThemeManager {
  const ref = useRef<ThemeManager | null>(null);
  if (ref.current === null) {
    ref.current = new ThemeManager("dark");
  }
  return ref.current;
}

export function AppV2({
  version,
  providers,
  initialModel = "",
  initialProvider = "" as ProviderName,
  initialMessages = [],
  runtime,
}: AppV2Props): React.ReactElement {
  const themeManager = useThemeManager();
  const [palette, setPalette] = useState(themeManager.getCurrent().colors);
  // Local message log — for the bones shell we keep this simple. The
  // promotion step will wire it through WotannRuntime.query() the same
  // way the legacy App.tsx does.
  const [messages, setMessages] = useState<readonly AgentMessage[]>([...initialMessages]);
  const [isStreaming] = useState(false);
  const [draftValue, setDraftValue] = useState("");
  const [streamingStartedAt, setStreamingStartedAt] = useState<number | undefined>(undefined);
  const [escPrimed, setEscPrimed] = useState(false);
  const [quitConfirm, setQuitConfirm] = useState(false);

  // Honour Ctrl+Y to cycle themes — the legacy shell handles this but
  // we mirror it here so AppV2 is independently usable.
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
      // Two-step Esc: first primes; second cancels session.
      setEscPrimed((prev) => !prev);
      return;
    }
    if (key.ctrl && input === "c") {
      setQuitConfirm((prev) => !prev);
      return;
    }
  });

  // Auto-clear the escPrimed / quitConfirm state after 2s so a single
  // press doesn't latch the warning footer indefinitely.
  useEffect(() => {
    if (!escPrimed && !quitConfirm) return undefined;
    const id = setTimeout(() => {
      setEscPrimed(false);
      setQuitConfirm(false);
    }, 2000);
    return () => clearTimeout(id);
  }, [escPrimed, quitConfirm]);

  // Streaming start timestamp — when the streaming flag flips, capture
  // the start moment so FooterHintLine can render an elapsed counter.
  useEffect(() => {
    if (isStreaming && streamingStartedAt === undefined) {
      setStreamingStartedAt(Date.now());
    } else if (!isStreaming && streamingStartedAt !== undefined) {
      setStreamingStartedAt(undefined);
    }
  }, [isStreaming, streamingStartedAt]);

  const transcriptMessages = useMemo(() => toTranscriptMessages(messages), [messages]);

  // Footer state derivation — explicit priority ladder so two signals
  // can't render at the same time (Codex's single_line_footer_layout
  // forbids overlapping content).
  const footerState: FooterHintState = (() => {
    if (quitConfirm) return "quitConfirm";
    if (escPrimed) return "escPrimed";
    if (isStreaming) return "streaming";
    if (draftValue.trim().length > 0) return "hasDraft";
    return "idle";
  })();

  // The PromptInput owns its own submission flow; for the bones we
  // just echo the user message into the transcript. The promotion
  // step will route through runtime.query().
  const handleSubmit = useCallback((value: string): void => {
    const trimmed = value.trim();
    if (trimmed.length === 0) return;
    setMessages((prev) => [...prev, { role: "user", content: trimmed }]);
    setDraftValue("");
  }, []);

  const handleChange = useCallback((value: string): void => {
    setDraftValue(value);
  }, []);

  // Provider counts for the splash hero line.
  const providerReady = providers.filter((p) => p.available).length;
  const providerTotal = providers.length;
  // The splash only shows when there are no messages yet — once the
  // user types, the transcript takes over.
  const showSplash = transcriptMessages.length === 0;
  // Status row needs at least these values; for the bones shell we
  // pull from the runtime when present and fall back to honest zeros
  // otherwise (no theatrical defaults — QB#5).
  const usedTokens = 0;
  const maxTokens = runtime?.getMaxContextTokens?.() ?? 200_000;

  return (
    <ThemeProvider palette={palette ?? PALETTES.dark}>
      <Box flexDirection="column">
        {/* Splash band — only on a fresh session. */}
        {showSplash && (
          <HeroSplash
            version={version}
            providerReady={providerReady}
            providerTotal={providerTotal}
          />
        )}

        {/* Transcript — borderless above the composer. */}
        {!showSplash && (
          <Box flexDirection="column" marginBottom={1}>
            <Transcript messages={transcriptMessages} />
          </Box>
        )}

        {/* Composer frame — the ONE bordered surface on screen. */}
        <ComposerFrame
          isStreaming={isStreaming}
          status={
            <StatusRow
              model={initialModel}
              provider={initialProvider}
              mode="default"
              usedTokens={usedTokens}
              maxTokens={maxTokens}
              costUsd={0}
              reads={0}
              edits={0}
              bashCalls={0}
              isStreaming={isStreaming}
            />
          }
        >
          <PromptInput
            onSubmit={handleSubmit}
            onChange={handleChange}
            isStreaming={isStreaming}
            value={draftValue}
          />
        </ComposerFrame>

        {/* Footer hint line — single dim row, no border. */}
        <FooterHintLine state={footerState} streamingStartedAt={streamingStartedAt} />

        {/* Hidden affordance for the promotion phase: when v2 is the
            default, the legacy CommandPalette overlay (Ctrl+P) and
            OnboardingWizard mount here. Today they live in App.tsx and
            this shell stays opt-in. */}
        {providers.length === 0 && (
          <Box paddingX={1} marginTop={1}>
            <Text color={palette.warning} bold>
              No providers configured. Run `wotann init` to add one.
            </Text>
          </Box>
        )}
      </Box>
    </ThemeProvider>
  );
}
