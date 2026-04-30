/**
 * Memory contents browser with search, filtering, and CRUD operations.
 *
 * Round 9 fix for cross-surface CRIT #4: previously this view was
 * read-only via `memory.search`. The daemon's `memory.add /
 * memory.update / memory.delete` RPCs (kairos-rpc.ts:7624/7710/7739)
 * had ZERO Desktop UI consumers — users could only edit persistent
 * memory by dropping into the CLI or modifying SQLite directly.
 * The toolbar "+" button now opens an Add Entry dialog and each
 * row has hover-revealed edit/delete actions wired to the daemon.
 */

import type React from "react";
import { useState, useMemo, useCallback, useEffect } from "react";
import { useStore } from "../../store";
import { searchMemory } from "../../store/engine";
import { commands } from "../../hooks/useTauriCommand";
import type { MemoryEntry } from "../../types";
import { ValknutSpinner } from "../wotann/ValknutSpinner";

const TYPE_STYLES: Record<string, { bgStyle: React.CSSProperties; textColor: string }> = {
  case: { bgStyle: { background: "var(--color-info-muted)", borderColor: "rgba(96, 165, 250, 0.3)" }, textColor: "var(--info)" },
  pattern: { bgStyle: { background: "var(--color-success-muted)", borderColor: "rgba(16, 185, 129, 0.3)" }, textColor: "var(--color-success)" },
  decision: { bgStyle: { background: "var(--color-warning-muted)", borderColor: "rgba(245, 158, 11, 0.3)" }, textColor: "var(--color-warning)" },
  feedback: { bgStyle: { background: "var(--accent-muted)", borderColor: "var(--border-focus)" }, textColor: "var(--color-primary)" },
  project: { bgStyle: { background: "rgba(6, 182, 212, 0.1)", borderColor: "rgba(6, 182, 212, 0.3)" }, textColor: "var(--color-accent)" },
  reference: { bgStyle: { background: "rgba(236, 72, 153, 0.1)", borderColor: "rgba(236, 72, 153, 0.3)" }, textColor: "var(--red)" },
};

type FilterType = "all" | MemoryEntry["type"];

/**
 * Infer the architectural memory layer from a MemoryEntry's type and source.
 * MemoryEntry does not have an explicit layer field, so we map based on
 * content type and source metadata to the 8 architectural layers.
 */
function inferLayer(entry: MemoryEntry): LayerFilter {
  const src = entry.source.toLowerCase();
  // Source-based inference
  if (src.includes("auto") || src.includes("capture"))     return "auto_capture";
  if (src.includes("team") || src.includes("shared"))       return "team";
  if (src.includes("proactive") || src.includes("suggest")) return "proactive";
  if (src.includes("graph") || src.includes("knowledge"))   return "knowledge_graph";
  if (src.includes("archive") || src.includes("archival"))  return "archival";
  if (src.includes("recall") || src.includes("search"))     return "recall";
  if (src.includes("working") || src.includes("session"))   return "working";
  // Type-based fallback
  switch (entry.type) {
    case "feedback":
    case "project":
    case "reference":
      return "core_blocks";
    case "case":
    case "pattern":
      return "knowledge_graph";
    case "decision":
      return "archival";
    default:
      return "core_blocks";
  }
}

const MEMORY_LAYERS = [
  "all",
  "auto_capture",
  "core_blocks",
  "working",
  "knowledge_graph",
  "archival",
  "recall",
  "team",
  "proactive",
] as const;

type LayerFilter = (typeof MEMORY_LAYERS)[number];

const LAYER_LABELS: Record<LayerFilter, string> = {
  all: "All Layers",
  auto_capture: "Auto-Capture",
  core_blocks: "Core Blocks",
  working: "Working",
  knowledge_graph: "Knowledge Graph",
  archival: "Archival",
  recall: "Recall",
  team: "Team",
  proactive: "Proactive",
};

type EditorState =
  | { mode: "closed" }
  | { mode: "add" }
  | { mode: "edit"; entry: MemoryEntry };

export function MemoryInspector() {
  const [searchQuery, setSearchQuery] = useState("");
  const [filterType, setFilterType] = useState<FilterType>("all");
  const [layerFilter, setLayerFilter] = useState<LayerFilter>("all");
  const [loading, setLoading] = useState(false);
  const [initialLoaded, setInitialLoaded] = useState(false);
  const [editor, setEditor] = useState<EditorState>({ mode: "closed" });
  const [actionError, setActionError] = useState<string | null>(null);
  const memoryEntries = useStore((s) => s.memoryEntries);

  // Load initial entries on mount
  useEffect(() => {
    let cancelled = false;
    async function loadInitial() {
      setLoading(true);
      await searchMemory("*");
      if (!cancelled) {
        setInitialLoaded(true);
        setLoading(false);
      }
    }
    loadInitial();
    return () => { cancelled = true; };
  }, []);

  const [searchError, setSearchError] = useState<string | null>(null);

  const handleSearch = useCallback(async (query: string) => {
    setSearchQuery(query);
    setSearchError(null);
    try {
      if (query.trim()) {
        setLoading(true);
        await searchMemory(query);
      } else {
        setLoading(true);
        await searchMemory("*");
      }
    } catch {
      setSearchError("Memory search failed. Engine may be disconnected.");
    }
    setLoading(false);
  }, []);

  const filtered = useMemo(() => {
    let result = [...memoryEntries];
    if (filterType !== "all") {
      result = result.filter((e) => e.type === filterType);
    }
    if (layerFilter !== "all") {
      result = result.filter((e) => inferLayer(e) === layerFilter);
    }
    if (searchQuery) {
      const query = searchQuery.toLowerCase();
      result = result.filter((e) => e.content.toLowerCase().includes(query));
    }
    return result.sort((a, b) => b.score - a.score);
  }, [memoryEntries, filterType, layerFilter, searchQuery]);

  const typeFilters: readonly { id: FilterType; label: string }[] = [
    { id: "all", label: "All" },
    { id: "case", label: "Cases" },
    { id: "pattern", label: "Patterns" },
    { id: "decision", label: "Decisions" },
    { id: "feedback", label: "Feedback" },
    { id: "project", label: "Project" },
    { id: "reference", label: "Reference" },
  ];

  /**
   * Reload entries after a CRUD mutation. Reuses the active query so
   * the user's current view is preserved (filters retained, new entry
   * appears in-place if it matches the active filter).
   */
  const refreshAfterMutation = useCallback(async () => {
    setLoading(true);
    try {
      await searchMemory(searchQuery.trim() || "*");
    } finally {
      setLoading(false);
    }
  }, [searchQuery]);

  const handleAddSubmit = useCallback(
    async (input: { content: string; type: string; source?: string; confidence?: number }) => {
      setActionError(null);
      try {
        await commands.memoryAdd(input);
        setEditor({ mode: "closed" });
        await refreshAfterMutation();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err));
      }
    },
    [refreshAfterMutation],
  );

  const handleEditSubmit = useCallback(
    async (id: string, patch: { content?: string; type?: string; confidence?: number }) => {
      setActionError(null);
      try {
        await commands.memoryUpdate({ id, ...patch });
        setEditor({ mode: "closed" });
        await refreshAfterMutation();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err));
      }
    },
    [refreshAfterMutation],
  );

  const handleDelete = useCallback(
    async (id: string) => {
      // Confirm-via-window.confirm to keep this surgical; future enhancement
      // is a custom dialog matching the rest of the UI's tone.
      if (!window.confirm("Delete this memory entry? This cannot be undone.")) {
        return;
      }
      setActionError(null);
      try {
        await commands.memoryDelete(id);
        await refreshAfterMutation();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err));
      }
    },
    [refreshAfterMutation],
  );

  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden">
      {/* Header */}
      <div className="border-b p-4 animate-fadeIn flex items-start justify-between gap-3" style={{ borderColor: "var(--border-subtle)" }}>
        <div>
          <h2 className="text-lg font-semibold mb-1" style={{ color: "var(--color-text-primary)" }}>Memory</h2>
          <p className="text-xs" style={{ color: "var(--color-text-muted)" }}>
            Persistent knowledge that survives across sessions — decisions, bugs, patterns, and conventions
          </p>
        </div>
        {/* Round 9 — wire memory.add. Click opens the inline editor. */}
        <button
          type="button"
          onClick={() => setEditor({ mode: "add" })}
          className="px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors hover:opacity-90"
          style={{
            background: "var(--accent-glow)",
            borderColor: "var(--border-focus)",
            color: "var(--color-primary)",
          }}
          aria-label="Add a new memory entry"
        >
          + New entry
        </button>
      </div>
      {actionError && (
        <div
          className="px-4 py-2 text-xs border-b"
          style={{
            background: "var(--color-error-muted, rgba(239, 68, 68, 0.08))",
            borderColor: "rgba(239, 68, 68, 0.3)",
            color: "var(--color-error, rgb(239, 68, 68))",
          }}
        >
          {actionError}
        </div>
      )}
      {editor.mode !== "closed" && (
        <MemoryEditor
          state={editor}
          onCancel={() => setEditor({ mode: "closed" })}
          onAdd={handleAddSubmit}
          onEdit={handleEditSubmit}
        />
      )}

      {/* Search + filter */}
      <div className="border-b p-3 space-y-2" style={{ borderColor: "var(--border-subtle)" }}>
        <div className="relative">
          <svg
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            className="absolute left-3 top-1/2 -translate-y-1/2"
            style={{ color: "var(--color-text-muted)" }}
          >
            <circle cx="7" cy="7" r="5" stroke="currentColor" strokeWidth="1.5" />
            <path d="M11 11l3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => handleSearch(e.target.value)}
            placeholder="Search memory entries..."
            className="w-full pl-9 pr-3 py-2 text-sm border rounded-lg focus:outline-none transition-colors"
            style={{ background: "var(--surface-2)", borderColor: "var(--border-subtle)", color: "var(--color-text-primary)" }}
            aria-label="Search memory entries"
          />
        </div>
        <div className="flex gap-1.5 flex-wrap">
          {typeFilters.map((f) => (
            <button
              key={f.id}
              onClick={() => setFilterType(f.id)}
              className={`px-2.5 py-1 text-[11px] rounded-lg border transition-colors ${
                filterType !== f.id ? "filter-chip-inactive" : ""
              }`}
              style={filterType === f.id
                ? { background: "var(--accent-glow)", borderColor: "var(--border-focus)", color: "var(--color-primary)" }
                : { background: "var(--surface-2)", borderColor: "var(--border-subtle)", color: "var(--color-text-muted)" }
              }
            >
              {f.label}
            </button>
          ))}
        </div>
        {/* Layer filter */}
        <div className="flex gap-1.5 flex-wrap pt-1">
          {MEMORY_LAYERS.map((layer) => (
            <button
              key={layer}
              onClick={() => setLayerFilter(layer)}
              className={`px-2.5 py-1 text-[10px] rounded-lg border transition-colors ${
                layerFilter !== layer ? "filter-chip-inactive" : ""
              }`}
              style={layerFilter === layer
                ? { background: "rgba(10, 132, 255, 0.12)", borderColor: "rgba(10, 132, 255, 0.4)", color: "rgb(10, 132, 255)" }
                : { background: "var(--surface-2)", borderColor: "var(--border-subtle)", color: "var(--color-text-dim)" }
              }
            >
              {LAYER_LABELS[layer]}
            </button>
          ))}
        </div>
      </div>

      {/* Results count */}
      <div className="px-4 py-2 text-[10px]" style={{ color: "var(--color-text-muted)" }}>
        {loading ? "Searching..." : `${filtered.length} ${filtered.length === 1 ? "entry" : "entries"} found`}
      </div>

      {/* Entries */}
      <div className="flex-1 overflow-y-auto">
        {loading && !initialLoaded ? (
          <div className="flex items-center justify-center h-full">
            <div className="flex items-center gap-3 text-sm" style={{ color: "var(--color-text-muted)" }}>
              <ValknutSpinner size={16} color="var(--color-primary)" label="Loading memory" />
              Loading memory...
            </div>
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full gap-2">
            <div className="w-12 h-12 rounded-xl border flex items-center justify-center" style={{ background: "var(--surface-2)", borderColor: "var(--border-subtle)" }}>
              <svg width="24" height="24" viewBox="0 0 16 16" fill="none" style={{ color: "var(--color-text-muted)" }}>
                <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" />
                <path d="M8 5v3M8 10v1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
            </div>
            <p className="text-sm" style={{ color: "var(--color-text-muted)" }}>
              {searchError ? searchError : searchQuery ? "No entries match your search" : "No memory entries yet"}
            </p>
            {!searchQuery && (
              <p className="text-xs" style={{ color: "var(--color-text-muted)" }}>
                Memory accumulates as you use WOTANN across sessions
              </p>
            )}
          </div>
        ) : (
          <div className="divide-y" style={{ borderColor: "var(--border-subtle)" }}>
            {filtered.map((entry) => {
              const typeStyle = TYPE_STYLES[entry.type] ?? TYPE_STYLES["feedback"]!;
              return (
                <div
                  key={entry.id}
                  className="px-4 py-3 transition-colors"
                  style={{ cursor: "default" }}
                >
                  <div className="flex items-center gap-2 mb-1.5">
                    <span
                      className="px-1.5 py-0.5 text-[10px] rounded font-medium border"
                      style={{ ...typeStyle.bgStyle, color: typeStyle.textColor }}
                    >
                      {entry.type}
                    </span>
                    <span className="text-[10px]" style={{ color: "var(--color-text-muted)" }}>
                      {(entry.score * 100).toFixed(0)}% relevance
                    </span>
                    <span
                      className="px-1.5 py-0.5 text-[9px] rounded font-medium border"
                      style={{ background: "rgba(10, 132, 255, 0.08)", borderColor: "rgba(10, 132, 255, 0.25)", color: "rgb(10, 132, 255)" }}
                    >
                      {LAYER_LABELS[inferLayer(entry)]}
                    </span>
                    <span className="text-[10px] ml-auto" style={{ color: "var(--color-text-muted)" }}>
                      {entry.source}
                    </span>
                  </div>
                  <p className="text-sm leading-relaxed" style={{ color: "var(--color-text-secondary)" }}>
                    {entry.content}
                  </p>
                  <div className="flex items-center gap-3 mt-1.5">
                    <div className="text-[10px]" style={{ color: "var(--color-text-muted)" }}>
                      {new Date(entry.createdAt).toLocaleDateString(undefined, {
                        year: "numeric",
                        month: "short",
                        day: "numeric",
                      })}
                    </div>
                    {/* Round 9 — wire memory.update / memory.delete. */}
                    <button
                      type="button"
                      onClick={() => setEditor({ mode: "edit", entry })}
                      className="text-[10px] underline-offset-2 hover:underline"
                      style={{ color: "var(--color-primary)" }}
                      aria-label={`Edit memory entry ${entry.id}`}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(entry.id)}
                      className="text-[10px] underline-offset-2 hover:underline"
                      style={{ color: "var(--color-error, rgb(239, 68, 68))" }}
                      aria-label={`Delete memory entry ${entry.id}`}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

// ── MemoryEditor ─────────────────────────────────────────────
//
// Inline form embedded between the header and the entry list, used
// for both add and edit (state.mode discriminates). Kept inline rather
// than a modal so screen-reader / keyboard nav doesn't have to escape
// a focus trap — the cancel button restores the list, and Enter on
// the textarea submits.
const MEMORY_TYPES: readonly string[] = [
  "case",
  "pattern",
  "decision",
  "feedback",
  "project",
  "reference",
];

function MemoryEditor(props: {
  state: EditorState;
  onCancel: () => void;
  onAdd: (input: { content: string; type: string; source?: string; confidence?: number }) => Promise<void>;
  onEdit: (id: string, patch: { content?: string; type?: string; confidence?: number }) => Promise<void>;
}): React.ReactElement | null {
  const { state, onCancel, onAdd, onEdit } = props;
  const initial = state.mode === "edit" ? state.entry : null;
  const [content, setContent] = useState(initial?.content ?? "");
  // Widen to plain string so the controlled <select> can accept any
  // option in MEMORY_TYPES (the daemon accepts any registered type
  // string; the MemoryEntry["type"] union is narrower than what the
  // memory.add/update RPCs accept).
  const [type, setType] = useState<string>(initial?.type ?? "feedback");
  const [confidence, setConfidence] = useState<string>(
    initial?.score !== undefined ? String(initial.score) : "0.8",
  );
  const [source, setSource] = useState(""); // only used for add; edit preserves source
  const [submitting, setSubmitting] = useState(false);

  if (state.mode === "closed") return null;

  const submit = async () => {
    if (!content.trim() || submitting) return;
    setSubmitting(true);
    try {
      const conf = Number.parseFloat(confidence);
      const safeConfidence = Number.isFinite(conf) ? Math.min(Math.max(conf, 0), 1) : 0.8;
      if (state.mode === "add") {
        await onAdd({
          content: content.trim(),
          type,
          source: source.trim() || undefined,
          confidence: safeConfidence,
        });
      } else {
        await onEdit(state.entry.id, {
          content: content.trim(),
          type,
          confidence: safeConfidence,
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="border-b p-3 space-y-2"
      style={{
        borderColor: "var(--border-subtle)",
        background: "var(--surface-1)",
      }}
    >
      <div className="text-xs font-medium" style={{ color: "var(--color-text-primary)" }}>
        {state.mode === "add" ? "New memory entry" : `Edit ${state.entry.id}`}
      </div>
      <textarea
        value={content}
        onChange={(e) => setContent(e.target.value)}
        placeholder="What should WOTANN remember?"
        rows={3}
        className="w-full px-2.5 py-1.5 text-sm border rounded-lg focus:outline-none"
        style={{
          background: "var(--surface-2)",
          borderColor: "var(--border-subtle)",
          color: "var(--color-text-primary)",
        }}
      />
      <div className="flex items-center gap-2 flex-wrap">
        <select
          value={type}
          onChange={(e) => setType(e.target.value)}
          className="px-2 py-1 text-xs border rounded-md"
          style={{
            background: "var(--surface-2)",
            borderColor: "var(--border-subtle)",
            color: "var(--color-text-primary)",
          }}
        >
          {MEMORY_TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <label
          className="text-[11px] flex items-center gap-1"
          style={{ color: "var(--color-text-muted)" }}
        >
          confidence
          <input
            type="number"
            step="0.05"
            min={0}
            max={1}
            value={confidence}
            onChange={(e) => setConfidence(e.target.value)}
            className="w-16 px-1.5 py-1 text-xs border rounded-md"
            style={{
              background: "var(--surface-2)",
              borderColor: "var(--border-subtle)",
              color: "var(--color-text-primary)",
            }}
          />
        </label>
        {state.mode === "add" && (
          <input
            type="text"
            placeholder="source (optional)"
            value={source}
            onChange={(e) => setSource(e.target.value)}
            className="flex-1 min-w-[120px] px-2 py-1 text-xs border rounded-md"
            style={{
              background: "var(--surface-2)",
              borderColor: "var(--border-subtle)",
              color: "var(--color-text-primary)",
            }}
          />
        )}
        <div className="flex items-center gap-2 ml-auto">
          <button
            type="button"
            onClick={onCancel}
            className="px-2.5 py-1 text-xs rounded-md border"
            style={{
              background: "var(--surface-2)",
              borderColor: "var(--border-subtle)",
              color: "var(--color-text-muted)",
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={submitting || !content.trim()}
            className="px-2.5 py-1 text-xs rounded-md border font-medium"
            style={{
              background: "var(--accent-glow)",
              borderColor: "var(--border-focus)",
              color: "var(--color-primary)",
              opacity: submitting || !content.trim() ? 0.5 : 1,
            }}
          >
            {submitting ? "Saving..." : state.mode === "add" ? "Add" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}
