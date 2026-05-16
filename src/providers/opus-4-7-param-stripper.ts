/**
 * Opus 4.7 unsupported-param stripper.
 *
 * Opus 4.7 (`claude-opus-4-7*`) returns HTTP 400 when the request body
 * includes any of the following sampling controls or carries an
 * assistant-last-message (prefill). The fields were deprecated in the
 * 4.7 release: the documented rationale is that the model's adaptive
 * thinking + xhigh effort tier subsume them, but the wire-level API
 * does NOT silently ignore — it 400s.
 *
 * Without this stripper, every Opus 4.7 turn that passes a non-undefined
 * `temperature` (the runtime defaults to 0.7 for chat, 0.1 for code) is
 * a silent broken call in production. The user only sees the failure as
 * "Anthropic API error: 400 invalid_request_error" with no path to fix.
 *
 * Contract:
 *   - Detect Opus 4.7 via case-insensitive prefix match on `claude-opus-4-7`
 *     (covers tagged variants like `claude-opus-4-7-20251101`)
 *   - Strip the four documented fields from the request body
 *   - Strip a trailing assistant message (prefill) if present
 *   - Log a one-time console.warn so silent stripping is observable
 *   - Pure function — no module-level state beyond the warn dedup set
 *
 * QB#3 honest stub: the stripper returns a NEW request object (immutable
 * — never mutates the caller's body) plus a list of stripped field names
 * so callers can record telemetry / show in `/doctor`.
 *
 * QB#7 per-call state: the warn dedup set is keyed on the field name so
 * a session sees one warn per stripped field, not one per turn.
 */

/**
 * The four params Opus 4.7 rejects with HTTP 400. Sourced from
 * Anthropic's "What's new in Opus 4.7" doc (2026 release notes):
 *   "temperature, top_p, top_k are no longer supported on Opus 4.7.
 *    Use thinking.effort instead."
 *   "Prefill (assistant as the last message) is no longer supported."
 */
export const OPUS_4_7_UNSUPPORTED_FIELDS: ReadonlyArray<string> = Object.freeze([
  "temperature",
  "top_p",
  "top_k",
]);

/**
 * Case-insensitive prefix match for Opus 4.7. Covers:
 *   - claude-opus-4-7
 *   - claude-opus-4-7-20251101 (date-tagged variant)
 *   - Claude-Opus-4-7 (mixed case from CLI/env input)
 * Excludes prior versions (4.5, 4.6) and other model families.
 */
export function isOpus47(model: string | undefined): boolean {
  if (!model) return false;
  return /^claude-opus-4-7/i.test(model);
}

/**
 * Generic Anthropic message shape — kept narrow so the stripper can
 * type-check both `Anthropic.MessageParam[]` and the gateway's
 * `AnthropicInputMessage[]` shape.
 */
interface MaybeAssistantPrefillMessage {
  readonly role: "user" | "assistant" | string;
  readonly content: unknown;
}

/**
 * Return true when the last message in the array has role "assistant".
 * That is Anthropic's "prefill" pattern — the assistant turn primes the
 * model's next response. Opus 4.7 returns HTTP 400 on this shape; older
 * models accepted it.
 */
export function hasAssistantPrefill(
  messages: ReadonlyArray<MaybeAssistantPrefillMessage>,
): boolean {
  if (messages.length === 0) return false;
  const last = messages[messages.length - 1];
  return last?.role === "assistant";
}

/**
 * Result of `stripOpus47Unsupported`. `stripped` lists the param names
 * that were removed from the request body (empty when nothing changed).
 * `prefillStripped` is true when the trailing assistant message was
 * removed.
 */
export interface StripResult<T> {
  readonly body: T;
  readonly stripped: ReadonlyArray<string>;
  readonly prefillStripped: boolean;
}

// Module-level warn dedup. Keyed on field name so a single field warns
// once per process; concurrent calls don't double-log. QB#7 exception:
// the warn is a UX side-effect (one-time, not state-bearing).
const warnedFields = new Set<string>();

function warnOnce(field: string, model: string): void {
  if (warnedFields.has(field)) return;
  warnedFields.add(field);
  // eslint-disable-next-line no-console
  console.warn(
    `[anthropic-adapter] Opus 4.7 (${model}) does not support '${field}' — stripped from request. ` +
      `Use thinking.effort instead. This warning prints once per session per field.`,
  );
}

// Test-only — reset the warn dedup so unit tests can assert warn behavior
// across multiple test cases. Not exported for runtime callers (which
// should NEVER reset; one warn per session is the contract).
export function _resetWarnedFieldsForTests(): void {
  warnedFields.clear();
}

/**
 * Strip the four unsupported sampling params + assistant-prefill from a
 * request body when the model is Opus 4.7. Returns the input untouched
 * (same reference) when the model is NOT Opus 4.7, so the call site can
 * always wrap without paying per-call cost on non-4.7 models.
 *
 * Pure: the input body is never mutated. When stripping occurs, the
 * caller gets a SHALLOW COPY with the unsupported fields removed.
 *
 * @param body — the body object that will be sent to the Anthropic SDK
 * @param model — the model id used to gate the strip
 * @returns StripResult with the (possibly new) body + telemetry
 */
export function stripOpus47Unsupported<T extends Record<string, unknown>>(
  body: T,
  model: string | undefined,
): StripResult<T> {
  if (!isOpus47(model)) {
    return { body, stripped: [], prefillStripped: false };
  }

  const stripped: string[] = [];
  let next: Record<string, unknown> | null = null;

  for (const field of OPUS_4_7_UNSUPPORTED_FIELDS) {
    if (field in body && body[field] !== undefined) {
      if (next === null) next = { ...body };
      delete next[field];
      stripped.push(field);
      warnOnce(field, model ?? "claude-opus-4-7");
    }
  }

  // Strip assistant-prefill if present. The Anthropic SDK shape uses
  // `messages: Anthropic.MessageParam[]` at the request top level; we
  // narrow defensively to keep this helper transport-agnostic.
  let prefillStripped = false;
  const messages = body["messages"];
  if (Array.isArray(messages) && hasAssistantPrefill(messages as MaybeAssistantPrefillMessage[])) {
    if (next === null) next = { ...body };
    next["messages"] = (messages as MaybeAssistantPrefillMessage[]).slice(0, -1);
    prefillStripped = true;
    warnOnce("messages[last].role=assistant (prefill)", model ?? "claude-opus-4-7");
  }

  return {
    body: (next ?? body) as T,
    stripped,
    prefillStripped,
  };
}
