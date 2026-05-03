/**
 * Keyboard Shortcut Editor — view and customize keyboard shortcuts.
 */

import { useState, useEffect, useCallback } from "react";
import styles from "./SettingsView.module.css";

interface ShortcutEntry {
  readonly id: string;
  readonly keys: string;
  readonly action: string;
  readonly scope: "global" | "app" | "editor";
}

const DEFAULT_SHORTCUTS: readonly ShortcutEntry[] = [
  { id: "s1", keys: "⌘K", action: "Open command palette", scope: "app" },
  { id: "s2", keys: "⌘B", action: "Toggle sidebar", scope: "app" },
  { id: "s3", keys: "⌘.", action: "Toggle context panel", scope: "app" },
  { id: "s4", keys: "⌘,", action: "Open settings", scope: "app" },
  { id: "s5", keys: "⌘⇧N", action: "Toggle WOTANN window", scope: "global" },
  { id: "s6", keys: "⌘⇧Space", action: "Quick prompt", scope: "global" },
  { id: "s7", keys: "⌘⇧V", action: "Push-to-talk voice", scope: "global" },
  { id: "s8", keys: "⌘Enter", action: "Send message", scope: "app" },
  { id: "s9", keys: "⌘S", action: "Save file", scope: "editor" },
  { id: "s10", keys: "⌘P", action: "Quick file open", scope: "editor" },
  { id: "s11", keys: "⌘⇧F", action: "Search in files", scope: "editor" },
  { id: "s12", keys: "⌘/", action: "Toggle comment", scope: "editor" },
];

const SCOPE_LABELS: Record<string, string> = {
  global: "System-wide",
  app: "Application",
  editor: "Code Editor",
};

/**
 * Converts a KeyboardEvent into a human-readable key combo string
 * using macOS-style symbols.
 */
function formatKeyCombo(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.metaKey || e.ctrlKey) parts.push("\u2318");
  if (e.shiftKey) parts.push("\u21E7");
  if (e.altKey) parts.push("\u2325");

  // Map special keys to display names
  const keyMap: Record<string, string> = {
    Enter: "Enter",
    Backspace: "Backspace",
    Tab: "Tab",
    " ": "Space",
    ArrowUp: "\u2191",
    ArrowDown: "\u2193",
    ArrowLeft: "\u2190",
    ArrowRight: "\u2192",
    Escape: "Esc",
  };

  // Skip if only modifier keys are pressed (no primary key yet)
  if (["Meta", "Control", "Shift", "Alt"].includes(e.key)) return "";

  const displayKey = keyMap[e.key] ?? e.key.toUpperCase();
  parts.push(displayKey);
  return parts.join("");
}

export function ShortcutEditor() {
  const [shortcuts, setShortcuts] = useState<readonly ShortcutEntry[]>(DEFAULT_SHORTCUTS);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "global" | "app" | "editor">("all");

  // Keydown listener for capturing new key bindings
  const handleCapture = useCallback(
    (e: KeyboardEvent) => {
      if (!editingId) return;

      e.preventDefault();
      e.stopPropagation();

      // Escape cancels editing without changing the binding
      if (e.key === "Escape") {
        setEditingId(null);
        return;
      }

      const combo = formatKeyCombo(e);
      // Ignore bare modifier presses (combo is empty when only modifiers held)
      if (!combo) return;

      // Update the shortcut with the new key combo (immutable)
      setShortcuts((prev) =>
        prev.map((s) => (s.id === editingId ? { ...s, keys: combo } : s)),
      );
      setEditingId(null);
    },
    [editingId],
  );

  useEffect(() => {
    if (!editingId) return;
    window.addEventListener("keydown", handleCapture, true);
    return () => window.removeEventListener("keydown", handleCapture, true);
  }, [editingId, handleCapture]);

  const filtered = filter === "all" ? shortcuts : shortcuts.filter((s) => s.scope === filter);

  return (
    <section className={styles.section} aria-labelledby="shortcut-editor-heading">
      <header className={styles.sectionHeader}>
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "var(--space-md)", flexWrap: "wrap" }}>
          <div>
            <h3 id="shortcut-editor-heading" className={styles.sectionTitle}>
              Bindings
            </h3>
            <p className={styles.sectionDescription}>
              Click any shortcut to rebind it. Press Escape to cancel without changing.
            </p>
          </div>
          <div
            role="tablist"
            aria-label="Filter shortcuts by scope"
            style={{
              display: "inline-flex",
              gap: 2,
              padding: 2,
              background: "var(--surface-2)",
              border: "1px solid var(--border-subtle)",
              borderRadius: "var(--radius-pill)",
              flexShrink: 0,
            }}
          >
            {(["all", "global", "app", "editor"] as const).map((scope) => (
              <button
                key={scope}
                type="button"
                role="tab"
                aria-selected={filter === scope}
                onClick={() => setFilter(scope)}
                style={{
                  padding: "3px 10px",
                  fontSize: "var(--font-size-2xs)",
                  fontWeight: 600,
                  borderRadius: "var(--radius-pill)",
                  border: "none",
                  cursor: "pointer",
                  background: filter === scope ? "var(--accent)" : "transparent",
                  color: filter === scope ? "white" : "var(--color-text-secondary)",
                  transition: "background 180ms var(--wotann-ease-productive), color 180ms var(--wotann-ease-productive)",
                  letterSpacing: 0.02,
                }}
              >
                {scope === "all" ? "All" : SCOPE_LABELS[scope]}
              </button>
            ))}
          </div>
        </div>
      </header>

      <div
        role="list"
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 1,
          background: "var(--surface-1)",
          border: "1px solid var(--border-subtle)",
          borderRadius: "var(--radius-md)",
          overflow: "hidden",
        }}
      >
        {filtered.map((shortcut, idx) => (
          <div
            key={shortcut.id}
            role="listitem"
            className="shortcut-row-hover"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "10px var(--space-md)",
              background: "transparent",
              borderTop: idx === 0 ? "none" : "1px solid var(--border-subtle)",
              transition: "background 160ms var(--wotann-ease-productive)",
            }}
          >
            <span style={{ fontSize: "var(--font-size-sm)", color: "var(--color-text-primary)" }}>
              {shortcut.action}
            </span>
            <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
              <span
                style={{
                  fontSize: "var(--font-size-2xs)",
                  color: "var(--color-text-muted)",
                  textTransform: "uppercase",
                  letterSpacing: 0.05,
                }}
              >
                {SCOPE_LABELS[shortcut.scope]}
              </span>
              {editingId === shortcut.id ? (
                <div
                  className="animate-pulse"
                  style={{
                    padding: "3px var(--space-3)",
                    borderRadius: "var(--radius-md)",
                    fontSize: "var(--font-size-xs)",
                    background: "rgba(var(--accent-rgb, 10, 132, 255), 0.16)",
                    border: "1px solid var(--accent)",
                    color: "var(--accent)",
                    fontWeight: 500,
                  }}
                  role="status"
                  aria-live="polite"
                >
                  Press keys…
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setEditingId(shortcut.id)}
                  className="shortcut-key-btn focus-ring"
                  style={{
                    padding: "3px var(--space-3)",
                    borderRadius: "var(--radius-md)",
                    fontSize: "var(--font-size-xs)",
                    fontFamily: "var(--wotann-font-mono)",
                    background: "var(--surface-2)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--color-text-secondary)",
                    cursor: "pointer",
                    fontWeight: 500,
                    minWidth: 56,
                  }}
                  aria-label={`Rebind ${shortcut.action}, currently ${shortcut.keys}`}
                >
                  {shortcut.keys}
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
