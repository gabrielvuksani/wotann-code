/**
 * Code Outline Panel — Desktop surface for the daemon's
 * `intelligence.outlineCode` RPC.
 *
 * Lets the user drop in a source path or pasted code, picks a language,
 * and renders the resulting outline (functions, classes, exports) as a
 * collapsible tree. When the RPC isn't reachable we surface an HONEST
 * stub message rather than fabricating an empty outline — matching the
 * SelfImprovePanel pattern (V9 quality bars: never claim success without
 * evidence).
 *
 * The panel is a route in AppShell.tsx (view = "code-outline"). Reach it
 * via the command palette or `useStore.setView("code-outline")`.
 */

import { useCallback, useMemo, useState } from "react";
import { rpc, Card } from "./intelligenceUtils";
import { color } from "../../design/tokens.generated";

// ── Domain types ───────────────────────────────────────

const SUPPORTED_LANGUAGES = ["ts", "tsx", "js", "jsx", "py", "go"] as const;
type Language = (typeof SUPPORTED_LANGUAGES)[number];

interface OutlineSymbol {
  readonly name: string;
  readonly line: number;
  readonly kind: "function" | "class" | "export" | "method";
}

interface CodeOutline {
  readonly language: Language;
  readonly functions: readonly OutlineSymbol[];
  readonly classes: readonly OutlineSymbol[];
  readonly exports: readonly OutlineSymbol[];
  readonly treeSitterUsed: boolean;
}

interface OutlineEnvelope {
  readonly ok: boolean;
  readonly outline?: CodeOutline;
}

type Status = "idle" | "running" | "succeeded" | "stub" | "failed";

interface OutlineState {
  readonly status: Status;
  readonly outline: CodeOutline | null;
  readonly errorMessage: string | null;
}

// JSON-RPC method-not-found code per spec (mirrors SelfImprovePanel).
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

function isOutlineEnvelope(value: unknown): value is OutlineEnvelope {
  return (
    typeof value === "object" &&
    value !== null &&
    "ok" in value &&
    typeof (value as { ok: unknown }).ok === "boolean"
  );
}

// ── Main component ─────────────────────────────────────

export function CodeOutlinePanel() {
  const [source, setSource] = useState<string>("");
  const [language, setLanguage] = useState<Language>("ts");
  const [state, setState] = useState<OutlineState>({
    status: "idle",
    outline: null,
    errorMessage: null,
  });
  const [showFunctions, setShowFunctions] = useState(true);
  const [showClasses, setShowClasses] = useState(true);
  const [showExports, setShowExports] = useState(true);

  const totalSymbols = useMemo(() => {
    if (!state.outline) return 0;
    return (
      state.outline.functions.length +
      state.outline.classes.length +
      state.outline.exports.length
    );
  }, [state.outline]);

  const run = useCallback(async () => {
    if (source.trim().length === 0) {
      setState({
        status: "failed",
        outline: null,
        errorMessage: "Paste code (or load a file) before generating an outline.",
      });
      return;
    }
    setState({ status: "running", outline: null, errorMessage: null });
    try {
      const raw = await rpc("intelligence.outlineCode", { source, language });
      if (!isOutlineEnvelope(raw) || !raw.ok || !raw.outline) {
        setState({
          status: "failed",
          outline: null,
          errorMessage: "RPC returned an unexpected shape.",
        });
        return;
      }
      setState({ status: "succeeded", outline: raw.outline, errorMessage: null });
    } catch (err) {
      const stub = isMethodNotFound(err);
      const msg = err instanceof Error ? err.message : String(err);
      setState({
        status: stub ? "stub" : "failed",
        outline: null,
        errorMessage: stub
          ? "RPC not available — run `wotann start` to launch the daemon, or use the CLI."
          : msg,
      });
    }
  }, [source, language]);

  return (
    <div
      className="flex-1 flex flex-col h-full overflow-hidden"
      role="region"
      aria-label="Code outline panel"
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
            Code Outline
          </h2>
          <p style={{ fontSize: 12, color: "var(--color-text-muted)", margin: "2px 0 0" }}>
            Structured view of functions, classes, and exports — calls the
            daemon's intelligence.outlineCode RPC.
          </p>
        </div>
      </header>

      <div
        className="flex-1 overflow-auto"
        style={{ padding: "16px 24px", display: "flex", flexDirection: "column", gap: 12 }}
      >
        <Card title="Source">
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <label htmlFor="code-outline-language" style={{ fontSize: 12, color: "var(--color-text-muted)" }}>
              Language
            </label>
            <select
              id="code-outline-language"
              value={language}
              onChange={(e) => setLanguage(e.target.value as Language)}
              style={{
                fontSize: 12,
                padding: "4px 8px",
                borderRadius: "var(--radius-sm)",
                border: "1px solid var(--border-subtle)",
                background: color("background"),
                color: "var(--color-text-primary)",
              }}
            >
              {SUPPORTED_LANGUAGES.map((lang) => (
                <option key={lang} value={lang}>
                  {lang}
                </option>
              ))}
            </select>
          </div>
          <textarea
            value={source}
            onChange={(e) => setSource(e.target.value)}
            placeholder="Paste source code here, or load a file from the editor surface."
            aria-label="Source code"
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
          <button
            onClick={() => void run()}
            disabled={state.status === "running"}
            aria-label="Generate code outline"
            style={{
              alignSelf: "flex-start",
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
            {state.status === "running" ? "Outlining..." : "Generate outline"}
          </button>
        </Card>

        <Card title={`Outline (${totalSymbols} symbols)`}>
          {state.status === "idle" && (
            <p style={{ fontSize: 12, color: "var(--color-text-muted)", margin: 0 }}>
              No outline yet. Paste code, pick a language, and press Generate.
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
          {state.status === "succeeded" && state.outline && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <p style={{ fontSize: 11, color: "var(--color-text-muted)", margin: 0 }}>
                Tree-sitter:{" "}
                <strong>{state.outline.treeSitterUsed ? "yes" : "no (regex fallback)"}</strong>
              </p>
              <SymbolGroup
                label="Functions"
                count={state.outline.functions.length}
                expanded={showFunctions}
                onToggle={() => setShowFunctions((v) => !v)}
                symbols={state.outline.functions}
              />
              <SymbolGroup
                label="Classes"
                count={state.outline.classes.length}
                expanded={showClasses}
                onToggle={() => setShowClasses((v) => !v)}
                symbols={state.outline.classes}
              />
              <SymbolGroup
                label="Exports"
                count={state.outline.exports.length}
                expanded={showExports}
                onToggle={() => setShowExports((v) => !v)}
                symbols={state.outline.exports}
              />
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

// ── Sub-components ─────────────────────────────────────

function SymbolGroup({
  label,
  count,
  expanded,
  onToggle,
  symbols,
}: {
  readonly label: string;
  readonly count: number;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly symbols: readonly OutlineSymbol[];
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <button
        onClick={onToggle}
        aria-expanded={expanded}
        aria-controls={`outline-${label}`}
        style={{
          textAlign: "left",
          fontSize: 12,
          fontWeight: 600,
          color: "var(--color-text-secondary)",
          background: "transparent",
          border: "none",
          padding: "4px 0",
          cursor: "pointer",
          display: "flex",
          alignItems: "center",
          gap: 6,
        }}
      >
        <span aria-hidden="true">{expanded ? "▾" : "▸"}</span>
        <span>
          {label} ({count})
        </span>
      </button>
      {expanded && (
        <ul
          id={`outline-${label}`}
          style={{
            listStyle: "none",
            margin: 0,
            padding: "0 0 0 18px",
            display: "flex",
            flexDirection: "column",
            gap: 2,
          }}
        >
          {symbols.length === 0 ? (
            <li style={{ fontSize: 11, color: "var(--color-text-muted)" }}>(none)</li>
          ) : (
            symbols.map((sym) => (
              <li
                key={`${sym.kind}-${sym.name}-${sym.line}`}
                style={{
                  fontSize: 12,
                  color: "var(--color-text-primary)",
                  fontFamily: "var(--font-mono, monospace)",
                }}
              >
                <span style={{ color: "var(--color-text-muted)" }}>L{sym.line}</span>{" "}
                <span>{sym.name}</span>{" "}
                <span style={{ fontSize: 10, color: "var(--color-text-muted)" }}>
                  ({sym.kind})
                </span>
              </li>
            ))
          )}
        </ul>
      )}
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
