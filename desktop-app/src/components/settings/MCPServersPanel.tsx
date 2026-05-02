/**
 * MCPServersPanel — Settings tab for managing MCP servers via the daemon
 * RPC surface. Mirrors the iOS MCP management surface so changes from
 * either client land in the same `~/.wotann/wotann.yaml` file.
 *
 * RPCs: mcp.list, mcp.add, mcp.toggle, mcp.remove
 *
 * Distinct from the existing Integrations → MCP tab: that one is a
 * monitor with toggle. This panel exposes full CRUD (Add / Remove /
 * Toggle) inside Settings where users expect lifecycle controls.
 */

import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  EMPTY_DRAFT,
  MCPAddForm,
  MCPServerRow,
  type Draft,
  type MCPServer,
} from "./MCPServerRow";

async function callRpc(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
  return invoke<unknown>("rpc_call", { method, params });
}

export function MCPServersPanel() {
  const [servers, setServers] = useState<readonly MCPServer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<Readonly<Record<string, boolean>>>({});
  const [showForm, setShowForm] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await invoke<readonly MCPServer[]>("get_mcp_servers");
      setServers(list ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setServers([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const onToggle = useCallback(async (s: MCPServer) => {
    setBusy((p) => ({ ...p, [s.name]: true }));
    setError(null);
    try {
      await invoke<unknown>("toggle_mcp_server", { name: s.name, enabled: !s.enabled });
      await load();
    } catch (err) {
      setError(`Toggle failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy((p) => ({ ...p, [s.name]: false }));
    }
  }, [load]);

  const onRemove = useCallback(async (name: string) => {
    setBusy((p) => ({ ...p, [name]: true }));
    setError(null);
    try {
      const result = await callRpc("mcp.remove", { name }) as { ok?: boolean; error?: string } | null;
      if (result?.ok !== true) throw new Error(result?.error ?? "mcp.remove failed");
      await load();
    } catch (err) {
      setError(`Remove failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy((p) => ({ ...p, [name]: false }));
    }
  }, [load]);

  const onAdd = useCallback(async () => {
    if (draft.name.trim() === "" || draft.command.trim() === "") {
      setError("Name and command are required");
      return;
    }
    setAdding(true);
    setError(null);
    try {
      const args = draft.args.trim() === "" ? [] : draft.args.split(/\s+/).filter((a) => a.length > 0);
      await invoke<unknown>("add_mcp_server", {
        name: draft.name.trim(),
        command: draft.command.trim(),
        args,
        transport: draft.transport,
      });
      setDraft(EMPTY_DRAFT);
      setShowForm(false);
      await load();
    } catch (err) {
      setError(`Add failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setAdding(false);
    }
  }, [draft, load]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p style={{ fontSize: 12, color: "var(--color-text-muted)", margin: 0 }}>
          {loading
            ? "Loading MCP servers..."
            : servers.length === 0
              ? "No MCP servers configured."
              : `${servers.length} server${servers.length === 1 ? "" : "s"} registered in wotann.yaml`}
        </p>
        <button
          onClick={() => setShowForm((v) => !v)}
          className="btn-pill"
          style={{ fontSize: 12, padding: "6px 12px", cursor: "pointer" }}
          aria-expanded={showForm}
        >
          {showForm ? "Cancel" : "+ Add Server"}
        </button>
      </div>

      {error && (
        <div
          role="alert"
          style={{
            padding: 10,
            background: "rgba(255,69,58,0.08)",
            border: "1px solid rgba(255,69,58,0.3)",
            borderRadius: 6,
            color: "var(--red)",
            fontSize: 12,
          }}
        >
          {error}
        </div>
      )}

      {showForm && (
        <MCPAddForm
          draft={draft}
          onChange={setDraft}
          onCancel={() => { setShowForm(false); setDraft(EMPTY_DRAFT); }}
          onSave={() => void onAdd()}
          saving={adding}
        />
      )}

      {!loading && servers.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {servers.map((s) => (
            <MCPServerRow
              key={s.name}
              server={s}
              busy={busy[s.name] === true}
              onToggle={() => void onToggle(s)}
              onRemove={() => void onRemove(s.name)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
