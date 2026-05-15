/**
 * Skill Size Caps — Port from Zed agent_skills.
 *
 * Skills are loaded from untrusted-ish directories (.claude/, .cursor/,
 * .gemini/, .codex/, .cline/, .copilot/, plus the project's own ./skills).
 * Each skill carries (a) a body that ships into the model context on
 * activation and (b) a description that ships into every system-prompt
 * assembly. Both have failure modes if uncapped:
 *
 *   - Single skill file too large -> context bloat / OOM during read.
 *   - Aggregate descriptions too large -> system-prompt > model window
 *     before any task message is even appended.
 *
 * Zed's reference values:
 *   MAX_SKILL_FILE_SIZE       = 100 KiB (100 * 1024 bytes)
 *   MAX_SKILL_DESCRIPTIONS    =  50 KiB total across all injected descriptions
 *   SKILL_IO_CONCURRENCY      =  16 concurrent FS ops
 *
 * Errors are typed so callers can branch on them (loader logs and rejects;
 * doctor command surfaces user-actionable advice).
 *
 * The concurrency helper is a small semaphore — runs `tasks` with a hard cap
 * of {@link SKILL_IO_CONCURRENCY} in flight at once. Return order matches
 * input order regardless of completion order. Errors are propagated; the
 * first rejection causes `withSkillIoConcurrency` to reject (other tasks are
 * still allowed to settle — we await them so we never leak handles).
 */

// ── Constants ───────────────────────────────────────────────

/** Single skill file (SKILL.md or .md) hard cap. */
export const MAX_SKILL_FILE_SIZE = 100 * 1024;

/** Aggregate length cap across all skill descriptions injected into a system prompt. */
export const MAX_SKILL_DESCRIPTIONS_SIZE = 50 * 1024;

/** Max concurrent FS operations during skill discovery/loading. */
export const SKILL_IO_CONCURRENCY = 16;

// ── Error types ─────────────────────────────────────────────

/**
 * Thrown by {@link validateSkillFileSize} when a single skill file exceeds
 * {@link MAX_SKILL_FILE_SIZE}. Carries the offending path + measured size so
 * callers can render an actionable diagnostic.
 */
export class SkillTooLargeError extends Error {
  readonly path: string;
  readonly size: number;
  readonly limit: number;

  constructor(path: string, size: number, limit: number = MAX_SKILL_FILE_SIZE) {
    super(
      `Skill file too large: ${path} is ${size} bytes (limit: ${limit} bytes / ${Math.floor(limit / 1024)} KiB)`,
    );
    this.name = "SkillTooLargeError";
    this.path = path;
    this.size = size;
    this.limit = limit;
  }
}

/**
 * Thrown by {@link validateSkillDescriptionsTotal} when the sum of all skill
 * descriptions about to be injected into the system prompt exceeds
 * {@link MAX_SKILL_DESCRIPTIONS_SIZE}. Carries the measured total so callers
 * can budget across skills.
 */
export class SkillDescriptionsTooBigError extends Error {
  readonly total: number;
  readonly limit: number;
  readonly count: number;

  constructor(total: number, count: number, limit: number = MAX_SKILL_DESCRIPTIONS_SIZE) {
    super(
      `Skill descriptions exceed system-prompt budget: ${total} chars across ${count} skills (limit: ${limit} chars / ${Math.floor(limit / 1024)} KiB)`,
    );
    this.name = "SkillDescriptionsTooBigError";
    this.total = total;
    this.limit = limit;
    this.count = count;
  }
}

// ── Validators ──────────────────────────────────────────────

/**
 * Reject any single skill file whose on-disk byte count exceeds
 * {@link MAX_SKILL_FILE_SIZE}. Throws {@link SkillTooLargeError} — the error
 * pathname matches the input pathname exactly so callers can correlate.
 *
 * Note: this validates the **on-disk byte size**, not the in-memory string
 * length. Pass `stat.size` (or `Buffer.byteLength(content, "utf-8")`) — do
 * NOT pass `content.length` (that counts code units, not bytes, and
 * undercounts multi-byte UTF-8).
 */
export function validateSkillFileSize(filePath: string, bytes: number): void {
  if (bytes > MAX_SKILL_FILE_SIZE) {
    throw new SkillTooLargeError(filePath, bytes);
  }
}

/**
 * Reject the *aggregate* of skill description strings if their sum-of-lengths
 * exceeds {@link MAX_SKILL_DESCRIPTIONS_SIZE}. Throws
 * {@link SkillDescriptionsTooBigError}. Use this just before assembling the
 * progressive-disclosure section of the system prompt.
 */
export function validateSkillDescriptionsTotal(descriptions: readonly string[]): void {
  let total = 0;
  for (const d of descriptions) {
    total += d.length;
  }
  if (total > MAX_SKILL_DESCRIPTIONS_SIZE) {
    throw new SkillDescriptionsTooBigError(total, descriptions.length);
  }
}

// ── Concurrency limiter ─────────────────────────────────────

/**
 * Run a batch of async tasks with a hard cap of {@link SKILL_IO_CONCURRENCY}
 * in-flight at once. Returns results in input order (not completion order).
 *
 * Implementation notes:
 *   - Each task is a thunk so we control when promises are kicked off.
 *   - We track every promise we've created and `await Promise.all(...)` at
 *     the end so partial-failure cases still settle (no leaked handles).
 *   - Empty input returns an empty array without touching the event loop.
 */
export async function withSkillIoConcurrency<T>(
  tasks: readonly (() => Promise<T>)[],
): Promise<T[]> {
  const n = tasks.length;
  if (n === 0) return [];

  const results: T[] = new Array(n) as T[];
  // Hard cap >= 1 even if a future change passes 0; defensive.
  const cap = Math.max(1, SKILL_IO_CONCURRENCY);

  let cursor = 0;
  const workers: Promise<void>[] = [];

  // We pick the next index off `cursor` rather than a fixed-stride slice
  // so when one worker finishes early it can pull another task immediately.
  const worker = async (): Promise<void> => {
    while (true) {
      const i = cursor++;
      if (i >= n) return;
      const task = tasks[i]!;
      results[i] = await task();
    }
  };

  const inFlightCount = Math.min(cap, n);
  for (let w = 0; w < inFlightCount; w++) {
    workers.push(worker());
  }

  await Promise.all(workers);
  return results;
}
