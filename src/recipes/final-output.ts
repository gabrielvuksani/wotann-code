/**
 * Recipe `__final_output` validation.
 *
 * Goose's recipe format lets authors declare a JSON Schema for the
 * final structured output. After all steps run, the runtime validates
 * the named variable against the schema. Validation failure surfaces
 * as a structured error with field-path / message pairs the LLM caller
 * can use to retry.
 *
 * Why a hand-written subset rather than ajv: recipes are YAML written
 * by humans; the combinator-heavy parts of JSON Schema (oneOf / allOf /
 * $ref / conditional) aren't really used in that workflow, while the
 * primitive parts (type, required, properties, items, enum, range,
 * length, pattern) cover the realistic 95th-percentile case. Keeping
 * the validator in-tree avoids a 50 KB dependency and makes it easy to
 * tune error messages for the recipe domain.
 *
 * QUALITY BARS
 *   - QB#1 No vendor bias — pure JSON Schema, no Zod or Ajv specifics.
 *   - QB#3 Honest stub — every failure carries `{ path, message }`.
 *   - QB#7 Per-call state — validators allocate fresh per call.
 */

// ── Schema subset ───────────────────────────────────────────────

export type JsonSchemaPrimitive =
  | "string"
  | "number"
  | "integer"
  | "boolean"
  | "array"
  | "object"
  | "null";

export interface JsonSchema {
  /** A primitive type or a list of acceptable types (union). */
  readonly type?: JsonSchemaPrimitive | readonly JsonSchemaPrimitive[];
  /** Property schemas for type:"object". */
  readonly properties?: Readonly<Record<string, JsonSchema>>;
  /** Required keys for type:"object". */
  readonly required?: readonly string[];
  /** Whether unknown keys are allowed; or a schema applied to them. */
  readonly additionalProperties?: boolean | JsonSchema;
  /** Item schema for type:"array". */
  readonly items?: JsonSchema;
  /** Length / count bounds. */
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
  /** Numeric bounds. */
  readonly minimum?: number;
  readonly maximum?: number;
  readonly exclusiveMinimum?: number;
  readonly exclusiveMaximum?: number;
  /** Enumerated values (any JSON). */
  readonly enum?: readonly unknown[];
  /** Exact required value. */
  readonly const?: unknown;
  /** Regex string applied to string values. */
  readonly pattern?: string;
  /** Free-form description; ignored at validation time. */
  readonly description?: string;
}

export interface ValidationError {
  /** JSON pointer-like path of the failing field (e.g. ".steps[2].name"). */
  readonly path: string;
  /** Human-readable failure description. */
  readonly message: string;
}

export interface ValidationResult {
  readonly ok: boolean;
  readonly errors: readonly ValidationError[];
}

// ── Public API ──────────────────────────────────────────────────

/**
 * Validate `value` against the supplied schema. Always returns a
 * result; never throws. When the value passes, `errors` is empty.
 */
export function validateFinalOutput(value: unknown, schema: JsonSchema): ValidationResult {
  const errors: ValidationError[] = [];
  validate(value, schema, "", errors);
  return { ok: errors.length === 0, errors: Object.freeze(errors) };
}

/**
 * Compose a one-line summary of a validation result, suitable for
 * inclusion in an error message. Returns empty string when ok.
 */
export function formatErrors(result: ValidationResult, maxErrors = 5): string {
  if (result.ok) return "";
  const slice = result.errors.slice(0, maxErrors);
  const tail =
    result.errors.length > maxErrors ? ` (+${result.errors.length - maxErrors} more)` : "";
  return slice.map((e) => `${e.path || "$"}: ${e.message}`).join("; ") + tail;
}

// ── Core validator ──────────────────────────────────────────────

function validate(
  value: unknown,
  schema: JsonSchema,
  path: string,
  errors: ValidationError[],
): void {
  // Type check
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => typeMatches(value, t))) {
      errors.push({
        path,
        message: `expected ${types.join("|")} but got ${describe(value)}`,
      });
      return; // further checks are pointless when type is wrong
    }
  }

  // const check
  if (schema.const !== undefined && !deepEqual(value, schema.const)) {
    errors.push({
      path,
      message: `expected const ${describe(schema.const)} but got ${describe(value)}`,
    });
  }

  // enum check
  if (schema.enum !== undefined) {
    if (!schema.enum.some((v) => deepEqual(v, value))) {
      errors.push({
        path,
        message: `value not in enum`,
      });
    }
  }

  // Type-specific checks
  if (typeof value === "string") {
    validateString(value, schema, path, errors);
  } else if (typeof value === "number") {
    validateNumber(value, schema, path, errors);
  } else if (Array.isArray(value)) {
    validateArray(value, schema, path, errors);
  } else if (value !== null && typeof value === "object") {
    validateObject(value as Record<string, unknown>, schema, path, errors);
  }
}

function validateString(
  value: string,
  schema: JsonSchema,
  path: string,
  errors: ValidationError[],
): void {
  if (typeof schema.minLength === "number" && value.length < schema.minLength) {
    errors.push({ path, message: `length ${value.length} < minLength ${schema.minLength}` });
  }
  if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
    errors.push({ path, message: `length ${value.length} > maxLength ${schema.maxLength}` });
  }
  if (typeof schema.pattern === "string") {
    let re: RegExp | null = null;
    try {
      re = new RegExp(schema.pattern);
    } catch {
      // Bad pattern in the schema itself — surface clearly so authors fix the recipe.
      errors.push({ path, message: `invalid regex in schema.pattern` });
    }
    if (re && !re.test(value)) {
      errors.push({ path, message: `value does not match pattern /${schema.pattern}/` });
    }
  }
}

function validateNumber(
  value: number,
  schema: JsonSchema,
  path: string,
  errors: ValidationError[],
): void {
  if (typeof schema.minimum === "number" && value < schema.minimum) {
    errors.push({ path, message: `value ${value} < minimum ${schema.minimum}` });
  }
  if (typeof schema.maximum === "number" && value > schema.maximum) {
    errors.push({ path, message: `value ${value} > maximum ${schema.maximum}` });
  }
  if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) {
    errors.push({
      path,
      message: `value ${value} <= exclusiveMinimum ${schema.exclusiveMinimum}`,
    });
  }
  if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) {
    errors.push({
      path,
      message: `value ${value} >= exclusiveMaximum ${schema.exclusiveMaximum}`,
    });
  }
}

function validateArray(
  value: readonly unknown[],
  schema: JsonSchema,
  path: string,
  errors: ValidationError[],
): void {
  if (typeof schema.minItems === "number" && value.length < schema.minItems) {
    errors.push({ path, message: `length ${value.length} < minItems ${schema.minItems}` });
  }
  if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
    errors.push({ path, message: `length ${value.length} > maxItems ${schema.maxItems}` });
  }
  if (schema.items) {
    for (let i = 0; i < value.length; i++) {
      validate(value[i], schema.items, `${path}[${i}]`, errors);
    }
  }
}

function validateObject(
  value: Record<string, unknown>,
  schema: JsonSchema,
  path: string,
  errors: ValidationError[],
): void {
  if (schema.required) {
    for (const key of schema.required) {
      if (!(key in value)) {
        errors.push({
          path: path === "" ? `.${key}` : `${path}.${key}`,
          message: `required property missing`,
        });
      }
    }
  }

  if (schema.properties) {
    for (const [key, propSchema] of Object.entries(schema.properties)) {
      if (key in value) {
        validate(value[key], propSchema, path === "" ? `.${key}` : `${path}.${key}`, errors);
      }
    }
  }

  if (schema.additionalProperties !== undefined) {
    const declared = new Set(schema.properties ? Object.keys(schema.properties) : []);
    for (const key of Object.keys(value)) {
      if (declared.has(key)) continue;
      if (schema.additionalProperties === false) {
        errors.push({
          path: path === "" ? `.${key}` : `${path}.${key}`,
          message: `unexpected additional property`,
        });
      } else if (typeof schema.additionalProperties === "object") {
        validate(
          value[key],
          schema.additionalProperties,
          path === "" ? `.${key}` : `${path}.${key}`,
          errors,
        );
      }
    }
  }
}

// ── Helpers ─────────────────────────────────────────────────────

function typeMatches(value: unknown, type: JsonSchemaPrimitive): boolean {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && !Number.isNaN(value);
    case "integer":
      return typeof value === "number" && Number.isFinite(value) && Math.trunc(value) === value;
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value);
    case "object":
      return value !== null && typeof value === "object" && !Array.isArray(value);
    case "null":
      return value === null;
  }
}

function describe(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a as object).sort();
    const kb = Object.keys(b as object).sort();
    if (ka.length !== kb.length) return false;
    for (let i = 0; i < ka.length; i++) {
      if (ka[i] !== kb[i]) return false;
      const k = ka[i] as string;
      if (!deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
        return false;
    }
    return true;
  }
  return false;
}
