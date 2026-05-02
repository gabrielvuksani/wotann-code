/**
 * DiagnosticsView — runs the daemon `doctor` RPC on mount and renders each
 * health check as a row with PASS / WARN / FAIL status. Mirrors the iOS
 * Diagnostics surface so the doctor output is reachable without dropping
 * into the CLI.
 *
 * RPC: `doctor` (proxied via Tauri `run_doctor`). Daemon returns a list of
 * `HealthCheck { name, status, detail }`. Status is normalized below.
 */

import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { HealthCheck } from "../../hooks/useTauriCommand";

type Severity = "pass" | "warn" | "fail";

interface RowState {
  readonly name: string;
  readonly severity: Severity;
  readonly detail: string;
}

function classify(status: string): Severity {
  const s = status.toLowerCase().trim();
  if (["ok", "pass", "passed", "healthy", "ready"].includes(s)) return "pass";
  if (["warn", "warning", "degraded"].includes(s)) return "warn";
  return "fail";
}

const COLOR: Readonly<Record<Severity, string>> = { pass: "var(--green)", warn: "var(--yellow, #FFD60A)", fail: "var(--red)" };
const LABEL: Readonly<Record<Severity, string>> = { pass: "PASS", warn: "WARN", fail: "FAIL" };

export function DiagnosticsView() {
  const [rows, setRows] = useState<readonly RowState[]>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastRun, setLastRun] = useState<number | null>(null);

  const run = useCallback(async () => {
    setRunning(true);
    setError(null);
    try {
      const checks = await invoke<readonly HealthCheck[]>("run_doctor");
      const mapped: readonly RowState[] = (checks ?? []).map((c) => ({
        name: c.name ?? "Check",
        severity: classify(c.status ?? ""),
        detail: c.detail ?? "",
      }));
      setRows(mapped);
      setLastRun(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setRows([]);
    } finally {
      setRunning(false);
    }
  }, []);

  useEffect(() => { void run(); }, [run]);

  const passCount = rows.filter((r) => r.severity === "pass").length;
  const warnCount = rows.filter((r) => r.severity === "warn").length;
  const failCount = rows.filter((r) => r.severity === "fail").length;

  return (
    <div
      className="h-full flex flex-col"
      style={{ background: "var(--color-bg-primary)", color: "var(--color-text-primary)" }}
      role="region"
      aria-label="Diagnostics"
    >
      <header style={{ borderBottom: "1px solid var(--border-subtle)", padding: "20px 24px" }}>
        <div className="flex items-center justify-between">
          <div>
            <h1 style={{ fontSize: 22, fontWeight: 600, letterSpacing: "-0.02em", margin: 0 }}>
              Diagnostics
            </h1>
            <p style={{ fontSize: 12, color: "var(--color-text-muted)", margin: "4px 0 0" }}>
              Health checks reported by the WOTANN daemon (doctor RPC).
            </p>
          </div>
          <button
            onClick={() => void run()}
            disabled={running}
            className="btn-secondary"
            style={{ minHeight: 36, padding: "0 16px", fontSize: 13, fontWeight: 600, cursor: running ? "wait" : "pointer" }}
            aria-label="Re-run diagnostics"
          >
            {running ? "Running..." : "Re-run"}
          </button>
        </div>
        {rows.length > 0 && (
          <div className="flex items-center gap-3" style={{ marginTop: 12, fontSize: 11, color: "var(--color-text-muted)" }}>
            <Pill color={COLOR["pass"]} label={`${passCount} pass`} />
            <Pill color={COLOR["warn"]} label={`${warnCount} warn`} />
            <Pill color={COLOR["fail"]} label={`${failCount} fail`} />
            {lastRun !== null && (
              <span>Last run {new Date(lastRun).toLocaleTimeString()}</span>
            )}
          </div>
        )}
      </header>
      <main style={{ flex: 1, overflowY: "auto", padding: "16px 24px" }}>
        {error && (
          <div
            role="alert"
            style={{
              padding: 12,
              background: "rgba(255,69,58,0.08)",
              border: "1px solid rgba(255,69,58,0.3)",
              borderRadius: 8,
              color: "var(--red)",
              fontSize: 13,
              marginBottom: 12,
            }}
          >
            doctor RPC failed: {error}
          </div>
        )}
        {!error && rows.length === 0 && !running && (
          <p style={{ fontSize: 13, color: "var(--color-text-muted)" }}>No checks reported.</p>
        )}
        {running && rows.length === 0 && (
          <p style={{ fontSize: 13, color: "var(--color-text-muted)" }}>Running diagnostics...</p>
        )}
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {rows.map((r) => <Row key={r.name} row={r} />)}
        </div>
      </main>
    </div>
  );
}

function Row({ row }: { readonly row: RowState }) {
  return (
    <div
      style={{
        background: "var(--bg-surface)",
        border: "1px solid var(--border-subtle)",
        borderRadius: 8,
        padding: "12px 14px",
        display: "flex",
        alignItems: "flex-start",
        gap: 12,
      }}
    >
      <span
        aria-label={LABEL[row.severity]}
        style={{
          minWidth: 56,
          padding: "2px 8px",
          borderRadius: 6,
          background: `color-mix(in srgb, ${COLOR[row.severity]} 18%, transparent)`,
          color: COLOR[row.severity],
          fontSize: 10,
          fontWeight: 700,
          letterSpacing: "0.05em",
          textAlign: "center",
          flexShrink: 0,
          marginTop: 2,
        }}
      >
        {LABEL[row.severity]}
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: "var(--color-text-primary)" }}>
          {row.name}
        </div>
        {row.detail && (
          <div style={{ fontSize: 12, color: "var(--color-text-muted)", marginTop: 4, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
            {row.detail}
          </div>
        )}
      </div>
    </div>
  );
}

function Pill({ color, label }: { readonly color: string; readonly label: string }) {
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        padding: "2px 8px",
        background: `color-mix(in srgb, ${color} 18%, transparent)`,
        color,
        borderRadius: 999,
        fontSize: 11,
        fontWeight: 600,
      }}
    >
      <span style={{ width: 6, height: 6, borderRadius: "50%", background: color }} aria-hidden="true" />
      {label}
    </span>
  );
}
