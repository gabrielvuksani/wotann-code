/**
 * Plan/Act Dual-Pane — Task 6 (Cline-style).
 *
 * Left: PLAN (read-only Markdown). Source priority: `plan.get` RPC →
 * `task_plan.md` on disk → empty-state hint.
 * Right: ACT (live ChatView).
 *
 * Toggle SPLIT vs MERGED layout, persisted to localStorage. Real, not
 * stub: every read goes to the daemon or disk.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { ChatView } from "./ChatView";
import { MarkdownRenderer } from "./MarkdownRenderer";
import { commands } from "../../hooks/useTauriCommand";
import { color } from "../../design/tokens.generated";

type Layout = "split" | "merged";
type Source = "rpc" | "file" | "none";

interface JsonRpcResponse {
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
}

const LAYOUT_STORAGE_KEY = "wotann-plan-act-layout";
const PLAN_FILE_CANDIDATES: readonly string[] = ["task_plan.md", "PLAN.md", "docs/PLAN.md"];

// ── Loaders ─────────────────────────────────────────────

function summarizePlanResult(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (raw && typeof raw === "object") {
    const r = raw as Record<string, unknown>;
    if (typeof r.content === "string") return r.content;
    if (typeof r.markdown === "string") return r.markdown;
    if (typeof r.plan === "string") return r.plan;
  }
  return "";
}

async function loadPlanFromRpc(): Promise<string | null> {
  try {
    const response = await commands.sendMessage(
      JSON.stringify({ jsonrpc: "2.0", method: "plan.get", params: {}, id: Date.now() }),
    );
    if (!response) return null;
    const parsed = JSON.parse(response) as JsonRpcResponse;
    if (parsed.error) return null;
    const content = summarizePlanResult(parsed.result);
    return content.trim() ? content : null;
  } catch {
    return null;
  }
}

async function loadPlanFromFile(): Promise<string | null> {
  for (const candidate of PLAN_FILE_CANDIDATES) {
    try {
      const content = await commands.readFile(candidate);
      if (typeof content === "string" && content.trim().length > 0) return content;
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

// ── Component ───────────────────────────────────────────

export function PlanActDualPane() {
  const [layout, setLayout] = useState<Layout>(() => {
    if (typeof window === "undefined") return "split";
    const stored = window.localStorage.getItem(LAYOUT_STORAGE_KEY);
    return stored === "merged" || stored === "split" ? stored : "split";
  });
  const [plan, setPlan] = useState<string>("");
  const [source, setSource] = useState<Source>("none");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refreshPlan = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const fromRpc = await loadPlanFromRpc();
      if (fromRpc !== null) { setPlan(fromRpc); setSource("rpc"); return; }
      const fromFile = await loadPlanFromFile();
      if (fromFile !== null) { setPlan(fromFile); setSource("file"); return; }
      setPlan(""); setSource("none");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refreshPlan(); }, [refreshPlan]);

  const setLayoutPersistent = useCallback((next: Layout) => {
    setLayout(next);
    if (typeof window !== "undefined") {
      window.localStorage.setItem(LAYOUT_STORAGE_KEY, next);
    }
  }, []);

  const sourceLabel = useMemo(() => {
    switch (source) {
      case "rpc": return "Plan from runtime (plan.get)";
      case "file": return "Plan from task_plan.md";
      case "none": return "No active plan";
    }
  }, [source]);

  return (
    <div
      className="flex-1 flex flex-col h-full overflow-hidden"
      role="region"
      aria-label="Plan and act dual-pane"
    >
      <header
        style={{
          padding: "10px 24px", borderBottom: "1px solid rgba(255,255,255,0.08)",
          display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12,
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <h2 style={{ fontSize: 14, fontWeight: 600, color: "var(--color-text-primary)", margin: 0 }}>
            Plan / Act
          </h2>
          <span style={{ fontSize: 11, color: "var(--color-text-muted)" }}>{sourceLabel}</span>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button
            onClick={() => void refreshPlan()}
            disabled={loading}
            aria-label="Refresh plan"
            style={ghostButton(loading)}
          >
            {loading ? "Refreshing..." : "Refresh plan"}
          </button>
          <ToggleGroup layout={layout} onChange={setLayoutPersistent} />
        </div>
      </header>

      {error && (
        <div role="alert" style={{ padding: "8px 24px", background: "rgba(255,69,58,0.08)", color: "#ff453a", fontSize: 12, borderBottom: "1px solid rgba(255,69,58,0.2)" }}>
          {error}
        </div>
      )}

      {layout === "split" ? (
        <div className="flex-1 min-h-0" style={{ display: "grid", gridTemplateColumns: "minmax(280px, 380px) 1fr" }}>
          <PlanPane plan={plan} source={source} />
          <div style={{ borderLeft: "1px solid var(--border-subtle)", minHeight: 0, display: "flex", flexDirection: "column" }}>
            <ChatView />
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0" style={{ display: "flex", flexDirection: "column" }}>
          {plan && (
            <details
              style={{
                padding: "8px 24px", borderBottom: "1px solid var(--border-subtle)",
                background: color("surface"),
              }}
            >
              <summary style={{ cursor: "pointer", fontSize: 12, color: "var(--color-text-secondary)", fontWeight: 600 }}>
                Active plan ({source === "rpc" ? "runtime" : source === "file" ? "task_plan.md" : "none"})
              </summary>
              <div style={{ paddingTop: 8 }}>
                <MarkdownRenderer content={plan} />
              </div>
            </details>
          )}
          <div className="flex-1 min-h-0" style={{ display: "flex", flexDirection: "column" }}>
            <ChatView />
          </div>
        </div>
      )}
    </div>
  );
}

// ── Sub-components ──────────────────────────────────────

function PlanPane({ plan, source }: { readonly plan: string; readonly source: Source }) {
  return (
    <aside aria-label="Plan" style={{ background: color("surface"), overflow: "auto", padding: 16, display: "flex", flexDirection: "column", gap: 8, minHeight: 0 }}>
      {plan ? <MarkdownRenderer content={plan} /> : (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, color: "var(--color-text-muted)", fontSize: 12 }}>
          <strong style={{ color: "var(--color-text-secondary)", fontSize: 13 }}>No plan loaded</strong>
          <span>Once the runtime sets a plan (via planning-with-files or the built-in planner agent), it appears here read-only. Drop a task_plan.md in the working directory to seed one manually.</span>
          <span style={{ marginTop: 6, fontSize: 10, color: "var(--color-text-dim)" }}>source: {source}</span>
        </div>
      )}
    </aside>
  );
}

function ToggleGroup({ layout, onChange }: { readonly layout: Layout; readonly onChange: (next: Layout) => void }) {
  return (
    <div role="group" aria-label="Pane layout" style={{ display: "inline-flex", borderRadius: "var(--radius-md)", border: "1px solid var(--border-subtle)", overflow: "hidden" }}>
      <ToggleButton active={layout === "split"} onClick={() => onChange("split")}>Split</ToggleButton>
      <ToggleButton active={layout === "merged"} onClick={() => onChange("merged")}>Merged</ToggleButton>
    </div>
  );
}

function ToggleButton({ children, active, onClick }: { readonly children: React.ReactNode; readonly active: boolean; readonly onClick: () => void }) {
  return (
    <button onClick={onClick} aria-pressed={active}
      style={{ fontSize: 11, fontWeight: 600, padding: "6px 12px",
        background: active ? "rgba(10,132,255,0.18)" : "transparent",
        color: active ? "#0a84ff" : "var(--color-text-secondary)",
        border: "none", cursor: "pointer", minHeight: 30 }}>
      {children}
    </button>
  );
}

function ghostButton(disabled: boolean): React.CSSProperties {
  return { fontSize: 11, padding: "6px 10px", borderRadius: "var(--radius-md)", border: "1px solid rgba(255,255,255,0.08)", background: "transparent", color: "var(--color-text-secondary)", cursor: disabled ? "wait" : "pointer", minHeight: 30 };
}
