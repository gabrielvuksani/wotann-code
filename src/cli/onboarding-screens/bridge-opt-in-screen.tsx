/**
 * BridgeOptInScreen — Onboarding wizard screen 5 (between Confirm and FirstRun).
 *
 * Asks the user to opt-in to the Claude SDK in-process bridge. The bridge
 * spawns the `claude` binary in a sub-process pool, opens a local HTTP
 * server, and is required for Claude Code subscription billing.
 *
 * This screen ONLY appears when the user picked the "app" strategy AND
 * the resolved rung is the Anthropic-via-claude-cli OAuth subscription
 * rung. For every other path the wizard skips straight from Confirm to
 * FirstRun (see `reduceWizard`).
 *
 * The user's choice — Enable or Skip — is recorded immediately via
 * `persistSubscriptionOptIn` so the BRIDGE-OFF default is overridden in
 * a way that survives across processes (see
 * src/claude/hardening/feature-flag.ts:151).
 *
 * WOTANN quality bars:
 *   - QB #6 honest defaults: "Skip" is the default-highlighted option to
 *     match the "default OFF" runtime behavior; we never silently flip
 *     the user into a bridge-enabled state.
 *   - QB #7 per-mount state: selection lives in React state; the persist
 *     side-effect runs in the onPick callbacks (not in module scope).
 *   - QB #13 env guard: the persist helper accepts a path override so
 *     tests inject a tmp file and never touch the real $HOME.
 */

import React from "react";
import { Box, Text, useInput } from "ink";
import { persistSubscriptionOptIn } from "../../claude/hardening/feature-flag.js";

/**
 * Two-button choice. `skip` is the default-highlighted option because
 * the bridge default is OFF — visual affordance must match runtime.
 */
export type BridgeChoice = "enable" | "skip";

export interface BridgeOptInScreenProps {
  /**
   * Fires after the user's choice is persisted. `enabled` reflects the
   * literal user decision so the caller can route to first-run with the
   * correct state.
   */
  readonly onPick: (choice: BridgeChoice) => void;
  /** Esc — back to the Confirm screen. */
  readonly onBack: () => void;
  /**
   * Optional path override for the persist file. Tests inject a tmp
   * path so they don't write into the real ~/.wotann. Default is the
   * helper's own `~/.wotann/bridge-opt-in.json`.
   */
  readonly persistPathOverride?: string;
}

const CHOICES: readonly { readonly key: BridgeChoice; readonly label: string }[] = [
  { key: "enable", label: "Enable" },
  { key: "skip", label: "Skip (default)" },
];

/**
 * Render the bridge opt-in screen. Default-selects "Skip" to mirror the
 * runtime default. Arrow keys + Enter pick; Esc returns to Confirm.
 */
export function BridgeOptInScreen({
  onPick,
  onBack,
  persistPathOverride,
}: BridgeOptInScreenProps): React.ReactElement {
  // Default to "Skip" (index 1) — this matches the runtime default-OFF
  // and protects users who hit Enter without reading the screen.
  const [selected, setSelected] = React.useState<number>(1);

  const commit = React.useCallback(
    (choice: BridgeChoice) => {
      // `enable` -> persist `true`. `skip` -> persist explicit `false`
      // (so the recorded state is "asked and declined", distinguishable
      // from "never asked"). See feature-flag.ts:151.
      const enabled = choice === "enable";
      persistSubscriptionOptIn(enabled, persistPathOverride);
      onPick(choice);
    },
    [onPick, persistPathOverride],
  );

  useInput((input, key) => {
    if (key.leftArrow) {
      setSelected((p) => Math.max(0, p - 1));
    } else if (key.rightArrow) {
      setSelected((p) => Math.min(CHOICES.length - 1, p + 1));
    } else if (key.upArrow) {
      // Up/Down also work — some users default to vertical nav.
      setSelected((p) => Math.max(0, p - 1));
    } else if (key.downArrow) {
      setSelected((p) => Math.min(CHOICES.length - 1, p + 1));
    } else if (key.return) {
      const choice = CHOICES[selected];
      if (choice) commit(choice.key);
    } else if (key.escape) {
      onBack();
    } else if (input === "e" || input === "E") {
      commit("enable");
    } else if (input === "s" || input === "S") {
      commit("skip");
    }
  });

  return (
    <Box flexDirection="column" paddingX={1} paddingY={1}>
      <Text bold>Enable Claude SDK bridge?</Text>
      <Box flexDirection="column" marginTop={1}>
        <Text>Activates in-process Claude binary integration. Required for Claude</Text>
        <Text>Code subscription billing. Spawns a sub-process pool + opens a local</Text>
        <Text>HTTP server.</Text>
      </Box>
      <Box marginTop={1} gap={2}>
        {CHOICES.map((choice, i) => {
          const active = i === selected;
          return (
            <Box
              key={choice.key}
              borderStyle="round"
              borderColor={active ? "cyan" : "gray"}
              paddingX={1}
            >
              <Text color={active ? "cyan" : undefined} bold={active}>
                {active ? "> " : "  "}
                {choice.label}
              </Text>
            </Box>
          );
        })}
      </Box>
      <Box marginTop={1} flexDirection="column">
        <Text dimColor>
          The bridge default is OFF. Skip leaves it OFF; Enable opts in (persisted to
        </Text>
        <Text dimColor>~/.wotann/bridge-opt-in.json so future sessions remember).</Text>
      </Box>
      <Box marginTop={1}>
        <Text dimColor>←/→ to move · Enter to select · E/S to jump · Esc to go back</Text>
      </Box>
    </Box>
  );
}
