/**
 * VerifierPanel — Round 63 verifier engine surfacing for Desktop.
 *
 * Replaces the prior `VerifierPanel.tsx` (shipped 6151d88c) which
 * called the daemon via an ad-hoc JSON-RPC envelope helper and had
 * no testable seam. This version routes through the typed
 * `lib/rpc/verifier.ts` client so:
 *   - every wire reply is validated before the panel touches `.score`
 *     (no `undefined.toFixed(2)` foot-guns),
 *   - errors surface as honest "RPC unavailable" chips (QB#6) rather
 *     than silent empty history,
 *   - pure helpers (`formatVerdictLabel`, `verdictStyle`) live in this
 *     file's `__internal__` export so the test suite can exercise them
 *     without JSDOM.
 *
 * Wires the daemon RPCs:
 *   - `verifier.enabled`     -> pill in the header
 *   - `verifier.lastVerdict` -> "Most recent" card
 *   - `verifier.history`     -> scrollable history list, newest-first
 *
 * Per-mount state (QB#7); no module-globals.
 */

import {
  useCallback,
  useEffect,
  useState,
  type ReactElement,
} from "react";
import {
  verifierEnabled,
  verifierHistory,
  verifierLastVerdict,
  type AggregateVerdict,
  type Verdict,
} from "../../lib/rpc/verifier";

// ── Pure helpers (exported for tests) ──────────────────────────────────────

export interface VerdictVisualStyle {
  readonly label: string;
  readonly bg: string;
  readonly fg: string;
  readonly border: string;
}

const PASS_STYLE: VerdictVisualStyle = Object.freeze({
  label: "PASS",
  bg: "rgba(74, 222, 128, 0.15)",
  fg: "#86efac",
  border: "rgba(74, 222, 128, 0.4)",
});

const REVISE_STYLE: VerdictVisualStyle = Object.freeze({
  label: "REVISE",
  bg: "rgba(250, 204, 21, 0.15)",
  fg: "#fde047",
  border: "rgba(250, 204, 21, 0.4)",
});

const REJECT_STYLE: VerdictVisualStyle = Object.freeze({
  label: "REJECTED",
  bg: "rgba(239, 68, 68, 0.15)",
  fg: "#fca5a5",
  border: "rgba(239, 68, 68, 0.4)",
});

const VERDICT_STYLES: Readonly<Record<Verdict, VerdictVisualStyle>> = Object.freeze({
  pass: PASS_STYLE,
  "needs-revision": REVISE_STYLE,
  rejected: REJECT_STYLE,
});

export function verdictStyle(v: Verdict): VerdictVisualStyle {
  return VERDICT_STYLES[v];
}

export function formatVerdictLabel(v: Verdict): string {
  return VERDICT_STYLES[v].label;
}

/**
 * Format a verdict score in the [0,1] range as a two-decimal string.
 * Returns `"--"` when the score is non-finite (defensive — even
 * though the RPC client validates).
 */
export function formatScore(score: number): string {
  if (typeof score !== "number" || !Number.isFinite(score)) return "--";
  return score.toFixed(2);
}

/**
 * Format the duration field in ms; surfaces `< 1ms` for sub-millisecond
 * values rather than rounding to 0ms (which reads as "didn't run").
 */
export function formatDurationMs(ms: number): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "0ms";
  if (ms === 0) return "0ms";
  if (ms < 1) return "< 1ms";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

/** Reverse a history array for newest-first display, without mutating. */
export function newestFirst(
  history: readonly AggregateVerdict[],
): readonly AggregateVerdict[] {
  // .slice().reverse() copies before reversing — input array stays
  // intact (QB#1 immutability).
  return Object.freeze(history.slice().reverse());
}

// ── Component types ─────────────────────────────────────────────────────────

interface PanelDataState {
  readonly enabled: boolean | null;
  readonly last: AggregateVerdict | null;
  readonly history: readonly AggregateVerdict[];
}

const EMPTY_PANEL_DATA: PanelDataState = Object.freeze({
  enabled: null,
  last: null,
  history: Object.freeze([]),
});

// ── Component ───────────────────────────────────────────────────────────────

interface VerifierPanelProps {
  readonly compact?: boolean;
}

export function VerifierPanel(_props: VerifierPanelProps = {}): ReactElement {
  const [data, setData] = useState<PanelDataState>(EMPTY_PANEL_DATA);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [enabledRes, lastRes, historyRes] = await Promise.all([
      verifierEnabled(),
      verifierLastVerdict(),
      verifierHistory(),
    ]);

    // QB#6: if ANY of the three RPCs surface an error, the panel goes
    // into "RPC unavailable" mode rather than mixing partial truth
    // with fake-empty values. The user needs to know the engine
    // surface is down, not that "no verdicts have happened yet".
    if (!enabledRes.ok) {
      setError(`verifier.enabled: ${enabledRes.error}`);
      setLoading(false);
      return;
    }
    if (!lastRes.ok) {
      setError(`verifier.lastVerdict: ${lastRes.error}`);
      setLoading(false);
      return;
    }
    if (!historyRes.ok) {
      setError(`verifier.history: ${historyRes.error}`);
      setLoading(false);
      return;
    }

    setData(Object.freeze({
      enabled: enabledRes.value,
      last: lastRes.value,
      history: historyRes.value,
    }));
    setLoading(false);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <div
      style={{
        height: "100%",
        display: "flex",
        flexDirection: "column",
        background: "rgba(20, 20, 24, 0.95)",
        color: "rgba(255, 255, 255, 0.92)",
        fontFamily:
          "ui-sans-serif, -apple-system, BlinkMacSystemFont, sans-serif",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          padding: "12px 16px",
          borderBottom: "1px solid rgba(255,255,255,0.08)",
          display: "flex",
          alignItems: "center",
          gap: 8,
        }}
      >
        <strong style={{ flex: 1, fontSize: 13 }}>Verifier</strong>
        <EnabledPill enabled={data.enabled} loading={loading} hasError={error !== null} />
        <button
          onClick={() => void refresh()}
          disabled={loading}
          style={refreshButtonStyle(loading)}
        >
          {loading ? "…" : "Refresh"}
        </button>
      </div>

      <div style={{ flex: 1, overflowY: "auto", padding: "12px 16px" }}>
        {loading && error === null && data.enabled === null && (
          <Hint>Loading verifier state…</Hint>
        )}

        {error !== null && (
          <div
            role="alert"
            style={{
              padding: 12,
              marginBottom: 12,
              background: "rgba(239, 68, 68, 0.1)",
              border: "1px solid rgba(239, 68, 68, 0.3)",
              borderRadius: 6,
              color: "#fca5a5",
              fontSize: 12,
            }}
          >
            Verifier RPC unavailable: {error}
          </div>
        )}

        {error === null && data.enabled === false && (
          <Hint>
            Verifier engine is disabled. Run the daemon with{" "}
            <code style={{ color: "rgba(165,180,252,0.9)" }}>--verify</code> or set{" "}
            <code style={{ color: "rgba(165,180,252,0.9)" }}>WOTANN_VERIFIER=1</code>.
          </Hint>
        )}

        {error === null && data.enabled === true && data.last !== null && (
          <Section title="Most recent verdict">
            <VerdictCard verdict={data.last} />
          </Section>
        )}

        {error === null && data.enabled === true && data.history.length > 0 && (
          <Section title={`History (${data.history.length})`}>
            <div>
              {newestFirst(data.history).map((v, i) => (
                <div key={i} style={{ marginBottom: 6 }}>
                  <VerdictCard verdict={v} compact />
                </div>
              ))}
            </div>
          </Section>
        )}

        {error === null && data.enabled === true && data.last === null && data.history.length === 0 && (
          <Hint>No verdicts yet — run a query to populate this panel.</Hint>
        )}
      </div>
    </div>
  );
}

// ── Subcomponents ───────────────────────────────────────────────────────────

function EnabledPill({
  enabled,
  loading,
  hasError,
}: {
  readonly enabled: boolean | null;
  readonly loading: boolean;
  readonly hasError: boolean;
}): ReactElement {
  let label = "—";
  let bg = "rgba(255,255,255,0.06)";
  let fg = "rgba(255,255,255,0.5)";
  if (hasError) {
    label = "ERR";
    bg = "rgba(239,68,68,0.15)";
    fg = "#fca5a5";
  } else if (loading && enabled === null) {
    label = "…";
  } else if (enabled === true) {
    label = "ON";
    bg = "rgba(74, 222, 128, 0.15)";
    fg = "#86efac";
  } else if (enabled === false) {
    label = "OFF";
    bg = "rgba(255,255,255,0.06)";
    fg = "rgba(255,255,255,0.5)";
  }
  return (
    <span
      style={{
        padding: "2px 8px",
        fontSize: 10,
        fontWeight: 700,
        borderRadius: 4,
        background: bg,
        color: fg,
        textTransform: "uppercase",
        letterSpacing: "0.06em",
      }}
    >
      {label}
    </span>
  );
}

function VerdictCard({
  verdict,
  compact = false,
}: {
  readonly verdict: AggregateVerdict;
  readonly compact?: boolean;
}): ReactElement {
  const style = verdictStyle(verdict.verdict);
  return (
    <div
      style={{
        padding: compact ? "8px 10px" : "10px 12px",
        background: style.bg,
        border: `1px solid ${style.border}`,
        borderRadius: 6,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span
          style={{
            fontSize: 10,
            fontWeight: 700,
            color: style.fg,
            minWidth: 64,
            letterSpacing: "0.06em",
          }}
        >
          {style.label}
        </span>
        <span style={{ fontSize: 12, color: "rgba(255,255,255,0.85)", flex: 1 }}>
          score {formatScore(verdict.score)} ·{" "}
          {verdict.perStrategy.length} strategy
          {verdict.perStrategy.length === 1 ? "" : "ies"} ·{" "}
          {formatDurationMs(verdict.totalDurationMs)}
        </span>
        {verdict.bypassed && (
          <span style={{ fontSize: 10, color: "rgba(255,255,255,0.5)" }}>
            (bypassed)
          </span>
        )}
      </div>
      {!compact && verdict.suggestedRevision !== undefined && (
        <div
          style={{
            marginTop: 8,
            padding: "6px 8px",
            fontSize: 11,
            background: "rgba(0,0,0,0.25)",
            borderRadius: 4,
            color: "rgba(255,255,255,0.7)",
            whiteSpace: "pre-wrap",
          }}
        >
          Suggested revision: {verdict.suggestedRevision}
        </div>
      )}
    </div>
  );
}

function Section({
  title,
  children,
}: {
  readonly title: string;
  readonly children: React.ReactNode;
}): ReactElement {
  return (
    <div style={{ marginBottom: 16 }}>
      <div
        style={{
          fontSize: 10,
          fontWeight: 600,
          color: "rgba(255,255,255,0.5)",
          textTransform: "uppercase",
          letterSpacing: "0.06em",
          marginBottom: 8,
        }}
      >
        {title}
      </div>
      {children}
    </div>
  );
}

function Hint({ children }: { readonly children: React.ReactNode }): ReactElement {
  return (
    <div
      style={{
        padding: "32px 16px",
        textAlign: "center",
        fontSize: 12,
        color: "rgba(255,255,255,0.4)",
      }}
    >
      {children}
    </div>
  );
}

function refreshButtonStyle(disabled: boolean): React.CSSProperties {
  return {
    padding: "4px 10px",
    fontSize: 11,
    fontWeight: 600,
    borderRadius: 5,
    border: "1px solid rgba(255,255,255,0.12)",
    background: disabled ? "rgba(255,255,255,0.04)" : "rgba(99,102,241,0.18)",
    color: disabled ? "rgba(255,255,255,0.3)" : "rgba(165,180,252,0.95)",
    cursor: disabled ? "not-allowed" : "pointer",
    transition: "background 120ms ease",
  };
}

// ── Internal helpers exported for tests ─────────────────────────────────────

export const __internal__ = Object.freeze({
  PASS_STYLE,
  REVISE_STYLE,
  REJECT_STYLE,
  VERDICT_STYLES,
  EMPTY_PANEL_DATA,
});
