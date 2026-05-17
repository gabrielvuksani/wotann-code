/**
 * LSPEditorPanel — Desktop mirror of the iOS Editor's LSP surfaces.
 *
 * Why this exists
 * ───────────────
 * The daemon already serves `lsp.symbols`, `lsp.hover`, `lsp.completion`,
 * and `lsp.definition` (see src/daemon/kairos-rpc.ts:4902-4963 / 5008-5092),
 * and iOS Editor uses all four. Desktop had ZERO React consumer until
 * this panel — Agent B's cross-surface audit caught the gap.
 *
 * The panel wraps a plain textarea editor (no Monaco — kept lightweight
 * for the parity-first pass) and routes user interactions to the four
 * LSP RPCs:
 *   - File open / refresh -> `lsp.symbols`(name=basename) populates
 *     a workspace-symbol sidebar.
 *   - Cursor stop (debounced 350 ms) -> `lsp.hover` shows the type
 *     popover under the caret.
 *   - Ctrl+Space -> `lsp.completion` lists candidates (notes line
 *     surfaced when the daemon stub returns empty items).
 *   - Cmd-click / Ctrl-click on an identifier -> `lsp.definition`
 *     prints the resolved location into the results panel.
 *
 * Visual language matches `desktop-app/src/components/integrations/SkillsTab.tsx`
 * — inline `style={{}}` blocks, no Tailwind. Per-mount state (QB#7).
 *
 * Quality bars
 *   - QB#1 immutability: results stored as readonly arrays, never mutated.
 *   - QB#6 honest fallback: every RPC failure renders a structured
 *     error chip, never a silent empty state.
 *   - QB#7 per-mount: no module-globals; useState owns every piece.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from "react";
import {
  lspCompletion,
  lspDefinition,
  lspHover,
  lspSymbols,
  type LspCompletionItem,
  type LspCompletionResult,
  type LspDefinitionLocation,
  type LspHoverInfo,
  type LspSymbol,
  type RpcOutcome,
} from "../../lib/rpc/lsp";

// ── Pure helpers (exported for tests) ───────────────────────────────────────

/**
 * Compute the (line, character) cursor position from a textarea's
 * `selectionStart`. Used by the panel to translate textarea events
 * into LSP position params without needing a real editor.
 */
export function cursorPosition(
  text: string,
  selectionStart: number,
): { readonly line: number; readonly character: number } {
  if (typeof text !== "string" || typeof selectionStart !== "number") {
    return { line: 0, character: 0 };
  }
  const clamped = Math.max(0, Math.min(selectionStart, text.length));
  let line = 0;
  let character = 0;
  for (let i = 0; i < clamped; i++) {
    if (text.charCodeAt(i) === 10 /* \n */) {
      line++;
      character = 0;
    } else {
      character++;
    }
  }
  return { line, character };
}

/**
 * Extract the identifier under the cursor (used by Cmd-click ->
 * definition lookup). Identifiers match /\w+/.
 */
export function identifierAt(
  text: string,
  offset: number,
): { readonly identifier: string; readonly start: number; readonly end: number } | null {
  if (typeof text !== "string" || typeof offset !== "number") return null;
  if (offset < 0 || offset > text.length) return null;
  const isIdChar = (c: number): boolean =>
    (c >= 0x61 && c <= 0x7a) || // a-z
    (c >= 0x41 && c <= 0x5a) || // A-Z
    (c >= 0x30 && c <= 0x39) || // 0-9
    c === 0x5f; // _
  let start = offset;
  while (start > 0 && isIdChar(text.charCodeAt(start - 1))) start--;
  let end = offset;
  while (end < text.length && isIdChar(text.charCodeAt(end))) end++;
  if (start === end) return null;
  return { identifier: text.slice(start, end), start, end };
}

/**
 * Format an LSP hover result for the popover. Returns a structured
 * text payload so tests can assert without rendering.
 */
export function formatHover(info: LspHoverInfo | null): string {
  if (info === null) return "No hover info";
  const parts: string[] = [];
  if (info.kind) parts.push(`[${info.kind}]`);
  if (info.typeText) parts.push(info.typeText);
  if (info.contents) parts.push(info.contents);
  return parts.length === 0 ? "(empty hover)" : parts.join("\n");
}

/**
 * Format the `notes` field from `lsp.completion` into a status line
 * the UI can render when items is empty. Honest fallback (QB#6) —
 * "no items" is qualitatively different from "notes explain why".
 */
export function formatCompletionStatus(result: LspCompletionResult): string {
  if (result.items.length > 0) {
    return `${result.items.length} completion${result.items.length === 1 ? "" : "s"}`;
  }
  if (result.notes.length > 0) {
    return `0 completions — ${result.notes}`;
  }
  return "0 completions";
}

// ── Component types ─────────────────────────────────────────────────────────

interface ErrorChip {
  readonly kind: "error";
  readonly message: string;
}

interface ResultsBlock {
  readonly symbols: readonly LspSymbol[] | ErrorChip | null;
  readonly hover: LspHoverInfo | null | ErrorChip;
  readonly completion: LspCompletionResult | null | ErrorChip;
  readonly definition: LspDefinitionLocation | null | ErrorChip;
}

const EMPTY_RESULTS: ResultsBlock = Object.freeze({
  symbols: null,
  hover: null,
  completion: null,
  definition: null,
});

const HOVER_DEBOUNCE_MS = 350;

// ── Component ───────────────────────────────────────────────────────────────

interface LSPEditorPanelProps {
  readonly initialUri?: string;
  readonly initialContent?: string;
}

export function LSPEditorPanel({
  initialUri = "",
  initialContent = "",
}: LSPEditorPanelProps = {}): ReactElement {
  const [uri, setUri] = useState(initialUri);
  const [content, setContent] = useState(initialContent);
  const [results, setResults] = useState<ResultsBlock>(EMPTY_RESULTS);
  const [busy, setBusy] = useState<readonly string[]>([]);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isBusy = useCallback(
    (key: string): boolean => busy.indexOf(key) !== -1,
    [busy],
  );
  const addBusy = useCallback((key: string) => {
    setBusy((prev) => (prev.indexOf(key) === -1 ? [...prev, key] : prev));
  }, []);
  const dropBusy = useCallback((key: string) => {
    setBusy((prev) => prev.filter((k) => k !== key));
  }, []);

  // lsp.symbols — fires when the user clicks "Symbols" (lightweight
  // analog of "file open" without ambient file watchers).
  const runSymbols = useCallback(async () => {
    const name = uri.trim();
    if (name.length === 0) {
      setResults((prev) => ({
        ...prev,
        symbols: { kind: "error", message: "uri required" },
      }));
      return;
    }
    addBusy("symbols");
    const r: RpcOutcome<readonly LspSymbol[]> = await lspSymbols(name);
    dropBusy("symbols");
    setResults((prev) => ({
      ...prev,
      symbols: r.ok ? r.value : { kind: "error", message: r.error },
    }));
  }, [uri, addBusy, dropBusy]);

  // lsp.hover — debounced 350 ms after the cursor stops moving.
  const scheduleHover = useCallback(
    (textareaEl: HTMLTextAreaElement) => {
      if (hoverTimerRef.current !== null) {
        clearTimeout(hoverTimerRef.current);
      }
      hoverTimerRef.current = setTimeout(async () => {
        const u = uri.trim();
        if (u.length === 0) return;
        const { line, character } = cursorPosition(
          textareaEl.value,
          textareaEl.selectionStart,
        );
        addBusy("hover");
        const r = await lspHover(u, line, character);
        dropBusy("hover");
        setResults((prev) => ({
          ...prev,
          hover: r.ok ? r.value : { kind: "error", message: r.error },
        }));
      }, HOVER_DEBOUNCE_MS);
    },
    [uri, addBusy, dropBusy],
  );

  // lsp.completion — fires on Ctrl+Space.
  const runCompletion = useCallback(
    async (textareaEl: HTMLTextAreaElement) => {
      const u = uri.trim();
      if (u.length === 0) {
        setResults((prev) => ({
          ...prev,
          completion: { kind: "error", message: "uri required" },
        }));
        return;
      }
      const { line, character } = cursorPosition(
        textareaEl.value,
        textareaEl.selectionStart,
      );
      addBusy("completion");
      const r = await lspCompletion(u, line, character);
      dropBusy("completion");
      setResults((prev) => ({
        ...prev,
        completion: r.ok ? r.value : { kind: "error", message: r.error },
      }));
    },
    [uri, addBusy, dropBusy],
  );

  // lsp.definition — fires on Cmd/Ctrl-click.
  const runDefinition = useCallback(
    async (textareaEl: HTMLTextAreaElement, offset: number) => {
      const u = uri.trim();
      if (u.length === 0) {
        setResults((prev) => ({
          ...prev,
          definition: { kind: "error", message: "uri required" },
        }));
        return;
      }
      const ident = identifierAt(textareaEl.value, offset);
      if (ident === null) {
        setResults((prev) => ({
          ...prev,
          definition: { kind: "error", message: "no identifier under cursor" },
        }));
        return;
      }
      const { line, character } = cursorPosition(textareaEl.value, ident.start);
      addBusy("definition");
      const r = await lspDefinition(u, line, character);
      dropBusy("definition");
      setResults((prev) => ({
        ...prev,
        definition: r.ok ? r.value : { kind: "error", message: r.error },
      }));
    },
    [uri, addBusy, dropBusy],
  );

  // Clear hover timer on unmount.
  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) clearTimeout(hoverTimerRef.current);
    };
  }, []);

  return (
    <div
      style={{
        height: "100%",
        display: "flex",
        flexDirection: "column",
        background: "rgba(20, 20, 24, 0.95)",
        color: "rgba(255, 255, 255, 0.92)",
        fontFamily: "ui-sans-serif, -apple-system, BlinkMacSystemFont, sans-serif",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          padding: "12px 16px",
          borderBottom: "1px solid rgba(255,255,255,0.08)",
          gap: 8,
        }}
      >
        <strong style={{ fontSize: 13 }}>LSP Editor</strong>
        <input
          type="text"
          value={uri}
          onChange={(e) => setUri(e.target.value)}
          placeholder="file path or symbol name"
          style={{
            flex: 1,
            padding: "6px 10px",
            fontSize: 12,
            background: "rgba(255,255,255,0.04)",
            border: "1px solid rgba(255,255,255,0.08)",
            borderRadius: 6,
            color: "inherit",
            outline: "none",
          }}
        />
        <button
          onClick={() => void runSymbols()}
          disabled={isBusy("symbols")}
          style={buttonStyle(isBusy("symbols"))}
        >
          {isBusy("symbols") ? "…" : "Symbols"}
        </button>
      </div>

      <div style={{ display: "flex", flex: 1, overflow: "hidden" }}>
        <div style={{ flex: 1, display: "flex", flexDirection: "column" }}>
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            onKeyUp={(e) => {
              // Cursor moved — schedule hover.
              if (e.currentTarget instanceof HTMLTextAreaElement) {
                scheduleHover(e.currentTarget);
              }
            }}
            onKeyDown={(e) => {
              // Ctrl+Space -> completion. Don't preventDefault on the
              // Tauri webview; users may also want native autofill.
              if (e.ctrlKey && e.code === "Space") {
                e.preventDefault();
                if (e.currentTarget instanceof HTMLTextAreaElement) {
                  void runCompletion(e.currentTarget);
                }
              }
            }}
            onClick={(e) => {
              // Cmd-click / Ctrl-click -> definition.
              if (e.metaKey || e.ctrlKey) {
                if (e.currentTarget instanceof HTMLTextAreaElement) {
                  void runDefinition(
                    e.currentTarget,
                    e.currentTarget.selectionStart,
                  );
                }
              }
            }}
            placeholder="Type or paste code… cursor stops fire lsp.hover, Ctrl+Space fires lsp.completion, Cmd-click fires lsp.definition."
            style={{
              flex: 1,
              padding: 12,
              fontSize: 13,
              fontFamily:
                "ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
              background: "rgba(0,0,0,0.25)",
              border: "none",
              color: "inherit",
              outline: "none",
              resize: "none",
            }}
            spellCheck={false}
          />
        </div>
        <ResultsPane results={results} />
      </div>
    </div>
  );
}

// ── Visual helpers ──────────────────────────────────────────────────────────

function buttonStyle(disabled: boolean): React.CSSProperties {
  return {
    padding: "6px 12px",
    fontSize: 12,
    fontWeight: 600,
    borderRadius: 6,
    border: "1px solid rgba(255,255,255,0.12)",
    background: disabled ? "rgba(255,255,255,0.04)" : "rgba(99,102,241,0.18)",
    color: disabled ? "rgba(255,255,255,0.3)" : "rgba(165,180,252,0.95)",
    cursor: disabled ? "not-allowed" : "pointer",
    transition: "background 120ms ease",
  };
}

function ResultsPane({
  results,
}: {
  readonly results: ResultsBlock;
}): ReactElement {
  return (
    <div
      style={{
        width: 320,
        borderLeft: "1px solid rgba(255,255,255,0.08)",
        padding: 12,
        fontSize: 12,
        overflowY: "auto",
      }}
      data-testid="lsp-results-pane"
    >
      <ResultsSection title="Symbols (lsp.symbols)">
        {results.symbols === null ? (
          <Hint>Click Symbols to query daemon</Hint>
        ) : "kind" in (results.symbols as object) &&
          (results.symbols as ErrorChip).kind === "error" ? (
          <ErrorPill message={(results.symbols as ErrorChip).message} />
        ) : (results.symbols as readonly LspSymbol[]).length === 0 ? (
          <Hint>0 matches</Hint>
        ) : (
          <ul style={{ margin: 0, paddingLeft: 16 }}>
            {(results.symbols as readonly LspSymbol[]).map((s, i) => (
              <li key={`${s.uri}-${s.line}-${i}`} style={{ marginBottom: 4 }}>
                <code style={{ color: "rgba(165,180,252,0.9)" }}>{s.name}</code>
                <span style={{ color: "rgba(255,255,255,0.5)" }}>
                  {" "}
                  {s.kind} @ {s.uri}:{s.line + 1}
                </span>
              </li>
            ))}
          </ul>
        )}
      </ResultsSection>

      <ResultsSection title="Hover (lsp.hover)">
        {results.hover === null ? (
          <Hint>Move cursor in editor</Hint>
        ) : isErrorChip(results.hover) ? (
          <ErrorPill message={results.hover.message} />
        ) : (
          <pre
            style={{
              whiteSpace: "pre-wrap",
              margin: 0,
              fontFamily: "ui-monospace, Menlo, monospace",
              fontSize: 11,
              color: "rgba(255,255,255,0.85)",
            }}
          >
            {formatHover(results.hover)}
          </pre>
        )}
      </ResultsSection>

      <ResultsSection title="Completion (lsp.completion)">
        {results.completion === null ? (
          <Hint>Ctrl+Space in editor</Hint>
        ) : isErrorChip(results.completion) ? (
          <ErrorPill message={results.completion.message} />
        ) : (
          <CompletionList result={results.completion} />
        )}
      </ResultsSection>

      <ResultsSection title="Definition (lsp.definition)">
        {results.definition === null ? (
          <Hint>Cmd-click an identifier</Hint>
        ) : isErrorChip(results.definition) ? (
          <ErrorPill message={results.definition.message} />
        ) : (
          <div>
            <code style={{ color: "rgba(165,180,252,0.9)" }}>
              {results.definition.uri}
            </code>
            <span style={{ color: "rgba(255,255,255,0.5)" }}>
              :{results.definition.line + 1}:{results.definition.column + 1}
            </span>
          </div>
        )}
      </ResultsSection>
    </div>
  );
}

function ResultsSection({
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
          marginBottom: 6,
        }}
      >
        {title}
      </div>
      {children}
    </div>
  );
}

function CompletionList({
  result,
}: {
  readonly result: LspCompletionResult;
}): ReactElement {
  return (
    <div>
      <div
        style={{
          fontSize: 11,
          color: "rgba(255,255,255,0.55)",
          marginBottom: 4,
        }}
      >
        {formatCompletionStatus(result)}
      </div>
      {result.items.length > 0 && (
        <ul style={{ margin: 0, paddingLeft: 16 }}>
          {result.items.map((c: LspCompletionItem, i) => (
            <li key={`${c.label}-${i}`}>
              <code style={{ color: "rgba(165,180,252,0.9)" }}>{c.label}</code>
              <span style={{ color: "rgba(255,255,255,0.5)" }}>
                {" "}
                {c.kind}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Hint({ children }: { readonly children: React.ReactNode }): ReactElement {
  return (
    <span style={{ color: "rgba(255,255,255,0.4)", fontStyle: "italic" }}>
      {children}
    </span>
  );
}

function ErrorPill({ message }: { readonly message: string }): ReactElement {
  return (
    <span
      role="alert"
      style={{
        display: "inline-block",
        padding: "3px 8px",
        background: "rgba(239,68,68,0.15)",
        color: "#fca5a5",
        borderRadius: 4,
        fontSize: 11,
      }}
    >
      RPC: {message}
    </span>
  );
}

function isErrorChip(value: unknown): value is ErrorChip {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (value as { kind?: unknown }).kind === "error"
  );
}

// ── Internal helpers exported for tests ─────────────────────────────────────

export const __internal__ = Object.freeze({
  EMPTY_RESULTS,
  HOVER_DEBOUNCE_MS,
  isErrorChip,
});
