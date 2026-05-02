/**
 * Multi-Provider Chat — Task 7.
 *
 * One prompt → N providers → side-by-side responses via the daemon's
 * `council` RPC. The daemon runs every selected provider in parallel
 * and returns the synthesis + stats; we render synthesis prominently
 * plus per-provider entries when present.
 */

import { useCallback, useMemo, useState } from "react";
import { useStore } from "../../store";
import { commands } from "../../hooks/useTauriCommand";
import { color } from "../../design/tokens.generated";
import { MarkdownRenderer } from "./MarkdownRenderer";

interface ProviderResponse {
  readonly providerId: string; readonly providerLabel: string;
  readonly text: string; readonly status: "pending" | "done" | "error"; readonly error?: string;
}
interface CouncilResult {
  readonly synthesis: string; readonly chairmanModel?: string;
  readonly memberCount?: number; readonly totalDurationMs?: number;
  readonly entries: readonly ProviderResponse[];
}
interface JsonRpcResponse {
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
}

// ── Result parser ───────────────────────────────────────

function parseCouncilResponse(raw: unknown, providers: readonly string[]): CouncilResult {
  if (!raw || typeof raw !== "object") return { synthesis: "", entries: [] };
  const r = raw as Record<string, unknown>;
  const synthesis = typeof r.synthesis === "string" ? r.synthesis
    : typeof r.consensus === "string" ? r.consensus : "";
  const chairmanModel = typeof r.chairmanModel === "string" ? r.chairmanModel : undefined;
  const memberCount = typeof r.memberCount === "number" ? r.memberCount : undefined;
  const totalDurationMs = typeof r.totalDurationMs === "number" ? r.totalDurationMs : undefined;
  const entries = Array.isArray(r.entries)
    ? r.entries.flatMap((e): ProviderResponse[] => {
        if (!e || typeof e !== "object") return [];
        const obj = e as Record<string, unknown>;
        const providerId = typeof obj.provider === "string" ? obj.provider
          : typeof obj.model === "string" ? obj.model : "unknown";
        const text = typeof obj.response === "string" ? obj.response
          : typeof obj.content === "string" ? obj.content : "";
        return [{ providerId, providerLabel: typeof obj.label === "string" ? obj.label : providerId, text, status: text ? "done" : "pending" }];
      })
    : [];
  // No per-entry breakdown → fan synthesis out to each provider so users see something back.
  if (entries.length === 0 && synthesis) {
    return { synthesis, chairmanModel, memberCount, totalDurationMs,
      entries: providers.map((p) => ({ providerId: p, providerLabel: p, text: synthesis, status: "done" as const })) };
  }
  return { synthesis, chairmanModel, memberCount, totalDurationMs, entries };
}

// ── Main component ──────────────────────────────────────

export function MultiProviderChat() {
  const providers = useStore((s) => s.providers);
  const [prompt, setPrompt] = useState("");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [result, setResult] = useState<CouncilResult | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const enabledProviders = useMemo(
    () => providers.filter((p) => p.enabled),
    [providers],
  );

  const toggleProvider = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const submit = useCallback(async () => {
    const trimmed = prompt.trim();
    if (!trimmed || selected.size < 1) return;
    const providerList = Array.from(selected);
    setRunning(true);
    setError(null);
    setResult({
      synthesis: "",
      entries: providerList.map((p) => ({
        providerId: p,
        providerLabel: enabledProviders.find((x) => x.id === p)?.name ?? p,
        text: "", status: "pending",
      })),
    });
    try {
      const raw = await commands.sendMessage(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "council",
          params: { query: trimmed, providers: providerList },
          id: Date.now(),
        }),
      );
      if (!raw) throw new Error("empty response");
      const parsed = JSON.parse(raw) as JsonRpcResponse;
      if (parsed.error) throw new Error(parsed.error.message);
      const next = parseCouncilResponse(parsed.result, providerList);
      // Decorate entries with the human-friendly provider name from
      // the store so the side-by-side header reads naturally.
      const decorated: ProviderResponse[] = next.entries.map((e) => ({
        ...e,
        providerLabel: enabledProviders.find((p) => p.id === e.providerId)?.name ?? e.providerLabel,
      }));
      setResult({ ...next, entries: decorated });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setResult(null);
    } finally {
      setRunning(false);
    }
  }, [prompt, selected, enabledProviders]);

  const submitDisabled = !prompt.trim() || selected.size < 1 || running;
  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden" role="region" aria-label="Multi-provider chat">
      <header style={{ padding: "12px 24px", borderBottom: "1px solid rgba(255,255,255,0.08)", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div>
          <h2 style={{ fontSize: 17, fontWeight: 600, color: "var(--color-text-primary)", margin: 0 }}>Multi-Provider Chat</h2>
          <p style={{ fontSize: 12, color: "var(--color-text-muted)", margin: "2px 0 0" }}>One prompt, every provider you pick — answers side-by-side</p>
        </div>
      </header>
      {error && <div role="alert" style={{ padding: "8px 24px", background: "rgba(255,69,58,0.08)", color: "#ff453a", fontSize: 12, borderBottom: "1px solid rgba(255,69,58,0.2)" }}>{error}</div>}
      <section aria-label="Provider selector" style={{ padding: "12px 24px", borderBottom: "1px solid var(--border-subtle)" }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          {enabledProviders.length === 0 ? (
            <span style={{ fontSize: 12, color: "var(--color-text-muted)" }}>No providers configured. Add a provider in Settings to fan out a prompt.</span>
          ) : enabledProviders.map((p) => {
            const isSelected = selected.has(p.id);
            return (
              <button key={p.id} onClick={() => toggleProvider(p.id)} aria-pressed={isSelected}
                style={{ fontSize: 12, padding: "6px 10px", borderRadius: 999,
                  border: `1px solid ${isSelected ? color("accent") : "rgba(255,255,255,0.12)"}`,
                  background: isSelected ? "rgba(10,132,255,0.18)" : "transparent",
                  color: isSelected ? "#0a84ff" : "var(--color-text-secondary)", cursor: "pointer", minHeight: 30 }}>
                {p.name}
              </button>
            );
          })}
        </div>
      </section>
      <section aria-label="Prompt" style={{ padding: "12px 24px", borderBottom: "1px solid var(--border-subtle)", display: "flex", gap: 10 }}>
        <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={2}
          placeholder="What should every selected provider answer?" aria-label="Prompt" disabled={running}
          style={{ flex: 1, fontSize: 13, padding: "8px 10px", background: color("surface"),
            border: "1px solid rgba(255,255,255,0.08)", borderRadius: 8, color: "var(--color-text-primary)",
            outline: "none", resize: "vertical", fontFamily: "var(--font-sans)" }} />
        <button onClick={() => void submit()} disabled={submitDisabled} aria-label="Send to selected providers"
          style={{ minHeight: 36, padding: "0 18px", borderRadius: 8, border: "none",
            background: submitDisabled ? color("border") : color("accent"),
            color: submitDisabled ? "var(--color-text-dim)" : "#fff",
            fontSize: 13, fontWeight: 600, whiteSpace: "nowrap", cursor: running ? "wait" : "pointer" }}>
          {running ? "Running..." : `Send to ${Math.max(selected.size, 0)}`}
        </button>
      </section>
      <div className="flex-1 overflow-auto" style={{ padding: "16px 24px" }}>
        {!result ? <p style={{ fontSize: 13, color: "var(--color-text-muted)" }}>Pick providers above, type a prompt, and submit to compare answers.</p>
          : <ResponsesGrid result={result} />}
      </div>
    </div>
  );
}

// ── Sub-components ──────────────────────────────────────

function ResponsesGrid({ result }: { readonly result: CouncilResult }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {result.synthesis && (
        <article aria-label="Synthesis" style={{ padding: 12, borderRadius: 10, border: "1px solid rgba(10,132,255,0.3)", background: "rgba(10,132,255,0.06)" }}>
          <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: "0.04em", textTransform: "uppercase", color: "#0a84ff", marginBottom: 6 }}>Synthesis</div>
          <MarkdownRenderer content={result.synthesis} />
        </article>
      )}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 10 }}>
        {result.entries.map((entry) => (
          <article key={entry.providerId} aria-label={`Response from ${entry.providerLabel}`}
            style={{ padding: 12, borderRadius: 10, border: "1px solid var(--border-subtle)", background: color("surface"), minHeight: 140 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: "var(--color-text-primary)" }}>{entry.providerLabel}</span>
              <StatusDot status={entry.status} />
            </div>
            {entry.status === "pending" ? <span style={{ fontSize: 12, color: "var(--color-text-muted)" }}>Waiting…</span>
              : entry.status === "error" ? <span style={{ fontSize: 12, color: "#ff453a" }}>{entry.error ?? "Error"}</span>
              : <MarkdownRenderer content={entry.text || "(empty response)"} />}
          </article>
        ))}
      </div>
    </div>
  );
}

function StatusDot({ status }: { readonly status: ProviderResponse["status"] }) {
  const map: Record<ProviderResponse["status"], { color: string; label: string }> = {
    pending: { color: "#0a84ff", label: "pending" },
    done: { color: "#34c759", label: "done" },
    error: { color: "#ff453a", label: "error" },
  };
  const s = map[status];
  return (
    <span aria-label={s.label} style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 10, color: s.color }}>
      <span style={{ width: 6, height: 6, borderRadius: 999, background: s.color }} />
      {s.label}
    </span>
  );
}
