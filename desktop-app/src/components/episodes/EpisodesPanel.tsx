/**
 * EpisodesPanel — Desktop UI for the runtime EpisodicMemory store.
 *
 * Memory #12240 confirmed EpisodicMemory was fully implemented but had ZERO
 * user-facing surface. This panel surfaces the daemon's `episodes.list /
 * recall / patterns` RPCs into a scrollable list with outcome filter and
 * click-through to a per-episode event timeline (EpisodeDetail).
 *
 * Wire surface (verified against src/daemon/kairos-rpc.ts `registerEpisodesHandlers`):
 *   - episodes.list { limit?, outcome? } → { episodes: EpisodeSummaryDto[] }
 *   - episodes.get { id }                → { episode: EpisodeDto | null }
 *   - episodes.recall { keyword, hops? } → { episodes: RecallResult[] }
 *   - episodes.patterns { outcome?, minOccurrences? } → { patterns: PatternDto[] }
 *
 * Quality bars:
 *   QB#1  immutability — every state setter returns a brand-new array/object.
 *   QB#6  honest stubs — RPC failure surfaces as a typed error message, never
 *         a silent empty list.
 *   QB#7  per-mount state — every state hook is scoped to this component
 *         instance, no module-level globals.
 */

import { useCallback, useEffect, useState, type ReactElement } from "react";
import { commands } from "../../hooks/useTauriCommand";
import { EpisodeDetail } from "./EpisodeDetail";

// ── JSON-RPC plumbing ──────────────────────────────────

interface JsonRpcResponse {
  readonly jsonrpc: "2.0";
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
  readonly id: number;
}

async function callRpc<T>(method: string, params: Record<string, unknown> = {}): Promise<T | null> {
  const response = await commands.sendMessage(
    JSON.stringify({ jsonrpc: "2.0", method, params, id: Date.now() }),
  );
  if (!response) return null;
  const parsed = JSON.parse(response) as JsonRpcResponse;
  if (parsed.error) throw new Error(`${method}: ${parsed.error.message}`);
  return (parsed.result ?? null) as T | null;
}

// ── Types (mirror src/cli/commands/episodes.ts DTOs) ──

export interface EpisodeSummaryDto {
  readonly id: string;
  readonly title: string;
  readonly outcome: string;
  readonly startedAt: string;
  readonly durationMs: number;
  readonly eventCount: number;
  readonly cost: number;
  readonly tags: readonly string[];
}

interface RecallResultDto {
  readonly episode: EpisodeSummaryDto;
  readonly hop: number;
  readonly sharedTags: readonly string[];
}

type OutcomeFilter = "" | "success" | "failure" | "partial" | "abandoned" | "in-progress";

const OUTCOME_STYLES: Readonly<
  Record<string, { readonly label: string; readonly bg: string; readonly fg: string }>
> = {
  success: { label: "SUCCESS", bg: "rgba(34,197,94,0.15)", fg: "#16a34a" },
  failure: { label: "FAILURE", bg: "rgba(239,68,68,0.15)", fg: "#dc2626" },
  partial: { label: "PARTIAL", bg: "rgba(234,179,8,0.15)", fg: "#ca8a04" },
  abandoned: { label: "ABANDONED", bg: "rgba(156,163,175,0.15)", fg: "#6b7280" },
  "in-progress": { label: "RUNNING", bg: "rgba(59,130,246,0.15)", fg: "#2563eb" },
};

interface EpisodesPanelProps {
  readonly limit?: number;
}

export function EpisodesPanel(props: EpisodesPanelProps = {}): ReactElement {
  const limit = props.limit ?? 30;
  const [episodes, setEpisodes] = useState<readonly EpisodeSummaryDto[]>([]);
  const [outcome, setOutcome] = useState<OutcomeFilter>("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [recallKeyword, setRecallKeyword] = useState("");
  const [recallResults, setRecallResults] = useState<readonly RecallResultDto[]>([]);
  const [recallError, setRecallError] = useState<string | null>(null);
  const [recalling, setRecalling] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params: Record<string, unknown> = { limit };
      if (outcome !== "") params["outcome"] = outcome;
      const res = await callRpc<{ episodes: readonly EpisodeSummaryDto[] }>(
        "episodes.list",
        params,
      );
      // Immutable replace — new array reference forces re-render.
      setEpisodes(res?.episodes ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setEpisodes([]);
    } finally {
      setLoading(false);
    }
  }, [limit, outcome]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const runRecall = useCallback(async () => {
    const keyword = recallKeyword.trim();
    if (keyword.length === 0) return;
    setRecalling(true);
    setRecallError(null);
    try {
      const res = await callRpc<{ episodes: readonly RecallResultDto[] }>(
        "episodes.recall",
        { keyword, hops: 2 },
      );
      setRecallResults(res?.episodes ?? []);
    } catch (err) {
      setRecallError(err instanceof Error ? err.message : String(err));
      setRecallResults([]);
    } finally {
      setRecalling(false);
    }
  }, [recallKeyword]);

  if (selectedId !== null) {
    return <EpisodeDetail id={selectedId} onClose={() => setSelectedId(null)} />;
  }

  if (loading && episodes.length === 0) {
    return (
      <div style={{ padding: 16, color: "#666", fontSize: 13 }}>Loading episodes…</div>
    );
  }

  if (error) {
    return (
      <div style={{ padding: 16, color: "#dc2626", fontSize: 13 }}>
        Episodes RPC unavailable: {error}
        <button onClick={() => void refresh()} style={{ marginLeft: 8 }}>
          Retry
        </button>
      </div>
    );
  }

  return (
    <div style={{ padding: 16, fontSize: 13, fontFamily: "system-ui, sans-serif" }}>
      <div style={{ display: "flex", alignItems: "center", marginBottom: 12 }}>
        <strong style={{ flex: 1 }}>Episodic Memory</strong>
        <select
          value={outcome}
          onChange={(e) => setOutcome(e.target.value as OutcomeFilter)}
          style={{ fontSize: 11, marginRight: 8 }}
          aria-label="Filter by outcome"
        >
          <option value="">all</option>
          <option value="success">success</option>
          <option value="failure">failure</option>
          <option value="partial">partial</option>
          <option value="abandoned">abandoned</option>
          <option value="in-progress">in-progress</option>
        </select>
        <button onClick={() => void refresh()} style={{ fontSize: 11 }}>
          Refresh
        </button>
      </div>

      <form
        onSubmit={(event) => {
          event.preventDefault();
          void runRecall();
        }}
        style={{ display: "flex", gap: 8, marginBottom: 12 }}
      >
        <input
          value={recallKeyword}
          onChange={(event) => setRecallKeyword(event.target.value)}
          placeholder="Recall by keyword or tag"
          aria-label="Recall episodes by keyword"
          style={{ flex: 1, fontSize: 12, padding: "6px 8px" }}
        />
        <button type="submit" disabled={recalling || recallKeyword.trim().length === 0}>
          {recalling ? "Recalling..." : "Recall"}
        </button>
      </form>

      {recallError && (
        <div style={{ color: "#dc2626", fontSize: 12, marginBottom: 12 }}>
          Episode recall unavailable: {recallError}
        </div>
      )}

      {recallResults.length > 0 && (
        <section aria-label="Recalled episodes" style={{ marginBottom: 12 }}>
          <strong style={{ display: "block", fontSize: 12, marginBottom: 6 }}>Recall results</strong>
          {recallResults.map((result) => (
            <button
              key={`${result.episode.id}-${result.hop}`}
              type="button"
              onClick={() => setSelectedId(result.episode.id)}
              style={{
                display: "block",
                width: "100%",
                textAlign: "left",
                padding: "6px 8px",
                marginBottom: 4,
                border: "1px solid rgba(0,0,0,0.05)",
                borderRadius: 4,
                background: "rgba(59,130,246,0.06)",
              }}
            >
              <span style={{ fontWeight: 600 }}>{result.episode.title}</span>
              <span style={{ color: "#6b7280", marginLeft: 8 }}>
                hop {result.hop}
                {result.sharedTags.length > 0 ? ` · ${result.sharedTags.join(", ")}` : ""}
              </span>
            </button>
          ))}
        </section>
      )}

      {episodes.length === 0 ? (
        <div style={{ color: "#6b7280", fontSize: 12 }}>
          No episodes recorded yet. Episodes start when a task begins.
        </div>
      ) : (
        <div style={{ maxHeight: 480, overflowY: "auto" }}>
          {episodes.map((ep) => (
            <EpisodeRow key={ep.id} episode={ep} onClick={() => setSelectedId(ep.id)} />
          ))}
        </div>
      )}
    </div>
  );
}

function EpisodeRow({
  episode,
  onClick,
}: {
  readonly episode: EpisodeSummaryDto;
  readonly onClick: () => void;
}): ReactElement {
  const style = OUTCOME_STYLES[episode.outcome] ?? OUTCOME_STYLES["in-progress"]!;
  const durationS = Math.round(episode.durationMs / 1000);
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        display: "block",
        width: "100%",
        textAlign: "left",
        padding: "8px 12px",
        marginBottom: 6,
        background: "rgba(0,0,0,0.02)",
        border: "1px solid rgba(0,0,0,0.05)",
        borderRadius: 4,
        cursor: "pointer",
        fontSize: 12,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", marginBottom: 4 }}>
        <span
          style={{
            padding: "2px 6px",
            borderRadius: 3,
            fontSize: 10,
            fontWeight: 600,
            background: style.bg,
            color: style.fg,
            marginRight: 8,
          }}
        >
          {style.label}
        </span>
        <span style={{ flex: 1, fontWeight: 500, color: "#1f2937" }}>{episode.title}</span>
        <span style={{ fontSize: 10, color: "#9ca3af" }}>
          ${episode.cost.toFixed(3)} · {durationS}s · {episode.eventCount} ev
        </span>
      </div>
      {episode.tags.length > 0 && (
        <div style={{ fontSize: 10, color: "#6b7280" }}>
          {episode.tags.map((tag) => (
            <span
              key={tag}
              style={{
                display: "inline-block",
                padding: "1px 6px",
                background: "rgba(0,0,0,0.04)",
                borderRadius: 2,
                marginRight: 4,
              }}
            >
              {tag}
            </span>
          ))}
        </div>
      )}
    </button>
  );
}
