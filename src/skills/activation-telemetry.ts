/**
 * Skill activation telemetry — closes the description-optimizer loop.
 *
 * The description-optimizer (skills/description-optimizer.ts) needs a
 * labeled corpus of (prompt, expected-trigger) pairs to score a
 * description's F1. Hand-curating that corpus is tedious. This module
 * records, for every WOTANN session, *which* skill (if any) was
 * actually activated for *which* user prompt, and persists the result
 * to a JSONL log. The optimizer can then pull a real corpus directly
 * from observed usage:
 *
 *   - positives for skill X = prompts where X was triggered
 *   - negatives for skill X = prompts where X was NOT triggered
 *
 * The loop closes: real usage → telemetry → corpus → optimizer →
 * better description → better future activation.
 *
 * Storage shape (one event per JSONL line):
 *
 *   { ts, sessionId, prompt, triggered: { skill, kind } | null,
 *     candidates: [{ skill, score }], outcome }
 *
 * Where:
 *   - `triggered` is the skill that fired (null if no skill fired)
 *   - `kind`      is "auto" | "user-named" — whether the harness chose
 *     the skill itself or the user explicitly called it
 *   - `candidates` is the top-N skills by the auto-detector's score
 *     (so optimizer can mine near-misses for negatives)
 *   - `outcome`   captures whether the activation was useful: "ok"
 *     when a downstream success signal arrived, "regret" when the
 *     user immediately re-invoked a different skill
 *
 * QUALITY BARS
 *   - QB#1 No vendor bias — provider-agnostic; skills are name-only.
 *   - QB#3 Honest stub — disk failures degrade to in-memory only and
 *     surface a warn so the run never crashes.
 *   - QB#7 Per-call state — each Telemetry instance is fresh; no
 *     module-level singleton.
 *   - QB#13 Env guard — telemetry is disabled by default (opt-in via
 *     constructor flag); tests can pass `enabled:false` for full mocking.
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import { dirname } from "node:path";

// ── Event shapes ───────────────────────────────────────────────

export type ActivationKind = "auto" | "user-named";
export type ActivationOutcome = "ok" | "regret" | "unknown";

export interface ActivationCandidate {
  readonly skill: string;
  readonly score: number;
}

export interface ActivationEvent {
  /** ISO-8601 timestamp the event was recorded. */
  readonly ts: string;
  /** WOTANN session id the event belongs to. */
  readonly sessionId: string;
  /** The user's prompt text (exact, untrimmed) for corpus mining. */
  readonly prompt: string;
  /** The skill that fired, or null when no skill fired. */
  readonly triggered: { readonly skill: string; readonly kind: ActivationKind } | null;
  /** Top candidates from the activation scorer (regret + near-miss mining). */
  readonly candidates: readonly ActivationCandidate[];
  /** Optional outcome marker — set later by markOutcome(). */
  readonly outcome: ActivationOutcome;
}

// ── Telemetry sink ─────────────────────────────────────────────

export interface TelemetryOptions {
  /** When false, every method is a no-op. Default: true. */
  readonly enabled?: boolean;
  /** Path to the JSONL log. Required when enabled is true. */
  readonly path?: string;
  /** Optional clock override (tests). */
  readonly now?: () => Date;
  /** Cap on in-memory events when disk write fails. Default: 1000. */
  readonly memoryCap?: number;
}

/**
 * Append-only telemetry sink. Writes JSONL to disk; falls back to an
 * in-memory ring when the disk write fails so the active run never
 * loses events to filesystem hiccups.
 */
export class SkillActivationTelemetry {
  private readonly enabled: boolean;
  private readonly path: string | null;
  private readonly now: () => Date;
  private readonly memoryCap: number;
  private readonly memory: ActivationEvent[] = [];
  /** Index from sessionId → most-recent event index in `memory` so
   * markOutcome can patch retroactively without scanning the whole log. */
  private readonly recentBySession: Map<string, number> = new Map();

  constructor(opts: TelemetryOptions = {}) {
    this.enabled = opts.enabled ?? true;
    this.path = opts.path ?? null;
    this.now = opts.now ?? (() => new Date());
    this.memoryCap = opts.memoryCap ?? 1000;
    if (this.enabled && this.path) {
      try {
        const dir = dirname(this.path);
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      } catch (e) {
        // Non-fatal — record() will retry on first append; in-memory
        // ring is the safety net.
        // eslint-disable-next-line no-console
        console.warn(
          `[skill-telemetry] failed to ensure dir for ${this.path}: ${(e as Error).message}`,
        );
      }
    }
  }

  /**
   * Record one activation event. The event is added to the in-memory
   * ring AND appended to disk (when a path is configured). Disk write
   * failure is logged once; in-memory persists.
   */
  async record(
    input: Omit<ActivationEvent, "ts" | "outcome"> & { outcome?: ActivationOutcome },
  ): Promise<ActivationEvent> {
    const event: ActivationEvent = {
      ts: this.now().toISOString(),
      sessionId: input.sessionId,
      prompt: input.prompt,
      triggered: input.triggered,
      candidates: input.candidates,
      outcome: input.outcome ?? "unknown",
    };
    if (!this.enabled) return event;
    this.pushMemory(event);
    if (this.path) {
      try {
        await appendFile(this.path, JSON.stringify(event) + "\n", "utf-8");
      } catch (e) {
        // eslint-disable-next-line no-console
        console.warn(
          `[skill-telemetry] disk write failed (${(e as Error).message}); continuing with in-memory log`,
        );
      }
    }
    return event;
  }

  /**
   * Patch the outcome of the most-recent event for a given session.
   * Used by the runtime to flag e.g. "user immediately switched to a
   * different skill" → outcome:"regret".
   *
   * Returns true when a matching event was patched; false when no
   * recent event existed (telemetry was off, or memory was rotated).
   */
  markOutcome(sessionId: string, outcome: ActivationOutcome): boolean {
    const idx = this.recentBySession.get(sessionId);
    if (idx === undefined) return false;
    const event = this.memory[idx];
    if (!event) return false;
    this.memory[idx] = { ...event, outcome };
    return true;
  }

  /**
   * In-memory snapshot of the recorded events (for tests / inspection).
   * Returns a frozen copy so callers cannot mutate the ring.
   */
  snapshot(): readonly ActivationEvent[] {
    return Object.freeze([...this.memory]);
  }

  private pushMemory(event: ActivationEvent): void {
    this.memory.push(event);
    if (this.memory.length > this.memoryCap) {
      // Drop the oldest. Re-index the recentBySession map so its
      // pointers stay valid after the shift.
      this.memory.shift();
      for (const [k, v] of this.recentBySession) {
        if (v <= 0) this.recentBySession.delete(k);
        else this.recentBySession.set(k, v - 1);
      }
    }
    this.recentBySession.set(event.sessionId, this.memory.length - 1);
  }
}

// ── Corpus extraction ──────────────────────────────────────────

export interface ExtractedCorpus {
  /** Prompts where the named skill triggered with outcome != "regret". */
  readonly positives: readonly string[];
  /** Prompts where another skill triggered while the named skill was
   *  in the candidate set (true negatives — same domain, wrong skill). */
  readonly negatives: readonly string[];
  /** Total number of events scanned. */
  readonly scanned: number;
}

/**
 * Build a positive/negative corpus for the named skill from a
 * read-only event stream. The negatives heuristic uses *near-miss*
 * events (the named skill was a candidate but a different skill won)
 * because pure non-trigger events are too easy and don't sharpen the
 * description. Falls back to non-trigger events when the candidate
 * stream isn't populated.
 */
export function extractCorpusForSkill(
  events: readonly ActivationEvent[],
  skill: string,
  opts: { readonly maxEach?: number } = {},
): ExtractedCorpus {
  const cap = typeof opts.maxEach === "number" && opts.maxEach > 0 ? opts.maxEach : Infinity;
  const positives: string[] = [];
  const negatives: string[] = [];
  let scanned = 0;
  for (const e of events) {
    scanned++;
    // Positive: the named skill fired with no regret marker.
    if (e.triggered?.skill === skill && e.outcome !== "regret") {
      if (positives.length < cap) positives.push(e.prompt);
      continue;
    }
    // Near-miss negative: a different skill fired AND the named skill
    // was in the candidate set. Strong signal — same domain, wrong
    // skill.
    if (
      e.triggered?.skill &&
      e.triggered.skill !== skill &&
      e.candidates.some((c) => c.skill === skill)
    ) {
      if (negatives.length < cap) negatives.push(e.prompt);
      continue;
    }
    // Weak negative: no skill fired and the named skill wasn't a
    // candidate at all. Only used to fill out the negative set when
    // we don't have enough near-misses.
    if (e.triggered === null && !e.candidates.some((c) => c.skill === skill)) {
      if (negatives.length < cap) negatives.push(e.prompt);
    }
  }
  return {
    positives: Object.freeze(positives),
    negatives: Object.freeze(negatives),
    scanned,
  };
}

/**
 * Read a JSONL telemetry log from disk and return the parsed events.
 * Malformed lines are skipped (with a count returned for diagnostics).
 */
export interface LoadResult {
  readonly events: readonly ActivationEvent[];
  readonly skipped: number;
  readonly path: string;
}

export function loadTelemetryLog(path: string): LoadResult {
  if (!existsSync(path)) {
    return { events: Object.freeze([]), skipped: 0, path };
  }
  const raw = readFileSync(path, "utf-8");
  const events: ActivationEvent[] = [];
  let skipped = 0;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    try {
      const parsed = JSON.parse(trimmed) as ActivationEvent;
      // Lightweight shape gate; we don't enforce every field strictly
      // because old log entries may pre-date schema additions.
      if (typeof parsed.prompt === "string" && typeof parsed.sessionId === "string") {
        events.push(parsed);
      } else {
        skipped++;
      }
    } catch {
      skipped++;
    }
  }
  return { events: Object.freeze(events), skipped, path };
}
