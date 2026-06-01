/**
 * OnboardingTour — 4-step first-run wizard for the v3 TUI.
 *
 * The W14 spec calls for a 4-step tour covering:
 *   1. TRUST DIRECTORY — confirm the user trusts the working dir as
 *      a safe place for WOTANN to read + write (mirrors the
 *      Codex / Claude Code "trust this folder?" prompt).
 *   2. AUTH PICKER — choose an authenticated remote provider and
 *      surface either a key prompt or the OAuth path.
 *   3. CAPABILITY CHECK — runtime probe of the terminal: truecolor,
 *      kitty protocol, bracketed-paste, focus events. Tells the user
 *      what'll work in their terminal.
 *   4. THEME + KEYMAP — pick a palette + decide whether to enable
 *      vim keymap. Persists the choice via the caller's `onComplete`.
 *
 * Design contract:
 *   - Step-driven with explicit forward/back navigation. Arrow keys
 *     navigate within a step's choices; Enter advances; Esc dismisses
 *     the entire tour (the caller can re-launch via `/onboard`).
 *   - Each step's STATE is held in the component; the caller receives
 *     the final `OnboardingResult` via `onComplete` so persistence
 *     happens outside the tree.
 *   - Tier C terminals: same flow, ASCII bullets, no kitty-protocol
 *     prompts (capability step shows what's available).
 *
 * Quality bars:
 *   QB#1 immutability: every state setter produces a NEW result
 *        object; the running tally is never mutated in place.
 *   QB#6 honest fallback: when capability detection fails (no env),
 *        the capability step renders "(detection unavailable — using
 *        conservative defaults)" rather than silently moving on.
 *   QB#19 zombie-free: every step branch has a test.
 */

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Box, Text, useInput } from "ink";
import { useThemeTone } from "../../theme/context.js";
import type { CapabilityProfile } from "../../capability-tier.js";
import { glyphsForTier } from "../../theme/tokens-v3.js";
import {
  detectTerminalCapabilities,
  summarizeTerminalCapabilities,
  type TerminalCapabilities,
} from "../../terminal-capabilities.js";
import { isForbiddenTrustLayerProvider } from "../../../providers/fallback-chain.js";

// ── Public types ─────────────────────────────────────────────────────

export type OnboardingStep = "trust" | "auth" | "capability" | "theme";

/** Auth-method choices surfaced in step 2. */
export interface AuthChoice {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
}

/** Theme choices surfaced in step 4. */
export interface ThemeChoice {
  readonly id: string;
  readonly label: string;
}

export interface OnboardingResult {
  /** Whether the user trusted the working directory. */
  readonly trustedDir: boolean;
  /** Chosen auth provider id (e.g. `anthropic`, `openai`, `codex`). */
  readonly authProviderId: string | null;
  /** Capability snapshot at completion time. */
  readonly capabilities: TerminalCapabilities | null;
  /** Chosen theme id. */
  readonly themeId: string | null;
  /** Whether vim keymap was enabled. */
  readonly vimKeymap: boolean;
}

export interface OnboardingTourProps {
  readonly profile: CapabilityProfile;
  /** Auth choices — usually the available providers. */
  readonly authChoices: readonly AuthChoice[];
  /** Theme choices — usually `["dark", "light", "high-contrast", "sepia", "monochrome"]`. */
  readonly themeChoices: readonly ThemeChoice[];
  /** Called with the final tally when the user completes step 4. */
  readonly onComplete: (result: OnboardingResult) => void;
  /** Called when the user dismisses the tour mid-flow (Esc). */
  readonly onDismiss: () => void;
  /** Current working directory shown in step 1. Defaults to `process.cwd()`. */
  readonly workingDir?: string;
  /** Optional env override for capability detection (tests). */
  readonly envOverride?: NodeJS.ProcessEnv;
}

// ── Internal state ───────────────────────────────────────────────────

const STEP_ORDER: readonly OnboardingStep[] = Object.freeze([
  "trust",
  "auth",
  "capability",
  "theme",
]);

interface TourState {
  readonly step: OnboardingStep;
  readonly trustedDir: boolean | null;
  readonly authProviderId: string | null;
  readonly themeId: string | null;
  readonly vimKeymap: boolean;
  readonly authCursor: number;
  readonly themeCursor: number;
  readonly trustCursor: number;
  readonly vimCursor: number;
}

function initialState(): TourState {
  return Object.freeze({
    step: "trust",
    trustedDir: null,
    authProviderId: null,
    themeId: null,
    vimKeymap: false,
    authCursor: 0,
    themeCursor: 0,
    trustCursor: 0,
    vimCursor: 0,
  });
}

export function filterTrustLayerAuthChoices(
  choices: readonly AuthChoice[],
): readonly AuthChoice[] {
  return choices.filter((choice) => !isForbiddenTrustLayerProvider(choice.id));
}

function advanceStep(state: TourState): TourState {
  const idx = STEP_ORDER.indexOf(state.step);
  if (idx < 0 || idx >= STEP_ORDER.length - 1) return state;
  return { ...state, step: STEP_ORDER[idx + 1] as OnboardingStep };
}

function retreatStep(state: TourState): TourState {
  const idx = STEP_ORDER.indexOf(state.step);
  if (idx <= 0) return state;
  return { ...state, step: STEP_ORDER[idx - 1] as OnboardingStep };
}

// ── Component ────────────────────────────────────────────────────────

export function OnboardingTour({
  profile,
  authChoices,
  themeChoices,
  onComplete,
  onDismiss,
  workingDir,
  envOverride,
}: OnboardingTourProps): React.ReactElement {
  const { tone } = useThemeTone();
  const glyphs = glyphsForTier(profile.tier);
  const [state, setState] = useState<TourState>(initialState);
  const capabilities = useMemo<TerminalCapabilities>(
    () => detectTerminalCapabilities(envOverride ?? process.env),
    [envOverride],
  );
  const summary = useMemo(() => summarizeTerminalCapabilities(capabilities), [capabilities]);
  const trustLayerAuthChoices = useMemo(
    () => filterTrustLayerAuthChoices(authChoices),
    [authChoices],
  );

  // Reset cursor positions when changing steps so the previous step's
  // cursor doesn't bleed visual highlight into the next step.
  useEffect(() => {
    setState((prev) => ({ ...prev, authCursor: 0, themeCursor: 0 }));
  }, [state.step]);

  const handleComplete = useCallback(() => {
    onComplete({
      trustedDir: state.trustedDir === true,
      authProviderId: state.authProviderId,
      capabilities,
      themeId: state.themeId,
      vimKeymap: state.vimKeymap,
    });
  }, [state, capabilities, onComplete]);

  useInput((input, key) => {
    if (key.escape) {
      onDismiss();
      return;
    }
    if (state.step === "trust") {
      if (key.leftArrow) {
        setState((s) => ({ ...s, trustCursor: 0 }));
        return;
      }
      if (key.rightArrow) {
        setState((s) => ({ ...s, trustCursor: 1 }));
        return;
      }
      if (key.return) {
        // 0 = Trust, 1 = Cancel.
        const trusted = state.trustCursor === 0;
        setState((s) => advanceStep({ ...s, trustedDir: trusted }));
        if (!trusted) {
          // Honest UX (QB#6): if the user declines trust, dismiss the
          // tour rather than silently advancing. The caller can choose
          // to re-launch.
          onDismiss();
        }
        return;
      }
      return;
    }
    if (state.step === "auth") {
      if (key.upArrow) {
        setState((s) => ({ ...s, authCursor: Math.max(0, s.authCursor - 1) }));
        return;
      }
      if (key.downArrow) {
        setState((s) => ({
          ...s,
          authCursor: Math.min(Math.max(0, trustLayerAuthChoices.length - 1), s.authCursor + 1),
        }));
        return;
      }
      if (key.return) {
        const pick = trustLayerAuthChoices[state.authCursor];
        if (pick !== undefined) {
          setState((s) => advanceStep({ ...s, authProviderId: pick.id }));
        }
        return;
      }
      // Back to previous step.
      if (input === "b" || input === "B") {
        setState(retreatStep);
        return;
      }
      return;
    }
    if (state.step === "capability") {
      if (key.return) {
        setState(advanceStep);
        return;
      }
      if (input === "b" || input === "B") {
        setState(retreatStep);
        return;
      }
      return;
    }
    if (state.step === "theme") {
      if (key.upArrow) {
        setState((s) => ({ ...s, themeCursor: Math.max(0, s.themeCursor - 1) }));
        return;
      }
      if (key.downArrow) {
        setState((s) => ({
          ...s,
          themeCursor: Math.min(Math.max(0, themeChoices.length - 1), s.themeCursor + 1),
        }));
        return;
      }
      if (input === "v" || input === "V") {
        setState((s) => ({ ...s, vimKeymap: !s.vimKeymap }));
        return;
      }
      if (key.return) {
        const pick = themeChoices[state.themeCursor];
        if (pick !== undefined) {
          setState((s) => ({ ...s, themeId: pick.id }));
          // Schedule completion on next microtask so the state update
          // commits before the caller reads the result.
          queueMicrotask(() => {
            onComplete({
              trustedDir: state.trustedDir === true,
              authProviderId: state.authProviderId,
              capabilities,
              themeId: pick.id,
              vimKeymap: state.vimKeymap,
            });
          });
        }
        return;
      }
      if (input === "b" || input === "B") {
        setState(retreatStep);
        return;
      }
      return;
    }
  });

  return (
    <Box
      flexDirection="column"
      borderStyle={profile.tier === "C" ? "single" : "round"}
      borderColor={tone.primary}
      paddingX={2}
      paddingY={1}
    >
      <StepHeader step={state.step} totalSteps={STEP_ORDER.length} tone={tone} glyphs={glyphs} />
      <Box flexDirection="column" marginTop={1}>
        {state.step === "trust" && (
          <TrustStep
            workingDir={workingDir ?? process.cwd()}
            cursor={state.trustCursor}
            toneText={tone.text}
            toneMuted={tone.muted}
            tonePrimary={tone.primary}
            toneSuccess={tone.success}
            toneWarning={tone.warning}
          />
        )}
        {state.step === "auth" && (
          <AuthStep
            choices={trustLayerAuthChoices}
            cursor={state.authCursor}
            toneText={tone.text}
            toneMuted={tone.muted}
            tonePrimary={tone.primary}
            pointer={glyphs.pointer}
          />
        )}
        {state.step === "capability" && (
          <CapabilityStep summary={summary} toneText={tone.text} toneMuted={tone.muted} />
        )}
        {state.step === "theme" && (
          <ThemeStep
            choices={themeChoices}
            cursor={state.themeCursor}
            vimEnabled={state.vimKeymap}
            toneText={tone.text}
            toneMuted={tone.muted}
            tonePrimary={tone.primary}
            pointer={glyphs.pointer}
          />
        )}
      </Box>
      <Footer
        step={state.step}
        toneMuted={tone.muted}
        toneBorder={tone.border}
        bullet={glyphs.bullet}
        onComplete={handleComplete}
      />
    </Box>
  );
}

// ── Step renderers ───────────────────────────────────────────────────

function StepHeader({
  step,
  totalSteps,
  tone,
  glyphs,
}: {
  readonly step: OnboardingStep;
  readonly totalSteps: number;
  readonly tone: ReturnType<typeof useThemeTone>["tone"];
  readonly glyphs: ReturnType<typeof glyphsForTier>;
}): React.ReactElement {
  const titles: Record<OnboardingStep, string> = {
    trust: "Trust this directory?",
    auth: "Pick an authentication method",
    capability: "Terminal capabilities",
    theme: "Theme + keymap",
  };
  const idx = STEP_ORDER.indexOf(step);
  return (
    <Box flexDirection="row" justifyContent="space-between">
      <Box flexDirection="row" gap={1}>
        <Text color={tone.primary} bold>
          {glyphs.gutterAccent}
        </Text>
        <Text color={tone.primary} bold>
          {titles[step]}
        </Text>
      </Box>
      <Text color={tone.muted}>
        step {idx + 1}/{totalSteps}
      </Text>
    </Box>
  );
}

function TrustStep({
  workingDir,
  cursor,
  toneText,
  toneMuted,
  tonePrimary,
  toneSuccess,
  toneWarning,
}: {
  readonly workingDir: string;
  readonly cursor: number;
  readonly toneText: string;
  readonly toneMuted: string;
  readonly tonePrimary: string;
  readonly toneSuccess: string;
  readonly toneWarning: string;
}): React.ReactElement {
  return (
    <Box flexDirection="column">
      <Text color={toneText}>WOTANN will read and write files in:</Text>
      <Text color={tonePrimary}>{workingDir}</Text>
      <Box flexDirection="column" marginTop={1}>
        <Text color={toneMuted}>
          Trusting a directory lets WOTANN run tools without per-command prompts.
        </Text>
      </Box>
      <Box flexDirection="row" marginTop={1} gap={2}>
        <Text color={cursor === 0 ? toneSuccess : toneMuted} bold={cursor === 0}>
          {cursor === 0 ? "▸ " : "  "}Trust
        </Text>
        <Text color={cursor === 1 ? toneWarning : toneMuted} bold={cursor === 1}>
          {cursor === 1 ? "▸ " : "  "}Cancel
        </Text>
      </Box>
    </Box>
  );
}

function AuthStep({
  choices,
  cursor,
  toneText,
  toneMuted,
  tonePrimary,
  pointer,
}: {
  readonly choices: readonly AuthChoice[];
  readonly cursor: number;
  readonly toneText: string;
  readonly toneMuted: string;
  readonly tonePrimary: string;
  readonly pointer: string;
}): React.ReactElement {
  if (choices.length === 0) {
    return <Text color={toneMuted}>(no auth providers wired — skip with Enter)</Text>;
  }
  return (
    <Box flexDirection="column">
      {choices.map((choice, idx) => {
        const isSelected = idx === cursor;
        return (
          <Box key={`auth-${choice.id}`} flexDirection="row" gap={1}>
            <Text color={isSelected ? tonePrimary : toneMuted}>{isSelected ? pointer : " "}</Text>
            <Text color={toneText} bold={isSelected}>
              {choice.label}
            </Text>
            <Text color={toneMuted}>— {choice.hint}</Text>
          </Box>
        );
      })}
    </Box>
  );
}

function CapabilityStep({
  summary,
  toneText,
  toneMuted,
}: {
  readonly summary: readonly string[];
  readonly toneText: string;
  readonly toneMuted: string;
}): React.ReactElement {
  if (summary.length === 0) {
    return <Text color={toneMuted}>(detection unavailable — using conservative defaults)</Text>;
  }
  return (
    <Box flexDirection="column">
      {summary.map((line, idx) => (
        <Text key={`cap-${idx}`} color={toneText}>
          {line}
        </Text>
      ))}
    </Box>
  );
}

function ThemeStep({
  choices,
  cursor,
  vimEnabled,
  toneText,
  toneMuted,
  tonePrimary,
  pointer,
}: {
  readonly choices: readonly ThemeChoice[];
  readonly cursor: number;
  readonly vimEnabled: boolean;
  readonly toneText: string;
  readonly toneMuted: string;
  readonly tonePrimary: string;
  readonly pointer: string;
}): React.ReactElement {
  return (
    <Box flexDirection="column">
      {choices.length === 0 ? (
        <Text color={toneMuted}>(no themes wired — skip with Enter)</Text>
      ) : (
        choices.map((choice, idx) => {
          const isSelected = idx === cursor;
          return (
            <Box key={`theme-${choice.id}`} flexDirection="row" gap={1}>
              <Text color={isSelected ? tonePrimary : toneMuted}>{isSelected ? pointer : " "}</Text>
              <Text color={toneText} bold={isSelected}>
                {choice.label}
              </Text>
            </Box>
          );
        })
      )}
      <Box marginTop={1} flexDirection="row" gap={1}>
        <Text color={vimEnabled ? tonePrimary : toneMuted}>
          [{vimEnabled ? "x" : " "}] vim keymap (press V)
        </Text>
      </Box>
    </Box>
  );
}

function Footer({
  step,
  toneMuted,
  toneBorder,
  bullet,
}: {
  readonly step: OnboardingStep;
  readonly toneMuted: string;
  readonly toneBorder: string;
  readonly bullet: string;
  readonly onComplete: () => void;
}): React.ReactElement {
  const hint =
    step === "trust"
      ? "Left/Right select · Enter confirm · Esc cancel"
      : step === "theme"
        ? "Up/Down select · V toggle vim · Enter finish · Esc cancel"
        : "Up/Down select · Enter advance · B back · Esc cancel";
  return (
    <Box flexDirection="row" marginTop={1} gap={1}>
      <Text color={toneBorder}>{bullet}</Text>
      <Text color={toneMuted} dimColor>
        {hint}
      </Text>
    </Box>
  );
}

// ── Test exports ─────────────────────────────────────────────────────

export const __internal = Object.freeze({
  STEP_ORDER,
  initialState,
  advanceStep,
  retreatStep,
});
