/**
 * `wotann episodes` — cross-surface CLI for the EpisodicMemory store.
 *
 * Memory #12240 confirmed the EpisodicMemory class was fully implemented
 * but had ZERO user-facing surface. This module is the CLI half of closing
 * that gap. The daemon (kairos-rpc.ts) exposes `episodes.list/get/recall/
 * patterns/start/recordEvent/complete`; this CLI wraps those calls.
 *
 * Subcommands:
 *   - `wotann episodes list [--outcome <success|failure|partial|abandoned|in-progress>] [--limit N]`
 *   - `wotann episodes get <id>`
 *   - `wotann episodes recall <keyword> [--hops N]`
 *   - `wotann episodes patterns [--outcome ...] [--min-occurrences N]`
 *
 * Two transport paths share one implementation:
 *  1. Thin-client: when a daemon is running, route through `ThinRPCClient`
 *     so the CLI never instantiates the full WotannRuntime.
 *  2. Direct: when given an `EpisodicMemory` instance (tests / embedded
 *     callers), bypass the daemon and hit the store directly.
 *
 * Quality bars:
 *   QB#6 honest stubs — failures surface as typed `{ ok: false, reason }`,
 *        never silent zero-result envelopes.
 *   QB#7 per-call state — every invocation builds a fresh transport and a
 *        fresh result object; no module-level mutable state.
 *   QB#19 zombie-free — every exported function has a test in
 *        tests/cli/episodes-cmd.test.ts AND a caller in this PR's surfaces.
 */

import type { EpisodicMemory, Episode, EpisodeEvent } from "../../memory/episodic-memory.js";

// ── Shared option / result types ────────────────────────

export type EpisodeOutcomeFilter = "success" | "failure" | "partial" | "abandoned" | "in-progress";

export interface EpisodesListOptions {
  readonly outcome?: EpisodeOutcomeFilter;
  readonly limit?: number;
}

export interface EpisodesRecallOptions {
  readonly keyword: string;
  readonly hops?: number;
}

export interface EpisodesPatternsOptions {
  readonly outcome?: EpisodeOutcomeFilter;
  readonly minOccurrences?: number;
}

export interface EpisodesGetOptions {
  readonly id: string;
}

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

export interface CrossEpisodePatternDto {
  readonly pattern: string;
  readonly episodeIds: readonly string[];
  readonly occurrences: number;
  readonly confidence: number;
}

export interface RecallResultDto {
  readonly episode: EpisodeSummaryDto;
  readonly hop: number;
  readonly sharedTags: readonly string[];
}

export type EpisodesCommandResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly reason: string };

// ── Direct (in-process EpisodicMemory) handlers ────────

/**
 * In-process variant. Use when the caller already owns an EpisodicMemory
 * instance — tests, embedded callers, daemon-side runtime queries.
 */
export function listEpisodesDirect(
  ep: EpisodicMemory,
  options: EpisodesListOptions = {},
): EpisodesCommandResult<readonly EpisodeSummaryDto[]> {
  const limit = clampLimit(options.limit, 20, 500);
  const summaries = ep.search({
    outcome: options.outcome,
    maxResults: limit,
  });
  return {
    ok: true,
    data: summaries.map(toSummaryDto),
  };
}

export function getEpisodeDirect(
  ep: EpisodicMemory,
  options: EpisodesGetOptions,
): EpisodesCommandResult<EpisodeDto | null> {
  if (typeof options.id !== "string" || options.id.length === 0) {
    return { ok: false, reason: "id is required" };
  }
  const full = ep.recall(options.id);
  return { ok: true, data: full ? toEpisodeDto(full) : null };
}

export function recallEpisodesDirect(
  ep: EpisodicMemory,
  options: EpisodesRecallOptions,
): EpisodesCommandResult<readonly RecallResultDto[]> {
  const keyword = options.keyword.toLowerCase().trim();
  if (keyword.length === 0) {
    return { ok: false, reason: "keyword is required" };
  }
  const hops = clampLimit(options.hops, 2, 5);
  const results = ep.multiHopRecall(keyword, hops);
  return {
    ok: true,
    data: results.map((r) => ({
      episode: toSummaryDto(r.episode),
      hop: r.hop,
      sharedTags: [...r.sharedTags],
    })),
  };
}

export function patternsDirect(
  ep: EpisodicMemory,
  options: EpisodesPatternsOptions = {},
): EpisodesCommandResult<readonly CrossEpisodePatternDto[]> {
  const minOccurrences = clampLimit(options.minOccurrences, 2, 100);
  let tags: readonly string[] | undefined;
  if (options.outcome !== undefined) {
    const summaries = ep.search({ outcome: options.outcome, maxResults: 500 });
    const tagSet = new Set<string>();
    for (const s of summaries) {
      for (const tag of s.tags) tagSet.add(tag);
    }
    tags = [...tagSet];
    if (tags.length === 0) return { ok: true, data: [] };
  }
  const patterns = ep.findPatterns(tags, minOccurrences);
  return {
    ok: true,
    data: patterns.map((p) => ({
      pattern: p.pattern,
      episodeIds: [...p.episodeIds],
      occurrences: p.occurrences,
      confidence: p.confidence,
    })),
  };
}

// ── Thin-client (daemon RPC) handlers ──────────────────

/**
 * RPC dispatch surface — narrow enough that tests can supply a mock
 * without spinning up a UDS server. Mirrors ThinRPCClient.call's signature.
 */
export interface EpisodesRpcDispatch {
  readonly call: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
}

export async function listEpisodesViaRpc(
  rpc: EpisodesRpcDispatch,
  options: EpisodesListOptions = {},
): Promise<EpisodesCommandResult<readonly EpisodeSummaryDto[]>> {
  try {
    const params: Record<string, unknown> = {};
    if (options.limit !== undefined) params["limit"] = options.limit;
    if (options.outcome !== undefined) params["outcome"] = options.outcome;
    const result = (await rpc.call("episodes.list", params)) as {
      episodes?: readonly EpisodeSummaryDto[];
    };
    return { ok: true, data: result.episodes ?? [] };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

export async function getEpisodeViaRpc(
  rpc: EpisodesRpcDispatch,
  options: EpisodesGetOptions,
): Promise<EpisodesCommandResult<EpisodeDto | null>> {
  if (typeof options.id !== "string" || options.id.length === 0) {
    return { ok: false, reason: "id is required" };
  }
  try {
    const result = (await rpc.call("episodes.get", { id: options.id })) as {
      episode?: EpisodeDto | null;
    };
    return { ok: true, data: result.episode ?? null };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

export async function recallEpisodesViaRpc(
  rpc: EpisodesRpcDispatch,
  options: EpisodesRecallOptions,
): Promise<EpisodesCommandResult<readonly RecallResultDto[]>> {
  if (typeof options.keyword !== "string" || options.keyword.trim().length === 0) {
    return { ok: false, reason: "keyword is required" };
  }
  try {
    const params: Record<string, unknown> = { keyword: options.keyword };
    if (options.hops !== undefined) params["hops"] = options.hops;
    const result = (await rpc.call("episodes.recall", params)) as {
      episodes?: readonly RecallResultDto[];
    };
    return { ok: true, data: result.episodes ?? [] };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

export async function patternsViaRpc(
  rpc: EpisodesRpcDispatch,
  options: EpisodesPatternsOptions = {},
): Promise<EpisodesCommandResult<readonly CrossEpisodePatternDto[]>> {
  try {
    const params: Record<string, unknown> = {};
    if (options.outcome !== undefined) params["outcome"] = options.outcome;
    if (options.minOccurrences !== undefined) params["minOccurrences"] = options.minOccurrences;
    const result = (await rpc.call("episodes.patterns", params)) as {
      patterns?: readonly CrossEpisodePatternDto[];
    };
    return { ok: true, data: result.patterns ?? [] };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

// ── Formatters (pure renderers) ────────────────────────

/**
 * Render an episode summary list for the terminal. Pure; the same render
 * is reused by the TUI slash handler and the thin-client one-shot flow.
 */
export function formatEpisodeList(summaries: readonly EpisodeSummaryDto[]): string {
  if (summaries.length === 0) {
    return "No episodes recorded yet. Episodes start when a task begins.";
  }
  const lines: string[] = [];
  lines.push(`Episodes (${summaries.length}):`);
  lines.push("─".repeat(60));
  for (const s of summaries) {
    const outcome = s.outcome.padEnd(12);
    const cost = `$${s.cost.toFixed(3)}`;
    const durationS = Math.round(s.durationMs / 1000);
    const id = s.id.length > 24 ? s.id.slice(0, 21) + "..." : s.id;
    lines.push(
      `  ${outcome}  ${id.padEnd(28)}  ${cost.padStart(8)}  ${`${durationS}s`.padStart(8)}  ${s.eventCount} ev`,
    );
    lines.push(`     ${s.title}`);
    if (s.tags.length > 0) lines.push(`     tags: ${s.tags.join(", ")}`);
  }
  return lines.join("\n");
}

export function formatEpisode(ep: EpisodeDto): string {
  const lines: string[] = [];
  lines.push(`Episode: ${ep.id}`);
  lines.push("─".repeat(60));
  lines.push(`  Title:   ${ep.title}`);
  lines.push(`  Outcome: ${ep.outcome}`);
  lines.push(`  Started: ${ep.startedAt}`);
  if (ep.completedAt !== undefined) lines.push(`  Ended:   ${ep.completedAt}`);
  lines.push(`  Cost:    $${ep.totalCost.toFixed(4)}`);
  lines.push(`  Tokens:  ${ep.totalTokensUsed}`);
  lines.push(`  Tags:    ${ep.tags.join(", ") || "(none)"}`);
  if (ep.strategies.length > 0) lines.push(`  Strategies: ${ep.strategies.join(", ")}`);
  if (ep.lessonsLearned.length > 0) {
    lines.push("  Lessons:");
    for (const l of ep.lessonsLearned) lines.push(`    - ${l}`);
  }
  lines.push("");
  lines.push(`Events (${ep.events.length}):`);
  for (const e of ep.events) {
    const file = e.file ? ` [${e.file}]` : "";
    lines.push(`  ${e.timestamp}  ${e.type.padEnd(10)} ${e.description}${file}`);
  }
  return lines.join("\n");
}

export function formatPatterns(patterns: readonly CrossEpisodePatternDto[]): string {
  if (patterns.length === 0) return "No recurring patterns found.";
  const lines: string[] = [];
  lines.push(`Patterns (${patterns.length}):`);
  lines.push("─".repeat(60));
  for (const p of patterns) {
    const conf = `${(p.confidence * 100).toFixed(0)}%`;
    lines.push(`  ${p.occurrences}×  ${conf.padStart(4)}  ${p.pattern}`);
    lines.push(`     episodes: ${p.episodeIds.length}`);
  }
  return lines.join("\n");
}

// ── Internal helpers ───────────────────────────────────

function clampLimit(value: number | undefined, defaultValue: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return defaultValue;
  return Math.min(Math.floor(value), max);
}

function toSummaryDto(s: {
  readonly id: string;
  readonly title: string;
  readonly outcome: string;
  readonly startedAt: number;
  readonly duration: number;
  readonly eventCount: number;
  readonly cost: number;
  readonly tags: readonly string[];
}): EpisodeSummaryDto {
  return {
    id: s.id,
    title: s.title,
    outcome: s.outcome,
    startedAt: new Date(s.startedAt).toISOString(),
    durationMs: s.duration,
    eventCount: s.eventCount,
    cost: s.cost,
    tags: [...s.tags],
  };
}

function toEpisodeEventDto(e: EpisodeEvent): EpisodeEventDto {
  const out: EpisodeEventDto = {
    timestamp: new Date(e.timestamp).toISOString(),
    type: e.type,
    description: e.description,
    ...(e.file !== undefined ? { file: e.file } : {}),
    ...(e.tokensUsed !== undefined ? { tokensUsed: e.tokensUsed } : {}),
    ...(e.cost !== undefined ? { cost: e.cost } : {}),
  };
  return out;
}

function toEpisodeDto(ep: Episode): EpisodeDto {
  const out: EpisodeDto = {
    id: ep.id,
    title: ep.title,
    taskDescription: ep.taskDescription,
    startedAt: new Date(ep.startedAt).toISOString(),
    outcome: ep.outcome,
    events: ep.events.map(toEpisodeEventDto),
    filesModified: [...ep.filesModified],
    totalTokensUsed: ep.totalTokensUsed,
    totalCost: ep.totalCost,
    provider: ep.provider,
    model: ep.model,
    strategies: [...ep.strategies],
    errorsEncountered: [...ep.errorsEncountered],
    lessonsLearned: [...ep.lessonsLearned],
    tags: [...ep.tags],
    ...(ep.completedAt !== undefined
      ? { completedAt: new Date(ep.completedAt).toISOString() }
      : {}),
  };
  return out;
}
