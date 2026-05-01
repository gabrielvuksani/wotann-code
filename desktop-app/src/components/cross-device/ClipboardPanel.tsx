/**
 * ClipboardPanel — Round 17 cross-device clipboard sync.
 *
 * Lets the user share text from this Mac to other paired devices
 * (CLI / iOS) and pull text shared from those devices in. Backed by
 * the daemon's clipboard.* RPCs (~/.wotann/clipboard-history.jsonl).
 *
 * Three actions:
 *   - "Share current clipboard" — reads via clipboard.read, writes
 *     to the daemon's history (so other devices can pull).
 *   - "Pull latest" — pops the most recent shared clip from history
 *     and copies it into this Mac's system clipboard via
 *     clipboard.inject.
 *   - History list — table of recent clips with one-click pull/delete.
 */

import { useCallback, useEffect, useState, type CSSProperties } from "react";

import { commands, type ClipEntry } from "../../hooks/useTauriCommand";

const cardStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 10,
  padding: 16,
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

const textareaStyle: CSSProperties = {
  fontFamily: "inherit",
  fontSize: 13,
  padding: 10,
  border: "1px solid var(--border-default)",
  borderRadius: 6,
  background: "var(--surface-0)",
  color: "var(--text-primary)",
  width: "100%",
  resize: "vertical",
};

export function ClipboardPanel(): React.JSX.Element {
  const [draft, setDraft] = useState<string>("");
  const [history, setHistory] = useState<readonly ClipEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const r = await commands.clipboardHistory(50);
      if (r.error) throw new Error(r.error);
      setHistory(r.entries);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => {
      void refresh();
    }, 5000); // light poll — clipboard share is low-volume
    return () => clearInterval(t);
  }, [refresh]);

  const onShareDraft = useCallback(async () => {
    if (!draft.trim()) return;
    setBusy(true);
    try {
      const r = await commands.clipboardShare(draft, "desktop");
      if (r.error) throw new Error(r.error);
      setDraft("");
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [draft, refresh]);

  const onShareLocal = useCallback(async () => {
    setBusy(true);
    try {
      const local = await commands.clipboardRead();
      if (local.error) throw new Error(local.error);
      if (!local.text) {
        setError("Local clipboard is empty.");
        return;
      }
      const r = await commands.clipboardShare(local.text, "desktop");
      if (r.error) throw new Error(r.error);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [refresh]);

  const onPullToClipboard = useCallback(
    async (entry: ClipEntry) => {
      setBusy(true);
      try {
        const consumed = await commands.clipboardConsume(entry.id, true);
        if (consumed.error) throw new Error(consumed.error);
        const inject = await commands.clipboardInject(consumed.entry.text);
        if (inject.error) throw new Error(inject.error);
        await refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", padding: 16, gap: 16, overflow: "auto" }}>
      <header style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <h2 style={{ margin: 0, fontSize: 18 }}>Clipboard</h2>
        <p style={{ margin: 0, fontSize: 13, color: "var(--text-secondary)", maxWidth: 720 }}>
          Share text across paired devices (CLI / iOS / Desktop). Daemon
          stores entries in <code>~/.wotann/clipboard-history.jsonl</code>;
          consume via <code>wotann clip recv</code> on any device.
        </p>
      </header>

      {error && (
        <div style={{ ...cardStyle, background: "var(--color-warning-muted)", color: "var(--color-warning)" }}>
          {error}
        </div>
      )}

      <section style={cardStyle}>
        <h3 style={{ margin: 0, fontSize: 14 }}>Share text</h3>
        <textarea
          rows={4}
          value={draft}
          placeholder="Type or paste text to share with paired devices..."
          onChange={(e) => setDraft(e.target.value)}
          style={textareaStyle}
        />
        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" disabled={busy || !draft.trim()} onClick={onShareDraft} style={{ ...buttonStyle, opacity: busy || !draft.trim() ? 0.5 : 1 }}>
            Share typed text
          </button>
          <button type="button" disabled={busy} onClick={onShareLocal} style={{ ...buttonStyle, opacity: busy ? 0.5 : 1 }}>
            Share current Mac clipboard
          </button>
        </div>
      </section>

      <section style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <h3 style={{ margin: 0, fontSize: 14 }}>History (newest first)</h3>
        {history.length === 0 ? (
          <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>(empty)</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {history.map((e) => (
              <div
                key={e.id}
                style={{
                  ...cardStyle,
                  padding: 12,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 11, color: "var(--text-secondary)", marginBottom: 4 }}>
                    <code>{e.id.slice(0, 12)}</code>
                    {" · "}
                    <strong>{e.source}</strong>
                    {" · "}
                    {new Date(e.createdAt).toLocaleTimeString()}
                  </div>
                  <div style={{ fontSize: 13, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {e.text.replace(/\n/g, " ⏎ ").slice(0, 200)}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void onPullToClipboard(e)}
                  style={{ ...buttonStyle, opacity: busy ? 0.5 : 1 }}
                >
                  Pull → Mac clipboard
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
