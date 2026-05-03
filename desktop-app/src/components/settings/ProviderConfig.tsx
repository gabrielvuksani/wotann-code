/**
 * Unified provider configuration panel.
 *
 * Single source of truth for provider state lives on the daemon's
 * ProviderService, surfaced via `providers.snapshot` RPC. This panel
 * renders a card per provider with:
 *   - Tier badge (frontier / fast / local / specialised)
 *   - Configured indicator + credential source/method
 *   - Model count + default model
 *   - Inline sign-in or API-key form appropriate to the provider
 *   - Test / Refresh / Remove actions
 *
 * Replaces the 1,174-line detect-and-save-from-env ad-hoc panel with a
 * surface that only talks to the daemon through the RPC bridge.
 */

// TODO(design-token): this file uses Tailwind arbitrary-value classes with
// embedded hex (text-[#0A84FF], bg-[#30D158]/10). Migrating them to
// color() helpers requires Tailwind theme extensions for the opacity syntax.
// Until then, the hex values remain as Tailwind-class contents — these are
// brand-tier identity colors (Apple system colors mapped to WOTANN tier
// semantics: frontier = systemBlue, fast = systemGreen, specialised =
// systemOrange, error = systemRed). The structural styles around them
// were token-migrated in Lane P2 polish.

import { useCallback, useEffect, useMemo, useState } from "react";
import type { JSX } from "react";
import { commands } from "../../hooks/useTauriCommand";
import styles from "./SettingsView.module.css";

type AuthMethod = "apiKey" | "oauth" | "subscription" | "cli" | "local";
type Tier = "frontier" | "fast" | "local" | "specialised" | "free";

interface SnapshotModel {
  readonly id: string;
  readonly name: string;
  readonly contextWindow: number;
  readonly costPerMTokInput: number;
  readonly costPerMTokOutput: number;
}

interface SnapshotProvider {
  readonly id: string;
  readonly name: string;
  readonly tier: Tier;
  readonly configured: boolean;
  readonly credentialLabel: string | null;
  readonly credentialMethod: AuthMethod | null;
  readonly credentialSource: string | null;
  readonly models: readonly SnapshotModel[];
  readonly defaultModel: string | null;
  readonly lastRefreshedAt: number;
  readonly lastError: string | null;
  readonly supportedMethods: readonly AuthMethod[];
  readonly envKeys: readonly string[];
  readonly docsUrl: string | null;
}

interface ProvidersSnapshot {
  readonly providers: readonly SnapshotProvider[];
  readonly active: { provider: string; model: string } | null;
  readonly lastRefreshedAt: number;
}

const TIER_LABELS: Record<Tier, string> = {
  frontier: "Frontier",
  fast: "Fast",
  local: "Local",
  specialised: "Specialised",
  free: "Free",
};

const TIER_COLORS: Record<Tier, string> = {
  frontier: "text-[#0A84FF] border-[#0A84FF]/30 bg-[#0A84FF]/10",
  fast: "text-[#30D158] border-[#30D158]/30 bg-[#30D158]/10",
  local: "text-[#EBEBF5]/60 border-white/10 bg-white/5",
  specialised: "text-[#FF9F0A] border-[#FF9F0A]/30 bg-[#FF9F0A]/10",
  free: "text-[#30D158] border-[#30D158]/30 bg-[#30D158]/10",
};

function formatRefreshed(ms: number): string {
  const diff = Date.now() - ms;
  if (diff < 30_000) return "just now";
  if (diff < 60 * 60_000) return `${Math.round(diff / 60_000)}m ago`;
  return `${Math.round(diff / (60 * 60_000))}h ago`;
}

export function ProviderConfig(): JSX.Element {
  const [snapshot, setSnapshot] = useState<ProvidersSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyProviderId, setBusyProviderId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const load = useCallback(async (force = false): Promise<void> => {
    try {
      setLoading(true);
      const data = await commands.sendMessage(
        JSON.stringify({ method: "providers.snapshot", params: { force } }),
      );
      const parsed = JSON.parse(data) as ProvidersSnapshot;
      setSnapshot(parsed);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
    const timer = setInterval(() => void load(false), 60_000);
    return () => clearInterval(timer);
  }, [load]);

  const showToast = (kind: "success" | "error", text: string): void => {
    setToast({ kind, text });
    setTimeout(() => setToast(null), 3500);
  };

  const rpcSend = useCallback(async (method: string, params: Record<string, unknown>): Promise<unknown> => {
    const raw = await commands.sendMessage(JSON.stringify({ method, params }));
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }, []);

  const onRefresh = async (): Promise<void> => {
    try {
      await rpcSend("providers.refresh", {});
      await load(true);
      showToast("success", "Providers refreshed");
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : String(err));
    }
  };

  const onSaveKey = async (providerId: string, key: string): Promise<void> => {
    try {
      setBusyProviderId(providerId);
      await rpcSend("providers.saveCredential", {
        providerId,
        method: "apiKey",
        token: key.trim(),
        label: "API Key",
      });
      await load(true);
      showToast("success", `Saved ${providerId} API key`);
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : String(err));
    } finally {
      setBusyProviderId(null);
    }
  };

  const onTest = async (providerId: string): Promise<void> => {
    try {
      setBusyProviderId(providerId);
      const result = (await rpcSend("providers.test", { providerId })) as {
        ok: boolean;
        error?: string;
        modelCount?: number;
      };
      if (result.ok) {
        showToast("success", `${providerId}: ${result.modelCount ?? 0} models reachable`);
      } else {
        showToast("error", `${providerId}: ${result.error ?? "failed"}`);
      }
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : String(err));
    } finally {
      setBusyProviderId(null);
    }
  };

  const onRemove = async (providerId: string): Promise<void> => {
    try {
      setBusyProviderId(providerId);
      await rpcSend("providers.deleteCredential", { providerId });
      await load(true);
      showToast("success", `Removed ${providerId} credential`);
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : String(err));
    } finally {
      setBusyProviderId(null);
    }
  };

  const onLogin = async (providerId: string): Promise<void> => {
    try {
      setBusyProviderId(providerId);
      await rpcSend(
        providerId === "codex" ? "auth.codex-login" : "auth.anthropic-login",
        {},
      );
      await load(true);
      showToast("success", `Signed in to ${providerId}`);
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : String(err));
    } finally {
      setBusyProviderId(null);
    }
  };

  const providers = useMemo(() => snapshot?.providers ?? [], [snapshot]);

  return (
    <div className={styles.section}>
      <Header
        lastRefreshedAt={snapshot?.lastRefreshedAt ?? 0}
        onRefresh={onRefresh}
        loading={loading}
      />
      {error && (
        <div role="alert" className={styles.banner} data-tone="error">
          {error}
        </div>
      )}
      {toast && (
        <div role="alert" className={styles.banner} data-tone={toast.kind === "success" ? "success" : "error"}>
          {toast.text}
        </div>
      )}
      {loading && providers.length === 0 ? (
        <Skeleton />
      ) : providers.length === 0 ? (
        <EmptyProviders loading={loading} onRefresh={onRefresh} />
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
          {providers.map((p) => (
            <ProviderCard
              key={p.id}
              provider={p}
              active={snapshot?.active?.provider === p.id ? snapshot.active.model : null}
              busy={busyProviderId === p.id}
              onSaveKey={(key) => onSaveKey(p.id, key)}
              onTest={() => onTest(p.id)}
              onRemove={() => onRemove(p.id)}
              onLogin={() => onLogin(p.id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function Header(props: {
  lastRefreshedAt: number;
  onRefresh: () => void | Promise<void>;
  loading: boolean;
}): JSX.Element {
  return (
    <header className={styles.sectionHeader} style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: "var(--space-md)" }}>
      <div>
        <h3 className={styles.sectionTitle}>Discovered Providers</h3>
        <p className={styles.sectionDescription}>
          {props.lastRefreshedAt > 0
            ? `Last refreshed ${formatRefreshed(props.lastRefreshedAt)}`
            : "Run discovery to populate the list"}
        </p>
      </div>
      <button
        type="button"
        onClick={() => void props.onRefresh()}
        disabled={props.loading}
        className="btn-secondary btn-press"
        style={{ fontSize: "var(--font-size-xs)", padding: "6px var(--space-md)", flexShrink: 0 }}
        aria-label="Refresh provider list"
      >
        {props.loading ? "Refreshing…" : "Refresh"}
      </button>
    </header>
  );
}

function ProviderCard(props: {
  provider: SnapshotProvider;
  active: string | null;
  busy: boolean;
  onSaveKey: (key: string) => void | Promise<void>;
  onTest: () => void | Promise<void>;
  onRemove: () => void | Promise<void>;
  onLogin: () => void | Promise<void>;
}): JSX.Element {
  const { provider, busy } = props;
  const [apiKey, setApiKey] = useState("");
  const [expanded, setExpanded] = useState(false);
  const supportsOauth =
    provider.supportedMethods.includes("oauth") ||
    provider.supportedMethods.includes("subscription");
  const supportsApiKey = provider.supportedMethods.includes("apiKey");

  return (
    <div
      style={{
        borderRadius: "var(--radius-lg)",
        border: "1px solid var(--border-subtle)",
        background: "var(--surface-1)",
        padding: "var(--space-md)",
        transition: "border-color 200ms var(--wotann-ease-productive)",
      }}
    >
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "var(--space-3)" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)", minWidth: 0, flex: 1 }}>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-2)" }}>
            <h4 style={{ fontSize: "var(--font-size-base)", fontWeight: 600, color: "var(--color-text-primary)", margin: 0 }}>
              {provider.name}
            </h4>
            <span
              className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${TIER_COLORS[provider.tier]}`}
            >
              {TIER_LABELS[provider.tier]}
            </span>
            {provider.configured ? (
              <span className={styles.statusPill} data-tone="success">
                <span className={styles.statusDot} />
                Configured
              </span>
            ) : (
              <span className={styles.statusPill} data-tone="neutral">
                Not configured
              </span>
            )}
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-3)", fontSize: "var(--font-size-xs)", color: "var(--color-text-muted)" }}>
            {provider.credentialLabel && (
              <span>
                {provider.credentialLabel}
                {provider.credentialSource && provider.credentialSource !== "keychain"
                  ? ` · via ${provider.credentialSource}`
                  : ""}
              </span>
            )}
            <span>
              {provider.models.length} {provider.models.length === 1 ? "model" : "models"}
            </span>
            {provider.defaultModel && (
              <span style={{ fontFamily: "var(--wotann-font-mono)", color: "var(--color-text-secondary)" }}>
                {provider.defaultModel}
              </span>
            )}
            {provider.lastError && (
              <span style={{ color: "var(--amber)", display: "inline-flex", alignItems: "center", gap: 4 }} title={provider.lastError}>
                <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M8 1l7 13H1L8 1z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
                  <path d="M8 6v3M8 11v.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                </svg>
                error
              </span>
            )}
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", flexShrink: 0 }}>
          {provider.configured && (
            <button
              type="button"
              onClick={() => void props.onTest()}
              disabled={busy}
              className="btn-secondary btn-press"
              style={{ fontSize: "var(--font-size-xs)", padding: "5px var(--space-3)" }}
              aria-label={`Test ${provider.name}`}
            >
              Test
            </button>
          )}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="btn-secondary btn-press"
            style={{ fontSize: "var(--font-size-xs)", padding: "5px var(--space-3)" }}
            aria-expanded={expanded}
          >
            {expanded ? "Close" : provider.configured ? "Manage" : "Configure"}
          </button>
        </div>
      </div>

      {expanded && (
        <div
          style={{
            marginTop: "var(--space-md)",
            display: "flex",
            flexDirection: "column",
            gap: "var(--space-3)",
            borderTop: "1px solid var(--border-subtle)",
            paddingTop: "var(--space-md)",
          }}
        >
          {supportsOauth && (provider.id === "anthropic" || provider.id === "codex") && (
            <div
              className="liquid-glass"
              data-glass-tier="subtle"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "var(--space-md)",
                padding: "var(--space-3) var(--space-md)",
                borderRadius: "var(--radius-md)",
              }}
            >
              <div>
                <p style={{ fontSize: "var(--font-size-sm)", fontWeight: 500, color: "var(--color-text-primary)", margin: 0 }}>
                  {provider.id === "anthropic"
                    ? "Sign in with Claude Max"
                    : "Sign in with ChatGPT Plus/Pro"}
                </p>
                <p style={{ fontSize: "var(--font-size-xs)", color: "var(--color-text-muted)", margin: 0 }}>
                  One-click — reuses your existing subscription.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void props.onLogin()}
                disabled={busy}
                className="btn-primary btn-press"
                style={{ fontSize: "var(--font-size-sm)", padding: "7px var(--space-md)", flexShrink: 0 }}
              >
                {busy ? "Signing in…" : "Sign in"}
              </button>
            </div>
          )}

          {supportsApiKey && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (apiKey.trim().length > 0) {
                  void props.onSaveKey(apiKey);
                  setApiKey("");
                }
              }}
              style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}
            >
              <label
                htmlFor={`provider-key-${provider.id}`}
                style={{
                  fontSize: "var(--font-size-xs)",
                  fontWeight: 500,
                  color: "var(--color-text-secondary)",
                }}
              >
                API key
                {provider.envKeys[0] && (
                  <span
                    style={{
                      fontFamily: "var(--wotann-font-mono)",
                      fontSize: "var(--font-size-2xs)",
                      color: "var(--color-text-muted)",
                      marginLeft: "var(--space-2)",
                    }}
                  >
                    ({provider.envKeys[0]})
                  </span>
                )}
              </label>
              <div style={{ display: "flex", gap: "var(--space-2)" }}>
                <input
                  id={`provider-key-${provider.id}`}
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="sk-…"
                  className={`${styles.input} ${styles.inputMono}`}
                  style={{ flex: 1 }}
                  autoComplete="off"
                  spellCheck={false}
                />
                <button
                  type="submit"
                  disabled={busy || apiKey.trim().length === 0}
                  className="btn-primary btn-press"
                  style={{ fontSize: "var(--font-size-sm)", padding: "7px var(--space-md)", flexShrink: 0 }}
                >
                  {busy ? "Saving…" : "Save"}
                </button>
              </div>
              {provider.docsUrl && (
                <a
                  href={provider.docsUrl}
                  target="_blank"
                  rel="noreferrer"
                  style={{
                    fontSize: "var(--font-size-xs)",
                    color: "var(--accent)",
                    textDecoration: "none",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    width: "fit-content",
                  }}
                  onMouseEnter={(e) => { e.currentTarget.style.textDecoration = "underline"; }}
                  onMouseLeave={(e) => { e.currentTarget.style.textDecoration = "none"; }}
                >
                  Get an API key
                  <svg width="10" height="10" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path d="M3 8h10M9 4l4 4-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </a>
              )}
            </form>
          )}

          {provider.models.length > 0 && (
            <div>
              <p style={{ fontSize: "var(--font-size-xs)", fontWeight: 500, color: "var(--color-text-secondary)", margin: "0 0 var(--space-2)" }}>
                Available models
              </p>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2)" }}>
                {provider.models.slice(0, 12).map((m) => (
                  <span
                    key={m.id}
                    className={`rounded-full border px-2 py-0.5 font-mono text-[11px] ${
                      props.active === m.id
                        ? "border-[#0A84FF] bg-[#0A84FF]/20 text-[#0A84FF]"
                        : "border-white/10 bg-white/5 text-[#EBEBF5]/80"
                    }`}
                    title={`${m.contextWindow.toLocaleString()} ctx · $${m.costPerMTokInput}/M in · $${m.costPerMTokOutput}/M out`}
                  >
                    {m.name}
                  </span>
                ))}
                {provider.models.length > 12 && (
                  <span style={{ fontSize: "var(--font-size-2xs)", color: "var(--color-text-muted)", alignSelf: "center" }}>
                    +{provider.models.length - 12} more
                  </span>
                )}
              </div>
            </div>
          )}

          {provider.configured && (
            <button
              type="button"
              onClick={() => void props.onRemove()}
              disabled={busy}
              className="btn-press"
              style={{
                alignSelf: "flex-start",
                fontSize: "var(--font-size-xs)",
                padding: "5px var(--space-3)",
                borderRadius: "var(--radius-pill)",
                border: "1px solid rgba(var(--red-rgb, 239, 68, 68), 0.32)",
                background: "rgba(var(--red-rgb, 239, 68, 68), 0.08)",
                color: "var(--red)",
                cursor: busy ? "wait" : "pointer",
                transition: "background 200ms var(--wotann-ease-productive)",
              }}
              onMouseEnter={(e) => {
                if (!busy) e.currentTarget.style.background = "rgba(var(--red-rgb, 239, 68, 68), 0.16)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = "rgba(var(--red-rgb, 239, 68, 68), 0.08)";
              }}
              aria-label={`Remove ${provider.name} credential`}
            >
              Remove credential
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function Skeleton(): JSX.Element {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
      {[0, 1, 2].map((i) => (
        <div
          key={i}
          className="animate-pulse"
          style={{
            height: 88,
            borderRadius: "var(--radius-lg)",
            border: "1px solid var(--border-subtle)",
            background: "var(--surface-1)",
          }}
        />
      ))}
    </div>
  );
}

/**
 * Empty providers CTA — actionable card for the case where KAIROS hasn't
 * discovered any provider yet.
 */
function EmptyProviders(props: {
  loading: boolean;
  onRefresh: () => void | Promise<void>;
}): JSX.Element {
  return (
    <div className={styles.empty} role="status">
      <div className={styles.emptyIcon} aria-hidden="true">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 3" />
        </svg>
      </div>
      <p className={styles.emptyTitle}>No providers discovered yet</p>
      <p className={styles.emptyDescription}>
        WOTANN scans your environment for API keys (ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY,
        GROQ_API_KEY…) and probes localhost for Ollama. Set a key or start Ollama, then discover.
      </p>
      <button
        type="button"
        onClick={() => void props.onRefresh()}
        disabled={props.loading}
        className="btn-primary btn-press"
        style={{ fontSize: "var(--font-size-sm)", padding: "7px var(--space-md)", marginTop: "var(--space-2)" }}
      >
        {props.loading ? "Discovering…" : "Run discovery"}
      </button>
    </div>
  );
}
