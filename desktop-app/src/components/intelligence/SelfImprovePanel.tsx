/**
 * Self-Improve Panel — Task 2.
 *
 * One-button surface that triggers the daemon's self-improve loop via
 * the `self.improve` RPC. The handler is owned by the daemon agent; if
 * it isn't registered yet we surface an HONEST stub message ("RPC not
 * available — run from CLI") rather than silently succeeding. This
 * matches the V9 quality bars: never claim success without evidence.
 *
 * The panel keeps a session-local log of recent invocations so the user
 * can see whether each call returned a result, an error, or the
 * not-available stub.
 */

import { useCallback, useState } from "react";
import { rpc, Card, formatTimeAgo } from "./intelligenceUtils";
import { color } from "../../design/tokens.generated";

// ── Domain types ───────────────────────────────────────

type RunStatus = "running" | "succeeded" | "stub" | "failed";

interface ImproveRun {
  readonly id: string;
  readonly at: number;
  readonly status: RunStatus;
  readonly summary: string;
  readonly raw?: string;
}

// JSON-RPC method-not-found error code (per the spec). The daemon
// transport surfaces this in the `error.code` field when a handler
// isn't registered, so we treat it specifically as "RPC not available"
// instead of a generic failure.
const METHOD_NOT_FOUND_CODE = -32601;

interface RpcError {
  readonly code?: number;
  readonly message?: string;
}

function isMethodNotFound(err: unknown): boolean {
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    return (
      msg.includes("method not found") ||
      msg.includes("unknown method") ||
      msg.includes("no handler") ||
      msg.includes(`-${Math.abs(METHOD_NOT_FOUND_CODE)}`)
    );
  }
  if (err && typeof err === "object" && "code" in err) {
    const e = err as RpcError;
    return e.code === METHOD_NOT_FOUND_CODE;
  }
  return false;
}

function summarizeResult(raw: unknown): string {
  if (raw === null || raw === undefined) return "completed (no payload)";
  if (typeof raw === "string") return raw.slice(0, 200);
  if (typeof raw === "object") {
    const r = raw as Record<string, unknown>;
    if (typeof r.summary === "string") return r.summary;
    if (typeof r.message === "string") return r.message;
    if (typeof r.improvements === "number") {
      return `${r.improvements} improvement(s) applied`;
    }
    return JSON.stringify(r).slice(0, 200);
  }
  return String(raw);
}

// ── Main component ─────────────────────────────────────

export function SelfImprovePanel() {
  const [busy, setBusy] = useState(false);
  const [runs, setRuns] = useState<readonly ImproveRun[]>([]);

  const trigger = useCallback(async () => {
    const id = `improve-${Date.now()}`;
    const at = Date.now();
    const optimistic: ImproveRun = { id, at, status: "running", summary: "running…" };
    setRuns((prev) => [optimistic, ...prev]);
    setBusy(true);
    try {
      const raw = await rpc("self.improve", {});
      setRuns((prev) => prev.map((r) =>
        r.id === id
          ? { ...r, status: "succeeded" as const, summary: summarizeResult(raw) }
          : r,
      ));
    } catch (err) {
      const stub = isMethodNotFound(err);
      const msg = err instanceof Error ? err.message : String(err);
      setRuns((prev) => prev.map((r) =>
        r.id === id
          ? {
              ...r,
              status: stub ? ("stub" as const) : ("failed" as const),
              summary: stub
                ? "RPC not available — run from CLI: `wotann self improve`"
                : msg,
            }
          : r,
      ));
    } finally {
      setBusy(false);
    }
  }, []);

  return (
    <div
      className="flex-1 flex flex-col h-full overflow-hidden"
      role="region"
      aria-label="Self-improve trigger panel"
    >
      <header
        style={{
          padding: "12px 24px",
          borderBottom: "1px solid rgba(255,255,255,0.08)",
          display: "flex", alignItems: "center", justifyContent: "space-between",
        }}
      >
        <div>
          <h2 style={{ fontSize: 17, fontWeight: 600, color: "var(--color-text-primary)", margin: 0, letterSpacing: "-0.01em" }}>
            Self-Improve
          </h2>
          <p style={{ fontSize: 12, color: "var(--color-text-muted)", margin: "2px 0 0" }}>
            Run the harness's autonomous improvement loop on this session
          </p>
        </div>
      </header>

      <div className="flex-1 overflow-auto" style={{ padding: "16px 24px", display: "flex", flexDirection: "column", gap: 12 }}>
        <Card title="Trigger">
          <p style={{ fontSize: 12, color: "var(--color-text-muted)", margin: 0 }}>
            The agent reviews recent runs, identifies a small concrete improvement,
            and applies it. Each invocation is one cycle; the panel below records
            what happened.
          </p>
          <button
            onClick={() => void trigger()}
            disabled={busy}
            aria-label="Trigger self-improve cycle"
            style={{
              alignSelf: "flex-start",
              fontSize: 13,
              padding: "10px 18px",
              borderRadius: "var(--radius-md)",
              border: "none",
              background: busy ? color("border") : color("accent"),
              color: busy ? "var(--color-text-dim)" : "#fff",
              cursor: busy ? "not-allowed" : "pointer",
              fontWeight: 600,
              minHeight: 38,
            }}
          >
            {busy ? "Running self-improve..." : "Run self-improve"}
          </button>
        </Card>

        <Card title={`Recent runs (${runs.length})`}>
          {runs.length === 0 ? (
            <p style={{ fontSize: 12, color: "var(--color-text-muted)", margin: 0 }}>
              No invocations this session yet.
            </p>
          ) : (
            <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 8 }}>
              {runs.map((run) => <RunRow key={run.id} run={run} />)}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

// ── Sub-components ─────────────────────────────────────

function RunRow({ run }: { readonly run: ImproveRun }) {
  return (
    <li
      style={{
        padding: "8px 12px",
        border: "1px solid var(--border-subtle)",
        borderRadius: "var(--radius-md)",
        background: color("background"),
        display: "flex", flexDirection: "column", gap: 4,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <Badge status={run.status} />
        <span style={{ fontSize: 11, color: "var(--color-text-muted)" }}>
          {formatTimeAgo(run.at)}
        </span>
      </div>
      <span style={{ fontSize: 12, color: "var(--color-text-primary)" }}>
        {run.summary}
      </span>
    </li>
  );
}

function Badge({ status }: { readonly status: RunStatus }) {
  const styles: Record<RunStatus, { bg: string; fg: string; label: string }> = {
    running: { bg: "rgba(10,132,255,0.18)", fg: "#0a84ff", label: "running" },
    succeeded: { bg: "rgba(52,199,89,0.18)", fg: "#34c759", label: "succeeded" },
    stub: { bg: "rgba(255,159,10,0.18)", fg: "#ff9f0a", label: "stub" },
    failed: { bg: "rgba(255,69,58,0.18)", fg: "#ff453a", label: "failed" },
  };
  const s = styles[status];
  return (
    <span
      style={{
        fontSize: 10, fontWeight: 600, letterSpacing: "0.04em",
        textTransform: "uppercase", padding: "2px 6px", borderRadius: 4,
        background: s.bg, color: s.fg,
      }}
    >
      {s.label}
    </span>
  );
}
