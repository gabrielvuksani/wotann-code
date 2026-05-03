/**
 * ConnectorConfigForm — per-connector configuration form.
 * Obsidian Precision styling. State is local until Save.
 *
 * RPC contract (with graceful fallback):
 *   invoke("connector_save_config", { connectorType, config })
 *   invoke("connector_test_connection", { connectorType, config })
 * Falls back to set_config("connectors.<type>", JSON.stringify(config))
 * when the dedicated RPC is unavailable.
 */

import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  INITIAL_STATE,
  renderFields,
  validateConfig,
  type ConfigState,
  type ConfigValue,
} from "./ConnectorFormFields";

export type SupportedConnectorType =
  | "google-drive"
  | "notion"
  | "github"
  | "slack"
  | "linear"
  | "jira";

export interface ConnectorConfigFormProps {
  readonly connectorType: SupportedConnectorType;
  readonly connectorName: string;
  readonly connected: boolean;
}

type BannerKind = "success" | "error";
interface Banner { readonly kind: BannerKind; readonly text: string }

async function callSave(
  connectorType: SupportedConnectorType,
  config: ConfigState,
): Promise<void> {
  try {
    await invoke("connector_save_config", { connectorType, config });
    return;
  } catch {
    await invoke("set_config", {
      key: `connectors.${connectorType}`,
      value: JSON.stringify(config),
    });
  }
}

async function callTest(
  connectorType: SupportedConnectorType,
  config: ConfigState,
): Promise<boolean> {
  try {
    const ok = await invoke<boolean>("connector_test_connection", { connectorType, config });
    return Boolean(ok);
  } catch {
    return false;
  }
}

export function ConnectorConfigForm({
  connectorType,
  connectorName,
  connected,
}: ConnectorConfigFormProps) {
  const [config, setConfig] = useState<ConfigState>(INITIAL_STATE[connectorType]);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [errors, setErrors] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    setConfig(INITIAL_STATE[connectorType]);
    setBanner(null);
    setErrors(new Set());
  }, [connectorType]);

  const setField = (key: string, value: ConfigValue) =>
    setConfig((prev) => ({ ...prev, [key]: value }));

  const handleSave = async () => {
    const invalid = validateConfig(connectorType, config);
    setErrors(invalid);
    if (invalid.size > 0) {
      setBanner({ kind: "error", text: "Please fill in the required fields." });
      return;
    }
    setSaving(true);
    setBanner(null);
    try {
      await callSave(connectorType, config);
      setBanner({ kind: "success", text: `${connectorName} settings saved.` });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      setBanner({ kind: "error", text: `Save failed: ${msg}` });
    }
    setSaving(false);
  };

  const handleTest = async () => {
    setTesting(true);
    setBanner(null);
    const ok = await callTest(connectorType, config);
    setBanner(
      ok
        ? { kind: "success", text: "Connection successful." }
        : { kind: "error", text: "Connection failed. Check credentials." },
    );
    setTesting(false);
  };

  const fieldError = (key: string) => errors.has(key);

  return (
    <div
      className="h-full overflow-y-auto"
      style={{
        fontFamily: "var(--wotann-font-sans)",
        padding: "var(--space-lg)",
        display: "flex",
        flexDirection: "column",
        gap: "var(--space-md)",
      }}
    >
      <header style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <h3
          style={{
            fontSize: "var(--font-size-base)",
            fontWeight: 600,
            color: "var(--color-text-primary)",
            margin: 0,
            letterSpacing: "var(--tracking-tight, -0.01em)",
          }}
        >
          {connectorName} configuration
        </h3>
        <p
          style={{
            fontSize: "var(--font-size-xs)",
            color: "var(--color-text-muted)",
            margin: 0,
            display: "inline-flex",
            alignItems: "center",
            gap: "var(--space-2)",
          }}
        >
          <span
            aria-hidden="true"
            style={{
              width: 6,
              height: 6,
              borderRadius: "50%",
              background: connected ? "var(--green)" : "var(--color-text-dim)",
              boxShadow: connected ? `0 0 6px rgba(var(--green-rgb, 74, 222, 128), 0.5)` : "none",
            }}
          />
          {connected ? "Connected" : "Not connected"}
        </p>
      </header>

      {banner && (
        <div
          role="alert"
          style={{
            padding: "var(--space-3) var(--space-md)",
            borderRadius: "var(--radius-md)",
            fontSize: "var(--font-size-xs)",
            lineHeight: 1.5,
            color: banner.kind === "success" ? "var(--green)" : "var(--red)",
            background:
              banner.kind === "success"
                ? "rgba(var(--green-rgb, 74, 222, 128), 0.08)"
                : "rgba(var(--red-rgb, 239, 68, 68), 0.08)",
            border: `1px solid ${
              banner.kind === "success"
                ? "rgba(var(--green-rgb, 74, 222, 128), 0.24)"
                : "rgba(var(--red-rgb, 239, 68, 68), 0.24)"
            }`,
          }}
        >
          {banner.text}
        </div>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-md)" }}>
        {renderFields(connectorType, config, setField, fieldError)}
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", marginTop: "var(--space-2)" }}>
        <button
          type="button"
          onClick={handleSave}
          disabled={saving || testing}
          className="btn-primary btn-press"
          style={{ fontSize: "var(--font-size-sm)", padding: "7px var(--space-md)" }}
        >
          {saving ? "Saving\u2026" : "Save"}
        </button>
        <button
          type="button"
          onClick={handleTest}
          disabled={saving || testing}
          className="btn-secondary btn-press"
          style={{ fontSize: "var(--font-size-sm)", padding: "7px var(--space-md)" }}
        >
          {testing ? "Testing\u2026" : "Test connection"}
        </button>
      </div>
    </div>
  );
}
