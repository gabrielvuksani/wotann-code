/**
 * Provider setup overlay — interactive TUI credential forge.
 *
 * Keeps provider setup inside the Ink surface instead of sending users
 * back to static slash-command help. The parent owns persistence so this
 * component stays testable and provider-service agnostic.
 */

import React, { useMemo, useState } from "react";
import { Box, Text, useInput } from "ink";
import type { ProviderName, ProviderStatus } from "../../core/types.js";
import { isForbiddenTrustLayerProvider } from "../../providers/fallback-chain.js";
import { glyph } from "../theme/tokens.js";
import { useThemeTone } from "../theme/context.js";
import { Card, KeyHintBar } from "./primitives/index.js";

interface ProviderSetupOverlayProps {
  readonly providers: readonly ProviderStatus[];
  readonly onSave: (provider: ProviderName, token: string) => Promise<void> | void;
  readonly onCancel: () => void;
  readonly onOpenModelPicker?: () => void;
  readonly maxVisible?: number;
}

const FOOTER_HINTS = [
  { keys: "Enter", description: "configure" },
  { keys: "Esc", description: "close" },
  { keys: "↑/↓", description: "provider" },
  { keys: "Ctrl+O", description: "models" },
  { keys: "Ctrl+U", description: "clear credential" },
];

function providerHint(provider: ProviderStatus): string {
  switch (provider.provider) {
    case "nvidia":
      return "Paste NVIDIA_API_KEY / NGC_API_KEY (nvapi-...)";
    case "huggingface":
      return "Paste HF_TOKEN / HUGGINGFACE_API_KEY (hf_...)";
    case "openrouter":
      return "Paste OpenRouter API key (sk-or-...)";
    case "copilot":
      return "Paste a GitHub token with Copilot access; saved as the Copilot OAuth credential";
    default:
      return provider.authMethod === "subscription-direct"
        ? `Paste ${provider.label} subscription token`
        : provider.authMethod === "oauth-token"
          ? `Paste ${provider.label} OAuth token`
          : `Paste ${provider.label} credential`;
  }
}

function providerNeedsToken(provider: ProviderStatus): boolean {
  return provider.authMethod !== "local";
}

export function ProviderSetupOverlay({
  providers,
  onSave,
  onCancel,
  onOpenModelPicker,
  maxVisible = 9,
}: ProviderSetupOverlayProps): React.ReactElement {
  const { tone } = useThemeTone();
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  const sortedProviders = useMemo(
    () =>
      providers.filter((provider) => !isForbiddenTrustLayerProvider(provider.provider)).sort((a, b) => {
        if (a.available !== b.available) return a.available ? 1 : -1;
        return a.label.localeCompare(b.label);
      }),
    [providers],
  );
  const clampedIndex = Math.min(selectedIndex, Math.max(0, sortedProviders.length - 1));
  const selected = sortedProviders[clampedIndex];
  const visibleStart = Math.max(0, clampedIndex - Math.floor(maxVisible / 2));
  const visibleProviders = sortedProviders.slice(visibleStart, visibleStart + maxVisible);
  const needsToken = selected ? providerNeedsToken(selected) : true;

  const submit = (): void => {
    if (!selected || busy) return;
    if (needsToken && token.trim().length === 0) {
      setStatus(`Paste a credential for ${selected.label} first.`);
      return;
    }
    setBusy(true);
    setStatus(`Saving ${selected.label}...`);
    Promise.resolve(onSave(selected.provider, token.trim()))
      .then(() => {
        setToken("");
        setStatus(`${selected.label} configured. Press Ctrl+O to pick a model.`);
      })
      .catch((err: unknown) => {
        setStatus(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  useInput((input, key) => {
    if (key.escape) {
      onCancel();
      return;
    }
    if (key.ctrl && input === "o") {
      onOpenModelPicker?.();
      return;
    }
    if (key.ctrl && input === "u") {
      setToken("");
      return;
    }
    if (key.return) {
      submit();
      return;
    }
    if (key.upArrow) {
      setSelectedIndex((prev) => Math.max(0, prev - 1));
      setStatus(null);
      return;
    }
    if (key.downArrow) {
      setSelectedIndex((prev) => Math.min(sortedProviders.length - 1, prev + 1));
      setStatus(null);
      return;
    }
    if (key.backspace || key.delete) {
      setToken((prev) => prev.slice(0, -1));
      return;
    }
    if (input && !key.ctrl && !key.meta && needsToken) {
      setToken((prev) => prev + input);
    }
  });

  return (
    <Card tone={tone} title="Provider Forge" meta={`${sortedProviders.length} providers`} accent="primary">
      <Box flexDirection="column">
          <Text color={tone.muted}>Choose a provider, paste the right credential, then press Enter.</Text>
        <Box marginTop={1} flexDirection="column">
          {visibleProviders.map((provider, displayIndex) => {
            const absoluteIndex = visibleStart + displayIndex;
            const isSelected = absoluteIndex === clampedIndex;
            const marker = isSelected ? glyph.pointer : " ";
              const state = provider.available ? "ready" : provider.authMethod === "local" ? "local" : "needs auth";
            return (
              <Box key={provider.provider} gap={1}>
                <Text color={isSelected ? tone.primary : tone.border}>{marker}</Text>
                <Text bold={isSelected} color={isSelected ? tone.text : tone.text}>
                  {provider.label}
                </Text>
                <Text color={provider.available ? tone.success : tone.warning}>{state}</Text>
                <Text color={tone.muted}>
                  {provider.models.length > 0 ? `${provider.models.length} models` : provider.authMethod}
                </Text>
              </Box>
            );
          })}
          {visibleProviders.length === 0 && <Text color={tone.warning}>No providers discovered.</Text>}
        </Box>

        {selected && (
          <Box marginTop={1} flexDirection="column">
            <Text color={tone.primary}>{selected.label}</Text>
            <Text color={tone.muted}>{providerHint(selected)}</Text>
            <Box gap={1}>
              <Text color={tone.border}>auth</Text>
              <Text color={needsToken ? tone.text : tone.muted}>
                {needsToken ? "•".repeat(token.length) : "local provider; no key required"}
              </Text>
              {busy && <Text color={tone.primary}>saving...</Text>}
            </Box>
            {status && <Text color={status.includes("configured") ? tone.success : tone.warning}>{status}</Text>}
          </Box>
        )}

        <Box marginTop={1}>
          <KeyHintBar bindings={FOOTER_HINTS} tone={tone} />
        </Box>
      </Box>
    </Card>
  );
}
