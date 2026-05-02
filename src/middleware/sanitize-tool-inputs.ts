/**
 * SanitizeToolInputsMiddleware — coerce malformed tool call params before
 * provider-side schema validation rejects them.
 *
 * Ported from open-swe (langchain-ai/open-swe) middleware/sanitize-tool-inputs:
 *   agent/middleware/sanitize_tool_inputs (concept).
 *
 * Failure modes handled:
 *   - Model returns "1, 80" for a numeric field — the comma-and-extras
 *     would fail strict number coercion; we take the first numeric token
 *     ("1") and coerce to a number. Matches open-swe's "first-token wins"
 *     rule.
 *   - Model returns "true," (with stray comma/whitespace) for a boolean —
 *     trim and coerce. Recognises true/false/yes/no/1/0 case-insensitively.
 *   - Model returns "" (empty string) for a required-but-stringly-typed
 *     field — drop it so the validator falls through to its default /
 *     missing-required-field branch instead of complaining about the
 *     wrong type.
 *
 * Schema introspection: WOTANN's `ToolDefinition.inputSchema` is a free-
 * form `Record<string, unknown>` (JSON Schema). We accept the standard
 * shape — `{ properties: { <field>: { type: "string"|"number"|... } } }` —
 * and silently no-op on schemas we can't introspect. That keeps the
 * middleware safe to install even when callers ship non-standard schemas.
 *
 * Immutability: every transformation builds a fresh args object; the
 * original input is never mutated.
 */

import type { Middleware, MiddlewareContext, AgentResult } from "./types.js";

// ── Public types ────────────────────────────────────────────

/**
 * Single coercion record — useful for telemetry / debugging.
 */
export interface CoercionRecord {
  readonly field: string;
  readonly fromType: "string" | "number" | "boolean" | "null" | "undefined" | "object";
  readonly toType: "number" | "boolean" | "undefined";
  readonly originalRaw: string;
}

export interface SanitizeStats {
  readonly totalScans: number;
  readonly totalCoercions: number;
}

export interface SanitizeOptions {
  /** Optional schema lookup — given a tool name, return its JSON Schema. */
  readonly schemaProvider?: (toolName: string) => Readonly<Record<string, unknown>> | undefined;
}

// ── Schema introspection helpers ───────────────────────────

/**
 * Extract the declared JSON-Schema type for a given field. Returns null
 * when the schema does not advertise a type (e.g., it uses `oneOf` or is
 * not a standard `properties` shape) — in that case the caller MUST
 * leave the field untouched (fail-safe).
 */
function fieldType(
  schema: Readonly<Record<string, unknown>> | undefined,
  field: string,
): "string" | "number" | "integer" | "boolean" | "object" | "array" | null {
  if (!schema) return null;
  const properties = (schema as { properties?: unknown }).properties;
  if (!properties || typeof properties !== "object") return null;
  const fieldSchema = (properties as Record<string, unknown>)[field];
  if (!fieldSchema || typeof fieldSchema !== "object") return null;
  const t = (fieldSchema as { type?: unknown }).type;
  if (t === "string") return "string";
  if (t === "number") return "number";
  if (t === "integer") return "integer";
  if (t === "boolean") return "boolean";
  if (t === "object") return "object";
  if (t === "array") return "array";
  return null;
}

/**
 * Heuristic fallback when no schema is available. Used ONLY when the
 * caller does not provide a schemaProvider for the tool — preserves
 * open-swe's "default safe coercion" semantics. The heuristic is
 * deliberately conservative: it only fires when the value is a string
 * and the string is *unambiguously* numeric or boolean.
 */
function heuristicTarget(value: string): "number" | "boolean" | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return "number";
  if (/^(true|false|yes|no)$/i.test(trimmed)) return "boolean";
  return null;
}

// ── Coercion primitives ────────────────────────────────────

/**
 * Take the first numeric token from a string. "1, 80" → 1, "  3.14abc" →
 * 3.14, "abc" → null. Matches open-swe's "first-token wins" rule.
 */
export function coerceToNumber(raw: string): number | null {
  const match = raw.trim().match(/-?\d+(\.\d+)?/);
  if (!match) return null;
  const parsed = Number(match[0]);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Coerce common string spellings to a boolean. Recognises true/false/
 * yes/no/1/0 case-insensitively, with leading/trailing whitespace and
 * one trailing comma allowed (matches the "true," failure mode).
 */
export function coerceToBoolean(raw: string): boolean | null {
  const trimmed = raw.trim().replace(/,$/, "").trim().toLowerCase();
  if (trimmed === "true" || trimmed === "yes" || trimmed === "1") return true;
  if (trimmed === "false" || trimmed === "no" || trimmed === "0") return false;
  return null;
}

// ── Sanitizer ──────────────────────────────────────────────

export class SanitizeToolInputsMiddleware {
  private readonly schemaProvider: SanitizeOptions["schemaProvider"];
  private totalScans = 0;
  private totalCoercions = 0;

  constructor(options: SanitizeOptions = {}) {
    this.schemaProvider = options.schemaProvider;
  }

  /**
   * Sanitize a single tool call's input args. Returns a fresh args
   * object plus the list of coercions applied. The original input is
   * never mutated.
   */
  sanitize(
    toolName: string,
    input: Readonly<Record<string, unknown>>,
  ): {
    readonly args: Readonly<Record<string, unknown>>;
    readonly coercions: readonly CoercionRecord[];
  } {
    this.totalScans++;
    const schema = this.schemaProvider ? this.schemaProvider(toolName) : undefined;
    const out: Record<string, unknown> = {};
    const coercions: CoercionRecord[] = [];

    for (const [field, value] of Object.entries(input)) {
      // Only strings can be malformed in the ways we coerce.
      if (typeof value !== "string") {
        out[field] = value;
        continue;
      }

      const declaredType = fieldType(schema, field);

      // Required-string-given-empty: drop so default/missing fires.
      if (declaredType === "string" && value === "") {
        coercions.push({
          field,
          fromType: "string",
          toType: "undefined",
          originalRaw: value,
        });
        this.totalCoercions++;
        continue; // skip — leave field absent
      }

      // Numeric coercion — declared in schema OR inferred when no schema.
      const wantsNumber =
        declaredType === "number" ||
        declaredType === "integer" ||
        (declaredType === null && heuristicTarget(value) === "number");
      if (wantsNumber) {
        const coerced = coerceToNumber(value);
        if (coerced !== null && String(coerced) !== value) {
          out[field] = declaredType === "integer" ? Math.trunc(coerced) : coerced;
          coercions.push({
            field,
            fromType: "string",
            toType: "number",
            originalRaw: value,
          });
          this.totalCoercions++;
          continue;
        }
        if (coerced !== null && String(coerced) === value) {
          // already clean; pass through but as the right type
          out[field] = declaredType === "integer" ? Math.trunc(coerced) : coerced;
          continue;
        }
        // ambiguous — fall through to "string with no coercion"
      }

      // Boolean coercion — declared OR inferred.
      const wantsBool =
        declaredType === "boolean" ||
        (declaredType === null && heuristicTarget(value) === "boolean");
      if (wantsBool) {
        const coerced = coerceToBoolean(value);
        if (coerced !== null && String(coerced) !== value) {
          out[field] = coerced;
          coercions.push({
            field,
            fromType: "string",
            toType: "boolean",
            originalRaw: value,
          });
          this.totalCoercions++;
          continue;
        }
        if (coerced !== null && String(coerced) === value) {
          out[field] = coerced;
          continue;
        }
      }

      // No coercion applied — pass through unchanged.
      out[field] = value;
    }

    return { args: out, coercions };
  }

  getStats(): SanitizeStats {
    return {
      totalScans: this.totalScans,
      totalCoercions: this.totalCoercions,
    };
  }

  reset(): void {
    this.totalScans = 0;
    this.totalCoercions = 0;
  }
}

// ── Pipeline adapter ───────────────────────────────────────

/**
 * Pipeline order 5.8 — runs after the trifecta-guard (5.7) and *before*
 * `toolErrorMiddleware` (6) so the standardised error layer sees clean,
 * coerced inputs. The middleware reads optional `pendingToolCalls` and
 * `pendingToolName/pendingToolInput` shapes off the context — both are
 * accepted to keep the wire forward-compatible. When neither is present
 * the middleware is a no-op.
 */
export function createSanitizeToolInputsMiddleware(
  instance: SanitizeToolInputsMiddleware,
): Middleware {
  return {
    name: "SanitizeToolInputs",
    order: 5.8,
    before(ctx: MiddlewareContext): MiddlewareContext {
      const candidate = (
        ctx as unknown as {
          pendingToolName?: string;
          pendingToolInput?: Readonly<Record<string, unknown>>;
        }
      ).pendingToolInput;
      const candidateName = (ctx as unknown as { pendingToolName?: string }).pendingToolName;
      if (!candidate || !candidateName) return ctx;

      const { args, coercions } = instance.sanitize(candidateName, candidate);
      if (coercions.length === 0) return ctx;

      const trace = `[SanitizeToolInputs] Coerced ${coercions.length} field(s) for ${candidateName}: ${coercions
        .map((c) => `${c.field}=${c.fromType}→${c.toType}`)
        .join(", ")}`;

      return {
        ...ctx,
        ...{ pendingToolInput: args },
        cachedResponse: ctx.cachedResponse ? `${ctx.cachedResponse}\n${trace}` : trace,
      } as MiddlewareContext;
    },
    // No after-phase work — sanitisation is a pre-call concern.
    after(_ctx: MiddlewareContext, result: AgentResult): AgentResult {
      return result;
    },
  };
}
