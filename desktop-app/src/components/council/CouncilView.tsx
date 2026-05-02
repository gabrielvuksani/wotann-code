/**
 * Council Deliberation View — D2.
 *
 * Multiple models review the same task in parallel, then produce a consensus.
 * Wires into the `run_council` Tauri command which routes through KAIROS's
 * `council` RPC. Presentational parts live in CouncilCards.tsx.
 */

import { useState, useCallback, useMemo } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../store";
import { color } from "../../design/tokens.generated";
import { MarkdownRenderer } from "../chat/MarkdownRenderer";
import {
  ModelPicker,
  PromptRow,
  ResponsesGrid,
  ConsensusPane,
  type CouncilEntry,
  type CouncilResult,
} from "./CouncilCards";

/**
 * Parse the council RPC response into a normalized shape. The backend returns
 * a string (markdown) whose structure depends on the KAIROS version — try to
 * extract per-model responses if delimiters are present, otherwise fall back
 * to the whole string as the consensus.
 */
function parseCouncilRaw(raw: string, models: readonly string[]): CouncilResult {
  try {
    const parsed = JSON.parse(raw) as Partial<CouncilResult>;
    if (parsed && Array.isArray(parsed.entries) && typeof parsed.consensus === "string") {
      return { entries: parsed.entries as CouncilEntry[], consensus: parsed.consensus };
    }
  } catch { /* not JSON */ }

  const sections = raw.split(/\n##\s+/).filter(Boolean);
  if (sections.length >= 2) {
    const entries: CouncilEntry[] = [];
    let consensus = "";
    for (const section of sections) {
      const lowered = section.slice(0, 60).toLowerCase();
      if (lowered.includes("consensus") || lowered.includes("summary") || lowered.includes("verdict")) {
        consensus = section.replace(/^[^\n]*\n/, "").trim();
      } else {
        const firstLine = section.split("\n", 1)[0] ?? "";
        const modelMatch = models.find((m) => firstLine.toLowerCase().includes(m.toLowerCase()));
        entries.push({
          model: modelMatch ?? (firstLine.trim() || "model"),
          provider: "",
          response: section.replace(/^[^\n]*\n/, "").trim(),
          status: "done",
        });
      }
    }
    if (entries.length > 0) {
      return { entries, consensus: consensus || raw };
    }
  }

  return {
    entries: models.map((m) => ({
      model: m,
      provider: "",
      response: "",
      status: "done" as const,
    })),
    consensus: raw,
  };
}

export function CouncilView() {
  const providers = useStore((s) => s.providers);
  const engineConnected = useStore((s) => s.engineConnected);
  const [task, setTask] = useState("");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [result, setResult] = useState<CouncilResult | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Architect inline panel state. The architect RPC is a single-model
  // long-form review (vs. council fan-out), so we surface it as a sibling
  // action that opens an inline panel. Keeps Council the one-stop
  // deliberation surface.
  const [architectOpen, setArchitectOpen] = useState(false);
  const [architectPrompt, setArchitectPrompt] = useState("");
  const [architectRunning, setArchitectRunning] = useState(false);
  const [architectResult, setArchitectResult] = useState<string | null>(null);
  const [architectError, setArchitectError] = useState<string | null>(null);

  const allModels = useMemo(() => providers.flatMap((p) =>
    p.models.map((m) => ({ id: m.id, name: m.name, provider: p.name, providerId: p.id })),
  ), [providers]);

  const toggleModel = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const convene = useCallback(async () => {
    if (!task.trim() || selected.size < 2) return;
    setRunning(true);
    setError(null);
    setResult(null);

    const selectedArr = Array.from(selected);
    // Optimistic pending state
    setResult({
      entries: selectedArr.map((id) => ({
        model: id,
        provider: allModels.find((m) => m.id === id)?.provider ?? "",
        response: "",
        status: "pending",
      })),
      consensus: "",
    });

    try {
      const raw = await invoke<string>("run_council", {
        query: task,
        models: selectedArr,
      });
      const parsed = parseCouncilRaw(raw, selectedArr);
      const entries = parsed.entries.map((e) => ({
        ...e,
        provider: e.provider || allModels.find((m) => m.id === e.model || m.name === e.model)?.provider || e.provider,
      }));
      setResult({ entries, consensus: parsed.consensus });
    } catch (err) {
      setError(String(err ?? "Council failed"));
      setResult(null);
    } finally {
      setRunning(false);
    }
  }, [task, selected, allModels]);

  const runArchitect = useCallback(async () => {
    const prompt = architectPrompt.trim();
    if (!prompt) return;
    setArchitectRunning(true);
    setArchitectError(null);
    setArchitectResult(null);
    try {
      const md = await invoke<string>("run_architect", { prompt });
      setArchitectResult(md ?? "");
    } catch (err) {
      setArchitectError(err instanceof Error ? err.message : String(err));
    } finally {
      setArchitectRunning(false);
    }
  }, [architectPrompt]);

  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden" role="region" aria-label="Council deliberation">
      {/* Header */}
      <div style={{ padding: "12px 24px", borderBottom: "1px solid rgba(255,255,255,0.08)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <div>
          <h2 style={{ fontSize: 17, fontWeight: 600, color: "var(--color-text-primary)", margin: 0, letterSpacing: "-0.01em" }}>
            Council
          </h2>
          <p style={{ fontSize: 12, color: "var(--color-text-muted)", margin: "2px 0 0" }}>
            Multiple models deliberate the same task and produce a consensus
          </p>
        </div>
        <button
          onClick={() => setArchitectOpen((v) => !v)}
          aria-expanded={architectOpen}
          aria-label="Toggle architect panel"
          style={{
            minHeight: 36, padding: "0 14px", borderRadius: 8,
            border: `1px solid ${architectOpen ? color("accent") : "rgba(255,255,255,0.12)"}`,
            background: architectOpen ? "rgba(10,132,255,0.15)" : "transparent",
            color: architectOpen ? color("accent") : "var(--color-text-secondary)",
            fontSize: 12, fontWeight: 600, cursor: "pointer",
          }}
        >
          {architectOpen ? "Close Architect" : "Architect"}
        </button>
      </div>

      {architectOpen && (
        <ArchitectPanel
          prompt={architectPrompt}
          setPrompt={setArchitectPrompt}
          running={architectRunning}
          result={architectResult}
          error={architectError}
          onRun={() => void runArchitect()}
        />
      )}

      <ModelPicker
        models={allModels}
        selected={selected}
        onToggle={toggleModel}
        engineConnected={engineConnected}
      />

      <PromptRow
        task={task}
        setTask={setTask}
        selectedCount={selected.size}
        running={running}
        onConvene={convene}
      />

      {/* Error banner */}
      {error && (
        <div
          role="alert"
          style={{
            padding: "10px 24px",
            fontSize: 12,
            background: "rgba(255,69,58,0.08)",
            color: color("error"),
            borderBottom: "1px solid rgba(255,69,58,0.2)",
          }}
        >
          {error}
        </div>
      )}

      {/* Responses + consensus */}
      <div className="flex-1 flex flex-col min-h-0">
        <div className="flex-1 overflow-auto" style={{ padding: "16px 24px" }}>
          {!result ? (
            <div className="flex items-center justify-center h-full">
              <p style={{ fontSize: 13, color: "var(--color-text-muted)" }}>
                Pick models, enter a task, and convene the council.
              </p>
            </div>
          ) : (
            <ResponsesGrid entries={result.entries} />
          )}
        </div>
        {result?.consensus && <ConsensusPane consensus={result.consensus} />}
      </div>
    </div>
  );
}

/**
 * Inline panel for the architect RPC. Shows a prompt textarea + Run
 * button and renders the markdown response inline. Errors fall through
 * visibly so the user can tell whether the daemon is reachable.
 */
function ArchitectPanel({
  prompt, setPrompt, running, result, error, onRun,
}: {
  readonly prompt: string;
  readonly setPrompt: (v: string) => void;
  readonly running: boolean;
  readonly result: string | null;
  readonly error: string | null;
  readonly onRun: () => void;
}) {
  const disabled = !prompt.trim() || running;
  return (
    <section
      aria-label="Architect"
      style={{
        padding: "12px 24px", borderBottom: "1px solid rgba(255,255,255,0.08)",
        background: "rgba(10,132,255,0.04)", display: "flex", flexDirection: "column", gap: 10,
      }}
    >
      <div style={{ fontSize: 11, fontWeight: 600, color: "var(--color-text-dim)", textTransform: "uppercase", letterSpacing: "0.06em" }}>
        Architect — single-model architectural design
      </div>
      <div className="flex gap-2">
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Describe the system or change to architect..."
          rows={2}
          aria-label="Architect prompt"
          style={{
            flex: 1, background: color("surface"),
            border: "1px solid rgba(255,255,255,0.08)", borderRadius: 8,
            padding: "8px 10px", fontSize: 13,
            color: "var(--color-text-primary)", outline: "none",
            resize: "vertical", fontFamily: "var(--font-sans)",
          }}
        />
        <button
          onClick={onRun}
          disabled={disabled}
          aria-label="Run architect"
          style={{
            minHeight: 36, padding: "0 16px", borderRadius: 8, border: "none",
            background: disabled ? color("border") : color("accent"),
            color: disabled ? "var(--color-text-dim)" : color("text"),
            fontSize: 13, fontWeight: 600,
            cursor: disabled ? "not-allowed" : "pointer", whiteSpace: "nowrap",
          }}
        >
          {running ? "Running..." : "Run"}
        </button>
      </div>
      {error && (
        <div
          role="alert"
          style={{
            padding: 8, background: "rgba(255,69,58,0.08)",
            border: "1px solid rgba(255,69,58,0.3)", borderRadius: 6,
            color: color("error"), fontSize: 12,
          }}
        >
          architect RPC failed: {error}
        </div>
      )}
      {result !== null && result !== "" && (
        <div
          style={{
            padding: 12, background: color("background"),
            border: "1px solid rgba(255,255,255,0.08)", borderRadius: 8,
            maxHeight: 320, overflow: "auto",
          }}
        >
          <MarkdownRenderer content={result} />
        </div>
      )}
    </section>
  );
}
