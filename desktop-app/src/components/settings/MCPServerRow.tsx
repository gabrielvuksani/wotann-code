/**
 * Presentational row + form pieces for MCPServersPanel. Pure components,
 * no data fetching — kept in a sibling file to keep the parent panel
 * under the per-file LOC budget.
 */

export interface MCPServer {
  readonly name: string;
  readonly command: string;
  readonly args?: readonly string[];
  readonly transport: string;
  readonly toolCount?: number;
  readonly enabled: boolean;
  readonly status?: string;
}

export interface Draft {
  name: string;
  command: string;
  args: string;
  transport: "stdio" | "http";
}

export const EMPTY_DRAFT: Draft = { name: "", command: "", args: "", transport: "stdio" };

export function MCPServerRow({ server, busy, onToggle, onRemove }: {
  readonly server: MCPServer;
  readonly busy: boolean;
  readonly onToggle: () => void;
  readonly onRemove: () => void;
}) {
  const running = server.status === "running";
  return (
    <div className="card-surface" style={{ padding: 12, display: "flex", alignItems: "center", gap: 10 }}>
      <span
        aria-label={running ? "Running" : "Stopped"}
        style={{
          width: 6, height: 6, borderRadius: "50%", flexShrink: 0,
          background: running ? "var(--green)" : "var(--color-text-muted)",
          boxShadow: running ? "0 0 4px rgba(74,222,128,0.5)" : "none",
        }}
      />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: "var(--color-text-primary)" }}>
          {server.name}
        </div>
        <div
          style={{
            fontSize: 11, color: "var(--color-text-muted)",
            fontFamily: "ui-monospace, monospace", marginTop: 2,
            whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
          }}
        >
          {server.command} {(server.args ?? []).join(" ")}
        </div>
        <div style={{ fontSize: 10, color: "var(--color-text-muted)", marginTop: 3, display: "flex", gap: 8 }}>
          <span>{server.transport}</span>
          <span>{server.toolCount ?? 0} tool{(server.toolCount ?? 0) === 1 ? "" : "s"}</span>
          <span>{server.enabled ? "Enabled" : "Disabled"}</span>
        </div>
      </div>
      <button
        onClick={onToggle}
        disabled={busy}
        className="btn-secondary"
        aria-label={server.enabled ? "Disable server" : "Enable server"}
        aria-pressed={server.enabled}
        style={{ fontSize: 11, padding: "4px 10px", minWidth: 72, cursor: busy ? "wait" : "pointer" }}
      >
        {server.enabled ? "Disable" : "Enable"}
      </button>
      <button
        onClick={onRemove}
        disabled={busy}
        aria-label={`Remove server ${server.name}`}
        style={{
          fontSize: 11, padding: "4px 10px",
          background: "transparent",
          border: "1px solid rgba(255,69,58,0.3)",
          color: "var(--red)",
          borderRadius: 6,
          cursor: busy ? "wait" : "pointer",
        }}
      >
        Remove
      </button>
    </div>
  );
}

export function MCPAddForm({ draft, onChange, onCancel, onSave, saving }: {
  readonly draft: Draft;
  readonly onChange: (d: Draft) => void;
  readonly onCancel: () => void;
  readonly onSave: () => void;
  readonly saving: boolean;
}) {
  return (
    <div className="card-surface" style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
      <Field label="Name" value={draft.name} onChange={(v) => onChange({ ...draft, name: v })} placeholder="my-server" />
      <Field label="Command" value={draft.command} onChange={(v) => onChange({ ...draft, command: v })} placeholder="npx @example/mcp-server" />
      <Field label="Arguments (space-separated)" value={draft.args} onChange={(v) => onChange({ ...draft, args: v })} placeholder="--flag value" />
      <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <span style={{ fontSize: 11, color: "var(--color-text-muted)" }}>Transport</span>
        <select
          value={draft.transport}
          onChange={(e) => onChange({ ...draft, transport: e.target.value as "stdio" | "http" })}
          style={{
            minHeight: 32, padding: "6px 8px", borderRadius: 6,
            background: "var(--surface-2)", border: "1px solid var(--border-subtle)",
            color: "var(--color-text-primary)", fontSize: 12,
          }}
        >
          <option value="stdio">stdio</option>
          <option value="http">http</option>
        </select>
      </label>
      <div className="flex justify-end gap-2">
        <button onClick={onCancel} className="btn-secondary" style={{ fontSize: 12, padding: "6px 14px" }}>Cancel</button>
        <button
          onClick={onSave}
          disabled={saving}
          className="btn-primary"
          style={{ fontSize: 12, padding: "6px 14px", cursor: saving ? "wait" : "pointer" }}
        >
          {saving ? "Saving..." : "Save"}
        </button>
      </div>
    </div>
  );
}

function Field({ label, value, onChange, placeholder }: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (v: string) => void;
  readonly placeholder?: string;
}) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <span style={{ fontSize: 11, color: "var(--color-text-muted)" }}>{label}</span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        style={{
          minHeight: 32, padding: "6px 8px", borderRadius: 6,
          background: "var(--surface-2)", border: "1px solid var(--border-subtle)",
          color: "var(--color-text-primary)", fontSize: 12, outline: "none",
          fontFamily: "ui-monospace, monospace",
        }}
      />
    </label>
  );
}
