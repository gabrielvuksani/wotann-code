/**
 * Provider Preset Switcher — Task 3 (cc-switch port).
 *
 * Lists every known provider preset and lets the user switch with a
 * single click. Source order:
 *   1. `providers.presets` daemon RPC (preferred when registered).
 *   2. `wotann providers presets --json` shell-out via Tauri exec
 *      (fallback when the RPC handler isn't on the wire yet).
 *   3. A small built-in baseline so the panel is never empty in dev.
 *
 * Switching writes the choice through the existing `switchProvider`
 * Tauri command (which routes to `providers.switch` on the daemon),
 * then surfaces a transient "switched to X" toast. No side-effects on
 * mount beyond the read.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { commands, type ShellOutput } from "../../hooks/useTauriCommand";
import { color } from "../../design/tokens.generated";

// ── Domain types ────────────────────────────────────────

export type PresetAuthMethod = "api-key" | "oauth" | "none";

export interface ProviderPreset {
  readonly name: string;
  readonly label: string;
  readonly baseUrl: string;
  readonly authMethod: PresetAuthMethod;
  readonly defaultModel: string;
  readonly envKeys: readonly string[];
}

interface JsonRpcResponse {
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
}

// ── Built-in baseline (used when no source returns presets) ─

const BUILTIN_PRESETS: readonly ProviderPreset[] = [
  { name: "anthropic", label: "Anthropic", baseUrl: "https://api.anthropic.com", authMethod: "api-key", defaultModel: "claude-sonnet-4-7", envKeys: ["ANTHROPIC_API_KEY"] },
  { name: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", authMethod: "api-key", defaultModel: "gpt-5", envKeys: ["OPENAI_API_KEY"] },
  { name: "ollama", label: "Ollama (local)", baseUrl: "http://localhost:11434", authMethod: "none", defaultModel: "gemma4:e4b", envKeys: [] },
  { name: "gemini", label: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com", authMethod: "api-key", defaultModel: "gemini-2.0-flash", envKeys: ["GEMINI_API_KEY", "GOOGLE_API_KEY"] },
];

// ── Normalizer ──────────────────────────────────────────

function normPreset(raw: unknown): ProviderPreset | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.name !== "string" || r.name === "") return null;
  const auth = r.authMethod;
  const authMethod: PresetAuthMethod =
    auth === "oauth" || auth === "none" ? auth : "api-key";
  return {
    name: r.name,
    label: typeof r.label === "string" ? r.label : r.name,
    baseUrl: typeof r.baseUrl === "string" ? r.baseUrl : "",
    authMethod,
    defaultModel: typeof r.defaultModel === "string" ? r.defaultModel : "",
    envKeys: Array.isArray(r.envKeys) ? r.envKeys.filter((k): k is string => typeof k === "string") : [],
  };
}

function normPresets(raw: unknown): readonly ProviderPreset[] {
  const arr = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as Record<string, unknown>).presets)
      ? ((raw as Record<string, unknown>).presets as unknown[])
      : [];
  return arr.map(normPreset).filter((p): p is ProviderPreset => p !== null);
}

// ── Source loaders ──────────────────────────────────────

async function loadFromRpc(): Promise<readonly ProviderPreset[]> {
  try {
    const response = await commands.sendMessage(
      JSON.stringify({ jsonrpc: "2.0", method: "providers.presets", params: {}, id: Date.now() }),
    );
    if (!response) return [];
    const parsed = JSON.parse(response) as JsonRpcResponse;
    if (parsed.error) return [];
    return normPresets(parsed.result ?? null);
  } catch {
    return [];
  }
}

async function loadFromCli(): Promise<readonly ProviderPreset[]> {
  try {
    const out: ShellOutput = await commands.executeCommand("wotann providers presets --json");
    if (out.exitCode !== 0 || !out.stdout) return [];
    const parsed: unknown = JSON.parse(out.stdout);
    return normPresets(parsed);
  } catch {
    return [];
  }
}

// ── Main component ──────────────────────────────────────

export function ProviderPresetSwitcher() {
  const [presets, setPresets] = useState<readonly ProviderPreset[]>([]);
  const [source, setSource] = useState<"rpc" | "cli" | "builtin">("builtin");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activePreset, setActivePreset] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const fromRpc = await loadFromRpc();
      if (fromRpc.length > 0) {
        setPresets(fromRpc); setSource("rpc"); return;
      }
      const fromCli = await loadFromCli();
      if (fromCli.length > 0) {
        setPresets(fromCli); setSource("cli"); return;
      }
      setPresets(BUILTIN_PRESETS); setSource("builtin");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPresets(BUILTIN_PRESETS); setSource("builtin");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const switchTo = useCallback(async (preset: ProviderPreset) => {
    setBusy(preset.name);
    setError(null);
    try {
      await commands.switchProvider(preset.name, preset.defaultModel);
      setActivePreset(preset.name);
      setToast(`Switched to ${preset.label}`);
      window.setTimeout(() => setToast(null), 2400);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }, []);

  const sourceLabel = useMemo(() => {
    switch (source) {
      case "rpc": return "Loaded from daemon (providers.presets)";
      case "cli": return "Loaded from `wotann providers presets`";
      case "builtin": return "Loaded from built-in baseline (CLI/RPC unavailable)";
    }
  }, [source]);

  return (
    <div
      className="flex-1 flex flex-col h-full overflow-hidden"
      role="region"
      aria-label="Provider preset switcher"
    >
      <header
        style={{
          padding: "12px 24px",
          borderBottom: "1px solid rgba(255,255,255,0.08)",
          display: "flex", alignItems: "center", justifyContent: "space-between",
        }}
      >
        <div>
          <h2 style={{ fontSize: 17, fontWeight: 600, color: "var(--color-text-primary)", margin: 0 }}>
            Provider Presets
          </h2>
          <p style={{ fontSize: 12, color: "var(--color-text-muted)", margin: "2px 0 0" }}>
            One-click switch between known providers
          </p>
        </div>
        <button
          onClick={() => void load()}
          disabled={loading}
          aria-label="Refresh preset list"
          style={{
            fontSize: 12, padding: "6px 12px", borderRadius: "var(--radius-md)",
            border: "1px solid rgba(255,255,255,0.08)", background: "transparent",
            color: "var(--color-text-secondary)", minHeight: 32,
            cursor: loading ? "wait" : "pointer",
          }}
        >
          {loading ? "Loading..." : "Refresh"}
        </button>
      </header>

      <div role="status" style={{ padding: "6px 24px", fontSize: 11, color: "var(--color-text-muted)" }}>
        {sourceLabel}
      </div>

      {error && (
        <div role="alert" style={{ padding: "8px 24px", background: "rgba(255,69,58,0.08)", color: "#ff453a", fontSize: 12, borderBottom: "1px solid rgba(255,69,58,0.2)" }}>
          {error}
        </div>
      )}

      <div className="flex-1 overflow-auto" style={{ padding: "12px 24px" }}>
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 10 }}>
          {presets.map((preset) => {
            const isActive = activePreset === preset.name;
            const isBusy = busy === preset.name;
            return (
              <li key={preset.name}>
                <button
                  onClick={() => void switchTo(preset)}
                  disabled={isBusy}
                  aria-label={`Switch to ${preset.label}`}
                  aria-pressed={isActive}
                  style={{
                    width: "100%", display: "flex", flexDirection: "column", gap: 6,
                    padding: 12, borderRadius: 10, textAlign: "left",
                    border: `1px solid ${isActive ? color("accent") : "rgba(255,255,255,0.08)"}`,
                    background: isActive ? "rgba(10,132,255,0.08)" : color("surface"),
                    color: "var(--color-text-primary)",
                    cursor: isBusy ? "wait" : "pointer",
                    minHeight: 96,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <span style={{ fontSize: 13, fontWeight: 600 }}>{preset.label}</span>
                    <AuthBadge method={preset.authMethod} />
                  </div>
                  <span style={{ fontSize: 11, color: "var(--color-text-muted)", fontFamily: "var(--font-mono)" }}>
                    {preset.defaultModel || "(no default)"}
                  </span>
                  {preset.baseUrl && (
                    <span style={{ fontSize: 10, color: "var(--color-text-dim)", fontFamily: "var(--font-mono)" }}>
                      {preset.baseUrl}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      {toast && (
        <div
          role="status"
          aria-live="polite"
          style={{
            position: "absolute", bottom: 16, left: "50%", transform: "translateX(-50%)",
            background: color("surface"), color: "var(--color-text-primary)",
            padding: "8px 14px", borderRadius: 8, fontSize: 12,
            border: "1px solid var(--border-subtle)",
            boxShadow: "0 4px 12px rgba(0,0,0,0.3)",
          }}
        >
          {toast}
        </div>
      )}
    </div>
  );
}

function AuthBadge({ method }: { readonly method: PresetAuthMethod }) {
  const styles: Record<PresetAuthMethod, { bg: string; fg: string; label: string }> = {
    "api-key": { bg: "rgba(10,132,255,0.15)", fg: "#0a84ff", label: "API key" },
    oauth: { bg: "rgba(191,90,242,0.15)", fg: "#bf5af2", label: "OAuth" },
    none: { bg: "rgba(52,199,89,0.15)", fg: "#34c759", label: "Local" },
  };
  const s = styles[method];
  return (
    <span style={{ fontSize: 9, fontWeight: 600, letterSpacing: "0.04em", textTransform: "uppercase", padding: "2px 6px", borderRadius: 4, background: s.bg, color: s.fg }}>
      {s.label}
    </span>
  );
}
