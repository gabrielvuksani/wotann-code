/**
 * Reflection Stream — generative_agents-style memory stream + reflection trees.
 *
 * Inspired by https://github.com/joonspk-research/generative_agents — the
 * Park-Bernstein "Generative Agents" paper. Long-running agents accumulate
 * a stream of timestamped events, each scored by importance. Periodically,
 * the agent reflects: it pulls the most-important recent events and asks
 * the LLM to summarize them into higher-level observations.
 *
 * This module provides:
 *   - addEvent(stream, event) — pure, returns a new stream with the event appended
 *   - reflect(stream, reflectFn) — calls a caller-supplied LLM-shaped function
 *     to produce an Observation, then appends that observation as a higher-tier
 *     event so future reflections can see it.
 *
 * Quality bars:
 *   - QB #6  honest stubs: missing reflectFn → deterministic concat-fixture
 *     that lists the events; never silent success.
 *   - QB #7  per-call state: streams are immutable values; every mutation
 *     returns a new stream.
 *   - QB #13 env guard: zero env reads.
 *   - QB #14 verification: tests exercise add/reflect/round-trip immutability.
 */

// ── Public types ────────────────────────────────────────────

export type EventType = "perception" | "action" | "thought" | "observation";

export interface ReflectionEvent {
  readonly ts: number;
  readonly type: EventType;
  readonly content: string;
  readonly importance: number;
}

export interface ReflectionStream {
  readonly events: readonly ReflectionEvent[];
}

export type ReflectFn = (input: ReflectInput) => Promise<ReflectOutput>;

export interface ReflectInput {
  readonly recentEvents: readonly ReflectionEvent[];
  readonly question?: string;
}

export interface ReflectOutput {
  readonly summary: string;
  readonly importance: number;
}

export interface ReflectOptions {
  /** Number of most-recent events to include in the reflection prompt. */
  readonly windowSize?: number;
  /**
   * Importance threshold — only events with importance ≥ threshold are passed
   * to the reflectFn. Skipped events still live in the stream.
   */
  readonly importanceThreshold?: number;
  /** Optional question to focus the reflection on. */
  readonly question?: string;
  /** Defaults to performance.now() converted to ms — override for tests. */
  readonly now?: () => number;
}

// ── Public API ──────────────────────────────────────────────

/** Empty stream constructor. */
export function emptyStream(): ReflectionStream {
  return { events: Object.freeze([]) };
}

/**
 * Append an event to the stream. Pure — returns a new stream object.
 * Validates the event shape; throws on malformed input.
 */
export function addEvent(stream: ReflectionStream, event: ReflectionEvent): ReflectionStream {
  validateEvent(event);
  const next: ReflectionEvent[] = [];
  for (const e of stream.events) next.push(e);
  next.push({ ...event });
  return { events: Object.freeze(next) };
}

/**
 * Run a reflection pass. Pulls the recent windowSize events whose importance
 * meets the threshold, hands them to reflectFn (or fallback fixture), and
 * appends the resulting observation to the stream.
 *
 * Returns the new stream + the observation that was appended.
 */
export async function reflect(
  stream: ReflectionStream,
  reflectFn: ReflectFn | undefined,
  options: ReflectOptions = {},
): Promise<{ stream: ReflectionStream; observation: ReflectionEvent }> {
  const windowSize = options.windowSize ?? 16;
  const threshold = options.importanceThreshold ?? 0;
  const now = options.now ?? (() => Date.now());
  if (windowSize < 1) {
    throw new Error("reflection-stream: windowSize must be >= 1");
  }
  const fn = reflectFn ?? deterministicReflectFixture;
  const recent = sliceWindow(stream.events, windowSize, threshold);
  const out = await safeReflect(fn, {
    recentEvents: recent,
    ...(options.question !== undefined ? { question: options.question } : {}),
  });
  const observation: ReflectionEvent = {
    ts: now(),
    type: "observation",
    content: out.summary,
    importance: out.importance,
  };
  return {
    stream: addEvent(stream, observation),
    observation,
  };
}

/** Filter events by type, importance, or time window. Pure. */
export function filterEvents(
  stream: ReflectionStream,
  predicate: (e: ReflectionEvent) => boolean,
): readonly ReflectionEvent[] {
  const out: ReflectionEvent[] = [];
  for (const e of stream.events) {
    if (predicate(e)) out.push(e);
  }
  return Object.freeze(out);
}

// ── Internals ───────────────────────────────────────────────

function validateEvent(event: ReflectionEvent): void {
  if (typeof event !== "object" || event === null) {
    throw new Error("reflection-stream: event must be an object");
  }
  if (typeof event.ts !== "number" || !Number.isFinite(event.ts)) {
    throw new Error("reflection-stream: event.ts must be a finite number");
  }
  if (
    event.type !== "perception" &&
    event.type !== "action" &&
    event.type !== "thought" &&
    event.type !== "observation"
  ) {
    throw new Error(`reflection-stream: invalid event.type "${String(event.type)}"`);
  }
  if (typeof event.content !== "string" || event.content.length === 0) {
    throw new Error("reflection-stream: event.content must be a non-empty string");
  }
  if (typeof event.importance !== "number" || event.importance < 0 || event.importance > 10) {
    throw new Error("reflection-stream: event.importance must be a number in [0,10]");
  }
}

function sliceWindow(
  events: readonly ReflectionEvent[],
  windowSize: number,
  threshold: number,
): readonly ReflectionEvent[] {
  const filtered: ReflectionEvent[] = [];
  for (const e of events) {
    if (e.importance >= threshold) filtered.push(e);
  }
  if (filtered.length <= windowSize) return Object.freeze(filtered);
  return Object.freeze(filtered.slice(filtered.length - windowSize));
}

async function safeReflect(fn: ReflectFn, input: ReflectInput): Promise<ReflectOutput> {
  try {
    const out = await fn(input);
    if (typeof out.summary !== "string" || out.summary.length === 0) {
      throw new Error("reflectFn returned empty summary");
    }
    if (typeof out.importance !== "number" || out.importance < 0 || out.importance > 10) {
      throw new Error("reflectFn returned invalid importance");
    }
    return out;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return {
      summary: `[reflection-fixture-error] ${reason}`,
      importance: 1,
    };
  }
}

// ── Honest test fixture ─────────────────────────────────────

async function deterministicReflectFixture(input: ReflectInput): Promise<ReflectOutput> {
  if (input.recentEvents.length === 0) {
    return { summary: "[reflection-fixture] empty window — no events", importance: 0 };
  }
  const summary = `[reflection-fixture] ${input.recentEvents.length} events: ${input.recentEvents
    .map((e) => `${e.type}(${e.importance})`)
    .join(", ")}`;
  // Importance = avg, clamped to [0,10].
  const total = input.recentEvents.reduce((acc, e) => acc + e.importance, 0);
  const importance = Math.max(0, Math.min(10, total / input.recentEvents.length));
  return { summary, importance };
}
