/**
 * TwoStateSpecEditor — editable Markdown panel for `TwoStateSpec`.
 *
 * Three columns side-by-side: Current State (editable), Desired State
 * (editable), Deltas (read-only, recomputes on every keystroke). The
 * underlying spec primitive lives at
 * `src/orchestration/two-state-spec.ts` and is imported here.
 *
 * Round-tripping: `parseSpec(markdown)` → edit → `renderSpec(spec)`.
 * The component itself is uncontrolled state-wise — state lives in
 * React, persistence is delegated to the `onSave` prop which the
 * parent can wire to a daemon RPC.
 */

import { useCallback, useMemo, useState, type CSSProperties } from "react";

import {
  applyEdit,
  parseSpec,
  renderSpec,
  type SpecField,
  type TwoStateSpec,
} from "../../../../src/orchestration/two-state-spec.js";

// ── Style tokens ───────────────────────────────────────────

const columnStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 6,
  flex: 1,
  minWidth: 0,
};

const headerStyle: CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
  color: "var(--color-text-primary)",
};

const subHeaderStyle: CSSProperties = {
  fontSize: 10,
  color: "var(--color-text-muted)",
};

const textareaStyle: CSSProperties = {
  flex: 1,
  minHeight: 200,
  padding: 8,
  borderRadius: 6,
  border: "1px solid var(--border-subtle)",
  background: "var(--surface-2)",
  color: "var(--color-text-primary)",
  fontFamily: "ui-monospace, monospace",
  fontSize: 12,
  outline: "none",
  resize: "vertical",
};

const readOnlyBoxStyle: CSSProperties = {
  ...textareaStyle,
  background: "var(--surface-1)",
  cursor: "default",
};

// ── Props ──────────────────────────────────────────────────

export interface TwoStateSpecEditorProps {
  /** Initial markdown to seed the editor with. Empty string is fine. */
  readonly initialMarkdown?: string;
  /** Optional save callback — the parent persists the rendered markdown. */
  readonly onSave?: (markdown: string, spec: TwoStateSpec) => void | Promise<void>;
}

// ── Helpers ────────────────────────────────────────────────

function deltaIcon(kind: "add" | "remove" | "modify"): string {
  if (kind === "add") return "+";
  if (kind === "remove") return "−";
  return "~";
}

function deltaColor(kind: "add" | "remove" | "modify"): string {
  if (kind === "add") return "var(--green, #4ade80)";
  if (kind === "remove") return "var(--red, #ff453a)";
  return "var(--color-text-muted)";
}

// ── Component ──────────────────────────────────────────────

export function TwoStateSpecEditor(props: TwoStateSpecEditorProps): React.JSX.Element {
  const [spec, setSpec] = useState<TwoStateSpec>(() => parseSpec(props.initialMarkdown ?? ""));
  const [saving, setSaving] = useState(false);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);

  const onFieldChange = useCallback((field: SpecField, value: string) => {
    setSpec((prev) => applyEdit(prev, { field, value }));
    setSavedMessage(null);
  }, []);

  const renderedMarkdown = useMemo(() => renderSpec(spec), [spec]);

  const onSaveClick = useCallback(async () => {
    if (!props.onSave) return;
    setSaving(true);
    try {
      await props.onSave(renderedMarkdown, spec);
      setSavedMessage("Saved");
    } catch (err) {
      setSavedMessage(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  }, [props, renderedMarkdown, spec]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h3 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>Two-State Spec</h3>
        {props.onSave && (
          <button
            onClick={() => void onSaveClick()}
            disabled={saving}
            className="btn-primary"
            style={{ fontSize: 12, padding: "6px 14px", cursor: saving ? "wait" : "pointer" }}
            aria-label="Save spec"
          >
            {saving ? "Saving..." : "Save"}
          </button>
        )}
      </div>

      {savedMessage && (
        <div
          role="status"
          style={{
            fontSize: 11,
            color: savedMessage.startsWith("Save failed")
              ? "var(--red, #ff453a)"
              : "var(--color-text-muted)",
          }}
        >
          {savedMessage}
        </div>
      )}

      <div style={{ display: "flex", gap: 12 }}>
        <div style={columnStyle}>
          <div style={headerStyle}>Current State</div>
          <div style={subHeaderStyle}>What the system looks like today</div>
          <textarea
            value={spec.currentState}
            onChange={(e) => onFieldChange("currentState", e.target.value)}
            style={textareaStyle}
            aria-label="Current state"
          />
        </div>

        <div style={columnStyle}>
          <div style={headerStyle}>Desired State</div>
          <div style={subHeaderStyle}>What you want the system to be</div>
          <textarea
            value={spec.desiredState}
            onChange={(e) => onFieldChange("desiredState", e.target.value)}
            style={textareaStyle}
            aria-label="Desired state"
          />
        </div>

        <div style={columnStyle}>
          <div style={headerStyle}>Deltas</div>
          <div style={subHeaderStyle}>{spec.deltas.length} change{spec.deltas.length === 1 ? "" : "s"}</div>
          <div style={readOnlyBoxStyle} aria-readonly aria-label="Computed deltas">
            {spec.deltas.length === 0 ? (
              <span style={{ color: "var(--color-text-muted)", fontSize: 11 }}>
                No deltas. Edit either side to see changes.
              </span>
            ) : (
              spec.deltas.map((d, idx) => (
                <div
                  key={`${d.kind}-${idx}`}
                  style={{
                    fontSize: 11,
                    color: deltaColor(d.kind),
                    fontFamily: "ui-monospace, monospace",
                    padding: "2px 0",
                  }}
                >
                  <span style={{ width: 14, display: "inline-block" }}>{deltaIcon(d.kind)}</span>
                  {d.description}
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
