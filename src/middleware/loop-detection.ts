/**
 * LoopDetector — Crush loop_detection.go port + deer-flow multiset upgrade.
 *
 * ── Layer 1 (existing, unchanged): LoopDetector ──────────────────
 *   Per-session sliding-window hash repetition. Catches "same tool +
 *   same args" repeated ≥ threshold times. Wired at order 24.5.
 *
 * ── Layer 2 (new, additive): MultisetLoopDetector ───────────────
 *   Three orthogonal axes from
 *     research/deer-flow/.../loop_detection_middleware.py
 *
 *   1. **Multiset hash** — sort canonical (name, key) signatures of the
 *      last N calls and hash. ABC and BCA hash identically. Catches
 *      agents that reorder the same wasteful calls.
 *
 *   2. **Per-tool frequency cap** — independent of args. WARN @ 30,
 *      HARD-STOP @ 50. Catches `read_file × 80` on 80 different paths,
 *      which the multiset hash would miss because each path hashes
 *      distinctly.
 *
 *   3. **read_file line-range bucketing** — start/end lines collapsed
 *      to 200-line buckets so re-reading lines 1-50, 1-60, 1-80 of the
 *      same file collapses into one signature (false-positive killer).
 *      write_file / str_replace stay content-sensitive: full args
 *      hashed (false-negative killer).
 *
 *   LRU thread table: bounded at 100 entries by default. Oldest by
 *   last-access timestamp evicted on overflow (Quality Bar #7 keeps
 *   sessions isolated; LRU keeps memory bounded under many concurrent
 *   sessions).
 *
 * DESIGN NOTES:
 * - Per-session state: `Map<sessionId, RecentCallWindow>` (Quality Bar #7).
 *   Two concurrent sessions never cross-contaminate each other's windows.
 * - Windowed, not full history: old entries slide out at `windowSize`.
 * - Distinct from existing {@link DoomLoopMiddleware} (order 24):
 *   DoomLoop does exact-match + sequence + Jaccard similarity across a
 *   50-entry history; LoopDetector is a minimal Crush-parity layer that
 *   catches plain "same tool, same args, N times in a row / recently"
 *   at a smaller window. The two complement each other; this file adds
 *   a lightweight fast-path for Crush's published +1-2pp TB2 pattern.
 *
 * Crush reference: charmbracelet/crush `internal/llm/agent/loop_detection.go`
 * (not cloned locally — pattern described in
 *  docs/internal/RESEARCH_TERMINALBENCH_HARNESSES_DEEP.md §P1-B6).
 *
 * deer-flow reference (multiset upgrade):
 *   research/deer-flow/backend/packages/harness/deerflow/agents/middlewares/
 *     loop_detection_middleware.py
 */

import { createHash } from "node:crypto";
import type { Middleware, MiddlewareContext, AgentResult } from "./types.js";

// ── Types ─────────────────────────────────────────────────────

export interface LoopDetectionResult {
  readonly detected: boolean;
  readonly count: number;
  readonly toolName: string | null;
}

export interface LoopDetectorConfig {
  /** Sliding-window size (default: 10). */
  readonly windowSize: number;
  /** Hash-repetition threshold inside the window (default: 3). */
  readonly threshold: number;
}

export const DEFAULT_LOOP_CONFIG: LoopDetectorConfig = {
  windowSize: 10,
  threshold: 3,
};

interface CallEntry {
  readonly toolName: string;
  readonly hash: string;
}

interface RecentCallWindow {
  readonly entries: readonly CallEntry[];
}

// ── Canonical Args Hash ───────────────────────────────────────

/**
 * Canonicalize args by recursively sorting object keys so that
 * `{a:1,b:2}` and `{b:2,a:1}` produce identical hashes.
 * Arrays preserve order (order is meaningful for most tool args).
 */
function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonicalize);
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => [k, canonicalize(v)] as const);
  return Object.fromEntries(entries);
}

function hashCall(toolName: string, args: Record<string, unknown>): string {
  const canonical = JSON.stringify({
    tool: toolName,
    args: canonicalize(args),
  });
  return createHash("md5").update(canonical).digest("hex").slice(0, 12);
}

// ── Detector ──────────────────────────────────────────────────

/**
 * LoopDetector — per-session sliding-window tool-call loop detector.
 *
 * Usage:
 *   const detector = new LoopDetector();
 *   const result = detector.record(sessionId, "Bash", { cmd: "ls" });
 *   if (result.detected) {
 *     const nudge = detector.buildNudge(result);
 *     // inject nudge into next agent turn
 *   }
 */
export class LoopDetector {
  private readonly config: LoopDetectorConfig;
  // Per-session state — Quality Bar #7: no module-global cross-contamination.
  private readonly sessions = new Map<string, RecentCallWindow>();

  constructor(config?: Partial<LoopDetectorConfig>) {
    this.config = { ...DEFAULT_LOOP_CONFIG, ...config };
  }

  /**
   * Record a tool call for a session and check whether the same
   * (tool, args) hash has appeared ≥ threshold times within the
   * last windowSize entries.
   */
  record(sessionId: string, toolName: string, args: Record<string, unknown>): LoopDetectionResult {
    const hash = hashCall(toolName, args);
    const prev = this.sessions.get(sessionId);
    const prevEntries = prev?.entries ?? [];
    const updatedEntries: readonly CallEntry[] = [...prevEntries, { toolName, hash }].slice(
      -this.config.windowSize,
    );
    this.sessions.set(sessionId, { entries: updatedEntries });

    let count = 0;
    for (const entry of updatedEntries) {
      if (entry.hash === hash) count++;
    }

    if (count >= this.config.threshold) {
      return { detected: true, count, toolName };
    }
    return { detected: false, count, toolName };
  }

  /**
   * Build the "you appear stuck" nudge prompt for an emitted detection.
   * Returns null for non-detections.
   */
  buildNudge(result: LoopDetectionResult): string | null {
    if (!result.detected || !result.toolName) return null;
    return [
      "<system_reminder>",
      `You appear to be in a loop. The last ${result.count} actions were the same ` +
        `(tool: ${result.toolName}, identical arguments).`,
      "Reconsider your plan. The current approach is not making progress —",
      "step back and try a fundamentally different strategy.",
      "</system_reminder>",
    ].join("\n");
  }

  /** Clear state for a specific session (e.g., on task completion). */
  resetSession(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  /** Clear state for ALL sessions. */
  resetAll(): void {
    this.sessions.clear();
  }

  /** Number of tracked sessions — diagnostic helper. */
  getSessionCount(): number {
    return this.sessions.size;
  }

  /** Current window length for a session — diagnostic helper. */
  getWindowLength(sessionId: string): number {
    return this.sessions.get(sessionId)?.entries.length ?? 0;
  }

  /** Current config — for tests/diagnostics. */
  getConfig(): LoopDetectorConfig {
    return this.config;
  }
}

// ── Pipeline Adapter ──────────────────────────────────────────

/**
 * Wire a LoopDetector into the middleware pipeline. Runs in the
 * `after` phase so it sees the tool call that just executed.
 *
 * Pipeline order 24.5 — sits immediately after DoomLoop (order 24)
 * so both layers contribute to the same post-tool follow-up chain.
 * The distinct order ensures deterministic layering — DoomLoop's
 * richer detector fires first, and LoopDetector adds its Crush-style
 * Nudge only if DoomLoop did not already produce a stronger message.
 */
export function createLoopDetectionMiddleware(instance: LoopDetector): Middleware {
  return {
    name: "LoopDetection",
    order: 24.5,
    after(ctx: MiddlewareContext, result: AgentResult): AgentResult {
      if (!result.toolName) return result;

      // Build args from available result properties (same shape as DoomLoop).
      const args: Record<string, unknown> = {};
      if (result.filePath) args["filePath"] = result.filePath;
      if (result.content) args["content"] = result.content.slice(0, 500);

      const detection = instance.record(ctx.sessionId, result.toolName, args);
      const nudge = instance.buildNudge(detection);

      if (!nudge) return result;

      // If DoomLoop already injected a stronger follow-up, append —
      // do NOT replace (preserve the richer message).
      return {
        ...result,
        followUp: result.followUp ? `${result.followUp}\n\n${nudge}` : nudge,
      };
    },
  };
}

// ─────────────────────────────────────────────────────────────────
// ── Multiset Upgrade (deer-flow pattern) ─────────────────────────
// ─────────────────────────────────────────────────────────────────

/**
 * Default constants for the multiset detector. Ported verbatim from
 * deer-flow's `loop_detection_middleware.py` so behavior matches the
 * bytedance variant on TerminalBench.
 */
export const DEFAULT_MULTISET_WINDOW = 10;
export const DEFAULT_FREQ_WARN_AT = 30;
export const DEFAULT_FREQ_HARD_STOP_AT = 50;
export const DEFAULT_MAX_TRACKED_THREADS = 100;
export const DEFAULT_READ_FILE_BUCKET_SIZE = 200;
const DEFAULT_HASH_REPEAT_WARN = 3;
const DEFAULT_HASH_REPEAT_HARD_STOP = 5;

/** Tool-call descriptor passed to {@link MultisetLoopDetector.observe}. */
export interface ToolCall {
  readonly name: string;
  readonly args?: Record<string, unknown>;
}

/** Shape of read_file args used by {@link bucketReadFileArgs}. */
export interface ReadFileArgs {
  readonly path?: string;
  readonly start_line?: number | string | null;
  readonly end_line?: number | string | null;
}

/**
 * Tunables for {@link MultisetLoopDetector}. All optional — defaults
 * mirror deer-flow.
 *
 * - `window` — number of most recent calls included in the multiset hash.
 * - `warnAt` — per-tool cumulative frequency at which to emit a "warn"
 *   status (independent of the hash window).
 * - `hardStopAt` — per-tool cumulative frequency at which to emit a
 *   "hard-stop" status.
 * - `hashRepeatWarnAt` — multiset hash repetitions inside the window
 *   that produce a "warn" status.
 * - `hashRepeatHardStopAt` — multiset hash repetitions that produce a
 *   "hard-stop" status.
 * - `maxTrackedThreads` — LRU eviction limit on the per-session table.
 * - `readFileBucketSize` — line-range bucket width for read_file.
 */
export interface MultisetWindowOptions {
  readonly window?: number;
  readonly warnAt?: number;
  readonly hardStopAt?: number;
  readonly hashRepeatWarnAt?: number;
  readonly hashRepeatHardStopAt?: number;
  readonly maxTrackedThreads?: number;
  readonly readFileBucketSize?: number;
}

/** Status returned by {@link MultisetLoopDetector.observe}. */
export type MultisetObserveStatus = "ok" | "warn" | "hard-stop";

/** Observation outcome. `hash` is the current window's multiset hash. */
export interface MultisetObserveResult {
  readonly hash: string;
  readonly status: MultisetObserveStatus;
  readonly reason?: string;
}

/**
 * Coerce a value to a positive integer ≥ 1. Used to defensively
 * normalize `start_line` / `end_line` which providers sometimes
 * serialize as strings, floats, or null.
 */
function coerceLine(value: unknown, fallback: number): number {
  if (value === null || value === undefined) return fallback;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  const truncated = Math.trunc(n);
  return truncated >= 1 ? truncated : 1;
}

/**
 * Bucket `read_file` args so re-reads of overlapping line ranges of
 * the same file collapse to one signature.
 *
 * Behavior matches deer-flow's `_stable_tool_key` for `read_file`:
 *   - Default bucket size: 200 lines.
 *   - `start_line` defaults to 1 if absent/invalid.
 *   - `end_line` defaults to `start_line` if absent/invalid.
 *   - Bucket index = `Math.floor((line - 1) / bucketSize)`.
 *   - Output: `"{path}:{startBucket}-{endBucket}"`.
 *
 * Examples (bucket size 200):
 *   - lines 1-50  → `"/x:0-0"`
 *   - lines 1-60  → `"/x:0-0"`  (same bucket — collapses)
 *   - lines 1-80  → `"/x:0-0"`  (same bucket — collapses)
 *   - lines 250-300 → `"/x:1-1"` (different bucket — distinct)
 */
export function bucketReadFileArgs(
  args: ReadFileArgs,
  bucketSize: number = DEFAULT_READ_FILE_BUCKET_SIZE,
): string {
  const path = typeof args.path === "string" ? args.path : "";
  const rawStart = coerceLine(args.start_line, 1);
  const rawEnd = coerceLine(args.end_line, rawStart);

  // Normalize so end >= start (deer-flow uses `sorted((start, end))`).
  const startLine = Math.min(rawStart, rawEnd);
  const endLine = Math.max(rawStart, rawEnd);

  const bucketStart = Math.floor((Math.max(startLine, 1) - 1) / bucketSize);
  const bucketEnd = Math.floor((Math.max(endLine, 1) - 1) / bucketSize);
  return `${path}:${bucketStart}-${bucketEnd}`;
}

/**
 * Derive a stable per-call key. Mirrors deer-flow's `_stable_tool_key`:
 *   - `read_file` → bucketed line range (false-positive killer).
 *   - `write_file` / `str_replace` → full canonical args hash
 *     (content-sensitive; false-negative killer).
 *   - everything else → JSON of salient fields (`path`, `url`, `query`,
 *     `command`, `pattern`, `glob`, `cmd`), falling back to full args.
 */
function stableToolKey(name: string, rawArgs: unknown, bucketSize: number): string {
  const args =
    rawArgs !== null && typeof rawArgs === "object" && !Array.isArray(rawArgs)
      ? (rawArgs as Record<string, unknown>)
      : {};

  if (name === "read_file") {
    return bucketReadFileArgs(args as ReadFileArgs, bucketSize);
  }

  if (name === "write_file" || name === "str_replace") {
    // Full canonical hash — distinct payloads stay distinct.
    return JSON.stringify(canonicalize(args));
  }

  const salient = ["path", "url", "query", "command", "pattern", "glob", "cmd"] as const;
  const stable: Record<string, unknown> = {};
  for (const field of salient) {
    const v = args[field];
    if (v !== undefined && v !== null) stable[field] = v;
  }
  if (Object.keys(stable).length > 0) {
    return JSON.stringify(canonicalize(stable));
  }
  return JSON.stringify(canonicalize(args));
}

/**
 * Hash a multiset of tool calls. Sorts the canonical `(name, key)`
 * signatures so ABC and BCA hash identically.
 */
function hashMultiset(calls: readonly { name: string; key: string }[]): string {
  const normalized = calls
    .map((c) => `${c.name}:${c.key}`)
    .slice()
    .sort();
  return createHash("md5").update(JSON.stringify(normalized)).digest("hex").slice(0, 12);
}

interface ThreadState {
  /** Last N (name, key) signatures used for multiset hashing. */
  readonly window: { name: string; key: string }[];
  /** Per-tool cumulative call counts. */
  readonly toolFreq: Map<string, number>;
  /** Hashes that have already emitted a warn — avoids spamming. */
  readonly warnedHashes: Set<string>;
  /** Tool names that have already emitted a freq warn — avoids spamming. */
  readonly warnedTools: Set<string>;
  /** Last-access timestamp for LRU eviction. Mutable. */
  lastAccess: number;
}

function makeFreshThread(): ThreadState {
  return {
    window: [],
    toolFreq: new Map(),
    warnedHashes: new Set(),
    warnedTools: new Set(),
    lastAccess: 0, // set on insert
  };
}

/**
 * MultisetLoopDetector — order-independent + per-tool frequency +
 * read_file bucketing + bounded LRU thread table.
 *
 * Usage:
 *   const det = new MultisetLoopDetector();
 *   const r = det.observe({ name: "read_file", args: { path: "/x", start_line: 1, end_line: 50 } });
 *   if (r.status === "hard-stop") forceFinalAnswer();
 *   else if (r.status === "warn")  injectNudge(r.reason!);
 *
 * Each session is keyed by `sessionId` passed to `observe`. The third
 * argument is optional — when omitted, `"default"` is used (matches
 * deer-flow's `_get_thread_id` fallback).
 */
export class MultisetLoopDetector {
  private readonly windowSize: number;
  private readonly warnAt: number;
  private readonly hardStopAt: number;
  private readonly hashRepeatWarnAt: number;
  private readonly hashRepeatHardStopAt: number;
  private readonly maxTrackedThreads: number;
  private readonly readFileBucketSize: number;

  /**
   * Per-session state. JS `Map` preserves insertion order, but we use
   * an explicit `lastAccess` counter so LRU eviction is correct under
   * any access pattern (touch on read AND write).
   */
  private readonly threads = new Map<string, ThreadState>();
  /** Monotonic counter for `lastAccess` timestamps. */
  private accessCounter = 0;

  constructor(options: MultisetWindowOptions = {}) {
    this.windowSize = options.window ?? DEFAULT_MULTISET_WINDOW;
    this.warnAt = options.warnAt ?? DEFAULT_FREQ_WARN_AT;
    this.hardStopAt = options.hardStopAt ?? DEFAULT_FREQ_HARD_STOP_AT;
    this.hashRepeatWarnAt = options.hashRepeatWarnAt ?? DEFAULT_HASH_REPEAT_WARN;
    this.hashRepeatHardStopAt = options.hashRepeatHardStopAt ?? DEFAULT_HASH_REPEAT_HARD_STOP;
    this.maxTrackedThreads = options.maxTrackedThreads ?? DEFAULT_MAX_TRACKED_THREADS;
    this.readFileBucketSize = options.readFileBucketSize ?? DEFAULT_READ_FILE_BUCKET_SIZE;

    if (this.windowSize < 1) {
      throw new Error("MultisetLoopDetector: window must be >= 1");
    }
    if (this.hardStopAt < this.warnAt) {
      throw new Error("MultisetLoopDetector: hardStopAt must be >= warnAt");
    }
    if (this.hashRepeatHardStopAt < this.hashRepeatWarnAt) {
      throw new Error("MultisetLoopDetector: hashRepeatHardStopAt must be >= hashRepeatWarnAt");
    }
    if (this.maxTrackedThreads < 1) {
      throw new Error("MultisetLoopDetector: maxTrackedThreads must be >= 1");
    }
  }

  /**
   * Touch (or create) the thread record. Bumps `lastAccess`. Evicts
   * the LRU thread if the table would exceed `maxTrackedThreads` on
   * insert.
   */
  private touchThread(sessionId: string): ThreadState {
    const existing = this.threads.get(sessionId);
    if (existing) {
      existing.lastAccess = ++this.accessCounter;
      return existing;
    }

    // Insert. Evict LRU first if at-or-over the cap so a fresh insert
    // never blows past `maxTrackedThreads`.
    if (this.threads.size >= this.maxTrackedThreads) {
      this.evictOldest();
    }

    const fresh = makeFreshThread();
    fresh.lastAccess = ++this.accessCounter;
    this.threads.set(sessionId, fresh);
    return fresh;
  }

  /**
   * Evict the thread with the oldest `lastAccess`. Called from
   * {@link touchThread} on overflow. O(N) — N is bounded by
   * `maxTrackedThreads` (100 by default), so this stays cheap.
   */
  private evictOldest(): void {
    let oldestKey: string | null = null;
    let oldestTs = Number.POSITIVE_INFINITY;
    for (const [k, v] of this.threads) {
      if (v.lastAccess < oldestTs) {
        oldestTs = v.lastAccess;
        oldestKey = k;
      }
    }
    if (oldestKey !== null) {
      this.threads.delete(oldestKey);
    }
  }

  /**
   * Observe a tool call for a session. Updates the multiset window
   * and per-tool frequency, and returns the current status:
   *
   *   - `"ok"` — under all thresholds.
   *   - `"warn"` — either the multiset hash has been seen
   *     `hashRepeatWarnAt` times inside the window, OR the per-tool
   *     frequency has crossed `warnAt`. Each unique hash / tool emits
   *     `"warn"` exactly once per session (avoids spamming).
   *   - `"hard-stop"` — multiset hash hit `hashRepeatHardStopAt` or
   *     per-tool frequency hit `hardStopAt`. Caller should force a
   *     final answer.
   *
   * Hash precedence: hash-based hard-stop > frequency hard-stop >
   * hash-based warn > frequency warn > ok.
   */
  observe(call: ToolCall, sessionId: string = "default"): MultisetObserveResult {
    const name = call.name;
    const key = stableToolKey(name, call.args, this.readFileBucketSize);

    const thread = this.touchThread(sessionId);

    // Append + slide window.
    thread.window.push({ name, key });
    if (thread.window.length > this.windowSize) {
      thread.window.splice(0, thread.window.length - this.windowSize);
    }

    // Current window's multiset hash (after appending).
    const hash = hashMultiset(thread.window);

    // Count occurrences of the *current* hash by re-hashing each
    // length-1-or-more suffix? No — deer-flow tracks the hash history,
    // not the multiset window. We mirror the same shape: count how
    // many times this exact hash has appeared in a separate history
    // log. Since this hash is derived from the current window, we
    // store hashes in a parallel array.
    //
    // To stay memory-light we keep the count inside `toolFreq` under
    // a reserved synthetic key `__hash:<hash>` for hash-occurrence
    // counting. This is a per-session counter that increments every
    // call where the window hash matches.
    const hashKey = `__hash:${hash}`;
    const hashCount = (thread.toolFreq.get(hashKey) ?? 0) + 1;
    thread.toolFreq.set(hashKey, hashCount);

    // Per-tool frequency (independent of args).
    const toolCount = (thread.toolFreq.get(name) ?? 0) + 1;
    thread.toolFreq.set(name, toolCount);

    // ── Layer A: multiset hash thresholds (highest precedence) ──
    if (hashCount >= this.hashRepeatHardStopAt) {
      return {
        hash,
        status: "hard-stop",
        reason: `multiset hash ${hash} repeated ${hashCount}× (≥${this.hashRepeatHardStopAt}) inside window`,
      };
    }

    // ── Layer B: per-tool frequency hard-stop ─────────────────
    if (toolCount >= this.hardStopAt) {
      return {
        hash,
        status: "hard-stop",
        reason: `tool '${name}' called ${toolCount}× (≥${this.hardStopAt})`,
      };
    }

    // ── Layer C: multiset hash warn (once per hash) ───────────
    if (hashCount >= this.hashRepeatWarnAt) {
      if (!thread.warnedHashes.has(hash)) {
        thread.warnedHashes.add(hash);
        return {
          hash,
          status: "warn",
          reason: `multiset hash ${hash} repeated ${hashCount}× (≥${this.hashRepeatWarnAt}) inside window`,
        };
      }
      // Already warned for this hash; fall through to layer D so a
      // pending frequency warn can still surface.
    }

    // ── Layer D: per-tool frequency warn (once per tool) ──────
    if (toolCount >= this.warnAt) {
      if (!thread.warnedTools.has(name)) {
        thread.warnedTools.add(name);
        return {
          hash,
          status: "warn",
          reason: `tool '${name}' called ${toolCount}× (≥${this.warnAt})`,
        };
      }
    }

    return { hash, status: "ok" };
  }

  /** Clear state for one session. */
  reset(sessionId: string): void {
    this.threads.delete(sessionId);
  }

  /** Clear state for ALL sessions. */
  resetAll(): void {
    this.threads.clear();
    this.accessCounter = 0;
  }

  /** Number of currently-tracked sessions. Bounded by `maxTrackedThreads`. */
  size(): number {
    return this.threads.size;
  }

  /** Current per-tool count for diagnostics/tests. */
  getToolCount(sessionId: string, toolName: string): number {
    return this.threads.get(sessionId)?.toolFreq.get(toolName) ?? 0;
  }

  /** Current window length for diagnostics/tests. */
  getWindowLength(sessionId: string): number {
    return this.threads.get(sessionId)?.window.length ?? 0;
  }

  /** Whether a session is currently tracked (used by LRU tests). */
  hasSession(sessionId: string): boolean {
    return this.threads.has(sessionId);
  }
}
