/**
 * Tests for src/providers/opus-4-7-param-stripper.ts
 *
 * Covers S0-1 from research-2026-sota.md:
 *   Opus 4.7 (`claude-opus-4-7*`) returns HTTP 400 on `temperature`,
 *   `top_p`, `top_k`, and assistant-prefill. The stripper removes
 *   them when the model matches, leaves other models untouched, and
 *   warns once per session per stripped field.
 */

import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";

import {
  isOpus47,
  hasAssistantPrefill,
  stripOpus47Unsupported,
  OPUS_4_7_UNSUPPORTED_FIELDS,
  _resetWarnedFieldsForTests,
} from "../../src/providers/opus-4-7-param-stripper.js";

beforeEach(() => {
  _resetWarnedFieldsForTests();
});

describe("isOpus47", () => {
  it("matches the canonical opus 4.7 id", () => {
    expect(isOpus47("claude-opus-4-7")).toBe(true);
  });

  it("matches date-tagged variants", () => {
    expect(isOpus47("claude-opus-4-7-20251101")).toBe(true);
    expect(isOpus47("claude-opus-4-7-20260331")).toBe(true);
  });

  it("is case-insensitive", () => {
    expect(isOpus47("Claude-Opus-4-7")).toBe(true);
    expect(isOpus47("CLAUDE-OPUS-4-7")).toBe(true);
  });

  it("rejects earlier opus versions", () => {
    expect(isOpus47("claude-opus-4-5")).toBe(false);
    expect(isOpus47("claude-opus-4-6")).toBe(false);
    expect(isOpus47("claude-opus-4-6-20251015")).toBe(false);
  });

  it("rejects other model families", () => {
    expect(isOpus47("claude-sonnet-4-7")).toBe(false);
    expect(isOpus47("claude-haiku-4-5")).toBe(false);
    expect(isOpus47("gpt-5.5")).toBe(false);
  });

  it("rejects undefined/empty", () => {
    expect(isOpus47(undefined)).toBe(false);
    expect(isOpus47("")).toBe(false);
  });
});

describe("hasAssistantPrefill", () => {
  it("returns false for empty messages", () => {
    expect(hasAssistantPrefill([])).toBe(false);
  });

  it("returns false when last role is user", () => {
    expect(hasAssistantPrefill([{ role: "user", content: "hi" }])).toBe(false);
    expect(
      hasAssistantPrefill([
        { role: "user", content: "hi" },
        { role: "assistant", content: "hello" },
        { role: "user", content: "follow up" },
      ]),
    ).toBe(false);
  });

  it("returns true when last role is assistant (prefill)", () => {
    expect(
      hasAssistantPrefill([
        { role: "user", content: "hi" },
        { role: "assistant", content: "let me think..." },
      ]),
    ).toBe(true);
  });
});

describe("stripOpus47Unsupported — non-Opus-4.7 models", () => {
  it("returns input untouched for claude-sonnet-4-7", () => {
    const body = {
      model: "claude-sonnet-4-7",
      temperature: 0.7,
      top_p: 0.9,
      top_k: 40,
      messages: [{ role: "user" as const, content: "hi" }],
    };
    const result = stripOpus47Unsupported(body, "claude-sonnet-4-7");
    expect(result.body).toBe(body); // same reference — no copy made
    expect(result.stripped).toEqual([]);
    expect(result.prefillStripped).toBe(false);
  });

  it("returns input untouched for claude-opus-4-6", () => {
    const body = {
      model: "claude-opus-4-6",
      temperature: 0.7,
      messages: [
        { role: "user" as const, content: "hi" },
        { role: "assistant" as const, content: "prefill" },
      ],
    };
    const result = stripOpus47Unsupported(body, "claude-opus-4-6");
    expect(result.body).toBe(body);
    expect(result.stripped).toEqual([]);
    expect(result.prefillStripped).toBe(false);
  });

  it("returns input untouched for undefined model", () => {
    const body = { temperature: 0.7, messages: [] };
    const result = stripOpus47Unsupported(body, undefined);
    expect(result.body).toBe(body);
  });
});

describe("stripOpus47Unsupported — Opus 4.7 strips all four params", () => {
  it("strips temperature, top_p, top_k, AND assistant-prefill from a single body", () => {
    const body = {
      model: "claude-opus-4-7",
      max_tokens: 1024,
      temperature: 0.7,
      top_p: 0.9,
      top_k: 40,
      messages: [
        { role: "user" as const, content: "hi" },
        { role: "assistant" as const, content: "let me think..." },
      ],
    };

    const result = stripOpus47Unsupported(body, "claude-opus-4-7");

    // All three sampling params stripped
    expect([...result.stripped].sort()).toEqual(["temperature", "top_k", "top_p"]);
    // Assistant prefill stripped from messages
    expect(result.prefillStripped).toBe(true);

    // Resulting body has none of the unsupported fields
    expect("temperature" in result.body).toBe(false);
    expect("top_p" in result.body).toBe(false);
    expect("top_k" in result.body).toBe(false);
    // Messages got the assistant prefill removed
    expect(result.body.messages).toEqual([{ role: "user", content: "hi" }]);

    // Fields that were NOT in the strip list are preserved
    expect(result.body.model).toBe("claude-opus-4-7");
    expect(result.body.max_tokens).toBe(1024);
  });

  it("does NOT mutate the input body (immutability)", () => {
    const body = {
      model: "claude-opus-4-7",
      temperature: 0.7,
      top_p: 0.9,
      messages: [
        { role: "user" as const, content: "hi" },
        { role: "assistant" as const, content: "prefill" },
      ],
    };
    const originalKeys = Object.keys(body);
    const originalMessages = body.messages;

    const result = stripOpus47Unsupported(body, "claude-opus-4-7");

    // Original untouched
    expect(Object.keys(body)).toEqual(originalKeys);
    expect(body.temperature).toBe(0.7);
    expect(body.top_p).toBe(0.9);
    expect(body.messages).toBe(originalMessages); // same array reference
    expect(body.messages.length).toBe(2);

    // Result is a different reference
    expect(result.body).not.toBe(body);
  });

  it("skips fields that are undefined (don't pretend we stripped them)", () => {
    const body = {
      model: "claude-opus-4-7",
      temperature: undefined,
      messages: [{ role: "user" as const, content: "hi" }],
    };
    const result = stripOpus47Unsupported(body, "claude-opus-4-7");
    // temperature was undefined — nothing to strip
    expect(result.stripped).toEqual([]);
    expect(result.prefillStripped).toBe(false);
    expect(result.body).toBe(body); // no copy needed
  });

  it("strips only the fields that are actually present", () => {
    const body = {
      model: "claude-opus-4-7",
      top_p: 0.9,
      messages: [{ role: "user" as const, content: "hi" }],
    };
    const result = stripOpus47Unsupported(body, "claude-opus-4-7");
    expect(result.stripped).toEqual(["top_p"]);
    expect("top_p" in result.body).toBe(false);
  });
});

describe("stripOpus47Unsupported — date-tagged Opus 4.7 variant", () => {
  it("strips fields for claude-opus-4-7-20251101 (full tag)", () => {
    const body = {
      model: "claude-opus-4-7-20251101",
      temperature: 0.7,
      messages: [{ role: "user" as const, content: "hi" }],
    };
    const result = stripOpus47Unsupported(body, "claude-opus-4-7-20251101");
    expect(result.stripped).toEqual(["temperature"]);
  });
});

describe("stripOpus47Unsupported — console.warn behavior", () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {
      /* swallow during test */
    });
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it("emits a console.warn the first time a field is stripped", () => {
    const body = {
      model: "claude-opus-4-7",
      temperature: 0.7,
      messages: [{ role: "user" as const, content: "hi" }],
    };
    stripOpus47Unsupported(body, "claude-opus-4-7");
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const msg = warnSpy.mock.calls[0]?.[0] as string;
    expect(msg).toContain("Opus 4.7");
    expect(msg).toContain("temperature");
    expect(msg).toContain("stripped");
  });

  it("does NOT re-warn on subsequent calls for the same field", () => {
    const body = {
      model: "claude-opus-4-7",
      temperature: 0.7,
      messages: [{ role: "user" as const, content: "hi" }],
    };
    stripOpus47Unsupported(body, "claude-opus-4-7");
    stripOpus47Unsupported(body, "claude-opus-4-7");
    stripOpus47Unsupported(body, "claude-opus-4-7");
    // Three calls, one warn — dedup works across the session.
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it("warns once per DIFFERENT field, not once total", () => {
    const body = {
      model: "claude-opus-4-7",
      temperature: 0.7,
      top_p: 0.9,
      top_k: 40,
      messages: [
        { role: "user" as const, content: "hi" },
        { role: "assistant" as const, content: "prefill" },
      ],
    };
    stripOpus47Unsupported(body, "claude-opus-4-7");
    // 4 unique fields stripped → 4 warns (temp, top_p, top_k, prefill)
    expect(warnSpy).toHaveBeenCalledTimes(4);
  });

  it("does NOT warn for non-Opus-4.7 models", () => {
    const body = {
      model: "claude-sonnet-4-7",
      temperature: 0.7,
      messages: [{ role: "user" as const, content: "hi" }],
    };
    stripOpus47Unsupported(body, "claude-sonnet-4-7");
    expect(warnSpy).not.toHaveBeenCalled();
  });
});

describe("OPUS_4_7_UNSUPPORTED_FIELDS contract", () => {
  it("exposes the three sampling fields (not the prefill — that's a message shape, not a field)", () => {
    expect([...OPUS_4_7_UNSUPPORTED_FIELDS].sort()).toEqual(["temperature", "top_k", "top_p"]);
  });

  it("is frozen — callers cannot mutate the canonical list", () => {
    expect(Object.isFrozen(OPUS_4_7_UNSUPPORTED_FIELDS)).toBe(true);
  });
});
