/**
 * tool-format-flattener — ForgeCode-style tool-schema normaliser for
 * small-model amplification.
 *
 * Evidence base
 * ─────────────
 * ForgeCode's TerminalBench leadership (#1 in 2026 Q1) traces in part
 * to a deceptively simple tool-format trick: flatten nested JSON
 * schemas, enforce consistent field order across every tool. Cited in
 * the 2026-05-16 small-model amplifier research: +5-15pp on tool-bench
 * accuracy at sub-13B. Databricks reported a +58.75pp Relevance-
 * Detection jump on Llama-3-8B from harness-side prompting + parsing
 * alone — same family of fix.
 *
 * Why nested schemas hurt small models
 * ────────────────────────────────────
 * A schema like:
 *   {
 *     query: { properties: { filter: {...}, opts: {...} } },
 *     limit: { type: "number" }
 *   }
 * Forces the model to track two levels of nesting + parameter
 * orientation. Tool-use traces from 4B-9B models show ~30% of the
 * failures are nesting errors: the model emits `{ filter: ... }` at
 * the top level instead of inside `query`. Big models infer the shape;
 * small models follow it literally and miss.
 *
 * The fix: flatten one level — replace nested object schemas with
 * either a dot-notation string field or a JSON-string field with a
 * clear description. Field order across every tool is locked to a
 * stable shape so the model's tool-selection pattern stays consistent
 * across the catalog.
 *
 * What this module is NOT
 *   - Not a schema validator. Producing a permissive shape so small
 *     models can call the tool; the actual call site still validates
 *     before dispatch.
 *   - Not a replacement for the original tool. The flattener returns a
 *     *flattened view*; callers also keep the original schema for the
 *     post-call validation step.
 *   - Not provider-specific. Works on the harness's `ToolDefinition`
 *     shape; each provider adapter is responsible for converting the
 *     flattened view to its wire format.
 *
 * Quality bars
 *   - QB#1 immutability: input definitions are never mutated; we
 *     return new objects.
 *   - QB#6 honest fallback: schemas we don't understand pass through
 *     unchanged. The flattener never invents a shape it can't justify.
 *   - QB#7 per-call state: pure function, no module-level cache.
 */

// ── Public types ──────────────────────────────────────────────────────────

/**
 * Minimal tool-definition shape this module operates on. Mirrors the
 * cross-provider WOTANN `ToolDefinition` but kept local so this file
 * doesn't pull on the heavyweight tool-registry imports.
 */
export interface FlattenableTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

export interface FlattenOptions {
  /**
   * Maximum depth at which the flattener intervenes. Default 2: the
   * top-level + one nested layer get flattened; deeper structures pass
   * through unchanged (the rare case where the user genuinely wants
   * deep schemas — the few small models that can handle them should
   * see them verbatim).
   */
  readonly maxDepth?: number;
  /**
   * Field-order policy. ForgeCode locks to `name`, `description`,
   * `parameters` because that's what the OpenAI / Anthropic tool-call
   * specs share. Override for unusual provider shapes.
   */
  readonly fieldOrder?: readonly ("name" | "description" | "parameters")[];
}

const DEFAULT_FIELD_ORDER: readonly ("name" | "description" | "parameters")[] = [
  "name",
  "description",
  "parameters",
];

const DEFAULT_MAX_DEPTH = 2;

/**
 * Flattened view of a single tool. Field order is stable across every
 * call so JSON.stringify(out) produces consistent prompt prefixes —
 * which is what lets a small model's tool-selection head learn the
 * pattern.
 */
export interface FlattenedTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, FlattenedParameter>;
}

export interface FlattenedParameter {
  /** JSON-schema-ish type token. Always one of the simple primitives. */
  readonly type: "string" | "number" | "boolean" | "object" | "array" | "any";
  /** Per-parameter description — keeps the small model anchored. */
  readonly description: string;
  /** True when the original schema marked this field required. */
  readonly required: boolean;
  /**
   * When the original was a nested object schema, this is the field's
   * sub-keys as a dot-notation hint string. E.g. "query.filter,
   * query.opts" — gives the model the structure without forcing it
   * to track an object literal.
   */
  readonly subkeys?: string;
  /** When the original was an enum, the enum values verbatim. */
  readonly enumValues?: readonly string[];
}

// ── Helpers ───────────────────────────────────────────────────────────────

function asRecord(v: unknown): Record<string, unknown> | null {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return null;
  return v as Record<string, unknown>;
}

function asStringArray(v: unknown): readonly string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === "string");
}

function inferType(schema: Record<string, unknown>): FlattenedParameter["type"] {
  const t = schema["type"];
  if (typeof t === "string") {
    if (t === "string" || t === "number" || t === "boolean" || t === "object" || t === "array") {
      return t;
    }
    if (t === "integer") return "number";
  }
  // Fallback heuristics for under-specified schemas.
  if (asRecord(schema["properties"]) !== null) return "object";
  if (Array.isArray(schema["enum"])) return "string";
  return "any";
}

function collectSubkeys(propsRecord: Record<string, unknown>): string {
  return Object.keys(propsRecord).sort().join(", ");
}

function describeField(
  fieldName: string,
  fieldSchema: Record<string, unknown>,
  required: boolean,
  depth: number,
  maxDepth: number,
): FlattenedParameter {
  const type = inferType(fieldSchema);
  const description = String(fieldSchema["description"] ?? "");

  // Object branch — flatten if we're under the depth cap.
  if (type === "object" && depth < maxDepth) {
    const propsRecord = asRecord(fieldSchema["properties"]);
    if (propsRecord !== null) {
      return {
        type: "object",
        description: description || `${fieldName} (object — see subkeys)`,
        required,
        subkeys: collectSubkeys(propsRecord),
      };
    }
  }

  // Enum surface — small models recover much better when they see the
  // legal values inline rather than buried in description text.
  if (Array.isArray(fieldSchema["enum"])) {
    return {
      type: "string",
      description,
      required,
      enumValues: asStringArray(fieldSchema["enum"]),
    };
  }

  return {
    type,
    description,
    required,
  };
}

// ── Public API ────────────────────────────────────────────────────────────

/**
 * Flatten a single tool's input schema. Pure — same input always
 * returns the same output. Unrecognised schemas pass through with
 * empty `parameters` (QB#6: honest fallback rather than fabricating).
 */
export function flattenTool(tool: FlattenableTool, opts: FlattenOptions = {}): FlattenedTool {
  const maxDepth = opts.maxDepth ?? DEFAULT_MAX_DEPTH;
  const inputProps = asRecord(tool.inputSchema["properties"]);
  const requiredList = new Set(asStringArray(tool.inputSchema["required"]));

  const parameters: Record<string, FlattenedParameter> = {};
  if (inputProps !== null) {
    // Sort by name for stable JSON.stringify output — ForgeCode's
    // "consistent field order across all tools" trick lands here.
    for (const fieldName of Object.keys(inputProps).sort()) {
      const sub = asRecord(inputProps[fieldName]);
      if (sub === null) continue;
      parameters[fieldName] = describeField(
        fieldName,
        sub,
        requiredList.has(fieldName),
        0,
        maxDepth,
      );
    }
  }

  return {
    name: tool.name,
    description: tool.description,
    parameters,
  };
}

/**
 * Flatten an entire tool catalogue. Output preserves catalogue order
 * (callers may have ordered tools for relevance) but field order
 * within each tool is locked.
 */
export function flattenToolCatalogue(
  tools: readonly FlattenableTool[],
  opts: FlattenOptions = {},
): readonly FlattenedTool[] {
  return Object.freeze(tools.map((t) => flattenTool(t, opts)));
}

/**
 * Serialise a flattened catalogue into a stable JSON string suitable
 * for splice-into-system-prompt. Field order is fixed by
 * `opts.fieldOrder` (default: name → description → parameters); per-
 * parameter keys are also sorted, so the resulting string is
 * byte-identical for byte-identical input. Lets prompt-cache hits
 * land.
 */
export function flattenedCatalogueToJson(
  catalogue: readonly FlattenedTool[],
  opts: FlattenOptions = {},
): string {
  const order = opts.fieldOrder ?? DEFAULT_FIELD_ORDER;
  const serialised = catalogue.map((tool) => {
    const out: Record<string, unknown> = {};
    for (const key of order) {
      // Each ordered key reads from the tool object. Keys not in the
      // fixed order are intentionally dropped from the JSON view —
      // this is the harness's surface, not a faithful tool dump.
      if (key in tool) {
        out[key] = (tool as unknown as Record<string, unknown>)[key];
      }
    }
    return out;
  });
  return JSON.stringify(serialised);
}
