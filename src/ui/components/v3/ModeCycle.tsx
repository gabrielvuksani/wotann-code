/**
 * ModeCycle — top row 2 of the v3 chrome contract.
 *
 * Renders the agent's progression through the work loop:
 *   `● ─ ● ─ ○ ─ ○ ─ ○   ask  plan  execute  verify  done`
 *
 * Filled dots include passed states AND the current state; hollow dots are
 * future. The current dot uses the primary accent color and is bold; passed
 * dots use success color (dimmed). Hidden when terminal width < 60 — in that
 * case the mode is shown in the bottom StatusBar instead.
 *
 * Auto-advance contract:
 *   - ask     default; agent reading/answering without mutations
 *   - plan    `/plan` command OR model emits a "let me plan…" preamble
 *   - execute first Edit / Write / shell tool fires
 *   - verify  secondary verifier (B4) runs after enablePreCompletionVerify
 *   - done    model emits stop_reason: end_turn
 *
 * `Shift+Tab` user override locks the dot until the next submit. The parent
 * owns the state and passes `currentMode`; this component is pure render.
 */

import React from "react";
import { Box, Text } from "ink";
import { useThemeTone } from "../../theme/context.js";
import { useTerminalWidth } from "./WidthAwareLayout.js";
import type { CapabilityProfile } from "../../capability-tier.js";

export type AgentMode = "ask" | "plan" | "execute" | "verify" | "done";

export const MODE_ORDER: readonly AgentMode[] = ["ask", "plan", "execute", "verify", "done"];

export interface ModeCycleProps {
  readonly profile: CapabilityProfile;
  readonly currentMode: AgentMode;
  readonly columnsOverride?: number;
}

function isNoColor(): boolean {
  const v = process.env["NO_COLOR"];
  return v !== undefined && v !== "";
}

function dotGlyph(tier: CapabilityProfile["tier"], filled: boolean): string {
  if (tier === "C") return filled ? "X" : "o";
  return filled ? "●" : "○";
}

function joinerGlyph(tier: CapabilityProfile["tier"]): string {
  return tier === "C" ? "-" : "─";
}

export function ModeCycle({
  profile,
  currentMode,
  columnsOverride,
}: ModeCycleProps): React.ReactElement | null {
  const { tone } = useThemeTone();
  const { columns } = useTerminalWidth();
  const w = columnsOverride ?? columns;
  if (w < 60) return null;

  const noColor = isNoColor();
  const currentIdx = MODE_ORDER.indexOf(currentMode);
  const joiner = joinerGlyph(profile.tier);

  return (
    <Box flexDirection="row" paddingLeft={10}>
      {MODE_ORDER.map((mode, i) => {
        const filled = i <= currentIdx;
        const isCurrent = i === currentIdx;
        const dotColor = noColor
          ? undefined
          : isCurrent
            ? tone.primary
            : filled
              ? tone.success
              : tone.muted;
        return (
          <React.Fragment key={`dot-${mode}`}>
            <Text color={dotColor} bold={isCurrent}>
              {dotGlyph(profile.tier, filled)}
            </Text>
            {i < MODE_ORDER.length - 1 && (
              <Text color={noColor ? undefined : tone.border}> {joiner} </Text>
            )}
          </React.Fragment>
        );
      })}
      <Text>{"   "}</Text>
      {MODE_ORDER.map((mode, i) => {
        const isCurrent = i === currentIdx;
        const labelColor = noColor ? undefined : isCurrent ? tone.text : tone.muted;
        return (
          <React.Fragment key={`label-${mode}`}>
            <Text color={labelColor} bold={isCurrent}>
              {mode}
            </Text>
            {i < MODE_ORDER.length - 1 && <Text>{"  "}</Text>}
          </React.Fragment>
        );
      })}
    </Box>
  );
}
