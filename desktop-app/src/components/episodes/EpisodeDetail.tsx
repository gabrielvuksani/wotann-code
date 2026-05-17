/**
 * EpisodeDetail — event-by-event view for a single Episode.
 *
 * Mounted by EpisodesPanel when the user clicks an episode row. Surfaces:
 *   - Header card with outcome, cost, tokens, duration, tags
 *   - Strategies / lessons / errors learned
 *   - Event timeline with file links + per-event token/cost
 *
 * Wire surface: `episodes.get { id }` → { episode: EpisodeDto | null }
 *
 * Quality bars:
 *   QB#1  immutability — state holds the immutable EpisodeDto returned by
 *         the RPC; never mutated in place.
 *   QB#6  honest stubs — null result surfaces "episode not found" instead
 *         of a confusing empty timeline.
 */

import { useCallback, useEffect, useState, type ReactElement } from "react";
import { commands } from "../../hooks/useTauriCommand";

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

export interface EpisodeEventDto {
  readonly timestamp: string;
  readonly type: string;
  readonly description: string;
  readonly file?: string;
  readonly tokensUsed?: number;
  readonly cost?: number;
}

export interface EpisodeDto {
  readonly id: string;
  readonly title: string;
  readonly taskDescription: string;
  readonly startedAt: string;
  readonly completedAt?: string;
  readonly outcome: string;
  readonly events: readonly EpisodeEventDto[];
  readonly filesModified: readonly string[];
  readonly totalTokensUsed: number;
  readonly totalCost: number;
  readonly provider: string;
  readonly model: string;
  readonly strategies: readonly string[];
  readonly errorsEncountered: readonly string[];
  readonly lessonsLearned: readonly string[];
  readonly tags: readonly string[];
}

interface EpisodeDetailProps {
  readonly id: string;
  readonly onClose: () => void;
}

const EVENT_TYPE_COLOR: Readonly<Record<string, string>> = {
  start: "#2563eb",
  plan: "#7c3aed",
  edit: "#0891b2",
  test: "#16a34a",
  error: "#dc2626",
  fix: "#ea580c",
  verify: "#16a34a",
  complete: "#16a34a",
  abandon: "#6b7280",
  decision: "#7c3aed",
  discovery: "#ca8a04",
};

export function EpisodeDetail(props: EpisodeDetailProps): ReactElement {
  const { id, onClose } = props;
  const [episode, setEpisode] = useState<EpisodeDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await callRpc<{ episode: EpisodeDto | null }>("episodes.get", { id });
      setEpisode(res?.episode ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (loading && episode === null) {
    return <div style={{ padding: 16, fontSize: 13 }}>Loading episode…</div>;
  }

  if (error) {
    return (
      <div style={{ padding: 16, color: "#dc2626", fontSize: 13 }}>
        Failed to load episode: {error}
        <button onClick={onClose} style={{ marginLeft: 8 }}>
          Back
        </button>
      </div>
    );
  }

  if (episode === null) {
    return (
      <div style={{ padding: 16, fontSize: 13 }}>
        Episode not found: <code>{id}</code>
        <button onClick={onClose} style={{ marginLeft: 8 }}>
          Back
        </button>
      </div>
    );
  }

  const durationS = episode.completedAt
    ? Math.round(
        (Date.parse(episode.completedAt) - Date.parse(episode.startedAt)) / 1000,
      )
    : 0;

  return (
    <div style={{ padding: 16, fontSize: 13, fontFamily: "system-ui, sans-serif" }}>
      <div style={{ display: "flex", alignItems: "center", marginBottom: 12 }}>
        <button onClick={onClose} style={{ fontSize: 11, marginRight: 12 }}>
          ← Back
        </button>
        <strong style={{ flex: 1 }}>{episode.title}</strong>
        <span style={{ fontSize: 11, color: "#6b7280" }}>{episode.outcome}</span>
      </div>

      <div
        style={{
          padding: 12,
          background: "rgba(0,0,0,0.02)",
          borderRadius: 4,
          marginBottom: 12,
          fontSize: 12,
          color: "#374151",
        }}
      >
        <div>Provider: {episode.provider}</div>
        <div>Model: {episode.model}</div>
        <div>
          Cost: ${episode.totalCost.toFixed(4)} · Tokens: {episode.totalTokensUsed} · Duration:{" "}
          {durationS}s
        </div>
        <div>
          Started: {episode.startedAt}
          {episode.completedAt && ` · Ended: ${episode.completedAt}`}
        </div>
        {episode.tags.length > 0 && (
          <div style={{ marginTop: 4 }}>
            tags:{" "}
            {episode.tags.map((t) => (
              <span
                key={t}
                style={{
                  display: "inline-block",
                  padding: "1px 6px",
                  background: "rgba(0,0,0,0.04)",
                  borderRadius: 2,
                  marginRight: 4,
                  fontSize: 10,
                }}
              >
                {t}
              </span>
            ))}
          </div>
        )}
      </div>

      {episode.strategies.length > 0 && (
        <Section title={`Strategies (${episode.strategies.length})`}>
          {episode.strategies.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </Section>
      )}

      {episode.lessonsLearned.length > 0 && (
        <Section title={`Lessons (${episode.lessonsLearned.length})`}>
          {episode.lessonsLearned.map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </Section>
      )}

      {episode.errorsEncountered.length > 0 && (
        <Section title={`Errors (${episode.errorsEncountered.length})`}>
          {episode.errorsEncountered.map((e, i) => (
            <li key={i} style={{ color: "#dc2626" }}>
              {e}
            </li>
          ))}
        </Section>
      )}

      <Section title={`Events (${episode.events.length})`}>
        <div style={{ display: "flex", flexDirection: "column" }}>
          {episode.events.map((e, i) => {
            const color = EVENT_TYPE_COLOR[e.type] ?? "#374151";
            return (
              <div
                key={i}
                style={{
                  display: "flex",
                  padding: "6px 8px",
                  borderLeft: `3px solid ${color}`,
                  background: "rgba(0,0,0,0.02)",
                  marginBottom: 4,
                  borderRadius: 2,
                }}
              >
                <div
                  style={{
                    minWidth: 80,
                    color: color,
                    fontWeight: 600,
                    fontSize: 11,
                  }}
                >
                  {e.type}
                </div>
                <div style={{ flex: 1, fontSize: 11, color: "#374151" }}>
                  <div>{e.description}</div>
                  {e.file !== undefined && (
                    <div style={{ fontSize: 10, color: "#6b7280", fontFamily: "monospace" }}>
                      {e.file}
                    </div>
                  )}
                  <div style={{ fontSize: 9, color: "#9ca3af", marginTop: 2 }}>
                    {e.timestamp}
                    {e.tokensUsed !== undefined && ` · ${e.tokensUsed} tok`}
                    {e.cost !== undefined && ` · $${e.cost.toFixed(4)}`}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </Section>
    </div>
  );
}

function Section({
  title,
  children,
}: {
  readonly title: string;
  readonly children: React.ReactNode;
}): ReactElement {
  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ fontSize: 11, color: "#6b7280", marginBottom: 4 }}>{title}</div>
      <ul style={{ margin: 0, paddingLeft: 20, fontSize: 12, color: "#374151" }}>{children}</ul>
    </div>
  );
}
