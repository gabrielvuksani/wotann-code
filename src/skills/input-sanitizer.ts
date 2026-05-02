/**
 * Skill input sanitizer — strip null bytes and normalize whitespace
 * from raw skill / recipe content before it hits the parser.
 *
 * Port of multica's `sanitize null bytes in all skill update/upsert
 * paths` fix (2026-04-30 commit 2305f7d). A skill markdown file with
 * null bytes (corruption from a flaky FS, partial write, or hostile
 * upload) silently breaks the YAML/markdown parser downstream — the
 * parser either truncates, throws, or misattributes content, all
 * with no clear root-cause.
 *
 * QUALITY BARS
 *   - QB#3 honest stub — sanitize reports what it removed via the
 *     companion `hasSuspiciousChars` predicate so callers can log
 *     the upstream-data-quality issue rather than silently coercing
 *   - QB#7 per-call — pure functions, no module state
 */

// eslint-disable-next-line no-control-regex
const NULL_BYTE_RE = /\x00/g;
// eslint-disable-next-line no-control-regex
const SUSPICIOUS_CONTROL_RE = /[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]/g;
// eslint-disable-next-line no-misleading-character-class
const ZERO_WIDTH_RE = /[\u200B\u200C\u200D\uFEFF]/g;

export function sanitizeSkillInput(raw: unknown): string {
  if (typeof raw !== "string" || raw.length === 0) return "";
  return raw
    .replace(NULL_BYTE_RE, "")
    .replace(SUSPICIOUS_CONTROL_RE, "")
    .replace(ZERO_WIDTH_RE, "");
}

export function hasSuspiciousChars(raw: unknown): boolean {
  if (typeof raw !== "string" || raw.length === 0) return false;
  // eslint-disable-next-line no-control-regex
  if (/\x00/.test(raw)) return true;
  // eslint-disable-next-line no-control-regex
  if (/[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(raw)) return true;
  // eslint-disable-next-line no-misleading-character-class
  if (/[\u200B\u200C\u200D\uFEFF]/.test(raw)) return true;
  return false;
}

export function countSuspiciousChars(raw: unknown): {
  readonly nullBytes: number;
  readonly controls: number;
  readonly zeroWidth: number;
} {
  if (typeof raw !== "string" || raw.length === 0) {
    return Object.freeze({ nullBytes: 0, controls: 0, zeroWidth: 0 });
  }
  const nullBytes = (raw.match(NULL_BYTE_RE) ?? []).length;
  const controls = (raw.match(SUSPICIOUS_CONTROL_RE) ?? []).length;
  const zeroWidth = (raw.match(ZERO_WIDTH_RE) ?? []).length;
  return Object.freeze({ nullBytes, controls, zeroWidth });
}
