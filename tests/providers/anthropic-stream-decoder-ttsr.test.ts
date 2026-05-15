/**
 * Tests for the TTSR observer wire on `decodeAnthropicSSEStream`.
 *
 * V9 ZW-2 follow-up: prior to this wire, TTSR rules emitted triggers
 * but the stream decoder kept yielding text deltas regardless. The
 * wire makes the decoder consult an observer on every text/thinking
 * delta and abort cleanly when a rule fires.
 *
 * Contract verified here:
 *   1. When no observer is supplied, behaviour is identical to the
 *      pre-wire decoder (existing callers keep working).
 *   2. When the observer returns null, the decoder forwards every
 *      text/thinking delta unmodified.
 *   3. When the observer returns a trigger, the decoder yields a
 *      synthetic `ttsr_trigger` event AFTER the offending text delta
 *      and then stops yielding.
 *   4. The `ttsr_trigger` event payload carries `ruleId` + `body`
 *      (and optionally `matchedText` / `bufferKey`).
 *   5. Thinking deltas are observed under `kind: "thinking"`.
 *   6. AbortSignal continues to take precedence over the TTSR wire.
 *   7. tool_use deltas (`input_json_delta`) are NOT observed — only
 *      text/thinking are surfaced to the observer.
 */

import { describe, it, expect, vi } from "vitest";
import {
  decodeAnthropicSSEStream,
  type DecodedSSEEvent,
  type TTSRStreamObserver,
  type TTSRStreamCtx,
  type TTSRTriggerLike,
} from "../../src/providers/anthropic-stream-decoder.js";

function readableOfStrings(parts: ReadonlyArray<string>): AsyncIterable<string> {
  return (async function* () {
    for (const p of parts) yield p;
  })();
}

// Convenience: assemble a content_block_delta event SSE string for a
// given delta type.
function makeTextDeltaSSE(text: string): string {
  const payload = JSON.stringify({
    type: "content_block_delta",
    index: 0,
    delta: { type: "text_delta", text },
  });
  return `event: content_block_delta\ndata: ${payload}\n\n`;
}

function makeThinkingDeltaSSE(text: string): string {
  const payload = JSON.stringify({
    type: "content_block_delta",
    index: 0,
    delta: { type: "thinking_delta", thinking: text },
  });
  return `event: content_block_delta\ndata: ${payload}\n\n`;
}

function makeToolJsonDeltaSSE(partialJson: string): string {
  const payload = JSON.stringify({
    type: "content_block_delta",
    index: 0,
    delta: { type: "input_json_delta", partial_json: partialJson },
  });
  return `event: content_block_delta\ndata: ${payload}\n\n`;
}

describe("decodeAnthropicSSEStream: TTSR observer wire", () => {
  it("yields every event unmodified when no observer is supplied", async () => {
    const parts = [makeTextDeltaSSE("hello "), makeTextDeltaSSE("world")];
    const events: DecodedSSEEvent[] = [];
    for await (const evt of decodeAnthropicSSEStream(readableOfStrings(parts))) {
      events.push(evt);
    }
    expect(events.length).toBe(2);
    expect(events.every((e) => e.type === "content_block_delta")).toBe(true);
  });

  it("forwards text deltas to the observer with kind='text'", async () => {
    const seen: Array<{ text: string; ctx: TTSRStreamCtx }> = [];
    const observer: TTSRStreamObserver = {
      observeToken(text, ctx) {
        seen.push({ text, ctx });
        return null;
      },
    };
    const parts = [makeTextDeltaSSE("a"), makeTextDeltaSSE("b"), makeTextDeltaSSE("c")];
    const events: DecodedSSEEvent[] = [];
    for await (const evt of decodeAnthropicSSEStream(readableOfStrings(parts), {
      ttsr: observer,
    })) {
      events.push(evt);
    }
    expect(seen.length).toBe(3);
    expect(seen.map((s) => s.text)).toEqual(["a", "b", "c"]);
    expect(seen.every((s) => s.ctx.kind === "text")).toBe(true);
    // No trigger fired — all 3 events passed through.
    expect(events.length).toBe(3);
  });

  it("forwards thinking deltas to the observer with kind='thinking'", async () => {
    const seen: Array<{ text: string; ctx: TTSRStreamCtx }> = [];
    const observer: TTSRStreamObserver = {
      observeToken(text, ctx) {
        seen.push({ text, ctx });
        return null;
      },
    };
    const parts = [makeThinkingDeltaSSE("reasoning step 1")];
    for await (const _evt of decodeAnthropicSSEStream(readableOfStrings(parts), {
      ttsr: observer,
    })) {
      void _evt;
    }
    expect(seen.length).toBe(1);
    expect(seen[0]?.ctx.kind).toBe("thinking");
    expect(seen[0]?.text).toBe("reasoning step 1");
  });

  it("does NOT forward input_json_delta (tool use) to the observer", async () => {
    const observer = {
      observeToken: vi.fn().mockReturnValue(null),
    };
    const parts = [makeToolJsonDeltaSSE('{"a":1}')];
    for await (const _evt of decodeAnthropicSSEStream(readableOfStrings(parts), {
      ttsr: observer,
    })) {
      void _evt;
    }
    expect(observer.observeToken).not.toHaveBeenCalled();
  });

  it("aborts cleanly when observer returns a trigger and emits ttsr_trigger event", async () => {
    const trigger: TTSRTriggerLike = {
      rule: { id: "no-todos", body: "Stop writing TODOs. Implement the behavior." },
      matchedText: "TODO",
      bufferKey: "text",
    };
    let callCount = 0;
    const observer: TTSRStreamObserver = {
      observeToken() {
        callCount++;
        // First call returns null, second returns trigger.
        return callCount === 2 ? trigger : null;
      },
    };
    const parts = [
      makeTextDeltaSSE("hello"),
      makeTextDeltaSSE("// TODO: implement"),
      makeTextDeltaSSE("never yielded"),
    ];
    const events: DecodedSSEEvent[] = [];
    for await (const evt of decodeAnthropicSSEStream(readableOfStrings(parts), {
      ttsr: observer,
    })) {
      events.push(evt);
    }
    // We expect:
    //   - "hello" delta yielded (observer returned null)
    //   - "// TODO: implement" delta yielded (then observer returned trigger)
    //   - ttsr_trigger synthetic event yielded
    //   - "never yielded" delta SKIPPED (abort fired)
    expect(events.length).toBe(3);
    expect(events[0]?.type).toBe("content_block_delta");
    expect(events[1]?.type).toBe("content_block_delta");
    expect(events[2]?.type).toBe("ttsr_trigger");
    expect(events[2]?.data["ruleId"]).toBe("no-todos");
    expect(events[2]?.data["body"]).toBe("Stop writing TODOs. Implement the behavior.");
    expect(events[2]?.data["matchedText"]).toBe("TODO");
    expect(events[2]?.data["bufferKey"]).toBe("text");
    // Observer was called twice — the third delta is never observed.
    expect(callCount).toBe(2);
  });

  it("stops consuming the upstream stream after a trigger fires", async () => {
    // Use a producer that records how many chunks it pumped before
    // being abandoned by the consumer.
    let chunksPumped = 0;
    const producer = (async function* () {
      const chunks = [
        makeTextDeltaSSE("first"),
        makeTextDeltaSSE("trigger"),
        makeTextDeltaSSE("should not be requested"),
        makeTextDeltaSSE("nor this"),
      ];
      for (const c of chunks) {
        chunksPumped++;
        yield c;
      }
    })();
    const observer: TTSRStreamObserver = {
      observeToken(text) {
        return text === "trigger"
          ? {
              rule: { id: "stop-now", body: "Stop." },
            }
          : null;
      },
    };
    const events: DecodedSSEEvent[] = [];
    for await (const evt of decodeAnthropicSSEStream(producer, { ttsr: observer })) {
      events.push(evt);
    }
    // The decoder may pull at most one more chunk after the trigger
    // (the for-await loop is iterating over events in the already-
    // buffered chunk), but we must NOT consume all 4 chunks.
    expect(chunksPumped).toBeLessThanOrEqual(2);
    // ttsr_trigger event must be present.
    expect(events.some((e) => e.type === "ttsr_trigger")).toBe(true);
  });

  it("makes ttsr_trigger event carry optional fields conditionally", async () => {
    // Trigger without matchedText / bufferKey — only required fields.
    const trigger: TTSRTriggerLike = {
      rule: { id: "minimal", body: "minimal body" },
    };
    const observer: TTSRStreamObserver = {
      observeToken() {
        return trigger;
      },
    };
    const parts = [makeTextDeltaSSE("x")];
    const events: DecodedSSEEvent[] = [];
    for await (const evt of decodeAnthropicSSEStream(readableOfStrings(parts), {
      ttsr: observer,
    })) {
      events.push(evt);
    }
    const triggerEvent = events.find((e) => e.type === "ttsr_trigger");
    expect(triggerEvent).toBeDefined();
    expect(triggerEvent?.data["ruleId"]).toBe("minimal");
    expect(triggerEvent?.data["body"]).toBe("minimal body");
    // Optional fields are absent (not undefined-coerced to a key).
    expect("matchedText" in (triggerEvent?.data ?? {})).toBe(false);
    expect("bufferKey" in (triggerEvent?.data ?? {})).toBe(false);
  });

  it("AbortSignal takes precedence over the TTSR observer", async () => {
    // Even if the observer would fire on every token, an aborted
    // signal must short-circuit FIRST so the abort path stays
    // single-source.
    const ctrl = new AbortController();
    ctrl.abort();
    const observer: TTSRStreamObserver = {
      observeToken() {
        return { rule: { id: "x", body: "x" } };
      },
    };
    const stream = readableOfStrings([makeTextDeltaSSE("a")]);
    const events: DecodedSSEEvent[] = [];
    for await (const evt of decodeAnthropicSSEStream(stream, {
      signal: ctrl.signal,
      ttsr: observer,
    })) {
      events.push(evt);
    }
    expect(events).toEqual([]);
  });

  it("flushes a final-buffer event through the observer (no trailing newline)", async () => {
    // The decoder's "tail flush" path also needs to respect the
    // observer — otherwise the last token could escape the wire.
    const trigger: TTSRTriggerLike = {
      rule: { id: "final-flush", body: "stop" },
    };
    const observer = {
      observeToken: vi.fn().mockReturnValueOnce(null).mockReturnValueOnce(trigger),
    };
    // Two events: first with proper trailing newline, second WITHOUT
    // (forces tail-flush path).
    const parts = [
      makeTextDeltaSSE("ok"),
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"BAD"}}',
    ];
    const events: DecodedSSEEvent[] = [];
    for await (const evt of decodeAnthropicSSEStream(readableOfStrings(parts), {
      ttsr: observer,
    })) {
      events.push(evt);
    }
    expect(observer.observeToken).toHaveBeenCalledTimes(2);
    expect(events.some((e) => e.type === "ttsr_trigger")).toBe(true);
  });
});
