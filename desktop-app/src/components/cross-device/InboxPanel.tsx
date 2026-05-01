/**
 * InboxPanel — Round 17 cross-device file inbox.
 *
 * Lists pending files shared from paired devices (CLI / iOS) via the
 * daemon's file.* RPCs (~/.wotann/file-transfers/<id>.{bin,json}).
 * Each row offers a one-click "Save to Downloads" button that calls
 * file.receive(id, destination=<HOME>/Downloads/<name>) and removes
 * the entry from the daemon.
 */

import { useCallback, useEffect, useState, type CSSProperties } from "react";

import { commands, type FileTransferEntry } from "../../hooks/useTauriCommand";

const cardStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 8,
  padding: 12,
  borderRadius: 8,
  border: "1px solid var(--border-default)",
  background: "var(--surface-1)",
};

const buttonStyle: CSSProperties = {
  fontSize: 13,
  padding: "6px 14px",
  borderRadius: 6,
  border: "1px solid var(--border-default)",
  background: "var(--accent-muted)",
  color: "var(--text-primary)",
  cursor: "pointer",
};

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function InboxPanel(): React.JSX.Element {
  const [entries, setEntries] = useState<readonly FileTransferEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const r = await commands.fileList(50);
      if (r.error) throw new Error(r.error);
      setEntries(r.entries);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => {
      void refresh();
    }, 5000);
    return () => clearInterval(t);
  }, [refresh]);

  const onSave = useCallback(
    async (entry: FileTransferEntry) => {
      setBusy(entry.id);
      try {
        // Save to ~/Downloads/<original-name>. The daemon expands ~
        // server-side via resolveWotannHome's HOME-relative tilde.
        const dest = `~/Downloads/${entry.name}`;
        const r = await commands.fileReceive(entry.id, dest, true);
        if (r.error) throw new Error(r.error);
        if (!r.savedTo) throw new Error("daemon did not write file");
        await refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(null);
      }
    },
    [refresh],
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", padding: 16, gap: 16, overflow: "auto" }}>
      <header style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <h2 style={{ margin: 0, fontSize: 18 }}>Inbox</h2>
        <p style={{ margin: 0, fontSize: 13, color: "var(--text-secondary)", maxWidth: 720 }}>
          Files shared from paired devices land here. Click "Save" to
          pull each one into <code>~/Downloads/</code>. Hard cap of
          50 MiB per file; the daemon at <code>~/.wotann/file-transfers/</code>
          is the rendezvous point.
        </p>
      </header>

      {error && (
        <div style={{ ...cardStyle, background: "var(--color-warning-muted)", color: "var(--color-warning)" }}>
          {error}
        </div>
      )}

      {entries.length === 0 ? (
        <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>(no pending files)</div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {entries.map((e) => (
            <div
              key={e.id}
              style={{
                ...cardStyle,
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 500 }}>{e.name}</div>
                <div style={{ fontSize: 11, color: "var(--text-secondary)" }}>
                  {formatBytes(e.size)} · <strong>{e.source}</strong> · {e.contentType}
                  {" · "}
                  {new Date(e.createdAt).toLocaleString()}
                </div>
              </div>
              <button
                type="button"
                disabled={busy === e.id}
                onClick={() => void onSave(e)}
                style={{ ...buttonStyle, opacity: busy === e.id ? 0.5 : 1 }}
              >
                {busy === e.id ? "Saving…" : "Save → Downloads"}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
