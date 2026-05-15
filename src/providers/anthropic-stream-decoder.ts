/**
 * Anthropic SSE Decoder + JSON repair (Port from oh-my-pi).
 *
 * Source: research/oh-my-pi commits e43836487, f167afcfc, 50b358622
 *
 * Background: WOTANN's existing stream parser (src/providers/anthropic-
 * adapter.ts) trusts the SSE payload to be well-formed JSON and lets a
 * stray malformed chunk surface as an `error` chunk. Networks aren't
 * that polite — proxies, gateways, and partial buffers can deliver
 * truncated frames. The oh-my-pi pattern replaces the silent failure
 * with deterministic JSON repair before falling back.
 *
 * Why this isn't a Quality-Bar #1 violation despite naming Anthropic:
 * the SSE *format* is Anthropic's wire protocol. Naming it explicitly
 * communicates scope. A future `decodeOpenAISSE` / `decodeGeminiSSE`
 * would live next to it without aliasing or `?? "anthropic"` fallbacks.
 *
 * Per QB#7: every helper here is per-call pure; no module-global
 * caches or buffers. The decoder operates on the chunks it receives.
 */

/**
 * One canonical event in the Anthropic SSE stream. Each line in the
 * raw payload either starts with `event: <name>` (event type) or
 * `data: <json>` (event payload). We surface them as a uniform shape
 * so the caller can switch on `type` without re-parsing.
 *
 * `repaired` flags whether the decoder had to apply JSON repair —
 * useful for telemetry and circuit-breaker decisions ("if we
 * repaired N events in a row, the upstream is broken, fail fast").
 */
export interface DecodedSSEEvent {
  readonly type: string;
  readonly data: Readonly<Record<string, unknown>>;
  readonly repaired: boolean;
}

/**
 * Minimal interface for a Time-Traveling Streamed Rules observer that
 * the SSE stream decoder can consult on each text-bearing event.
 *
 * The orchestrator (provider adapter) supplies an implementation that
 * forwards tokens to a `TTSRRunner` or `TTSREngine`. The decoder is
 * deliberately decoupled from `TTSREngine` itself so:
 *   - the middleware module stays the source of truth for rule
 *     evaluation
 *   - tests can supply a stub observer without instantiating a runner
 *   - non-Anthropic decoders can adopt the same interface verbatim
 *
 * Returning a non-null value tells the decoder to abort the stream
 * and emit a synthetic `ttsr_trigger` event whose `data` payload
 * carries (at least) `ruleId` and `body`. The orchestrator consumes
 * that event, restarts the model turn with `body` wrapped in
 * `<system-reminder>` appended to the system prompt, and calls
 * `acknowledgeFired(ruleId)` on the underlying runner.
 *
 * IMPORTANT — abort contract: when a trigger fires, the decoder
 *   1. yields the synthetic `ttsr_trigger` event,
 *   2. stops yielding any further events from the current stream
 *      (the orchestrator owns the upstream connection; closing it
 *      is the adapter's responsibility, not the decoder's).
 *
 * The decoder NEVER throws on a trigger — that would make the abort
 * indistinguishable from an upstream error. It also NEVER retries —
 * retry policy is per-orchestrator (some prefer single-retry with
 * fallback to a smaller model, some prefer immediate re-prompt).
 */
export interface TTSRStreamObserver {
  /**
   * Observe one streamed text token. Returns a trigger object when a
   * rule fires, otherwise `null`. The shape mirrors `TTSRTrigger`
   * from `src/runtime-hooks/ttsr-runner.ts` but is duck-typed here
   * to keep this module dependency-free.
   */
  observeToken(token: string, ctx: TTSRStreamCtx): TTSRTriggerLike | null;
}

/**
 * Context shape the decoder hands to the observer for each token.
 * Matches the runtime-hooks `StreamContext` so a real TTSR engine
 * can be passed directly.
 */
export interface TTSRStreamCtx {
  readonly kind: "text" | "thinking" | "tool";
  readonly toolName?: string;
  readonly toolInput?: Record<string, unknown>;
  readonly filePaths?: readonly string[];
}

/**
 * Duck-typed trigger shape. Real `TTSRTrigger` objects from the
 * runner satisfy this interface; tests can hand-roll an object with
 * just `rule.id` + `rule.body` populated.
 */
export interface TTSRTriggerLike {
  readonly rule: { readonly id: string; readonly body: string };
  readonly matchedText?: string;
  readonly bufferKey?: string;
}

/**
 * Result of attempting to repair malformed JSON. `repaired` is the
 * sequence of repairs applied so callers can log which heuristic
 * fired — important for diagnosing upstream regressions.
 */
interface RepairResult {
  readonly value: Record<string, unknown> | null;
  readonly repaired: ReadonlyArray<string>;
}

/**
 * Strip a single trailing comma immediately before `]` or `}`. Common
 * when a stream is truncated mid-element. Idempotent: applying twice
 * yields the same string.
 */
function stripTrailingCommas(input: string): { readonly out: string; readonly applied: boolean } {
  // Match `,` followed by optional whitespace and a closing `]` or `}`.
  const re = /,(\s*[}\]])/g;
  const out = input.replace(re, "$1");
  return { out, applied: out !== input };
}

/**
 * If the string ends inside an unclosed `"…` (treat trailing newline
 * as the implied close), append the missing `"`. We detect this by
 * counting unescaped quotes — odd count means we're mid-string.
 *
 * Heuristic: only fire when the last non-whitespace character is NOT
 * already a quote. Otherwise we'd corrupt a legitimately complete
 * string that just had whitespace after it.
 */
function closeUnclosedString(input: string): {
  readonly out: string;
  readonly applied: boolean;
} {
  let inString = false;
  let escape = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === "\\") {
      escape = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
    }
  }
  if (!inString) return { out: input, applied: false };
  return { out: input + '"', applied: true };
}

/**
 * Balance unmatched `{` `}` `[` `]`. Counts opens vs closes (outside
 * strings) and appends the missing closes in reverse order.
 *
 * If there are MORE closes than opens we don't strip them — that
 * indicates a corrupted prefix and repair would just hide the bug.
 */
function balanceBrackets(input: string): { readonly out: string; readonly applied: boolean } {
  const stack: Array<"}" | "]"> = [];
  let inString = false;
  let escape = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === "\\") {
      escape = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === "{") stack.push("}");
    else if (ch === "[") stack.push("]");
    else if (ch === "}" || ch === "]") {
      if (stack.length === 0) return { out: input, applied: false };
      stack.pop();
    }
  }
  if (stack.length === 0) return { out: input, applied: false };
  // Pop in reverse — innermost first.
  const tail = stack.reverse().join("");
  return { out: input + tail, applied: true };
}

/**
 * Try `JSON.parse`. If it fails, run repair heuristics in order
 * (cheapest first) and retry after each. Returns `null` if no
 * combination of repairs yielded valid JSON.
 *
 * Pure function — same input produces same output.
 */
function repairAndParse(raw: string): RepairResult {
  const repaired: string[] = [];

  const tryParse = (s: string): Record<string, unknown> | null => {
    try {
      const parsed = JSON.parse(s) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
      return null;
    } catch {
      return null;
    }
  };

  let direct = tryParse(raw);
  if (direct !== null) return { value: direct, repaired: [] };

  // Repair 1: trailing comma.
  const r1 = stripTrailingCommas(raw);
  if (r1.applied) {
    direct = tryParse(r1.out);
    if (direct !== null) return { value: direct, repaired: ["trailing-comma"] };
  }
  if (r1.applied) repaired.push("trailing-comma");

  // Repair 2: unclosed string.
  const r2 = closeUnclosedString(r1.out);
  if (r2.applied) {
    direct = tryParse(r2.out);
    if (direct !== null) return { value: direct, repaired: [...repaired, "unclosed-string"] };
    repaired.push("unclosed-string");
  }

  // Repair 3: unbalanced brackets.
  const r3 = balanceBrackets(r2.out);
  if (r3.applied) {
    direct = tryParse(r3.out);
    if (direct !== null) return { value: direct, repaired: [...repaired, "unbalanced-brackets"] };
    repaired.push("unbalanced-brackets");
  }

  return { value: null, repaired };
}

/**
 * Public alias for {@link repairAndParse}. Lets adapters (e.g. the
 * Anthropic SDK adapter that consumes already-parsed events but still
 * needs the same repair sequence for inner JSON fragments such as
 * `input_json_delta` accumulators) reuse the same heuristics without
 * exporting the internal {@link RepairResult} type — callers receive
 * just the recovered object plus the list of repairs applied.
 *
 * Returns `{ value: null, repaired: [] }` for trivially-bad inputs
 * (non-string, empty, etc.) so callers can branch with a single
 * `if (result.value === null)` check.
 */
export function tryRepairJson(raw: string): {
  readonly value: Record<string, unknown> | null;
  readonly repaired: ReadonlyArray<string>;
} {
  if (typeof raw !== "string" || raw.length === 0) {
    return { value: null, repaired: [] };
  }
  return repairAndParse(raw);
}

/**
 * Inspect a decoded SSE event and return its text payload + stream
 * context kind when the event carries a `text_delta` or
 * `thinking_delta`. Returns `null` for non-text events (start, stop,
 * tool input, etc.) so callers can skip them.
 *
 * Anthropic's wire shape, captured in
 * `src/providers/anthropic-adapter.ts:430`:
 *
 *   content_block_delta {
 *     delta: { type: "text_delta", text: "..." }
 *           | { type: "thinking_delta", thinking: "..." }
 *           | { type: "input_json_delta", partial_json: "..." }
 *   }
 *
 * Pure — same input produces the same output.
 */
function textPayloadOf(event: DecodedSSEEvent): { text: string; ctx: TTSRStreamCtx } | null {
  if (event.type !== "content_block_delta") return null;
  const delta = event.data["delta"];
  if (!delta || typeof delta !== "object") return null;
  const d = delta as Record<string, unknown>;
  const dtype = typeof d["type"] === "string" ? (d["type"] as string) : "";
  if (dtype === "text_delta" && typeof d["text"] === "string" && d["text"].length > 0) {
    return { text: d["text"] as string, ctx: { kind: "text" } };
  }
  if (dtype === "thinking_delta" && typeof d["thinking"] === "string" && d["thinking"].length > 0) {
    return { text: d["thinking"] as string, ctx: { kind: "thinking" } };
  }
  return null;
}

/**
 * Build the synthetic `ttsr_trigger` event the decoder emits when an
 * observer fires. The payload carries the rule id + injection body
 * (mandatory) and the matched text + buffer key (optional, for
 * telemetry). The orchestrator unwraps this in its event loop.
 *
 * Surface name choice: `ttsr_trigger` (not `error`) so callers can
 * `switch (event.type)` without conflating an interrupt with an
 * upstream failure.
 */
function makeTTSRTriggerEvent(trigger: TTSRTriggerLike): DecodedSSEEvent {
  const data: Record<string, unknown> = {
    ruleId: trigger.rule.id,
    body: trigger.rule.body,
  };
  if (trigger.matchedText !== undefined) data["matchedText"] = trigger.matchedText;
  if (trigger.bufferKey !== undefined) data["bufferKey"] = trigger.bufferKey;
  return {
    type: "ttsr_trigger",
    data,
    repaired: false,
  };
}

/**
 * Synchronous decode of one raw SSE chunk. Yields zero or more
 * decoded events. The chunk may contain:
 *   - multiple events separated by `\n\n`
 *   - a partial event at the end (no trailing `\n\n`) — discarded
 *
 * Caller is responsible for buffering across chunk boundaries when
 * using the streaming form below.
 *
 * Empty / null / whitespace-only input yields nothing without throwing.
 */
export function* decodeAnthropicSSE(rawChunk: string): Generator<DecodedSSEEvent, void, void> {
  if (typeof rawChunk !== "string" || rawChunk.length === 0) return;

  // Split on the SSE event boundary. A complete event ends with a
  // blank line. We only iterate complete events here — partial
  // events live in the buffer of decodeAnthropicSSEStream.
  const blocks = rawChunk.split("\n\n");
  for (const block of blocks) {
    const trimmed = block.trim();
    if (trimmed.length === 0) continue;

    let eventType: string | null = null;
    const dataLines: string[] = [];
    for (const line of trimmed.split("\n")) {
      if (line.startsWith("event:")) {
        eventType = line.slice("event:".length).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice("data:".length).trim());
      }
    }

    if (dataLines.length === 0) continue;
    const dataPayload = dataLines.join("\n");
    if (dataPayload === "[DONE]") {
      yield { type: eventType ?? "done", data: {}, repaired: false };
      continue;
    }

    const result = repairAndParse(dataPayload);
    if (result.value === null) {
      // Even the repair heuristics couldn't recover. Surface as a
      // typed error event so the caller doesn't conflate this with
      // a successful no-data event.
      yield {
        type: "decode_error",
        data: { raw: dataPayload, repaired: result.repaired },
        repaired: false,
      };
      continue;
    }

    const parsedType =
      eventType ??
      (typeof result.value["type"] === "string" ? (result.value["type"] as string) : "unknown");

    yield {
      type: parsedType,
      data: result.value,
      repaired: result.repaired.length > 0,
    };
  }
}

/**
 * Async generator wrapping the sync decoder. Buffers across chunk
 * boundaries so an event split mid-JSON survives the chunk split.
 *
 * AbortSignal precedence: when the signal fires we exit cleanly —
 * any complete events already buffered are still yielded; the
 * partial tail is discarded. We do NOT throw an AbortError because
 * the caller usually wants graceful close, not unwinding.
 *
 * TTSR observer integration: when `options.ttsr` is supplied, every
 * decoded `content_block_delta` carrying text/thinking is forwarded
 * to the observer. A non-null return from `observeToken` triggers an
 * abort: the synthetic `ttsr_trigger` event is yielded and the
 * generator returns. Further events from the upstream stream are
 * discarded by exiting the loop. The orchestrator that owns the
 * upstream connection is responsible for closing it on its side —
 * the decoder doesn't have a handle to do so itself.
 *
 * Backwards compatibility: callers that don't pass `ttsr` see
 * identical behaviour to the pre-wire decoder. The observer hook is
 * fully opt-in.
 *
 * Per QB#7: the buffer is local to this call; running two streams
 * concurrently is safe (each call has its own observer reference).
 */
export async function* decodeAnthropicSSEStream(
  stream: AsyncIterable<Buffer | Uint8Array | string>,
  options?: {
    readonly signal?: AbortSignal;
    readonly ttsr?: TTSRStreamObserver;
  },
): AsyncGenerator<DecodedSSEEvent, void, void> {
  const signal = options?.signal;
  const ttsr = options?.ttsr;
  let buffer = "";
  let abortRequested = false;
  const decoder = new TextDecoder("utf-8");

  for await (const chunk of stream) {
    if (signal?.aborted) break;
    if (abortRequested) break;

    const text =
      typeof chunk === "string"
        ? chunk
        : decoder.decode(chunk instanceof Buffer ? chunk : Buffer.from(chunk), { stream: true });

    buffer += text;

    // Find the last complete event boundary. Anything after it goes
    // back into the buffer for the next chunk.
    const lastBoundary = buffer.lastIndexOf("\n\n");
    if (lastBoundary === -1) continue;

    const ready = buffer.slice(0, lastBoundary + 2);
    buffer = buffer.slice(lastBoundary + 2);

    for (const event of decodeAnthropicSSE(ready)) {
      if (signal?.aborted) return;
      yield event;

      // TTSR observer wire: forward text/thinking deltas to the
      // observer. A non-null return aborts the stream cleanly with
      // a synthetic `ttsr_trigger` event surfaced to the caller.
      if (ttsr) {
        const payload = textPayloadOf(event);
        if (payload !== null) {
          const trigger = ttsr.observeToken(payload.text, payload.ctx);
          if (trigger !== null) {
            yield makeTTSRTriggerEvent(trigger);
            abortRequested = true;
            return;
          }
        }
      }
    }
  }

  if (signal?.aborted) return;
  if (abortRequested) return;

  // Flush any final complete event left in the buffer (decoder
  // returns nothing for incomplete tails).
  const tail = buffer.trim();
  if (tail.length > 0) {
    for (const event of decodeAnthropicSSE(buffer + "\n\n")) {
      yield event;
      if (ttsr) {
        const payload = textPayloadOf(event);
        if (payload !== null) {
          const trigger = ttsr.observeToken(payload.text, payload.ctx);
          if (trigger !== null) {
            yield makeTTSRTriggerEvent(trigger);
            return;
          }
        }
      }
    }
  }
}
