/**
 * VerifierPanel — Round 63 verifier engine M4 UI surfacing.
 *
 * Surfaces the daemon RPC verifier state into a Desktop panel:
 *   - verifier.enabled    → "Verifier: ON / OFF" pill
 *   - verifier.lastVerdict → most-recent AggregateVerdict snapshot
 *   - verifier.history    → scrollable list of recent verdicts
 *
 * The engine + daemon RPC + CLI flag all shipped in earlier round-63
 * turns; this is the visible UI that closes the cross-surface parity
 * gap the deep audit flagged. Designed to plug into AppShell's
 * sidebar / status-bar area; the parent decides where to render.
 *
 * Per-mount state (QB#7) — no module-globals.
 * Honest UI (QB#3) — when daemon doesn't recognize the methods, panel
 * shows "Verifier RPC unavailable" instead of fake-empty.
 */

import { useCallback, useEffect, useState, type ReactElement } from "react";
import { commands } from "../../hooks/useTauriCommand";

interface JsonRpcResponse {
  readonly jsonrpc: "2.0";
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
  readonly id: number;
}

async function callRpc<T>(method: string, params: Record<string, unknown> = {}): Promise<T | null> {
  const response = await commands.sendMessage(
    JSON.stringify({ jsonrpc: "2.0", method, params, id: Date.now() }),
  );
  if (!response) return null;
  try {
    const parsed = JSON.parse(response) as JsonRpcResponse;
    if (parsed.error) throw new Error(`${method}: ${parsed.error.message}`);
    return (parsed.result ?? null) as T | null;
  } catch (err) {
    if (err instanceof Error && err.message.startsWith(`${method}:`)) throw err;
    return null;
  }
}

interface AggregateVerdict {
  readonly verdict: "pass" | "needs-revision" | "rejected";
  readonly score: number;
  readonly perStrategy: ReadonlyArray<{
    readonly strategy: string;
    readonly verdict: string;
    readonly confidence: number;
    readonly reasoning?: string;
    readonly concerns?: readonly string[];
    readonly judgeError?: string;
  }>;
  readonly suggestedRevision?: string;
  readonly bypassed: boolean;
  readonly totalDurationMs: number;
}

const VERDICT_STYLES: Readonly<Record<string, { readonly label: string; readonly bg: string; readonly fg: string }>> = {
  pass: { label: "PASS", bg: "rgba(34,197,94,0.15)", fg: "#16a34a" },
  "needs-revision": { label: "REVISE", bg: "rgba(234,179,8,0.15)", fg: "#ca8a04" },
  rejected: { label: "REJECTED", bg: "rgba(239,68,68,0.15)", fg: "#dc2626" },
};

interface VerifierPanelProps {
  readonly compact?: boolean;
}

export function VerifierPanel(_props: VerifierPanelProps = {}): ReactElement {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [last, setLast] = useState<AggregateVerdict | null>(null);
  const [history, setHistory] = useState<readonly AggregateVerdict[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const enabledRes = await callRpc<{ enabled: boolean }>("verifier.enabled");
      setEnabled(enabledRes?.enabled ?? null);

      const lastRes = await callRpc<{ verdict: AggregateVerdict | null }>("verifier.lastVerdict");
      setLast(lastRes?.verdict ?? null);

      const historyRes = await callRpc<{ history: readonly AggregateVerdict[] }>("verifier.history");
      setHistory(historyRes?.history ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (loading && enabled === null) {
    return (
      <div style={{ padding: 16, color: "#666", fontSize: 13 }}>
        Loading verifier state…
      </div>
    );
  }

  if (error) {
    return (
      <div style={{ padding: 16, color: "#dc2626", fontSize: 13 }}>
        Verifier RPC unavailable: {error}
        <button onClick={() => void refresh()} style={{ marginLeft: 8 }}>
          Retry
        </button>
      </div>
    );
  }

  return (
    <div style={{ padding: 16, fontSize: 13, fontFamily: "system-ui, sans-serif" }}>
      <div style={{ display: "flex", alignItems: "center", marginBottom: 12 }}>
        <strong style={{ flex: 1 }}>Verifier</strong>
        <span
          style={{
            padding: "2px 8px",
            borderRadius: 4,
            fontSize: 11,
            background: enabled ? "rgba(34,197,94,0.15)" : "rgba(156,163,175,0.15)",
            color: enabled ? "#16a34a" : "#6b7280",
          }}
        >
          {enabled ? "ON" : "OFF"}
        </span>
        <button onClick={() => void refresh()} style={{ marginLeft: 8, fontSize: 11 }}>
          Refresh
        </button>
      </div>

      {enabled === false && (
        <div style={{ color: "#6b7280", fontSize: 12 }}>
          Verifier engine is disabled. Run with <code>--verify</code> or set <code>WOTANN_VERIFIER=1</code>.
        </div>
      )}

      {enabled && last && (
        <div style={{ marginBottom: 12 }}>
          <div style={{ fontSize: 11, color: "#6b7280", marginBottom: 4 }}>Most recent verdict</div>
          <VerdictBadge verdict={last} />
        </div>
      )}

      {enabled && history.length > 0 && (
        <div>
          <div style={{ fontSize: 11, color: "#6b7280", marginBottom: 4 }}>
            History ({history.length})
          </div>
          <div style={{ maxHeight: 240, overflowY: "auto" }}>
            {history.slice().reverse().map((v, i) => (
              <div key={i} style={{ marginBottom: 4 }}>
                <VerdictBadge verdict={v} compact />
              </div>
            ))}
          </div>
        </div>
      )}

      {enabled && !last && history.length === 0 && (
        <div style={{ color: "#6b7280", fontSize: 12 }}>No verdicts yet — run a query.</div>
      )}
    </div>
  );
}

function VerdictBadge({
  verdict,
  compact = false,
}: {
  readonly verdict: AggregateVerdict;
  readonly compact?: boolean;
}): ReactElement {
  const style = VERDICT_STYLES[verdict.verdict] ?? VERDICT_STYLES.pass!;
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        padding: compact ? "4px 8px" : "8px 12px",
        background: style.bg,
        borderRadius: 4,
      }}
    >
      <span style={{ color: style.fg, fontWeight: 600, fontSize: 11, minWidth: 60 }}>
        {style.label}
      </span>
      <span style={{ flex: 1, fontSize: 11, color: "#374151" }}>
        score {verdict.score.toFixed(2)} · {verdict.perStrategy.length} strategies ·{" "}
        {verdict.totalDurationMs}ms
      </span>
      {verdict.bypassed && (
        <span style={{ fontSize: 10, color: "#6b7280", marginLeft: 8 }}>(bypassed)</span>
      )}
    </div>
  );
}
