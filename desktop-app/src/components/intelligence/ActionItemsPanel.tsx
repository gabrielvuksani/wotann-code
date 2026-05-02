/**
 * Action Items Panel — Desktop surface for the daemon's
 * `intelligence.extractActionItems` RPC (Fellow / Granola pattern port).
 *
 * The user pastes a transcript, optionally toggles "use LLM", and runs
 * the heuristic + (optional) LLM extractor. Results render as a small
 * structured table — `{action, owner?, due?, confidence}`. When the RPC
 * isn't reachable we surface an HONEST stub message (V9 quality bar #5).
 *
 * Reachable via AppShell route `view = "action-items"` — wired from the
 * command palette and `useStore.setView("action-items")`.
 */

import { useCallback, useState } from "react";
import { rpc, Card } from "./intelligenceUtils";
import { color } from "../../design/tokens.generated";

// ── Domain types ───────────────────────────────────────

interface ActionItem {
  readonly action: string;
  readonly owner: string | null;
  readonly due: string | null;
  readonly confidence: number;
}

interface ExtractEnvelope {
  readonly ok: boolean;
  readonly items?: readonly ActionItem[];
  readonly usedLlm?: boolean;
  readonly llmRequested?: boolean;
}

type Status = "idle" | "running" | "succeeded" | "stub" | "failed";

interface ExtractState {
  readonly status: Status;
  readonly items: readonly ActionItem[];
  readonly usedLlm: boolean;
  readonly llmRequested: boolean;
  readonly errorMessage: string | null;
}

// JSON-RPC method-not-found code per spec.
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

function isExtractEnvelope(value: unknown): value is ExtractEnvelope {
  return (
    typeof value === "object" &&
    value !== null &&
    "ok" in value &&
    typeof (value as { ok: unknown }).ok === "boolean"
  );
}

function confidencePill(confidence: number): { readonly bg: string; readonly fg: string; readonly label: string } {
  if (confidence >= 0.7) {
    return { bg: "rgba(52,199,89,0.18)", fg: "#34c759", label: `${(confidence * 100).toFixed(0)}%` };
  }
  if (confidence >= 0.5) {
    return { bg: "rgba(255,159,10,0.18)", fg: "#ff9f0a", label: `${(confidence * 100).toFixed(0)}%` };
  }
  return { bg: "rgba(255,255,255,0.08)", fg: "var(--color-text-muted)", label: `${(confidence * 100).toFixed(0)}%` };
}

// ── Main component ─────────────────────────────────────

export function ActionItemsPanel() {
  const [transcript, setTranscript] = useState<string>("");
  const [useLlm, setUseLlm] = useState<boolean>(false);
  const [state, setState] = useState<ExtractState>({
    status: "idle",
    items: [],
    usedLlm: false,
    llmRequested: false,
    errorMessage: null,
  });

  const run = useCallback(async () => {
    if (transcript.trim().length === 0) {
      setState({
        status: "failed",
        items: [],
        usedLlm: false,
        llmRequested: false,
        errorMessage: "Paste a transcript before extracting action items.",
      });
      return;
    }
    setState((prev) => ({ ...prev, status: "running", errorMessage: null }));
    try {
      const raw = await rpc("intelligence.extractActionItems", {
        transcript,
        llm: useLlm,
      });
      if (!isExtractEnvelope(raw) || !raw.ok) {
        setState({
          status: "failed",
          items: [],
          usedLlm: false,
          llmRequested: useLlm,
          errorMessage: "RPC returned an unexpected shape.",
        });
        return;
      }
      setState({
        status: "succeeded",
        items: raw.items ?? [],
        usedLlm: raw.usedLlm === true,
        llmRequested: raw.llmRequested === true,
        errorMessage: null,
      });
    } catch (err) {
      const stub = isMethodNotFound(err);
      const msg = err instanceof Error ? err.message : String(err);
      setState({
        status: stub ? "stub" : "failed",
        items: [],
        usedLlm: false,
        llmRequested: useLlm,
        errorMessage: stub
          ? "RPC not available — start the daemon with `wotann start`, or call from the CLI."
          : msg,
      });
    }
  }, [transcript, useLlm]);

  return (
    <div
      className="flex-1 flex flex-col h-full overflow-hidden"
      role="region"
      aria-label="Action items panel"
    >
      <header
        style={{
          padding: "12px 24px",
          borderBottom: "1px solid rgba(255,255,255,0.08)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <div>
          <h2
            style={{
              fontSize: 17,
              fontWeight: 600,
              color: "var(--color-text-primary)",
              margin: 0,
              letterSpacing: "-0.01em",
            }}
          >
            Action Items
          </h2>
          <p style={{ fontSize: 12, color: "var(--color-text-muted)", margin: "2px 0 0" }}>
            Extract action items from a transcript — heuristic by default,
            with optional LLM enhancement.
          </p>
        </div>
      </header>

      <div
        className="flex-1 overflow-auto"
        style={{ padding: "16px 24px", display: "flex", flexDirection: "column", gap: 12 }}
      >
        <Card title="Transcript">
          <textarea
            value={transcript}
            onChange={(e) => setTranscript(e.target.value)}
            placeholder="Paste the meeting transcript or notes here…"
            aria-label="Meeting transcript"
            rows={10}
            style={{
              width: "100%",
              fontSize: 12,
              fontFamily: "var(--font-mono, monospace)",
              padding: 8,
              border: "1px solid var(--border-subtle)",
              borderRadius: "var(--radius-md)",
              background: color("background"),
              color: "var(--color-text-primary)",
              resize: "vertical",
              minHeight: 120,
            }}
          />
          <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
            <label
              style={{ fontSize: 12, color: "var(--color-text-muted)", display: "flex", alignItems: "center", gap: 6 }}
            >
              <input
                type="checkbox"
                checked={useLlm}
                onChange={(e) => setUseLlm(e.target.checked)}
                aria-label="Use LLM enhancement"
              />
              Use LLM enhancement
            </label>
            <button
              onClick={() => void run()}
              disabled={state.status === "running"}
              aria-label="Extract action items"
              style={{
                fontSize: 13,
                padding: "10px 18px",
                borderRadius: "var(--radius-md)",
                border: "none",
                background: state.status === "running" ? color("border") : color("accent"),
                color: state.status === "running" ? "var(--color-text-dim)" : "#fff",
                cursor: state.status === "running" ? "not-allowed" : "pointer",
                fontWeight: 600,
                minHeight: 38,
              }}
            >
              {state.status === "running" ? "Extracting..." : "Extract action items"}
            </button>
          </div>
        </Card>

        <Card title={`Items (${state.items.length})`}>
          {state.status === "idle" && (
            <p style={{ fontSize: 12, color: "var(--color-text-muted)", margin: 0 }}>
              No items yet. Paste a transcript and press Extract.
            </p>
          )}
          {state.status === "stub" && state.errorMessage && (
            <StubMessage message={state.errorMessage} />
          )}
          {state.status === "failed" && state.errorMessage && (
            <p style={{ fontSize: 12, color: "var(--color-error, #ff453a)", margin: 0 }}>
              {state.errorMessage}
            </p>
          )}
          {state.status === "succeeded" && (
            <>
              {state.llmRequested && !state.usedLlm && (
                <p style={{ fontSize: 11, color: "var(--color-text-muted)", margin: "0 0 6px" }}>
                  LLM enhancement requested but not available — heuristics only
                  (honest stub).
                </p>
              )}
              {state.items.length === 0 ? (
                <p style={{ fontSize: 12, color: "var(--color-text-muted)", margin: 0 }}>
                  No action items detected.
                </p>
              ) : (
                <ItemsTable items={state.items} />
              )}
            </>
          )}
        </Card>
      </div>
    </div>
  );
}

// ── Sub-components ─────────────────────────────────────

function ItemsTable({ items }: { readonly items: readonly ActionItem[] }) {
  return (
    <div role="table" aria-label="Extracted action items">
      <div
        role="row"
        style={{
          display: "grid",
          gridTemplateColumns: "minmax(0, 3fr) minmax(0, 1fr) minmax(0, 1fr) 60px",
          gap: 8,
          fontSize: 11,
          fontWeight: 600,
          color: "var(--color-text-muted)",
          padding: "4px 6px",
          borderBottom: "1px solid var(--border-subtle)",
        }}
      >
        <div role="columnheader">Action</div>
        <div role="columnheader">Owner</div>
        <div role="columnheader">Due</div>
        <div role="columnheader">Conf.</div>
      </div>
      {items.map((item, index) => {
        const pill = confidencePill(item.confidence);
        return (
          <div
            key={`${item.action}-${index}`}
            role="row"
            style={{
              display: "grid",
              gridTemplateColumns: "minmax(0, 3fr) minmax(0, 1fr) minmax(0, 1fr) 60px",
              gap: 8,
              fontSize: 12,
              padding: "6px",
              borderBottom: "1px solid var(--border-subtle)",
              alignItems: "center",
            }}
          >
            <div role="cell" style={{ color: "var(--color-text-primary)" }}>
              {item.action}
            </div>
            <div role="cell" style={{ color: "var(--color-text-muted)" }}>
              {item.owner ?? "—"}
            </div>
            <div role="cell" style={{ color: "var(--color-text-muted)" }}>
              {item.due ?? "—"}
            </div>
            <div role="cell">
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 600,
                  padding: "2px 6px",
                  borderRadius: 4,
                  background: pill.bg,
                  color: pill.fg,
                }}
              >
                {pill.label}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function StubMessage({ message }: { readonly message: string }) {
  return (
    <div
      style={{
        fontSize: 12,
        padding: 8,
        border: "1px dashed var(--border-subtle)",
        borderRadius: "var(--radius-md)",
        color: "var(--color-text-muted)",
      }}
    >
      {message}
    </div>
  );
}
