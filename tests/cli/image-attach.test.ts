/**
 * Round 64 CLI image-attach wire — verifies that `runRuntimeQuery`
 * forwards `options.images` (raw base64 strings) onto the underlying
 * `runtime.query(options)` without transformation. The runtime is
 * responsible for converting base64 -> VisionInput[] via
 * `vision/ingest.fromBuffer`; this suite only proves the CLI surface
 * accepts and passes through.
 *
 * Provider-agnostic: the runtime is a vitest mock. Real adapter
 * encoding is covered elsewhere (anthropic-encoder, ollama-adapter,
 * gemini-native, openai-compat vision tests).
 *
 * Why a dedicated suite: until Round 64, the CLI had no way to attach
 * images. The audited deferred queue
 * (`wotann-deferred-queue-2026-05-17`) flagged this as the #1 missing
 * surface. This test pins the contract so a future refactor of
 * `runRuntimeQuery` (e.g. tighter destructuring) can't silently drop
 * the field.
 */
import { describe, expect, it, vi } from "vitest";
import { runRuntimeQuery } from "../../src/cli/runtime-query.js";
import type { RuntimeStatus } from "../../src/core/runtime.js";
import type { WotannQueryOptions } from "../../src/core/types.js";
import type { StreamChunk } from "../../src/providers/types.js";

// A valid 1×1 PNG (sniff-passing magic + IHDR/IDAT/IEND). Used as the
// "happy path" payload so any validator that opens the bytes accepts.
const TINY_PNG_BASE64 = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01,
  0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00,
  0x1f, 0x15, 0xc4, 0x89,
  0x00, 0x00, 0x00, 0x0a,
  0x49, 0x44, 0x41, 0x54,
  0x78, 0x9c, 0x62, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01,
  0x0d, 0x0a, 0x2d, 0xb4,
  0x00, 0x00, 0x00, 0x00,
  0x49, 0x45, 0x4e, 0x44,
  0xae, 0x42, 0x60, 0x82,
]).toString("base64");

function createStatus(overrides: Partial<RuntimeStatus> = {}): RuntimeStatus {
  return {
    providers: [],
    activeProvider: "anthropic",
    hookCount: 14,
    middlewareLayers: 18,
    memoryEnabled: true,
    sessionId: "session-image-attach",
    totalTokens: 0,
    totalCost: 0,
    currentMode: "default",
    traceEntries: 0,
    semanticIndexSize: 0,
    skillCount: 18,
    ...overrides,
  };
}

describe("runRuntimeQuery — Round 64 image-attach forwarding", () => {
  it("forwards a single base64 image as `options.images` to runtime.query", async () => {
    let observed: WotannQueryOptions | undefined;
    const runtime = {
      getStatus: vi.fn(() => createStatus()),
      query: vi.fn(async function* (opts: WotannQueryOptions) {
        observed = opts;
        yield { type: "text", content: "ok", provider: "anthropic" } satisfies StreamChunk;
      }),
    };

    await runRuntimeQuery(runtime as never, {
      prompt: "what is in this image",
      images: [TINY_PNG_BASE64],
    });

    expect(observed).toBeDefined();
    expect(observed?.images).toEqual([TINY_PNG_BASE64]);
    expect(observed?.prompt).toBe("what is in this image");
  });

  it("preserves ordering when multiple base64 images are attached", async () => {
    const dataUrl = `data:image/png;base64,${TINY_PNG_BASE64}`;
    const seen: WotannQueryOptions[] = [];
    const runtime = {
      getStatus: vi.fn(() => createStatus()),
      query: vi.fn(async function* (opts: WotannQueryOptions) {
        seen.push(opts);
        yield { type: "text", content: "", provider: "anthropic" } satisfies StreamChunk;
      }),
    };

    await runRuntimeQuery(runtime as never, {
      prompt: "compare these",
      images: [TINY_PNG_BASE64, dataUrl, TINY_PNG_BASE64],
    });

    expect(seen.length).toBe(1);
    // The CLI surface must NOT reorder/dedupe — that's the runtime's
    // job after ingestion. Faithful pass-through is the contract here.
    expect(seen[0]?.images).toEqual([TINY_PNG_BASE64, dataUrl, TINY_PNG_BASE64]);
  });

  it("omits the `images` field when caller does not attach any", async () => {
    let observed: WotannQueryOptions | undefined;
    const runtime = {
      getStatus: vi.fn(() => createStatus()),
      query: vi.fn(async function* (opts: WotannQueryOptions) {
        observed = opts;
        yield { type: "text", content: "no-image-turn", provider: "anthropic" } satisfies StreamChunk;
      }),
    };

    await runRuntimeQuery(runtime as never, { prompt: "text-only" });

    expect(observed).toBeDefined();
    expect(observed?.images).toBeUndefined();
    // QB#3 honest default: the absence of `images` must be exactly
    // `undefined`, never an empty array (which would imply "user
    // attached zero images intentionally").
    expect("images" in (observed as object)).toBe(false);
  });

  it("forwards malformed base64 strings unchanged — validation lives in the runtime", async () => {
    // The CLI layer must not pre-validate. Validation lives in
    // `WotannRuntime.query` (which converts base64 -> VisionInput
    // via vision/ingest.fromBuffer and surfaces breadcrumb error
    // chunks for malformed entries). Pre-filtering here would cause
    // the runtime's structured error reporting to drop, violating
    // QB#6 (honest fallback, not silent drop).
    let observed: WotannQueryOptions | undefined;
    const runtime = {
      getStatus: vi.fn(() => createStatus()),
      query: vi.fn(async function* (opts: WotannQueryOptions) {
        observed = opts;
        yield { type: "text", content: "", provider: "anthropic" } satisfies StreamChunk;
      }),
    };

    const malformed = "!!!not-base64!!!";
    await runRuntimeQuery(runtime as never, {
      prompt: "p",
      images: [malformed],
    });

    expect(observed?.images).toEqual([malformed]);
  });

  it("yields an `error` chunk via onError when runtime surfaces a validation breadcrumb", async () => {
    // Simulate what the runtime emits when it can't decode a payload.
    // The CLI layer must surface that chunk through the onError sink
    // so the user sees the structured failure — never silent drop.
    const errorSink = vi.fn();
    const runtime = {
      getStatus: vi.fn(() => createStatus()),
      query: vi.fn(async function* () {
        yield {
          type: "error",
          content:
            "Image attach: 1 of 1 attachments skipped — [image #1: Image payload is not valid base64 — skipped]",
          provider: "anthropic",
        } satisfies StreamChunk;
        yield {
          type: "text",
          content: "(continuing text-only)",
          provider: "anthropic",
        } satisfies StreamChunk;
      }),
    };

    const result = await runRuntimeQuery(
      runtime as never,
      { prompt: "p", images: ["!!!"] },
      { onError: errorSink },
    );

    expect(errorSink).toHaveBeenCalledTimes(1);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain("Image attach");
    expect(result.output).toBe("(continuing text-only)");
  });
});
