/**
 * Presentational row + form pieces for MCPServersPanel. Pure components,
 * no data fetching — kept in a sibling file to keep the parent panel
 * under the per-file LOC budget.
 *
 * Lane P2 polish: composes against SettingsView.module.css primitives so
 * card padding, status dots, and form chrome match every other Settings
 * subpage.
 */

import styles from "./SettingsView.module.css";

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
    <div
      className={styles.cardCompact}
      style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}
    >
      <span
        aria-label={running ? "Running" : "Stopped"}
        className={styles.statusDot}
        style={{
          background: running ? "var(--green)" : "var(--color-text-dim)",
          boxShadow: running
            ? `0 0 6px rgba(var(--green-rgb, 74, 222, 128), 0.5)`
            : "none",
        }}
      />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: "var(--font-size-sm)", fontWeight: 600, color: "var(--color-text-primary)" }}>
          {server.name}
        </div>
        <div
          style={{
            fontSize: "var(--font-size-xs)",
            color: "var(--color-text-muted)",
            fontFamily: "var(--wotann-font-mono)",
            marginTop: 2,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {server.command} {(server.args ?? []).join(" ")}
        </div>
        <div
          style={{
            fontSize: "var(--font-size-2xs)",
            color: "var(--color-text-muted)",
            marginTop: 4,
            display: "flex",
            gap: "var(--space-3)",
          }}
        >
          <span
            style={{
              fontFamily: "var(--wotann-font-mono)",
              padding: "1px 5px",
              borderRadius: "var(--radius-xs)",
              background: "var(--surface-2)",
              color: "var(--color-text-secondary)",
              textTransform: "uppercase",
              letterSpacing: 0.04,
              fontWeight: 600,
            }}
          >
            {server.transport}
          </span>
          <span>
            {server.toolCount ?? 0} tool{(server.toolCount ?? 0) === 1 ? "" : "s"}
          </span>
          <span style={{ color: server.enabled ? "var(--green)" : "var(--color-text-muted)" }}>
            {server.enabled ? "Enabled" : "Disabled"}
          </span>
        </div>
      </div>
      <button
        type="button"
        onClick={onToggle}
        disabled={busy}
        className="btn-secondary btn-press"
        aria-label={server.enabled ? "Disable server" : "Enable server"}
        aria-pressed={server.enabled}
        style={{
          fontSize: "var(--font-size-xs)",
          padding: "5px var(--space-3)",
          minWidth: 76,
          cursor: busy ? "wait" : "pointer",
        }}
      >
        {server.enabled ? "Disable" : "Enable"}
      </button>
      <button
        type="button"
        onClick={onRemove}
        disabled={busy}
        aria-label={`Remove server ${server.name}`}
        className="btn-press"
        style={{
          fontSize: "var(--font-size-xs)",
          padding: "5px var(--space-3)",
          background: "transparent",
          border: "1px solid rgba(var(--red-rgb, 239, 68, 68), 0.32)",
          color: "var(--red)",
          borderRadius: "var(--radius-md)",
          cursor: busy ? "wait" : "pointer",
          transition: "background 200ms var(--wotann-ease-productive)",
        }}
        onMouseEnter={(e) => {
          if (!busy) e.currentTarget.style.background = "rgba(var(--red-rgb, 239, 68, 68), 0.10)";
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.background = "transparent";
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
    <div
      className={styles.card}
      style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}
    >
      <Field label="Name" value={draft.name} onChange={(v) => onChange({ ...draft, name: v })} placeholder="my-server" />
      <Field label="Command" value={draft.command} onChange={(v) => onChange({ ...draft, command: v })} placeholder="npx @example/mcp-server" />
      <Field label="Arguments (space-separated)" value={draft.args} onChange={(v) => onChange({ ...draft, args: v })} placeholder="--flag value" />
      <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <span style={{ fontSize: "var(--font-size-xs)", fontWeight: 500, color: "var(--color-text-secondary)" }}>
          Transport
        </span>
        <select
          value={draft.transport}
          onChange={(e) => onChange({ ...draft, transport: e.target.value as "stdio" | "http" })}
          className={styles.select}
        >
          <option value="stdio">stdio</option>
          <option value="http">http</option>
        </select>
      </label>
      <div style={{ display: "flex", justifyContent: "flex-end", gap: "var(--space-2)" }}>
        <button
          type="button"
          onClick={onCancel}
          className="btn-secondary btn-press"
          style={{ fontSize: "var(--font-size-sm)", padding: "7px var(--space-md)" }}
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onSave}
          disabled={saving}
          className="btn-primary btn-press"
          style={{
            fontSize: "var(--font-size-sm)",
            padding: "7px var(--space-md)",
            cursor: saving ? "wait" : "pointer",
            opacity: saving ? 0.7 : 1,
          }}
        >
          {saving ? "Saving…" : "Save"}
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
      <span style={{ fontSize: "var(--font-size-xs)", fontWeight: 500, color: "var(--color-text-secondary)" }}>
        {label}
      </span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={`${styles.input} ${styles.inputMono}`}
      />
    </label>
  );
}
