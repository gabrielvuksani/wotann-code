/**
 * Doc Reader Tab — drop a DOCX or XLSX path, see structured output.
 *
 * Round 11: cross-surface parity with iOS DocReader and CLI
 * `wotann doc parse <file>`. Backend uses unzip + raw XML parsing
 * (no NPM deps).
 */

import type React from "react";
import { useCallback, useState } from "react";

import {
  commands,
  type DocxContent,
  type XlsxContent,
} from "../../hooks/useTauriCommand";

const cardStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 8,
  padding: 16,
  borderRadius: 8,
  border: "1px solid var(--border-default)",
  background: "var(--surface-1)",
};

const inputStyle: React.CSSProperties = {
  fontFamily: "inherit",
  fontSize: 13,
  padding: "6px 10px",
  border: "1px solid var(--border-default)",
  borderRadius: 6,
  background: "var(--surface-0)",
  color: "var(--text-primary)",
  width: "100%",
};

const buttonStyle: React.CSSProperties = {
  fontSize: 13,
  padding: "6px 14px",
  borderRadius: 6,
  border: "1px solid var(--border-default)",
  background: "var(--accent-muted)",
  color: "var(--text-primary)",
  cursor: "pointer",
};

type Result = { kind: "docx"; data: DocxContent } | { kind: "xlsx"; data: XlsxContent };

export function DocReaderTab(): React.JSX.Element {
  const [path, setPath] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const onParse = useCallback(async () => {
    if (!path.trim()) {
      setError("Path is required.");
      return;
    }
    setError(null);
    setResult(null);
    setBusy(true);
    try {
      const lower = path.trim().toLowerCase();
      if (lower.endsWith(".docx")) {
        const r = await commands.docParseDocx(path.trim());
        setResult({ kind: "docx", data: r });
      } else if (lower.endsWith(".xlsx")) {
        const r = await commands.docParseXlsx(path.trim());
        setResult({ kind: "xlsx", data: r });
      } else {
        setError("Path must end with .docx or .xlsx");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [path]);

  return (
    <div style={cardStyle}>
      <div>
        <label style={{ fontSize: 12, color: "var(--text-secondary)" }}>
          Absolute path to a .docx or .xlsx file
        </label>
        <input
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder="/path/to/document.docx"
          style={inputStyle}
        />
      </div>
      <button type="button" onClick={onParse} disabled={busy} style={{ ...buttonStyle, opacity: busy ? 0.6 : 1 }}>
        {busy ? "Parsing…" : "Parse document"}
      </button>
      {error && (
        <pre style={{ background: "var(--color-warning-muted)", color: "var(--color-warning)", padding: 8, borderRadius: 6, fontSize: 12 }}>
          {error}
        </pre>
      )}
      {result?.kind === "docx" && <DocxPreview data={result.data} />}
      {result?.kind === "xlsx" && <XlsxPreview data={result.data} />}
    </div>
  );
}

function MetaRow({ label, value }: { readonly label: string; readonly value: string }): React.JSX.Element | null {
  if (!value) return null;
  return (
    <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
      <strong>{label}:</strong> {value}
    </span>
  );
}

function DocxPreview({ data }: { readonly data: DocxContent }): React.JSX.Element {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap", padding: 8, background: "var(--surface-0)", borderRadius: 6 }}>
        <MetaRow label="title" value={data.metadata.title} />
        <MetaRow label="author" value={data.metadata.author} />
        <MetaRow label="paragraphs" value={String(data.paragraphCount)} />
        <MetaRow label="size" value={`${data.metadata.fileSizeBytes} B`} />
        {data.metadata.truncated && (
          <span style={{ fontSize: 12, color: "var(--color-warning)" }}>
            <strong>truncated</strong>
          </span>
        )}
      </div>
      {data.headings.length > 0 && (
        <div>
          <h4 style={{ fontSize: 13, margin: "8px 0 4px" }}>Headings</h4>
          <ul style={{ margin: 0, paddingLeft: 16, fontSize: 12 }}>
            {data.headings.slice(0, 20).map((h, i) => (
              <li key={i} style={{ paddingLeft: (h.level - 1) * 8 }}>
                <span style={{ color: "var(--text-secondary)" }}>{"#".repeat(h.level)}</span> {h.text}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div>
        <h4 style={{ fontSize: 13, margin: "8px 0 4px" }}>Text</h4>
        <pre style={{ background: "var(--surface-0)", padding: 12, borderRadius: 6, fontSize: 12, whiteSpace: "pre-wrap", maxHeight: 400, overflow: "auto" }}>
          {data.text}
        </pre>
      </div>
    </div>
  );
}

function XlsxPreview({ data }: { readonly data: XlsxContent }): React.JSX.Element {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap", padding: 8, background: "var(--surface-0)", borderRadius: 6 }}>
        <MetaRow label="title" value={data.metadata.title} />
        <MetaRow label="author" value={data.metadata.author} />
        <MetaRow label="sheets" value={String(data.sheets.length)} />
        <MetaRow label="size" value={`${data.metadata.fileSizeBytes} B`} />
      </div>
      {data.sheets.map((s) => (
        <div key={s.name}>
          <h4 style={{ fontSize: 13, margin: "8px 0 4px" }}>
            {s.name}{" "}
            <span style={{ color: "var(--text-secondary)", fontWeight: 400 }}>
              ({s.rowCount} × {s.colCount}{s.truncated ? ", truncated" : ""})
            </span>
          </h4>
          <div style={{ overflow: "auto", maxHeight: 320 }}>
            <table style={{ fontSize: 12, borderCollapse: "collapse" }}>
              <tbody>
                {s.rows.slice(0, 30).map((row, i) => (
                  <tr key={i}>
                    {row.slice(0, 12).map((cell, j) => (
                      <td
                        key={j}
                        style={{
                          padding: "4px 8px",
                          border: "1px solid var(--border-default)",
                          maxWidth: 180,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {s.rows.length > 30 && (
              <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                …+{s.rows.length - 30} more rows
              </span>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
