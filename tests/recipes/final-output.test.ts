import { describe, expect, it } from "vitest";
import {
  formatErrors,
  validateFinalOutput,
  type JsonSchema,
} from "../../src/recipes/final-output.js";

describe("final-output / type checks", () => {
  it("accepts matching primitive types", () => {
    expect(validateFinalOutput("hi", { type: "string" }).ok).toBe(true);
    expect(validateFinalOutput(42, { type: "number" }).ok).toBe(true);
    expect(validateFinalOutput(true, { type: "boolean" }).ok).toBe(true);
    expect(validateFinalOutput(null, { type: "null" }).ok).toBe(true);
    expect(validateFinalOutput([1, 2], { type: "array" }).ok).toBe(true);
    expect(validateFinalOutput({}, { type: "object" }).ok).toBe(true);
  });

  it("rejects mismatched primitive types", () => {
    const r = validateFinalOutput(42, { type: "string" });
    expect(r.ok).toBe(false);
    expect(r.errors[0]?.message).toMatch(/expected string but got number/);
  });

  it("integer requires whole numbers", () => {
    expect(validateFinalOutput(3, { type: "integer" }).ok).toBe(true);
    expect(validateFinalOutput(3.5, { type: "integer" }).ok).toBe(false);
  });

  it("supports type arrays (union)", () => {
    const schema: JsonSchema = { type: ["string", "null"] };
    expect(validateFinalOutput("hi", schema).ok).toBe(true);
    expect(validateFinalOutput(null, schema).ok).toBe(true);
    expect(validateFinalOutput(7, schema).ok).toBe(false);
  });
});

describe("final-output / object validation", () => {
  const schema: JsonSchema = {
    type: "object",
    required: ["name", "age"],
    properties: {
      name: { type: "string", minLength: 1 },
      age: { type: "integer", minimum: 0 },
      role: { type: "string", enum: ["admin", "user"] },
    },
    additionalProperties: false,
  };

  it("accepts a fully-valid object", () => {
    expect(
      validateFinalOutput({ name: "ada", age: 30, role: "admin" }, schema).ok,
    ).toBe(true);
  });

  it("flags missing required keys", () => {
    const r = validateFinalOutput({ name: "ada" }, schema);
    expect(r.ok).toBe(false);
    expect(r.errors.find((e) => e.message.includes("required"))?.path).toBe(".age");
  });

  it("flags additional properties when forbidden", () => {
    const r = validateFinalOutput(
      { name: "ada", age: 30, extra: "nope" },
      schema,
    );
    expect(r.ok).toBe(false);
    expect(r.errors.find((e) => e.path === ".extra")?.message).toMatch(
      /additional property/,
    );
  });

  it("flags enum violations", () => {
    const r = validateFinalOutput(
      { name: "ada", age: 30, role: "ghost" },
      schema,
    );
    expect(r.ok).toBe(false);
    expect(r.errors.find((e) => e.path === ".role")?.message).toMatch(/enum/);
  });

  it("flags numeric out-of-range", () => {
    const r = validateFinalOutput({ name: "ada", age: -1 }, schema);
    expect(r.ok).toBe(false);
    expect(r.errors[0]?.message).toMatch(/minimum/);
  });

  it("flags string minLength violation", () => {
    const r = validateFinalOutput({ name: "", age: 1 }, schema);
    expect(r.ok).toBe(false);
    expect(r.errors[0]?.message).toMatch(/minLength/);
  });

  it("validates additionalProperties as a schema", () => {
    const sch: JsonSchema = {
      type: "object",
      additionalProperties: { type: "number" },
    };
    expect(validateFinalOutput({ a: 1, b: 2 }, sch).ok).toBe(true);
    expect(validateFinalOutput({ a: 1, b: "no" }, sch).ok).toBe(false);
  });
});

describe("final-output / array validation", () => {
  it("flags item-level type errors with index path", () => {
    const sch: JsonSchema = {
      type: "array",
      items: { type: "string" },
      minItems: 1,
    };
    const r = validateFinalOutput(["a", 2, "c"], sch);
    expect(r.ok).toBe(false);
    expect(r.errors[0]?.path).toBe("[1]");
  });

  it("flags minItems / maxItems", () => {
    const sch: JsonSchema = { type: "array", minItems: 2, maxItems: 3 };
    expect(validateFinalOutput([1], sch).ok).toBe(false);
    expect(validateFinalOutput([1, 2, 3, 4], sch).ok).toBe(false);
    expect(validateFinalOutput([1, 2], sch).ok).toBe(true);
  });
});

describe("final-output / string patterns", () => {
  it("accepts matching pattern", () => {
    const r = validateFinalOutput("v1.2.3", {
      type: "string",
      pattern: "^v\\d+\\.\\d+\\.\\d+$",
    });
    expect(r.ok).toBe(true);
  });

  it("rejects non-matching pattern", () => {
    const r = validateFinalOutput("nope", {
      type: "string",
      pattern: "^v\\d+\\.\\d+\\.\\d+$",
    });
    expect(r.ok).toBe(false);
    expect(r.errors[0]?.message).toMatch(/pattern/);
  });

  it("flags invalid pattern in the schema itself", () => {
    const r = validateFinalOutput("hi", { type: "string", pattern: "(" });
    expect(r.ok).toBe(false);
    expect(r.errors[0]?.message).toMatch(/invalid regex/);
  });
});

describe("final-output / const + enum", () => {
  it("const must be deep-equal", () => {
    expect(validateFinalOutput({ a: 1 }, { const: { a: 1 } }).ok).toBe(true);
    expect(validateFinalOutput({ a: 1, b: 2 }, { const: { a: 1 } }).ok).toBe(false);
  });

  it("enum supports object values via deep-equal", () => {
    const sch: JsonSchema = { enum: [{ a: 1 }, { a: 2 }] };
    expect(validateFinalOutput({ a: 1 }, sch).ok).toBe(true);
    expect(validateFinalOutput({ a: 3 }, sch).ok).toBe(false);
  });
});

describe("final-output / formatErrors", () => {
  it("renders empty string on success", () => {
    expect(formatErrors({ ok: true, errors: [] })).toBe("");
  });

  it("renders one path:message per error", () => {
    const out = formatErrors({
      ok: false,
      errors: [
        { path: ".name", message: "required property missing" },
        { path: ".age", message: "value -1 < minimum 0" },
      ],
    });
    expect(out).toBe(".name: required property missing; .age: value -1 < minimum 0");
  });

  it("truncates beyond maxErrors", () => {
    const errors = Array.from({ length: 7 }, (_, i) => ({
      path: `.f${i}`,
      message: "bad",
    }));
    const out = formatErrors({ ok: false, errors }, 3);
    expect(out).toContain("(+4 more)");
  });
});
