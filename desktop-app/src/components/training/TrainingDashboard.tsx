/**
 * Training Dashboard — fine-tune extraction surface (Task 1).
 *
 * Wraps the daemon's `train.extract` / `train.status` RPCs in a panel
 * with past-run history and a Re-run button per row. The daemon
 * exposes only a rolling status (no extraction history yet); this view
 * tracks session-local invocations so the trail is visible immediately.
 */

import { useCallback, useEffect, useState } from "react";
import { rpc, StatusBadge, Card, formatTimeAgo } from "../intelligence/intelligenceUtils";
import { color } from "../../design/tokens.generated";

interface TrainingStats { readonly totalExtracted: number; readonly totalFiltered: number; readonly averageQuality: number }
interface ExtractionRun {
  readonly id: string; readonly extracted: number; readonly filtered: number;
  readonly quality: number; readonly at: number; readonly sessionDir: string;
  readonly status: "succeeded" | "failed" | "running"; readonly error?: string;
}

const EMPTY_STATS: TrainingStats = { totalExtracted: 0, totalFiltered: 0, averageQuality: 0 };

function normStats(raw: unknown): TrainingStats {
  if (!raw || typeof raw !== "object") return EMPTY_STATS;
  const r = raw as Record<string, unknown>;
  return {
    totalExtracted: typeof r.totalExtracted === "number" ? r.totalExtracted : 0,
    totalFiltered: typeof r.totalFiltered === "number" ? r.totalFiltered : 0,
    averageQuality: typeof r.averageQuality === "number" ? r.averageQuality : 0,
  };
}
function normExtractResult(raw: unknown): { extracted: number; stats: TrainingStats } {
  if (!raw || typeof raw !== "object") return { extracted: 0, stats: EMPTY_STATS };
  const r = raw as Record<string, unknown>;
  return { extracted: typeof r.extracted === "number" ? r.extracted : 0, stats: normStats(r.stats) };
}

const RUN_STATUS_COLOR: Record<ExtractionRun["status"], string> = {
  succeeded: "#34c759", running: "#0a84ff", failed: "#ff453a",
};

// ── Main component ──────────────────────────────────────

export function TrainingDashboard() {
  const [stats, setStats] = useState<TrainingStats>(EMPTY_STATS);
  const [runs, setRuns] = useState<readonly ExtractionRun[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sessionDir, setSessionDir] = useState("");

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const raw = await rpc("train.status", {}).catch(() => null);
      setStats(normStats(raw));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadStatus(); }, [loadStatus]);

  const runExtract = useCallback(async (dir: string) => {
    const id = `run-${Date.now()}`;
    const at = Date.now();
    const optimistic: ExtractionRun = {
      id, extracted: 0, filtered: 0, quality: 0, at, sessionDir: dir, status: "running",
    };
    setRuns((prev) => [optimistic, ...prev]);
    setBusy(id);
    setError(null);
    try {
      const params = dir ? { sessionDir: dir } : {};
      const raw = await rpc("train.extract", params);
      const { extracted, stats: nextStats } = normExtractResult(raw);
      setStats(nextStats);
      setRuns((prev) => prev.map((r) =>
        r.id === id
          ? {
              ...r,
              status: "succeeded" as const,
              extracted,
              filtered: nextStats.totalFiltered,
              quality: nextStats.averageQuality,
            }
          : r,
      ));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      setRuns((prev) => prev.map((r) =>
        r.id === id ? { ...r, status: "failed" as const, error: msg } : r,
      ));
    } finally {
      setBusy(null);
    }
  }, []);

  const reRun = useCallback((run: ExtractionRun) => {
    void runExtract(run.sessionDir);
  }, [runExtract]);

  return (
    <div
      className="flex-1 flex flex-col h-full overflow-hidden"
      role="region"
      aria-label="Training extraction dashboard"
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
            Training
          </h2>
          <p style={{ fontSize: 12, color: "var(--color-text-muted)", margin: "2px 0 0" }}>
            Extract fine-tune training pairs from past sessions
          </p>
        </div>
        <button
          onClick={() => void loadStatus()}
          disabled={loading}
          style={buttonStyle(loading)}
          aria-label="Refresh training status"
        >
          {loading ? "Refreshing..." : "Refresh"}
        </button>
      </header>

      {error && (
        <div role="alert" style={errorBannerStyle}>
          {error}
        </div>
      )}

      <div className="flex-1 overflow-auto" style={{ padding: "16px 24px" }}>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 16 }}>
          <Card title="Pipeline status">
            <Row label="Total extracted" value={String(stats.totalExtracted)} />
            <Row label="Total filtered" value={String(stats.totalFiltered)} />
            <Row label="Average quality" value={stats.averageQuality.toFixed(2)} />
          </Card>

          <Card title="Run a new extraction">
            <p style={{ fontSize: 12, color: "var(--color-text-muted)", margin: 0 }}>
              Leave the path empty to use the default ~/.wotann/sessions directory.
            </p>
            <input
              type="text"
              value={sessionDir}
              onChange={(e) => setSessionDir(e.target.value)}
              placeholder="/path/to/sessions (optional)"
              aria-label="Session directory"
              style={inputStyle}
            />
            <button
              onClick={() => void runExtract(sessionDir.trim())}
              disabled={busy !== null}
              style={primaryButton(busy !== null)}
            >
              {busy ? "Extracting..." : "Run extraction"}
            </button>
          </Card>
        </div>

        <Card title={`Past extractions (${runs.length})`}>
          {runs.length === 0 ? (
            <p style={{ fontSize: 12, color: "var(--color-text-muted)", margin: 0 }}>
              No extraction runs yet. Trigger one above to populate this list.
            </p>
          ) : (
            <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 8 }}>
              {runs.map((run) => (
                <li
                  key={run.id}
                  style={{
                    display: "flex", alignItems: "center", justifyContent: "space-between",
                    padding: "8px 12px",
                    border: "1px solid var(--border-subtle)",
                    borderRadius: "var(--radius-md)",
                    background: color("background"),
                  }}
                >
                  <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <StatusBadge text={run.status} color={RUN_STATUS_COLOR[run.status]} />
                      <span style={{ fontSize: 13, color: "var(--color-text-primary)" }}>
                        {run.sessionDir || "(default sessions dir)"}
                      </span>
                    </div>
                    <span style={{ fontSize: 11, color: "var(--color-text-muted)" }}>
                      {run.status === "running"
                        ? "running…"
                        : run.status === "failed"
                          ? `failed — ${run.error ?? "unknown error"}`
                          : `${run.extracted} extracted · quality ${run.quality.toFixed(2)} · ${formatTimeAgo(run.at)}`}
                    </span>
                  </div>
                  <button
                    onClick={() => reRun(run)}
                    disabled={busy !== null}
                    style={buttonStyle(busy !== null)}
                    aria-label={`Re-run extraction for ${run.sessionDir || "default sessions"}`}
                  >
                    Re-run
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

// ── Style helpers ───────────────────────────────────────

function buttonStyle(disabled: boolean): React.CSSProperties {
  return { fontSize: 12, padding: "6px 12px", borderRadius: "var(--radius-md)", border: "1px solid rgba(255,255,255,0.08)", background: "transparent", color: "var(--color-text-secondary)", cursor: disabled ? "wait" : "pointer", minHeight: 32 };
}
function primaryButton(disabled: boolean): React.CSSProperties {
  return { fontSize: 12, padding: "8px 14px", borderRadius: "var(--radius-md)", border: "none", background: disabled ? color("border") : color("accent"), color: disabled ? "var(--color-text-dim)" : "#fff", cursor: disabled ? "not-allowed" : "pointer", fontWeight: 600, minHeight: 34 };
}
const inputStyle: React.CSSProperties = { background: color("surface"), border: "1px solid rgba(255,255,255,0.08)", borderRadius: 8, padding: "8px 10px", fontSize: 12, color: "var(--color-text-primary)", outline: "none", fontFamily: "var(--font-mono)" };
const errorBannerStyle: React.CSSProperties = { padding: "8px 24px", background: "rgba(255,69,58,0.08)", color: "#ff453a", fontSize: 12, borderBottom: "1px solid rgba(255,69,58,0.2)" };

function Row({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}>
      <span style={{ color: "var(--color-text-muted)" }}>{label}</span>
      <span style={{ color: "var(--color-text-primary)", fontWeight: 600 }}>{value}</span>
    </div>
  );
}
