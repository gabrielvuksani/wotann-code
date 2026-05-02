/**
 * Tests for the Anthropic SSE decoder + JSON repair port.
 *
 * Covers the contract surface promised by anthropic-stream-decoder.ts:
 *   - Happy-path SSE decode
 *   - Trailing-comma repair
 *   - Unclosed-string repair
 *   - Unmatched-bracket repair
 *   - AbortSignal exit (clean, no thrown AbortError)
 *   - Mid-event chunk-boundary split
 *   - Empty / null / whitespace-only input
 */
import { describe, it, expect } from "vitest";
import {
  decodeAnthropicSSE,
  decodeAnthropicSSEStream,
} from "../../src/providers/anthropic-stream-decoder.js";

function readableOfStrings(parts: ReadonlyArray<string>): AsyncIterable<string> {
  return (async function* () {
    for (const p of parts) yield p;
  })();
}

describe("decodeAnthropicSSE: happy path", () => {
  it("decodes a single well-formed event", () => {
    const raw = 'event: message_start\ndata: {"type":"message_start","message":{}}\n\n';
    const out = Array.from(decodeAnthropicSSE(raw));
    expect(out.length).toBe(1);
    expect(out[0]?.type).toBe("message_start");
    expect(out[0]?.repaired).toBe(false);
    expect(out[0]?.data["type"]).toBe("message_start");
  });

  it("decodes multiple events in one chunk", () => {
    const raw =
      'event: message_start\ndata: {"type":"message_start"}\n\n' +
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0}\n\n';
    const out = Array.from(decodeAnthropicSSE(raw));
    expect(out.length).toBe(2);
    expect(out[0]?.type).toBe("message_start");
    expect(out[1]?.type).toBe("content_block_delta");
  });

  it("yields a done event for the [DONE] sentinel", () => {
    const raw = "event: done\ndata: [DONE]\n\n";
    const out = Array.from(decodeAnthropicSSE(raw));
    expect(out.length).toBe(1);
    expect(out[0]?.type).toBe("done");
  });
});

describe("decodeAnthropicSSE: JSON repair", () => {
  it("repairs trailing comma in object", () => {
    const raw = 'event: x\ndata: {"a":1,"b":2,}\n\n';
    const out = Array.from(decodeAnthropicSSE(raw));
    expect(out.length).toBe(1);
    expect(out[0]?.repaired).toBe(true);
    expect(out[0]?.data["a"]).toBe(1);
    expect(out[0]?.data["b"]).toBe(2);
  });

  it("repairs trailing comma in array", () => {
    const raw = 'event: x\ndata: {"items":[1,2,3,]}\n\n';
    const out = Array.from(decodeAnthropicSSE(raw));
    expect(out.length).toBe(1);
    expect(out[0]?.repaired).toBe(true);
    expect(out[0]?.data["items"]).toEqual([1, 2, 3]);
  });

  it("repairs an unclosed string", () => {
    // Note: the closing brace is also missing, but the unclosed-string
    // heuristic primes the input, then balanceBrackets handles the
    // brace. This test asserts the COMBINED repair path works.
    const raw = 'event: x\ndata: {"text":"hello\n\n';
    const out = Array.from(decodeAnthropicSSE(raw));
    expect(out.length).toBe(1);
    expect(out[0]?.repaired).toBe(true);
    expect(out[0]?.data["text"]).toBe("hello");
  });

  it("repairs unmatched closing brace deficit", () => {
    const raw = 'event: x\ndata: {"a":{"b":1\n\n';
    const out = Array.from(decodeAnthropicSSE(raw));
    expect(out.length).toBe(1);
    expect(out[0]?.repaired).toBe(true);
    const a = out[0]?.data["a"] as Record<string, unknown>;
    expect(a["b"]).toBe(1);
  });

  it("emits a decode_error when no repair recovers", () => {
    const raw = "event: x\ndata: ]not even close{\n\n";
    const out = Array.from(decodeAnthropicSSE(raw));
    expect(out.length).toBe(1);
    expect(out[0]?.type).toBe("decode_error");
    expect(out[0]?.repaired).toBe(false);
    expect(typeof out[0]?.data["raw"]).toBe("string");
  });
});

describe("decodeAnthropicSSE: degenerate inputs", () => {
  it("yields nothing for empty string", () => {
    const out = Array.from(decodeAnthropicSSE(""));
    expect(out).toEqual([]);
  });

  it("yields nothing for whitespace-only string", () => {
    const out = Array.from(decodeAnthropicSSE("   \n\n   \n\n"));
    expect(out).toEqual([]);
  });

  it("ignores blocks without a data: line", () => {
    const out = Array.from(decodeAnthropicSSE("event: ping\n\n"));
    expect(out).toEqual([]);
  });

  it("treats non-string input as nothing", () => {
    // Cast through unknown — exercising the runtime guard, not the type system.
    const out = Array.from(decodeAnthropicSSE(undefined as unknown as string));
    expect(out).toEqual([]);
    const out2 = Array.from(decodeAnthropicSSE(null as unknown as string));
    expect(out2).toEqual([]);
  });
});

describe("decodeAnthropicSSEStream: chunk boundary handling", () => {
  it("buffers across mid-event split", async () => {
    // First chunk is half a JSON; second chunk completes it.
    const parts = ['event: x\ndata: {"text":"hel', 'lo world"}\n\n'];
    const events: string[] = [];
    for await (const evt of decodeAnthropicSSEStream(readableOfStrings(parts))) {
      events.push(evt.type);
      expect(evt.data["text"]).toBe("hello world");
      expect(evt.repaired).toBe(false);
    }
    expect(events.length).toBe(1);
  });

  it("flushes a final tail without trailing blank line", async () => {
    const parts = ['event: x\ndata: {"a":1}'];
    const events = [];
    for await (const evt of decodeAnthropicSSEStream(readableOfStrings(parts))) {
      events.push(evt);
    }
    expect(events.length).toBe(1);
    expect(events[0]?.data["a"]).toBe(1);
  });
});

describe("decodeAnthropicSSEStream: AbortSignal", () => {
  it("exits cleanly when signal aborts mid-stream", async () => {
    const ctrl = new AbortController();
    const slow = (async function* () {
      yield 'event: x\ndata: {"a":1}\n\n';
      ctrl.abort();
      // Even though we yield more, the consumer should stop.
      yield 'event: y\ndata: {"b":2}\n\n';
    })();
    const events: string[] = [];
    for await (const evt of decodeAnthropicSSEStream(slow, { signal: ctrl.signal })) {
      events.push(evt.type);
    }
    // The first event was already buffered; the second is post-abort.
    // We allow EITHER 1 or 2 events depending on chunk timing — what
    // we strictly assert is "no throw" + "doesn't loop forever".
    expect(events.length).toBeGreaterThanOrEqual(1);
    expect(events.length).toBeLessThanOrEqual(2);
  });

  it("returns immediately if signal is already aborted", async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const stream = readableOfStrings(['event: x\ndata: {"a":1}\n\n']);
    const events = [];
    for await (const evt of decodeAnthropicSSEStream(stream, { signal: ctrl.signal })) {
      events.push(evt);
    }
    expect(events).toEqual([]);
  });
});

describe("decodeAnthropicSSEStream: byte-stream form", () => {
  it("accepts Uint8Array chunks", async () => {
    const enc = new TextEncoder();
    const parts = [enc.encode('event: x\ndata: {"a":1}\n\n')];
    const stream = (async function* () {
      for (const p of parts) yield p;
    })();
    const events = [];
    for await (const evt of decodeAnthropicSSEStream(stream)) {
      events.push(evt);
    }
    expect(events.length).toBe(1);
    expect(events[0]?.data["a"]).toBe(1);
  });
});
