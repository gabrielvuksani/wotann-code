/**
 * Secret redactor — single source of truth for stripping bearer tokens,
 * API keys, and labelled key=value secrets out of strings before they
 * land in log lines, memory blobs, RPC responses, or LLM prompts.
 *
 * Why this lives here
 * ───────────────────
 * Pre-existing `redactSecretText` lived inline in `src/daemon/kairos-rpc.ts`
 * and protected exactly one surface — the MCP-tool registration error
 * messages — leaving the middleware pipeline + memory store still able
 * to round-trip raw `sk-...` keys back into the LLM context or onto
 * disk. Extracting into a shared module + wiring into both consumer
 * surfaces closes the Warp-parity gap surfaced by the 2026-05-16
 * competitor audit (`docs/competitor-features-2026-05-16.md`).
 *
 * Patterns recognised (in priority order)
 *   1. `Bearer <token>` — collapses to `Bearer [redacted]`.
 *   2. OpenAI-style keys `sk-XXXXXXXX...` (8+ chars trailing).
 *   3. GitHub PATs `ghp_/gho_/ghu_/ghs_/ghr_XXXXXXXX...`.
 *   4. Labelled `<name>=<value>` and `<name>: <value>` pairs where
 *      `<name>` matches the secret-name pattern below.
 *
 * What is intentionally NOT redacted
 *   - Generic short alphanumeric strings — false-positive risk too high.
 *   - JWTs that don't sit behind `Bearer ` — they look like base64-dot-
 *     base64-dot-base64 and the redactor would slice legitimate user
 *     content. Callers needing JWT redaction wrap with a JWT-shaped
 *     regex before calling this module.
 *
 * Quality bars
 *   - QB#1 immutability: inputs are never mutated; we return new strings.
 *   - QB#7 per-call state: pure functions, no module-level mutable state.
 *   - QB#11 sibling-site scan: this is the SOLE redactor. Every caller
 *     imports from here — the old kairos-rpc local copy now delegates.
 */

// ── Patterns ──────────────────────────────────────────────────────────────

/**
 * Names that mark the following token as secret. Matches `api_key`,
 * `apikey`, `api-key`, `secret`, `password`, `passwd`, `credential`,
 * `auth`, `bearer`, and access/private-key variants.
 */
export const SECRET_NAME_PATTERN =
  /(?:token|secret|password|passwd|api[-_]?key|access[-_]?key|private[-_]?key|credential|auth|bearer)/i;

/**
 * Per-match pattern. Captures Bearer tokens, OpenAI/GitHub keys, and
 * labelled key=value / key: value pairs. The `g` flag lets `replace()`
 * sweep every occurrence in a single pass.
 */
export const SECRET_VALUE_PATTERN =
  /\b(?:Bearer\s+)[^\s]+|\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,})\b|(?:api[-_]?key|token|secret|password|passwd|credential|auth)\s*[=:]\s*[^\s,;]+/gi;

// ── Pure helpers ──────────────────────────────────────────────────────────

/**
 * Replace every recognised secret occurrence in `value` with a redacted
 * marker. Preserves the key name when the secret was a labelled pair —
 * `api_key=sk-xxx` becomes `api_key=[redacted]` rather than `[redacted]`
 * so log readers still see which variable was sensitive.
 */
export function redactSecretText(value: string): string {
  return value.replace(SECRET_VALUE_PATTERN, (match) => {
    if (/^Bearer\s+/i.test(match)) return "Bearer [redacted]";
    const separator = match.includes("=") ? "=" : match.includes(":") ? ":" : "";
    if (!separator) return "[redacted]";
    const [key] = match.split(separator, 1);
    return `${key}${separator}[redacted]`;
  });
}

/**
 * Redact secrets from a list of CLI-style argv tokens. Two scenarios:
 *   - The token contains `<name>=<value>` and `<name>` matches the
 *     secret-name pattern → replace value with `[redacted]`.
 *   - The token IS a secret name and the NEXT token is therefore the
 *     value → replace the next token wholesale.
 *
 * Used for MCP server arg redaction, npm-style `--api-key sk-xxx`
 * patterns, and any other space-separated key/value CLI surface.
 */
export function redactArgList(args: readonly string[]): readonly string[] {
  let redactNext = false;
  return args.map((arg) => {
    if (redactNext) {
      redactNext = false;
      return "[redacted]";
    }
    if (!SECRET_NAME_PATTERN.test(arg)) {
      return redactSecretText(arg);
    }
    if (arg.includes("=")) {
      const [key] = arg.split("=", 1);
      return `${key}=[redacted]`;
    }
    // Arg matched the secret-name pattern but had no inline `=`. If
    // it ALSO contains a recognised secret value pattern (Bearer
    // token, sk-… key, etc.) redact in-place. Otherwise treat the
    // arg as the "name" half of a name-value argv pair and redact
    // the NEXT token wholesale.
    const inlineRedacted = redactSecretText(arg);
    if (inlineRedacted !== arg) return inlineRedacted;
    redactNext = true;
    return arg;
  });
}

/**
 * Walk an arbitrary JSON-shaped object, redacting secrets from every
 * string value reached. Objects/arrays are copied (immutability) — the
 * input value is never mutated.
 *
 * Limits:
 *   - Cycles short-circuit at depth `maxDepth` (default 32) — anything
 *     deeper returns the original value untouched.
 *   - Non-string primitives are passed through.
 *   - `null` / `undefined` are returned as-is.
 */
export function redactJson<T>(value: T, maxDepth = 32): T {
  return walk(value, 0, maxDepth) as T;
}

function walk(value: unknown, depth: number, maxDepth: number): unknown {
  if (depth >= maxDepth) return value;
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return redactSecretText(value);
  if (Array.isArray(value)) {
    return value.map((v) => walk(v, depth + 1, maxDepth));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      // Field name itself can mark the value as a secret even without
      // a textual match — e.g. `{ "api_key": "literal-not-sk-prefixed" }`
      // wouldn't trip SECRET_VALUE_PATTERN. Catch via the name pattern.
      if (SECRET_NAME_PATTERN.test(k) && typeof v === "string") {
        out[k] = "[redacted]";
        continue;
      }
      out[k] = walk(v, depth + 1, maxDepth);
    }
    return out;
  }
  return value;
}
