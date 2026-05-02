/**
 * Tests for SanitizeToolInputsMiddleware (open-swe port).
 *
 * Coverage:
 *   - "1, 80" → 1 numeric coercion (declared schema + heuristic).
 *   - "true," → true boolean coercion.
 *   - "" → undefined for declared-string field (drops the key).
 *   - Untouched valid input pass-through.
 *   - Pipeline adapter wiring + cachedResponse trace.
 */

import { describe, it, expect, beforeEach } from "vitest";
import {
  SanitizeToolInputsMiddleware,
  createSanitizeToolInputsMiddleware,
  coerceToNumber,
  coerceToBoolean,
} from "../../src/middleware/sanitize-tool-inputs.js";
import type { MiddlewareContext } from "../../src/middleware/types.js";

const NUMBER_SCHEMA = {
  properties: {
    head: { type: "integer" },
    tail: { type: "integer" },
    factor: { type: "number" },
  },
};

const BOOL_SCHEMA = {
  properties: {
    follow: { type: "boolean" },
  },
};

const STRING_SCHEMA = {
  properties: {
    path: { type: "string" },
  },
};

describe("coerceToNumber", () => {
  it("returns the first numeric token from '1, 80'", () => {
    expect(coerceToNumber("1, 80")).toBe(1);
  });

  it("handles whitespace and decimals", () => {
    expect(coerceToNumber("  3.14abc")).toBe(3.14);
  });

  it("returns null for non-numeric strings", () => {
    expect(coerceToNumber("not a number")).toBeNull();
  });

  it("handles negative numbers", () => {
    expect(coerceToNumber("-42")).toBe(-42);
  });
});

describe("coerceToBoolean", () => {
  it("recognises 'true,' (trailing comma)", () => {
    expect(coerceToBoolean("true,")).toBe(true);
  });

  it("is case-insensitive", () => {
    expect(coerceToBoolean("FALSE")).toBe(false);
    expect(coerceToBoolean("YES")).toBe(true);
  });

  it("returns null for non-boolean strings", () => {
    expect(coerceToBoolean("maybe")).toBeNull();
  });
});

describe("SanitizeToolInputsMiddleware — schema-driven coercion", () => {
  let middleware: SanitizeToolInputsMiddleware;

  beforeEach(() => {
    middleware = new SanitizeToolInputsMiddleware({
      schemaProvider: (toolName) => {
        if (toolName === "Read") return NUMBER_SCHEMA;
        if (toolName === "Find") return BOOL_SCHEMA;
        if (toolName === "Write") return STRING_SCHEMA;
        return undefined;
      },
    });
  });

  it("coerces malformed integer '1, 80' to 1 for a declared integer field", () => {
    const { args, coercions } = middleware.sanitize("Read", {
      head: "1, 80",
      tail: 100,
    });
    expect(args["head"]).toBe(1);
    expect(args["tail"]).toBe(100);
    expect(coercions).toHaveLength(1);
    expect(coercions[0]!.field).toBe("head");
    expect(coercions[0]!.toType).toBe("number");
  });

  it("coerces 'true,' to true for a declared boolean field", () => {
    const { args, coercions } = middleware.sanitize("Find", {
      follow: "true,",
    });
    expect(args["follow"]).toBe(true);
    expect(coercions).toHaveLength(1);
    expect(coercions[0]!.toType).toBe("boolean");
  });

  it("drops empty string for a declared-string field", () => {
    const { args, coercions } = middleware.sanitize("Write", {
      path: "",
    });
    expect(args["path"]).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(args, "path")).toBe(false);
    expect(coercions).toHaveLength(1);
    expect(coercions[0]!.toType).toBe("undefined");
  });

  it("leaves clean numeric strings re-typed but does not record coercion when string and number match", () => {
    const { args, coercions } = middleware.sanitize("Read", {
      head: "42",
    });
    expect(args["head"]).toBe(42);
    // "42" → 42 — same string repr, so technically already clean; we
    // still pass through as a number but no coercion record.
    expect(coercions).toHaveLength(0);
  });

  it("does NOT touch strings of unknown types (no schema, no heuristic match)", () => {
    const { args, coercions } = middleware.sanitize("Unknown", {
      whatever: "the cat sat on the mat",
    });
    expect(args["whatever"]).toBe("the cat sat on the mat");
    expect(coercions).toHaveLength(0);
  });
});

describe("SanitizeToolInputsMiddleware — heuristic fallback (no schema)", () => {
  let middleware: SanitizeToolInputsMiddleware;

  beforeEach(() => {
    middleware = new SanitizeToolInputsMiddleware();
  });

  it("uses the heuristic to coerce unambiguous numbers", () => {
    // Pure numeric strings *do* coerce under the heuristic, but they
    // produce String(parsed) === original so no coercion is recorded.
    const { args } = middleware.sanitize("any", { x: "5" });
    expect(args["x"]).toBe(5);
  });

  it("does NOT coerce ambiguous strings with junk after digits", () => {
    // "1, 80" is NOT unambiguously numeric under the heuristic regex
    // (which requires the WHOLE string to match -?\d+(\.\d+)?), so
    // without a schema we leave it as a string. This is the safety
    // intended by the conservative heuristic.
    const { args } = middleware.sanitize("any", { head: "1, 80" });
    expect(args["head"]).toBe("1, 80");
  });

  it("non-string values pass through untouched", () => {
    const { args, coercions } = middleware.sanitize("any", {
      n: 42,
      b: true,
      o: { nested: "value" },
      a: [1, 2, 3],
    });
    expect(args["n"]).toBe(42);
    expect(args["b"]).toBe(true);
    expect(args["o"]).toEqual({ nested: "value" });
    expect(args["a"]).toEqual([1, 2, 3]);
    expect(coercions).toHaveLength(0);
  });
});

describe("createSanitizeToolInputsMiddleware — pipeline adapter", () => {
  function makeCtx(overrides: Partial<MiddlewareContext> = {}): MiddlewareContext {
    return {
      sessionId: "s1",
      userMessage: "test",
      recentHistory: [],
      workingDir: "/tmp",
      ...overrides,
    };
  }

  it("is a no-op when no pendingToolName/pendingToolInput on context", async () => {
    const instance = new SanitizeToolInputsMiddleware();
    const layer = createSanitizeToolInputsMiddleware(instance);
    const ctx = makeCtx();
    const out = await layer.before!(ctx);
    expect(out).toBe(ctx);
  });

  it("rewrites pendingToolInput when coercion fires", async () => {
    const instance = new SanitizeToolInputsMiddleware({
      schemaProvider: () => NUMBER_SCHEMA,
    });
    const layer = createSanitizeToolInputsMiddleware(instance);
    const ctx = makeCtx({
      // The cast mirrors how the real pipeline would receive runtime-supplied
      // pending fields — types is a plain Record extension at runtime.
      ...({
        pendingToolName: "Read",
        pendingToolInput: { head: "1, 80" },
      } as unknown as Partial<MiddlewareContext>),
    });
    const out = await layer.before!(ctx);
    expect(
      (out as unknown as { pendingToolInput?: Record<string, unknown> }).pendingToolInput?.["head"],
    ).toBe(1);
    expect(out.cachedResponse).toContain("[SanitizeToolInputs]");
    expect(out.cachedResponse).toContain("Read");
  });

  it("after-phase is a passthrough", () => {
    const instance = new SanitizeToolInputsMiddleware();
    const layer = createSanitizeToolInputsMiddleware(instance);
    const ctx = makeCtx();
    const result = { content: "ok", success: true };
    expect(layer.after!(ctx, result)).toBe(result);
  });
});
