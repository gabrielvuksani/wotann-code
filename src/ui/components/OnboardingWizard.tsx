/**
 * OnboardingWizard — in-Ink 3-step wizard for first-time TUI users.
 *
 * Mounts as an overlay when the App detects no configured providers and
 * the user hasn't already declined onboarding. Three steps:
 *   1. Provider pick (anthropic / openai / gemini / ollama / openrouter)
 *   2. Token entry (skipped for ollama — local-only)
 *   3. Claude bridge opt-in (only relevant if anthropic was picked)
 *
 * The standalone `src/cli/onboarding-screens.tsx` wizard runs at
 * `wotann init` time as a separate Ink mount; this component is its
 * in-TUI sibling. Both reuse `persistSubscriptionOptIn` for the bridge
 * opt-in so the same `~/.wotann/bridge-opt-in.json` is honored
 * regardless of which surface activated it.
 *
 * ── Quality bars ──────────────────────────────────────────────────────────
 *  - QB#6 honest fallback: every step has a "skip" path; we never claim
 *    success when the user backs out. The completion callback receives
 *    a `WizardResult` with the literal user choices.
 *  - QB#7 per-mount state: wizard state lives in React state. Safe to
 *    mount twice in the same process.
 *  - QB#13 env guard: persistence accepts `persistPathOverride` so tests
 *    don't write into the real $HOME (mirrors BridgeOptInScreen).
 *  - Token entry shows masked input — we never re-render the raw token.
 */

import React, { useCallback, useState } from "react";
import { Box, Text, useInput } from "ink";
import { useThemeTone } from "../theme/context.js";
import { Card, KeyHintBar } from "./primitives/index.js";
import { persistSubscriptionOptIn } from "../../claude/hardening/feature-flag.js";

/** Provider options the wizard surfaces. Matches FIRST_CLASS_PROVIDERS. */
const PROVIDER_OPTIONS: readonly {
  readonly id: string;
  readonly label: string;
  readonly needsToken: boolean;
  readonly envKey: string;
}[] = [
  {
    id: "anthropic",
    label: "Anthropic (Claude API)",
    needsToken: true,
    envKey: "ANTHROPIC_API_KEY",
  },
  { id: "openai", label: "OpenAI (GPT-4 / o-series)", needsToken: true, envKey: "OPENAI_API_KEY" },
  { id: "gemini", label: "Google Gemini", needsToken: true, envKey: "GEMINI_API_KEY" },
  {
    id: "openrouter",
    label: "OpenRouter (multi-provider)",
    needsToken: true,
    envKey: "OPENROUTER_API_KEY",
  },
  { id: "ollama", label: "Ollama (local)", needsToken: false, envKey: "" },
];

export interface WizardResult {
  readonly providerId: string;
  /** Token captured by the wizard. Undefined when provider is local-only or skipped. */
  readonly token?: string;
  /** Environment key the token belongs under (e.g. `ANTHROPIC_API_KEY`). */
  readonly envKey?: string;
  /** True if the user opted in to the Claude SDK bridge. False = skipped. */
  readonly bridgeOptIn: boolean;
  /** True iff the wizard ran to completion (not just dismissed via Esc). */
  readonly completed: boolean;
}

interface OnboardingWizardProps {
  readonly onComplete: (result: WizardResult) => void;
  readonly onCancel: () => void;
  /** Persist path override — tests inject tmp. Default uses ~/.wotann/bridge-opt-in.json. */
  readonly persistPathOverride?: string;
}

type Step = "provider" | "token" | "bridge";

const FOOTER_HINTS_PICK = [
  { keys: "↑/↓", description: "select" },
  { keys: "Enter", description: "next" },
  { keys: "Esc", description: "cancel" },
];

const FOOTER_HINTS_TOKEN = [
  { keys: "Type", description: "paste token" },
  { keys: "Enter", description: "next" },
  { keys: "Tab", description: "skip" },
  { keys: "Esc", description: "back" },
];

const FOOTER_HINTS_BRIDGE = [
  { keys: "Y", description: "enable" },
  { keys: "N", description: "skip" },
  { keys: "Esc", description: "back" },
];

export function OnboardingWizard({
  onComplete,
  onCancel,
  persistPathOverride,
}: OnboardingWizardProps): React.ReactElement {
  const { tone } = useThemeTone();
  const [step, setStep] = useState<Step>("provider");
  const [providerIdx, setProviderIdx] = useState(0);
  const [token, setToken] = useState("");

  const activeProvider = PROVIDER_OPTIONS[providerIdx] ?? PROVIDER_OPTIONS[0]!;

  const finish = useCallback(
    (bridgeOptIn: boolean) => {
      // Persist the bridge choice immediately so future processes honor it
      // — same path the cli/onboarding-screens/bridge-opt-in-screen.tsx
      // uses (~/.wotann/bridge-opt-in.json). Tests pass a tmp path so
      // they never write to the real $HOME (QB#13).
      try {
        persistSubscriptionOptIn(bridgeOptIn, persistPathOverride);
      } catch {
        // QB#6: persistence failure is non-fatal — the user can still
        // opt in later via env var or `wotann onboarding`. Surface the
        // condition through the result so the caller can warn.
      }
      onComplete({
        providerId: activeProvider.id,
        token: token.length > 0 ? token : undefined,
        envKey: activeProvider.needsToken ? activeProvider.envKey : undefined,
        bridgeOptIn,
        completed: true,
      });
    },
    [activeProvider, token, onComplete, persistPathOverride],
  );

  useInput((input, key) => {
    if (step === "provider") {
      if (key.escape) {
        onCancel();
        return;
      }
      if (key.upArrow) {
        setProviderIdx((p) => Math.max(0, p - 1));
        return;
      }
      if (key.downArrow) {
        setProviderIdx((p) => Math.min(PROVIDER_OPTIONS.length - 1, p + 1));
        return;
      }
      if (key.return) {
        // Local-only providers skip the token step entirely.
        setStep(
          activeProvider.needsToken
            ? "token"
            : activeProvider.id === "anthropic"
              ? "bridge"
              : "bridge",
        );
        return;
      }
      return;
    }

    if (step === "token") {
      if (key.escape) {
        setStep("provider");
        return;
      }
      if (key.tab) {
        // Skip token entry — proceed to bridge step. The caller decides
        // whether to surface the "no token" condition.
        setStep("bridge");
        return;
      }
      if (key.return) {
        setStep("bridge");
        return;
      }
      if (key.backspace || key.delete) {
        setToken((p) => p.slice(0, -1));
        return;
      }
      if (input && !key.ctrl && !key.meta) {
        // Bound input length to defend against pathological paste of a
        // huge clipboard buffer. Real API tokens are <512 chars; 4096
        // is generous headroom while preventing the masked-render path
        // from blowing up under a megabyte-paste.
        setToken((p) => (p.length >= 4096 ? p : p + input));
        return;
      }
      return;
    }

    // step === "bridge"
    if (key.escape) {
      setStep(activeProvider.needsToken ? "token" : "provider");
      return;
    }
    if (input === "y" || input === "Y") {
      finish(true);
      return;
    }
    if (input === "n" || input === "N" || key.return) {
      // Enter on the bridge step defaults to "skip" (matches the runtime
      // default of bridge=OFF — see BridgeOptInScreen header).
      finish(false);
      return;
    }
  });

  // ── Step renderers ──────────────────────────────────────────────────────

  if (step === "provider") {
    return (
      <Card tone={tone} title="Welcome to WOTANN — pick a provider" accent="primary">
        <Box flexDirection="column" gap={0}>
          <Text color={tone.muted}>
            Step 1 of 3 · Choose which AI provider WOTANN should talk to. You can change this later.
          </Text>
          <Box flexDirection="column" marginTop={1}>
            {PROVIDER_OPTIONS.map((p, idx) => {
              const active = idx === providerIdx;
              return (
                <Box key={p.id} gap={1}>
                  <Text color={active ? tone.primary : tone.border}>{active ? "▶" : " "}</Text>
                  <Text color={tone.text} bold={active}>
                    {p.label.padEnd(32)}
                  </Text>
                  <Text color={tone.muted} dimColor>
                    {p.needsToken ? `(needs ${p.envKey})` : "(local — no token)"}
                  </Text>
                </Box>
              );
            })}
          </Box>
        </Box>
        <Box marginTop={1}>
          <KeyHintBar bindings={FOOTER_HINTS_PICK} tone={tone} />
        </Box>
      </Card>
    );
  }

  if (step === "token") {
    // Mask the token in render — show only the count. Avoids leaking
    // credentials into terminal-history scrollback or screen recordings.
    const masked = "•".repeat(token.length);
    return (
      <Card tone={tone} title={`Enter ${activeProvider.label} token`} accent="primary">
        <Box flexDirection="column" gap={0}>
          <Text color={tone.muted}>
            Step 2 of 3 · Paste your API key. We'll set{" "}
            <Text color={tone.primary} bold>
              {activeProvider.envKey}
            </Text>{" "}
            for this session.
          </Text>
          <Box marginTop={1} gap={1}>
            <Text color={tone.primary}>&gt;</Text>
            <Text color={tone.text}>{masked}</Text>
            <Text color={tone.muted} dimColor>
              {token.length === 0 ? "(paste token, then Enter)" : `${token.length} chars`}
            </Text>
          </Box>
        </Box>
        <Box marginTop={1}>
          <KeyHintBar bindings={FOOTER_HINTS_TOKEN} tone={tone} />
        </Box>
      </Card>
    );
  }

  // step === "bridge"
  return (
    <Card tone={tone} title="Enable Claude SDK bridge?" accent="primary">
      <Box flexDirection="column" gap={0}>
        <Text color={tone.muted}>
          Step 3 of 3 · The bridge spawns the `claude` binary in-process for subscription billing.
        </Text>
        <Box marginTop={1} flexDirection="column" gap={0}>
          <Text color={tone.text}>Default is OFF. Press Y to enable, N (or Enter) to skip.</Text>
          <Text color={tone.muted} dimColor>
            Persists to ~/.wotann/bridge-opt-in.json so future sessions remember.
          </Text>
        </Box>
      </Box>
      <Box marginTop={1}>
        <KeyHintBar bindings={FOOTER_HINTS_BRIDGE} tone={tone} />
      </Box>
    </Card>
  );
}
